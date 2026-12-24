/**
 * Push notifications: device installation registry, channel-based subscriptions, FCM/APNs adapter, Parse Server-compatible /push endpoint, scheduled delivery.
 *
 * Delivery goes through zutool's engine-push (`enginePush`, by its socket) when it answers: one
 * subscription per installation (owner `zenith:<app>:installation:<id>`, provider `fcm`/`apns`, the
 * device token as target) and `push/send` to it. Without engine-push, `send` records the delivery
 * (`_PushDelivery`) without sending, as before.
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { resolveAudience } from "../users/audience.ts";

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
 * Push trait: device installations (stored in `_Installation`, created through `/classes/_Installation` or
 * `registerInstallation`) and the Parse-compatible `/push` endpoint.
 * Delivers through engine-push when it answers; otherwise only records the delivery.
 *
 * @barrits-trait ZenithPush
 * @barrits-summary ZenithPush
 * @barrits-provides push-routes, push, pushManager
 * @barrits-consumes db
 * @barrits-tags uses:enginePush, uses:segmentation
 * @barrits-state installations, pushChannels
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const PushTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithPush",
  provides: ["push-routes", "push", "pushManager"],
  consumes: ["db"],
  // Optional: engine-push delivers; segmentation resolves `segments` audiences.
  tags: ["uses:enginePush", "uses:segmentation"],
  state: ["installations", "pushChannels"],
  runtimes: ["deno"],
  summary:
    "Push notifications: device installation registry, channel-based subscriptions, FCM/APNs adapter, Parse Server-compatible /push endpoint, scheduled delivery.",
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
    /**
     * Parse semantics: `channels` (any of them) and/or a `where` over `_Installation`. `roles` and `segments` (not
     * Parse) narrow them to the installations whose `user` holds one of the roles or is in one of the segments; alone,
     * they target every installation of those users.
     */
    const loadTargets = async (
      data: {
        channels?: string[];
        where?: Record<string, unknown>;
        roles?: unknown;
        segments?: unknown;
      },
    ): Promise<Installation[]> => {
      const audience = data.roles !== undefined || data.segments !== undefined
        ? await resolveAudience(db, deps.traits["segmentation"], data.roles, data.segments)
        : null;
      if (audience && audience.length === 0) return [];
      const base = data.where && typeof data.where === "object" ? data.where : undefined;
      const ofAudience = audience ? { "user.objectId": { $in: audience } } : undefined;
      const where = ofAudience && base && Object.keys(base).length
        ? { $and: [base, ofAudience] }
        : ofAudience ?? base;
      const found = new Map<string, Installation>();
      const add = (rows: Record<string, any>[]) => {
        for (const r of rows) {
          const inst = toInstallation(r);
          if (inst) found.set(inst.installationId, inst);
        }
      };
      if (data.channels?.length) {
        // One query for all the channels: an installation in several comes once.
        const inChannels = { channels: { $in: [...new Set(data.channels)] } };
        add(await db.find("_Installation", where ? { $and: [where, inChannels] } : inChannels));
      } else if (where) {
        add(await db.find("_Installation", where));
      }
      return [...found.values()];
    };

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

      send: async (
        data: {
          channels?: string[];
          where?: any;
          roles?: string[];
          segments?: string[];
          data: Record<string, any>;
        },
      ) => {
        // Targets come from `_Installation`, where Parse SDKs and registerInstallation store them. Before,
        // only an in-memory map filled by an unreachable route was read, so /push always sent to nobody,
        // and a restart or a second replica lost every target.
        const installs = await loadTargets(data);
        const targets = installs.map((i) => i.installationId);
        const byId = new Map(installs.map((i) => [i.installationId, i]));
        const deliveryLog: any[] = [];
        for (const inst of installs) {
          const instId = inst.installationId;
          deliveryLog.push({
            installationId: instId,
            pushType: inst.pushType,
            deviceToken: inst.deviceToken.slice(0, 8) + "...",
            payload: data.data,
          });
        }
        // engine-push when it answers; otherwise the delivery is only recorded, as before.
        const enginePush = deps.traits["enginePush"];
        let via: "engine-push" | "none" = "none";
        let delivered = 0;
        if (enginePush && deliveryLog.length && await enginePush.available()) {
          via = "engine-push";
          const payload = data.data ?? {};
          const message = enginePush.message({
            title: payload.title,
            body: payload.alert ?? payload.body,
            kind: "zenith-push",
            urgency: payload.priority === "high" ? "high" : "normal",
            collapseKey: payload.collapseKey,
            data: payload,
          });
          await mapLimit(deliveryLog, PUSH_CONCURRENCY, async (entry) => {
            const inst = byId.get(entry.installationId)!;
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
              entry.ok = false;
              entry.error = (e as Error).message;
            }
            if (entry.ok) delivered++;
          });
        }
        await db.create("_PushDelivery", {
          targetCount: targets.length,
          payload: data.data,
          via,
          ...(via === "engine-push" ? { delivered } : {}),
          sentAt: new Date().toISOString(),
        });
        return {
          sent: targets.length,
          deliveryLog,
          via,
          ...(via === "engine-push" ? { delivered } : {}),
        };
      },
    };

    const push_routes = [
      {
        method: "POST" as const,
        path: "/push",
        _openapi: {
          summary: "Envía una notificación push",
          description:
            "Como en Parse: channels y/o where sobre _Installation, y data. Además, roles y segments (listas de 1 a 50 nombres) limitan el envío a las instalaciones cuyo user tiene uno de esos roles (también heredados) o está en uno de esos segmentos; solos, envían a todas las instalaciones de esos usuarios. segments necesita la pieza segmentation.",
        },
        handler: async (req: Request) => {
          const body = await req.json();
          const result = await traitApi.send(body);
          return new Response(JSON.stringify(result), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
    ];

    return {
      "push-routes": push_routes,
      "push": traitApi,
      "pushManager": traitApi,
    };
  },
});
