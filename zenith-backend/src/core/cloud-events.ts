/**
 * @module @zenith/core/cloud-events
 *
 * `Zen.Events` and `Zen.Notifications`: what one micro-app tells others, and what a function tells a user.
 *
 * **Events** (`Zen.Events.emit(name, payload)`, `Zen.Events.on(name, handler)`): names are `<app>.<entity>.<action>`
 * (`inventory.item.low`). Handlers run after `emit` returns, each in its own context with the emitter's app,
 * customer (`tenantId`), principal and user, so `Zen.DB` applies the same ACL and `tenant:<id>` entries as in the
 * emitter's request. One handler that throws is logged and never reaches the emitter nor the other handlers.
 *
 * - **In process** (default): at most once, on the replica that emitted, to the handlers registered there. Nothing is
 *   stored: a process that stops loses the events it had not delivered.
 * - **Durable** (`{ durable: true }`, queue piece): the event is a `_Job` (`zen.event`) of the durable queue, which
 *   any replica claims and runs (core/outbox.ts). At least once: if a handler throws, the job is retried with
 *   backoff and every handler runs again, so handlers dedupe by `event.id`.
 *
 * A request's customer is the event's: inside a request a function cannot emit for another. Jobs and code outside a
 * request may name one (`{ tenantId }`), which must exist and not be suspended.
 *
 * **Notifications** (`Zen.Notifications.send(userId, { title, body, link })`): stored in `Notification` and delivered
 * at once by the notifications piece (its SSE stream, `/zen/notifications/stream`, and engine-push when configured).
 * Inside a customer's request only to its members.
 */
import { ZenithError, type ZenithErrorCode } from "./errors.ts";
import { type ZenithContext, zenithContext } from "./context.ts";
import type { ZenithAuthContext, ZenithPrincipal } from "./types.ts";
import { TENANT_ID_PATTERN } from "../security/tenant-acl.ts";

/** `<app>.<entity>.<action>`: the app as `Zen.Apps.define` ids are, entity and action as identifiers. */
export const EVENT_NAME =
  /^[a-z0-9][a-z0-9_-]{0,62}\.[A-Za-z][A-Za-z0-9_]{0,63}\.[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** Largest payload, as JSON. */
export const MAX_EVENT_PAYLOAD_BYTES = 64 * 1024;
/** Emits nested inside handlers (a handler that emits, whose handler emits…). */
export const MAX_EVENT_DEPTH = 8;
/** Handlers one event name may have in a process. */
export const MAX_HANDLERS_PER_EVENT = 100;
/** The durable queue's job type for events. */
export const EVENT_JOB_TYPE = "zen.event";

/** What a handler receives. */
export interface ZenEvent<T = unknown> {
  /** Unique per emit, the same on every retry of a durable event: dedupe by it. */
  id: string;
  name: string;
  payload: T;
  /** The customer the event belongs to; handlers run in it. */
  tenantId?: string;
  appId: string;
  emittedAt: string;
  durable: boolean;
  /** Who emitted it (never the master key's principal). */
  principal?: ZenithPrincipal;
}

export type ZenEventHandler<T = unknown> = (event: ZenEvent<T>) => unknown | Promise<unknown>;

export interface ZenEmitOptions {
  /** Store the event in the durable queue: at least once, on any replica (queue piece). */
  durable?: boolean;
  /** Only outside a request (jobs, timers): the customer to emit for. */
  tenantId?: string;
  /** Durable only: attempts before the job is left `failed` (1 to 20, 5 by default). */
  maxAttempts?: number;
}

/** What a durable event keeps in its job: the event and the context its handlers run in. */
interface StoredEvent extends ZenEvent {
  auth?: Pick<ZenithAuthContext, "userId" | "roles" | "groups">;
}

interface EngineLike {
  queue?: {
    enqueue?: (type: string, data: unknown, opts: Record<string, unknown>) => Promise<unknown>;
  };
  tenantManager?: {
    getTenant?: (t: string) => Promise<{ status?: string } | null>;
    isMember?: (t: string, u: string) => Promise<boolean>;
  };
  notifications?: {
    create?: (userId: string, data: Record<string, unknown>) => Promise<unknown>;
  };
}

const refuse = (code: number, message: string) =>
  new ZenithError(code as ZenithErrorCode, message, 400);

/** A principal without the master key (Cloud Code never inherits it). */
const safePrincipal = (p: ZenithPrincipal | undefined) => p && p.kind !== "master" ? p : undefined;

export interface ZenEventsAPI {
  /** Calls `handler` for every event named `name`; returns the function that stops it. */
  on<T = unknown>(name: string, handler: ZenEventHandler<T>): () => void;
  /** Emits an event; resolves once it is scheduled (in process) or stored (durable), never after the handlers. */
  emit(
    name: string,
    payload?: unknown,
    options?: ZenEmitOptions,
  ): Promise<{ id: string; durable: boolean }>;
}

export interface ZenEventsInternals extends ZenEventsAPI {
  /** The durable queue's worker: runs every handler; throws if one failed, so the job is retried. */
  runStored(data: unknown): Promise<{ handlers: number }>;
  /** Resolves when the in-process deliveries started so far are done (tests, shutdown). */
  idle(): Promise<void>;
  /** Removes every handler (tests). */
  clear(): void;
}

export function createZenEvents(deps: {
  engine: () => EngineLike | null;
  defaultAppId: () => string | undefined;
  log?: (message: string, error?: unknown) => void;
}): ZenEventsInternals {
  const handlers = new Map<string, Set<ZenEventHandler>>();
  const inFlight = new Set<Promise<void>>();
  const log = deps.log ?? ((m: string, e?: unknown) => console.error(`[Zen.Events] ${m}`, e ?? ""));

  const checkName = (name: unknown): string => {
    if (typeof name !== "string" || !EVENT_NAME.test(name)) {
      throw refuse(142, `Zen.Events: ${JSON.stringify(name)} is not <app>.<entity>.<action>.`);
    }
    return name;
  };

  /** The payload as JSON (a copy): nothing the emitter keeps can change what handlers get. */
  const jsonPayload = (payload: unknown): unknown => {
    let text: string;
    try {
      text = JSON.stringify(payload ?? null);
    } catch (_e) {
      throw refuse(142, "Zen.Events: the payload must be JSON.");
    }
    if (new TextEncoder().encode(text).length > MAX_EVENT_PAYLOAD_BYTES) {
      throw refuse(142, `Zen.Events: payloads are at most ${MAX_EVENT_PAYLOAD_BYTES} bytes.`);
    }
    return JSON.parse(text);
  };

  /** Runs every handler of `event` in `ctx`, each isolated; how many failed. */
  const runHandlers = async (event: ZenEvent, ctx: ZenithContext): Promise<number> => {
    const list = [...(handlers.get(event.name) ?? [])];
    const results = await Promise.all(list.map((h) =>
      zenithContext.run(ctx, async () => {
        try {
          await h(structuredClone(event));
          return true;
        } catch (e) {
          log(`handler of ${event.name} (${event.id}) failed`, e);
          return false;
        }
      })
    ));
    return results.filter((ok) => !ok).length;
  };

  const api: ZenEventsInternals = {
    on(name, handler) {
      checkName(name);
      if (typeof handler !== "function") throw new TypeError("Zen.Events.on(name, handler)");
      let set = handlers.get(name);
      if (!set) handlers.set(name, set = new Set());
      if (set.size >= MAX_HANDLERS_PER_EVENT) {
        throw new Error(`Zen.Events.on: at most ${MAX_HANDLERS_PER_EVENT} handlers for ${name}.`);
      }
      const h = handler as ZenEventHandler;
      set.add(h);
      return () => {
        handlers.get(name)?.delete(h);
      };
    },

    async emit(name, payload, options = {}) {
      checkName(name);
      const ctx = zenithContext.getStore();
      const depth = (ctx?.eventDepth ?? 0) + 1;
      if (depth > MAX_EVENT_DEPTH) {
        throw refuse(141, `Zen.Events: more than ${MAX_EVENT_DEPTH} nested emits (${name}).`);
      }
      const asked = options.tenantId;
      if (asked !== undefined && (typeof asked !== "string" || !TENANT_ID_PATTERN.test(asked))) {
        throw refuse(142, "Zen.Events: tenantId must be a tenant id.");
      }
      // Inside a request the customer is the request's: naming another is a confused deputy's door.
      const inRequest = !!ctx && !ctx.job;
      if (inRequest && asked !== undefined && asked !== ctx!.tenantId) {
        throw refuse(119, "Zen.Events: a request cannot emit for another customer.");
      }
      const tenantId = asked ?? ctx?.tenantId;
      if (asked !== undefined && !inRequest) {
        const tenants = deps.engine()?.tenantManager;
        if (typeof tenants?.getTenant !== "function") {
          throw refuse(119, "Zen.Events: tenants are not enabled (features.multiTenant).");
        }
        const t = await tenants.getTenant(asked);
        if (!t) throw refuse(101, "Tenant not found.");
        if (t.status === "suspended") throw refuse(119, "This tenant is suspended.");
      }
      const appId = ctx?.appId ?? deps.defaultAppId() ?? "";
      const principal = safePrincipal(ctx?.principal);
      const event: ZenEvent = {
        id: crypto.randomUUID(),
        name,
        payload: jsonPayload(payload),
        ...(tenantId ? { tenantId } : {}),
        appId,
        emittedAt: new Date().toISOString(),
        durable: options.durable === true,
        ...(principal ? { principal } : {}),
      };

      if (options.durable === true) {
        const queue = deps.engine()?.queue;
        if (typeof queue?.enqueue !== "function") {
          throw new Error("Zen.Events: durable events need the queue piece (features.queue).");
        }
        const maxAttempts = options.maxAttempts ?? 5;
        if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) {
          throw refuse(142, "Zen.Events: maxAttempts is 1 to 20.");
        }
        const stored: StoredEvent = {
          ...event,
          ...(ctx?.auth?.userId
            ? {
              auth: {
                userId: ctx.auth.userId,
                roles: [...(ctx.auth.roles ?? [])],
                ...(ctx.auth.groups ? { groups: [...ctx.auth.groups] } : {}),
              },
            }
            : {}),
        };
        await queue.enqueue(EVENT_JOB_TYPE, stored, { maxAttempts, idempotencyKey: event.id });
        return { id: event.id, durable: true };
      }

      const runCtx: ZenithContext = {
        appId,
        ...(ctx?.auth ? { auth: ctx.auth } : {}),
        ...(tenantId ? { tenantId } : {}),
        ...(principal ? { principal } : {}),
        eventDepth: depth,
      };
      if (!handlers.get(name)?.size) return { id: event.id, durable: false };
      // After the emitter's current work: `emit` never waits for, nor fails because of, a handler.
      const delivery = new Promise<void>((resolve) => {
        setTimeout(() => {
          runHandlers(event, runCtx).catch((e) => log(`delivery of ${name} failed`, e)).finally(
            resolve,
          );
        }, 0);
      });
      inFlight.add(delivery);
      void delivery.finally(() => inFlight.delete(delivery));
      return { id: event.id, durable: false };
    },

    async runStored(data: unknown) {
      const e = data as StoredEvent;
      if (
        !e || typeof e !== "object" || typeof e.id !== "string" || typeof e.name !== "string" ||
        !EVENT_NAME.test(e.name) || typeof e.appId !== "string"
      ) {
        // A malformed job never succeeds: fail it without retrying forever (maxAttempts ends it).
        throw new Error("Zen.Events: malformed durable event.");
      }
      if (e.tenantId !== undefined && !TENANT_ID_PATTERN.test(String(e.tenantId))) {
        throw new Error("Zen.Events: malformed durable event.");
      }
      const count = handlers.get(e.name)?.size ?? 0;
      if (!count) return { handlers: 0 };
      const { auth, ...event } = e;
      const ctx: ZenithContext = {
        appId: e.appId,
        ...(auth?.userId
          ? {
            auth: {
              userId: auth.userId,
              roles: [...(auth.roles ?? [])],
              ...(auth.groups ? { groups: [...auth.groups] } : {}),
            } as ZenithAuthContext,
          }
          : {}),
        ...(e.tenantId ? { tenantId: e.tenantId } : {}),
        ...(safePrincipal(e.principal) ? { principal: e.principal } : {}),
        eventDepth: 1,
      };
      const failed = await runHandlers({ ...event, durable: true }, ctx);
      if (failed) throw new Error(`${failed} of ${count} handlers of ${e.name} failed.`);
      return { handlers: count };
    },

    async idle() {
      while (inFlight.size) await Promise.all([...inFlight]);
    },

    clear() {
      handlers.clear();
    },
  };
  return api;
}

// ─── Zen.Notifications ────────────────────────────────────────────────────────

const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const NOTIFICATION_TYPES = new Set([
  "info",
  "success",
  "warning",
  "error",
  "mention",
  "task",
  "comment",
]);

/** What `Zen.Notifications.send` takes. */
export interface ZenNotificationDraft {
  title?: string;
  body: string;
  /** A path of the app (`/orders/42`) or an http(s) URL the client opens. */
  link?: string;
  /** `info` (default), `success`, `warning`, `error`, `mention`, `task` or `comment`. */
  type?: string;
  /** The record it is about. */
  targetClassName?: string;
  targetId?: string;
}

/** A link a client may open: an absolute path of the app, or an http(s) URL. Never `javascript:` and the like. */
const safeLink = (v: string): boolean => {
  if (v.startsWith("/")) return !v.startsWith("//") && !v.includes("\\");
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch (_e) {
    return false;
  }
};

const text = (what: string, v: unknown, max: number, required = false): string | undefined => {
  if (v === undefined || v === null) {
    if (required) throw refuse(142, `Zen.Notifications: ${what} is required.`);
    return undefined;
  }
  if (typeof v !== "string" || (required && !v.trim()) || v.length > max) {
    throw refuse(142, `Zen.Notifications: ${what} is text of at most ${max} characters.`);
  }
  return v;
};

export interface ZenNotificationsAPI {
  /**
   * Stores a notification for `userId` and delivers it now: the user's open SSE streams and, when engine-push is
   * configured, its devices. Inside a customer's request, only to a member of that customer.
   */
  send(userId: string, draft: ZenNotificationDraft): Promise<Record<string, unknown>>;
}

export function createZenNotifications(deps: {
  engine: () => EngineLike | null;
}): ZenNotificationsAPI {
  return {
    async send(userId, draft) {
      if (typeof userId !== "string" || !USER_ID.test(userId)) {
        throw refuse(142, "Zen.Notifications: userId is a user's objectId.");
      }
      if (!draft || typeof draft !== "object") {
        throw refuse(142, "Zen.Notifications: send(userId, { title, body, link }).");
      }
      const body = text("body", draft.body, 2000, true)!;
      const title = text("title", draft.title, 200);
      const link = text("link", draft.link, 2048);
      if (link !== undefined && !safeLink(link)) {
        throw refuse(142, "Zen.Notifications: link is a path (/…) or an http(s) URL.");
      }
      const type = draft.type ?? "info";
      if (!NOTIFICATION_TYPES.has(type)) {
        throw refuse(142, `Zen.Notifications: unknown type ${JSON.stringify(type)}.`);
      }
      const targetClassName = text("targetClassName", draft.targetClassName, 64);
      const targetId = text("targetId", draft.targetId, 64);

      const engine = deps.engine();
      const create = engine?.notifications?.create;
      if (typeof create !== "function") {
        throw new Error(
          engine
            ? "Zen.Notifications: the notifications piece is off (features.notifications)."
            : "Zen.Notifications: the engine has not started yet.",
        );
      }
      // A customer's request notifies only its members: never a user of another customer.
      const tenantId = zenithContext.getStore()?.tenantId;
      if (tenantId) {
        const isMember = engine?.tenantManager?.isMember;
        if (typeof isMember !== "function" || !(await isMember(tenantId, userId))) {
          throw refuse(119, "Zen.Notifications: this user is not a member of this tenant.");
        }
      }
      const created = await create(userId, {
        body,
        type,
        source: "cloud",
        ...(title !== undefined ? { title } : {}),
        ...(link !== undefined ? { link } : {}),
        ...(targetClassName !== undefined ? { targetClassName } : {}),
        ...(targetId !== undefined ? { targetId } : {}),
        ...(tenantId ? { tenantId } : {}),
      });
      if (!created) throw refuse(141, "Zen.Notifications: the notification was not stored.");
      return created as Record<string, unknown>;
    },
  };
}
