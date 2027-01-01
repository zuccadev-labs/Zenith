/**
 * Push notifications, compatible with Parse Server's `POST /push`: who (`channels`, `where`, a saved audience and, not
 * in Parse, roles and segments), when (`push_time`) and until when (`expiration_time`, `expiration_interval`).
 *
 * Each push is a `_PushStatus` record that one replica at a time works on, a page of installations after another
 * (core/durable-worker.ts): a scheduled one survives a restart, and one that was halfway goes on from its page.
 *
 * Delivery is engine-push's (`enginePush`, by its socket): one subscription per installation (owner
 * `zenith:<app>:installation:<id>`, provider `fcm`/`apns`, the device token as target) and `push/send` to it. Without
 * engine-push a push fails, with a 503 (115) and in its `_PushStatus`: nothing is ever counted as sent that was not.
 */
import {
  describeAnswers,
  describeBodies,
  empty,
  free,
  listOf,
  object,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { durableWorker, type Lease, LostLeaseError } from "../../core/durable-worker.ts";
import { ZenithErrors } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { ensureRetention } from "../../core/retention.ts";
import type { OutboxRecord } from "../../core/outbox.ts";
import {
  errRes,
  findPage,
  jsonObject,
  jsonRes,
  parsePage,
  queryParams,
} from "../../core/trait-utils.ts";
import { backoffMs } from "../queue/job.queue.trait.ts";
import { resolveAudience } from "../users/audience.ts";
import { audienceQuery, audienceRoutes, audienceUsed } from "./push-audiences.ts";
import {
  badgeOf,
  localized,
  pushError,
  type PushRequest,
  readPushRequest,
} from "./push-request.ts";

export type { PushRequest } from "./push-request.ts";

export const PUSH_CLASS = "_PushStatus";
/** Installations read, sent to and written down at a time. */
const PAGE = 100;
/** Attempts without any progress before a push is given up: about a quarter of an hour. */
const MAX_ATTEMPTS = 10;
/** How long `send` waits for the result of a push that goes now. */
const WAIT_MS = 10_000;
/** Deliveries `send` answers one by one. */
const LOG_MAX = 100;
const NO_ENGINE = "engine-push does not answer: there is no push delivery on this server.";

/** A `_PushStatus` record: Parse's fields, and where the work is. */
interface PushRecord extends OutboxRecord {
  /** `pending` (goes now), `scheduled`, `running`, `succeeded` or `failed`. */
  status: string;
  pushTime: string;
  source: string;
  /** The query over `_Installation`, as JSON text: `channels` and `where` together. */
  query: string;
  roles?: unknown;
  segments?: unknown;
  /** The `_Audience` it was sent to, when it named one. */
  audienceId?: string;
  /** `data`, as JSON text. */
  payload: string;
  title?: string;
  /** ms since 1970. */
  expiry: number | null;
  /** Installations with a device token that the push is for, when it started. */
  count: number;
  numSent: number;
  numFailed: number;
  sentPerType: Record<string, number>;
  failedPerType: Record<string, number>;
  /** Why deliveries failed, the first reasons only. */
  errors: { error: string; count: number }[];
  errorMessage: string | null;
  /** The `objectId` of the last installation of the last page that ended. */
  cursor: string | null;
  /** Installations of the page after it that were already sent to. */
  done: string[];
  createdAt: string;
  updatedAt: string;
}

/** One delivery, in the answer of `send`. */
interface Delivery {
  installationId: string;
  pushType: string;
  deviceToken: string;
  payload: Record<string, unknown>;
  ok: boolean;
  error?: string;
}

/** What `POST /push` answers. */
export interface PushOutcome {
  result: true;
  pushStatusId: string;
  /** `scheduled`, `running` (it is taking long), `succeeded` or `failed`. */
  status: string;
  /** Installations that were tried. */
  targets: number;
  sent: number;
  /** The same as `sent`: what earlier versions called it. */
  delivered: number;
  failed: number;
  via: "engine-push";
  errorMessage?: string;
  /** The first {@link LOG_MAX} deliveries, when this replica made them while the caller waited. */
  deliveryLog: Delivery[];
}

/** At most this many engine-push deliveries at once: each one opens Unix-socket connections. */
const PUSH_CONCURRENCY = 16;

/** `fn` over `items`, `limit` at a time. */
async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Push trait: device installations (stored in `_Installation`, created through `/installations` or
 * `registerInstallation`), the Parse-compatible `/push` and `/push_audiences`, and `/push_statuses`.
 *
 * @barrits-trait ZenithPush
 * @barrits-summary ZenithPush
 * @barrits-provides push-routes, push, pushManager
 * @barrits-consumes db
 * @barrits-tags uses:enginePush, uses:segmentation, uses:runtime-features
 * @barrits-state installations, pushChannels
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const PushTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithPush",
  provides: ["push-routes", "push", "pushManager"],
  consumes: ["db"],
  // Optional: engine-push delivers; segmentation resolves `segments` audiences.
  tags: ["uses:enginePush", "uses:segmentation", "uses:runtime-features"],
  state: ["installations", "pushChannels"],
  runtimes: ["deno"],
  summary:
    "Push notifications compatible with Parse Server's /push: channels, queries, saved audiences, roles and segments; scheduled and expiring pushes that survive a restart, with their result in _PushStatus. Delivered by engine-push.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];

    type Installation = {
      installationId: string;
      deviceToken: string;
      pushType: "fcm" | "apns";
      channels: string[];
    };
    /** A stored `_Installation` row as a push target; rows without a token or provider are skipped. */
    const toInstallation = (r: Record<string, any>): Installation | null => {
      const installationId = r.installationId ?? r.objectId;
      // Parse's Android SDK still writes `gcm` (FCM's former name) and the iOS one may leave it empty.
      const declared = r.pushType === "gcm" ? "fcm" : r.pushType;
      const pushType = declared ??
        (r.deviceType === "ios" ? "apns" : r.deviceType === "android" ? "fcm" : undefined);
      if (!installationId || !r.deviceToken || (pushType !== "fcm" && pushType !== "apns")) {
        return null;
      }
      return {
        installationId: String(installationId),
        deviceToken: String(r.deviceToken),
        pushType,
        channels: Array.isArray(r.channels) ? r.channels : [],
      };
    };
    const rememberInstallation = (inst: Installation) => {
      traitApi.installations.set(inst.installationId, inst);
      for (const ch of inst.channels) {
        if (!traitApi.channels.has(ch)) traitApi.channels.set(ch, new Set());
        traitApi.channels.get(ch)!.add(inst.installationId);
      }
    };
    const loadInstallation = async (installationId: string): Promise<Installation | null> =>
      toInstallation((await db.find("_Installation", { installationId }))[0] ?? {});
    const features = deps.traits["runtime-features"];
    const enabled = () => !features?.isEnabled || features.isEnabled("push");
    const ready = async (): Promise<boolean> =>
      (await deps.traits["enginePush"]?.available?.()) === true;

    /** The installations of a push that has started: its query, and its roles and segments as they are now. */
    const targetsOf = async (p: PushRecord): Promise<Record<string, unknown>> => {
      const parts: Record<string, unknown>[] = [{ deviceToken: { $ne: null } }];
      const query = JSON.parse(p.query);
      if (Object.keys(query).length) parts.push(query);
      if (p.roles !== undefined || p.segments !== undefined) {
        const users = await resolveAudience(db, deps.traits["segmentation"], p.roles, p.segments);
        parts.push({ "user.objectId": { $in: users } });
      }
      return { $and: parts };
    };

    /** The query over `_Installation` of a request: its audience or its `where`, and its channels. */
    const queryOf = async (r: ReturnType<typeof readPushRequest>): Promise<Record<string, any>> => {
      const where = r.where ?? (r.audienceId ? await audienceQuery(db, r.audienceId) : {});
      const inChannels = r.channels && { channels: { $in: [...new Set(r.channels)] } };
      if (!inChannels) return where;
      return Object.keys(where).length ? { $and: [where, inChannels] } : inChannels;
    };

    // ── Sending ───────────────────────────────────────────────────────────────

    /** The deliveries `send` is waiting for, by push. */
    const watched = new Map<string, Delivery[]>();

    /** Sends to one installation. Throws only when engine-push itself is gone. */
    const deliver = async (p: PushRecord, row: Record<string, any>, data: Record<string, any>) => {
      const enginePush = deps.traits["enginePush"];
      const inst = toInstallation(row);
      const payload = localized(data, row.localeIdentifier);
      const entry: Delivery = {
        installationId: String(row.installationId ?? row.objectId),
        pushType: inst?.pushType ?? String(row.pushType ?? row.deviceType ?? ""),
        deviceToken: String(row.deviceToken).slice(0, 8) + "...",
        payload,
        ok: false,
      };
      if (!inst) {
        entry.error = "no push provider for this device type";
        return entry;
      }
      const badge = badgeOf(data);
      if (badge) {
        // Parse keeps each device's badge in its installation.
        const saved = await db.update("_Installation", { objectId: row.objectId }, {
          badge: "set" in badge ? badge.set : { __op: "Increment", amount: badge.add },
        });
        payload.badge = "set" in badge ? badge.set : saved?.badge ?? badge.add;
      }
      const message = enginePush.message({
        title: payload.title,
        body: payload.alert ?? payload.body,
        kind: "zenith-push",
        urgency: payload.priority === "high" ? "high" : "normal",
        collapseKey: payload.collapseKey,
        data: payload,
        ...(p.expiry ? { ttlS: (p.expiry - Date.now()) / 1000 } : {}),
      });
      try {
        const r = await enginePush.deliver(
          await enginePush.installationOwner(inst.installationId),
          inst.pushType,
          inst.deviceToken,
          message,
        );
        const bad = (r.results ?? []).find((x: { ok: boolean }) => !x.ok);
        entry.ok = r.delivered > 0 && !bad;
        if (!entry.ok) entry.error = bad?.error ?? "engine-push has no subscription for it";
      } catch (e) {
        if ((e as { code?: unknown }).code === "unavailable" && !(await ready())) throw e;
        entry.error = (e as Error).message;
      }
      return entry;
    };

    const run = async (p: PushRecord, lease: Lease<PushRecord>): Promise<Partial<PushRecord>> => {
      const at = {
        numSent: p.numSent,
        numFailed: p.numFailed,
        sentPerType: { ...p.sentPerType },
        failedPerType: { ...p.failedPerType },
        errors: p.errors.map((e) => ({ ...e })),
        cursor: p.cursor,
        done: [...p.done],
      };
      let attempts = p.attempts ?? 0;
      const over = (patch: Partial<PushRecord> = {}): Partial<PushRecord> => {
        const ok = at.numSent > 0 || at.numFailed === 0;
        at.errors.sort((a, b) => b.count - a.count);
        return {
          ...at,
          status: ok ? "succeeded" : "failed",
          errorMessage: ok ? null : at.errors[0].error,
          ...patch,
          done: [],
          nextAttemptAt: null,
          updatedAt: new Date().toISOString(),
        };
      };
      const expired = () => p.expiry !== null && p.expiry <= Date.now();
      const tally = (row: Record<string, any>, entry: Delivery) => {
        // The type comes from the device: only a plain word becomes a key.
        const type = /^[a-z0-9_-]{1,32}$/i.test(row.deviceType ?? "") ? row.deviceType : "unknown";
        const per = entry.ok ? at.sentPerType : at.failedPerType;
        per[type] = (Object.hasOwn(per, type) ? per[type] : 0) + 1;
        if (entry.ok) at.numSent++;
        else {
          at.numFailed++;
          const known = at.errors.find((e) => e.error === entry.error);
          if (known) known.count++;
          else if (at.errors.length < 10) at.errors.push({ error: entry.error!, count: 1 });
        }
        at.done.push(row.objectId);
        const log = watched.get(p.objectId);
        if (log && log.length < LOG_MAX) log.push(entry);
      };

      try {
        const data = JSON.parse(p.payload);
        const where = await targetsOf(p);
        if (p.status !== "running") {
          await lease.save({ status: "running", count: await db.count("_Installation", where) });
        }
        while (true) {
          if (expired()) {
            const errorMessage = "The push expired before it was sent to every device.";
            return over({ status: at.numSent > 0 ? "succeeded" : "failed", errorMessage });
          }
          if (lease.stopping) return { ...at, attempts, nextAttemptAt: new Date().toISOString() };
          if (!(await ready())) throw new Error(NO_ENGINE);
          const rows: Record<string, any>[] = await db.find(
            "_Installation",
            at.cursor ? { $and: [where, { objectId: { $gt: at.cursor } }] } : where,
            { order: "objectId", limit: PAGE },
          );
          const left = rows.filter((r) => !at.done.includes(r.objectId));
          let gone: unknown;
          await mapLimit(left, PUSH_CONCURRENCY, async (row) => {
            if (gone) return;
            try {
              tally(row, await deliver(p, row, data));
            } catch (e) {
              gone = e;
            }
          });
          if (gone) throw gone;
          if (rows.length < PAGE) return over();
          at.cursor = rows[rows.length - 1].objectId;
          at.done = [];
          attempts = 0;
          await lease.save({ ...at, attempts });
        }
      } catch (e) {
        if (e instanceof LostLeaseError) throw e;
        const errorMessage = (e as Error)?.message ?? String(e);
        if (attempts >= MAX_ATTEMPTS) return over({ status: "failed", errorMessage });
        return {
          ...at,
          attempts,
          errorMessage,
          nextAttemptAt: new Date(Date.now() + backoffMs(Math.max(1, attempts))).toISOString(),
        };
      }
    };

    const worker = durableWorker<PushRecord>({
      db,
      cls: PUSH_CLASS,
      name: "push",
      statuses: ["pending", "scheduled", "running"],
      enabled,
      run,
    });

    const view = (p: PushRecord) => ({
      objectId: p.objectId,
      status: p.status,
      pushTime: p.pushTime,
      source: p.source,
      query: p.query,
      ...(p.roles !== undefined ? { roles: p.roles } : {}),
      ...(p.segments !== undefined ? { segments: p.segments } : {}),
      ...(p.audienceId ? { audienceId: p.audienceId } : {}),
      payload: p.payload,
      ...(p.title !== undefined ? { title: p.title } : {}),
      ...(p.expiry ? { expiry: p.expiry } : {}),
      count: p.count,
      numSent: p.numSent,
      numFailed: p.numFailed,
      sentPerType: p.sentPerType,
      failedPerType: p.failedPerType,
      errors: p.errors,
      errorMessage: p.errorMessage,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    });
    const isOver = (p: PushRecord) => p.status === "succeeded" || p.status === "failed";

    const traitApi: any = {
      installations: new Map<
        string,
        {
          installationId: string;
          deviceToken: string;
          pushType: "fcm" | "apns";
          channels: string[];
        }
      >(),
      channels: new Map<string, Set<string>>(),

      registerInstallation: async (
        installationId: string,
        deviceToken: string,
        pushType: "fcm" | "apns",
        channels: string[] = [],
      ) => {
        const inst = { installationId, deviceToken, pushType, channels };
        traitApi.installations.set(installationId, inst);
        await db.upsert("_Installation", { installationId }, {
          ...inst,
          createdAt: new Date().toISOString(),
        });
        for (const ch of channels) {
          if (!traitApi.channels.has(ch)) traitApi.channels.set(ch, new Set());
          traitApi.channels.get(ch)!.add(installationId);
        }
        return inst;
      },

      subscribe: async (installationId: string, channel: string) => {
        const inst = await loadInstallation(installationId);
        if (!inst) throw new Error("installation not found");
        const channels = inst.channels.includes(channel)
          ? inst.channels
          : [...inst.channels, channel];
        await db.update("_Installation", { installationId }, { channels });
        rememberInstallation({ ...inst, channels });
        return { subscribed: true };
      },

      unsubscribe: async (installationId: string, channel: string) => {
        const inst = await loadInstallation(installationId);
        if (!inst) return { unsubscribed: false };
        const channels = inst.channels.filter((c: string) => c !== channel);
        await db.update("_Installation", { installationId }, { channels });
        rememberInstallation({ ...inst, channels });
        traitApi.channels.get(channel)?.delete(installationId);
        return { unsubscribed: true };
      },

      /**
       * Sends a push, or schedules it with `push_time`. One that goes now is waited for, up to 10 s; past that it goes on
       * by itself and answers `running`. Throws a 115 for a wrong request, and a 503 (115) when nothing can deliver it.
       */
      send: async (
        request: PushRequest,
        options: { source?: string } = {},
      ): Promise<PushOutcome> => {
        const r = readPushRequest(request, Date.now());
        const query = await queryOf(r);
        const record = {
          pushTime: new Date(r.at).toISOString(),
          source: options.source ?? "api",
          query: JSON.stringify(query),
          ...(r.roles !== undefined ? { roles: r.roles } : {}),
          ...(r.segments !== undefined ? { segments: r.segments } : {}),
          ...(r.audienceId && !r.where ? { audienceId: r.audienceId } : {}),
          payload: JSON.stringify(r.data),
          ...(typeof r.data.title === "string" ? { title: r.data.title } : {}),
          expiry: r.expiry,
          status: r.scheduled ? "scheduled" : "pending",
          count: 0,
          numSent: 0,
          numFailed: 0,
          sentPerType: {},
          failedPerType: {},
          errors: [],
          errorMessage: null,
          cursor: null,
          done: [],
          attempts: 0,
          leaseUntil: null,
          nextAttemptAt: new Date(r.at).toISOString(),
        };
        // A query the database refuses, or a segment that does not exist, is known now and not at the time.
        await db.count("_Installation", await targetsOf(record as unknown as PushRecord));
        if (!(await ready())) {
          const p = await db.create(PUSH_CLASS, {
            ...record,
            status: "failed",
            errorMessage: NO_ENGINE,
            nextAttemptAt: null,
          });
          throw pushError(NO_ENGINE, 503, { pushStatusId: p.objectId });
        }
        let p: PushRecord = await db.create(PUSH_CLASS, record);
        if (r.audienceId) await audienceUsed(db, r.audienceId);
        const deliveryLog: Delivery[] = [];
        if (!r.scheduled) {
          watched.set(p.objectId, deliveryLog);
          const deadline = Date.now() + WAIT_MS;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const mine = worker.processDue({ objectId: p.objectId });
            // Its errors are in the record; the wait must not leave a rejection behind.
            mine.catch(() => {});
            await Promise.race([
              mine,
              new Promise((ok) => timer = setTimeout(ok, WAIT_MS)),
            ]);
            // Another replica may have taken it first.
            while (true) {
              p = await db.read(PUSH_CLASS, p.objectId) ?? p;
              if (isOver(p) || p.errorMessage || Date.now() >= deadline) break;
              await new Promise((ok) => setTimeout(ok, 100));
            }
          } finally {
            clearTimeout(timer);
            watched.delete(p.objectId);
          }
        }
        return {
          result: true,
          pushStatusId: p.objectId,
          status: p.status === "pending" ? "running" : p.status,
          targets: p.numSent + p.numFailed,
          sent: p.numSent,
          delivered: p.numSent,
          failed: p.numFailed,
          via: "engine-push",
          ...(p.errorMessage ? { errorMessage: p.errorMessage } : {}),
          deliveryLog: [...deliveryLog],
        };
      },

      /** Whether there is what delivers a push now. */
      available: ready,
      /** How many devices a push to these would be for now. */
      reach: async (to: Pick<PushRequest, "where" | "audience_id">): Promise<number> => {
        const query = await queryOf(readPushRequest({ ...to, data: { alert: "?" } }, Date.now()));
        return await db.count(
          "_Installation",
          await targetsOf({ query: JSON.stringify(query) } as PushRecord),
        );
      },

      /** The pushes, the newest first; `status` narrows them. */
      statuses: async (q: Record<string, any> = {}) => {
        const where = typeof q.status === "string" && q.status ? { status: q.status } : {};
        const { results, total } = await findPage(
          db,
          PUSH_CLASS,
          where,
          "-createdAt",
          parsePage(q),
        );
        return { results: results.map(view), count: total };
      },
      status: async (objectId: string) => {
        const p = await db.read(PUSH_CLASS, objectId);
        if (!p) throw ZenithErrors.notFound(PUSH_CLASS, objectId);
        return view(p);
      },
      /** Cancels a scheduled push that has not started: its record goes. */
      cancel: async (objectId: string) => {
        const free = { status: "scheduled", leaseUntil: null };
        if (await db.deleteIf(PUSH_CLASS, objectId, free)) return;
        await traitApi.status(objectId); // 404 when there is none
        throw pushError("Only a scheduled push that has not started can be cancelled.", 409);
      },
      /** Sends what is due, once. The background work does it every second. */
      processDue: () => worker.processDue(),
      startBackground: async () => {
        await ensureIndexes(db, "push", [
          [PUSH_CLASS, { status: 1, nextAttemptAt: 1 }],
          [PUSH_CLASS, { createdAt: -1 }],
        ]);
        await ensureRetention(db, "push", PUSH_CLASS, ["succeeded", "failed"]);
        worker.start();
      },
      stopBackground: () => worker.stop(),
    };

    const route = (
      method: "GET" | "POST" | "DELETE",
      path: string,
      summary: string,
      description: string,
      handler: (req: Request, objectId: string) => Promise<Response>,
    ) => ({
      method,
      path,
      access: "master" as const,
      // An error of the provider may name the URL of a device.
      readOnly: method === "GET" ? "mask-urls" as const : false,
      _openapi: { summary, description, tags: ["Push"] },
      handler: async (req: Request, ctx: any) => {
        try {
          return await handler(req, ctx?.params?.objectId ?? "");
        } catch (e) {
          return errRes(e);
        }
      },
    });
    const push_routes = [
      route(
        "POST",
        "/push",
        "Envía o programa una notificación push",
        "Como en Parse: channels y/o where sobre _Installation (o audience_id), data, push_time, y expiration_time o expiration_interval. Además, roles y segments (listas de 1 a 50 nombres) limitan el envío a las instalaciones cuyo user tiene uno de esos roles (también heredados) o está en uno de esos segmentos. Responde { result, pushStatusId, status, targets, sent, failed, deliveryLog } y la cabecera X-Parse-Push-Status-Id. Sin engine-push, 503 (115).",
        async (req) => {
          const outcome = await traitApi.send(await jsonObject(req), { source: "rest" });
          const res = jsonRes(outcome);
          res.headers.set("X-Parse-Push-Status-Id", outcome.pushStatusId);
          return res;
        },
      ),
      route(
        "GET",
        "/push_statuses",
        "Lista los envíos",
        "{ results, count }: los _PushStatus, el más nuevo primero. Con status (scheduled, running, succeeded o failed), limit y skip.",
        async (req) => jsonRes(await traitApi.statuses(queryParams(new URL(req.url)))),
      ),
      route(
        "GET",
        "/push_statuses/:objectId",
        "Lee un envío",
        "Su _PushStatus: a cuántos llegó, cuántos fallaron y por qué.",
        async (_req, id) => jsonRes(await traitApi.status(id)),
      ),
      route(
        "DELETE",
        "/push_statuses/:objectId",
        "Cancela un envío programado",
        "Solo si no ha empezado; si no, 409 (115).",
        async (_req, id) => {
          await traitApi.cancel(id);
          return jsonRes({});
        },
      ),
      ...audienceRoutes(db, (query) => db.count("_Installation", query)),
    ];

    describeBodies(push_routes, {
      "POST /push": object({
        data: free("Lo que se envía", { alert: "string", title: "string", badge: "any" }),
        channels: "string[] Los dispositivos suscritos a alguno de estos canales",
        where: free("Una consulta sobre _Installation"),
        roles: "string[]",
        segments: "string[]",
        audience_id: "string",
        push_time: {
          type: ["string", "number"],
          description: "Cuándo sale: fecha ISO o segundos desde 1970",
        },
        expiration_time: { type: ["string", "number"] },
        expiration_interval: "integer Segundos desde push_time",
      }, { required: ["data"] }),
    });

    const byType = { type: "object" as const, additionalProperties: { type: "integer" as const } };
    const pushStatus = object({
      objectId: "string!",
      status: "string!",
      pushTime: "string",
      source: "string",
      query: "string La consulta, como texto JSON",
      payload: "string Lo enviado, como texto JSON",
      count: "integer",
      numSent: "integer",
      numFailed: "integer",
      sentPerType: byType,
      failedPerType: byType,
      errors: "array",
      errorMessage: "string?",
      createdAt: "date",
      updatedAt: "date",
    }, { additionalProperties: true });
    describeAnswers(push_routes, {
      "POST /push": object({
        result: "boolean!",
        pushStatusId: "string! También en la cabecera X-Parse-Push-Status-Id",
        status: "string",
        targets: "integer",
        sent: "integer",
        delivered: "integer",
        failed: "integer",
        via: "string",
        deliveryLog: "object[]",
      }, { additionalProperties: true }),
      "GET /push_statuses": object({ results: listOf(pushStatus), count: "integer" }),
      "GET /push_statuses/:objectId": pushStatus,
      "DELETE /push_statuses/:objectId": empty,
    });

    return {
      "push-routes": push_routes,
      "push": traitApi,
      "pushManager": traitApi,
    };
  },
});
