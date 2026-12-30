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
 * request may name one (`{ tenantId }`), which must exist and not be suspended. Code of a micro-app (its functions and
 * jobs) emits only its own names: `<app>` is its id (`event.app` says who emitted).
 *
 * A durable event's handlers run later, maybe after the emitter lost its rights: the worker checks again who it was.
 * The customer must still exist and be active; the user's roles come from `_Role` again (directory groups are
 * dropped), a user's `tenant:<id>` entries only if it is still a member, an operator only if still `superadmin`, a
 * key only if still active, and an OAuth principal (whose token is gone) is dropped.
 *
 * **Notifications** (`Zen.Notifications.send(userId, { title, body, link })`): stored in `Notification` and delivered
 * at once by the notifications piece (its SSE stream, `/zen/notifications/stream`, and engine-push when configured).
 * Inside a customer's request only to its members. With the multiTenant piece, code without a customer must say so
 * in the options (`send(userId, draft, { anyUser: true })`, never in the draft), and each such send is audited. The
 * draft's other keys are dropped.
 */
import { ZenithError, type ZenithErrorCode } from "./errors.ts";
import { type ZenithContext, zenithContext } from "./context.ts";
import { AppMap, registeringApp } from "./app-scope.ts";
import { MICRO_APPS } from "./micro-apps.ts";
import type { ZenithAuthContext, ZenithPrincipal } from "./types.ts";
import { TENANT_ID_PATTERN } from "../security/tenant-acl.ts";
import { SUPERADMIN } from "../security/permissions.ts";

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
  /** The micro-app whose code emitted it, when known (its functions and jobs). */
  app?: string;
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
    memberRole?: (t: string, u: string) => Promise<string | null>;
  };
  authentication?: {
    resolveUserRoles?: (userId: string) => Promise<unknown>;
    userExists?: (userId: string) => Promise<boolean>;
  };
  "api-key-manager"?: () => {
    isActive?: (id: string) => Promise<boolean>;
    currentScopes?: (id: string) => Promise<string[] | null>;
  } | null;
  notifications?: {
    create?: (userId: string, data: Record<string, unknown>) => Promise<unknown>;
  };
}

const refuse = (code: number, message: string) =>
  new ZenithError(code as ZenithErrorCode, message, 400);

/** The context without the chain of an API key (core/context.ts keyChain). */
const withoutKeyChain = (ctx: ZenithContext): ZenithContext => {
  const { keyChain: _chain, ...rest } = ctx;
  return rest;
};

/** A principal without the master key (Cloud Code never inherits it). */
const safePrincipal = (p: ZenithPrincipal | undefined) => p && p.kind !== "master" ? p : undefined;

export interface ZenEventsAPI {
  /**
   * Calls `handler` for every event named `name`; returns the function that stops it. The handler runs as the
   * micro-app whose code registers it; code of no micro-app (a module's top level) may say `{ app }` for a name of
   * that declared app (`inventory.*` with `{ app: "inventory" }`), and otherwise its handler runs as no app.
   */
  on<T = unknown>(
    name: string,
    handler: ZenEventHandler<T>,
    options?: { app?: string },
  ): () => void;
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
  /** Each handler with the micro-app whose code registered it (the context of `on`), which it runs as. */
  const handlers = new AppMap<string, Set<{ fn: ZenEventHandler; app?: string }>>();
  /** Who hears `name` in `appId`: the handlers of every app, then its own. */
  const heardBy = (appId: string, name: string) => [
    ...handlers.within(undefined, name) ?? [],
    ...appId ? handlers.within(appId, name) ?? [] : [],
  ];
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
    const list = heardBy(ctx.appId, event.name);
    const results = await Promise.all(
      list.map((h) =>
        // A handler never continues the emitter's API-key chain (keyChain): it is the receiving app's own code.
        zenithContext.run({ ...withoutKeyChain(ctx), microApp: h.app }, async () => {
          try {
            await h.fn(structuredClone(event));
            return true;
          } catch (e) {
            log(`handler of ${event.name} (${event.id}) failed`, e);
            return false;
          }
        })
      ),
    );
    return results.filter((ok) => !ok).length;
  };

  /**
   * Who a durable event's handlers run as, checked again now: the customer must exist and be active (else the job
   * fails with that reason), roles come from `_Role` again, `tenant:<id>` only for a member still, the operator only
   * while `superadmin`, a key only while active. Whatever cannot be checked is dropped (fail closed).
   */
  const standing = async (
    e: StoredEvent,
  ): Promise<{ auth?: ZenithAuthContext; principal?: ZenithPrincipal }> => {
    const engine = deps.engine();
    if (e.tenantId) {
      const getTenant = engine?.tenantManager?.getTenant;
      if (typeof getTenant === "function") {
        const t = await getTenant(e.tenantId);
        if (!t || t.status === "suspended") {
          throw new Error(
            `Zen.Events: tenant ${e.tenantId} is ${
              t ? "suspended" : "gone"
            }; ${e.name} (${e.id}) not delivered.`,
          );
        }
      }
    }
    let roles: string[] | null = null;
    const userId = e.auth?.userId ??
      (e.principal?.kind === "user" ? e.principal.userId : undefined);
    if (userId) {
      // A user deleted since (or that cannot be checked): its handlers run without it, never as it.
      const exists = engine?.authentication?.userExists;
      const still = typeof exists === "function" ? await exists(userId).catch(() => false) : false;
      if (!still) {
        const p = safePrincipal(e.principal);
        return p?.kind === "apiKey" || p?.kind === "device" ? await standingKey(p) : {};
      }
    }
    if (userId) {
      const resolve = engine?.authentication?.resolveUserRoles;
      try {
        const r = typeof resolve === "function" ? await resolve(userId) : null;
        roles = Array.isArray(r) ? r.map(String) : null;
      } catch (_e) {
        roles = null;
      }
    }
    const auth = e.auth?.userId
      ? { userId: e.auth.userId, roles: [...(roles ?? [])] } as ZenithAuthContext
      : undefined;
    const p = safePrincipal(e.principal);
    let principal: ZenithPrincipal | undefined;
    if (p?.kind === "user") {
      const { tenantId: t, tenantRole: _r, tenantRoleRaw: _raw, operator, ...base } = p;
      const fresh = { ...base, roles: [...(roles ?? [])] };
      if (t && operator) {
        principal = roles?.includes(SUPERADMIN) ? { ...fresh, tenantId: t, operator: true } : fresh;
      } else if (t) {
        const memberRole = engine?.tenantManager?.memberRole;
        const role = typeof memberRole === "function"
          ? await memberRole(t, p.userId).catch(() => null)
          : null;
        principal = typeof role === "string"
          ? { ...fresh, tenantId: t, tenantRole: role, tenantRoleRaw: role }
          : fresh;
      } else principal = fresh;
    } else if (p?.kind === "apiKey" || p?.kind === "device") {
      // A device key stands as a key: only while active, with its current scopes, never as its owner.
      principal = (await standingKey(p)).principal;
    }
    return { ...(auth ? { auth } : {}), ...(principal ? { principal } : {}) };
  };

  /** A key principal, only while the key is active, with the scopes it has now (not when the event was emitted). */
  const standingKey = async (
    p: ZenithPrincipal & { kind: "apiKey" | "device" },
  ): Promise<{ principal?: ZenithPrincipal }> => {
    const keys = deps.engine()?.["api-key-manager"]?.();
    if (typeof keys?.currentScopes === "function") {
      const scopes = await keys.currentScopes(p.keyId).catch(() => null);
      return scopes ? { principal: { ...p, scopes } } : {};
    }
    const ok = typeof keys?.isActive === "function"
      ? await keys.isActive(p.keyId).catch(() => false)
      : false;
    return ok ? { principal: p } : {};
  };

  const api: ZenEventsInternals = {
    on(name, handler, options = {}) {
      checkName(name);
      if (typeof handler !== "function") throw new TypeError("Zen.Events.on(name, handler)");
      const set = handlers.within(registeringApp(), name) ?? new Set();
      handlers.set(name, set);
      if (set.size >= MAX_HANDLERS_PER_EVENT) {
        throw new Error(`Zen.Events.on: at most ${MAX_HANDLERS_PER_EVENT} handlers for ${name}.`);
      }
      // The registering code's micro-app (a function, job or route of it): the handler runs, and emits, as that app.
      const current = zenithContext.getStore()?.microApp;
      let app = current;
      if (options.app !== undefined) {
        const prefix = name.slice(0, name.indexOf("."));
        if (
          typeof options.app !== "string" || !MICRO_APPS.has(options.app) ||
          options.app !== prefix || (current !== undefined && current !== options.app)
        ) {
          throw refuse(
            119,
            `Zen.Events.on(${name}): { app } names the declared micro-app the event belongs to, from no other app's code.`,
          );
        }
        app = options.app;
      }
      const h = { fn: handler as ZenEventHandler, ...(app ? { app } : {}) };
      set.add(h);
      return () => {
        set.delete(h);
      };
    },

    async emit(name, payload, options = {}) {
      checkName(name);
      const ctx = zenithContext.getStore();
      // A micro-app's code emits its own events only: `inventory.item.low` comes from inventory. Code of no
      // micro-app (or of one not known here) may not emit names a declared micro-app claims.
      const app = ctx?.microApp;
      const prefix = name.slice(0, name.indexOf("."));
      if (app && prefix !== app) {
        throw refuse(
          119,
          `Zen.Events: ${app} cannot emit ${name} (its events start with ${app}.).`,
        );
      }
      if (!app && MICRO_APPS.has(prefix)) {
        throw refuse(
          119,
          `Zen.Events: ${name} belongs to the micro-app ${prefix}; only its code emits it.`,
        );
      }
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
      const appId = ctx?.appId || deps.defaultAppId() || "";
      const principal = safePrincipal(ctx?.principal);
      const event: ZenEvent = {
        id: crypto.randomUUID(),
        name,
        payload: jsonPayload(payload),
        ...(tenantId ? { tenantId } : {}),
        appId,
        ...(app ? { app } : {}),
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
      if (!heardBy(appId, name).length) return { id: event.id, durable: false };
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
      const count = heardBy(e.appId, e.name).length;
      if (!count) return { handlers: 0 };
      const { auth: _stored, ...rest } = e;
      const now = await standing(e);
      const event: ZenEvent = { ...rest, durable: true };
      if (now.principal) event.principal = now.principal;
      else delete event.principal;
      const ctx: ZenithContext = {
        appId: e.appId,
        ...(now.auth ? { auth: now.auth } : {}),
        ...(e.tenantId ? { tenantId: e.tenantId } : {}),
        ...(now.principal ? { principal: now.principal } : {}),
        eventDepth: 1,
      };
      const failed = await runHandlers(event, ctx);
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

/** How `Zen.Notifications.send` may deliver: what the caller says, never read from the draft. */
export interface ZenNotificationOptions {
  /**
   * With the multiTenant piece, code with no customer (a job for every customer, a platform function) must say it
   * means any user: each such send is audited. Inside a customer's request it changes nothing.
   */
  anyUser?: boolean;
}

/** A link a client may open: an absolute path of the app, or an http(s) URL. Never `javascript:` and the like. */
export const safeLink = (v: string): boolean => {
  // No controls, spaces or DEL anywhere: browsers drop some of them while parsing (`java\tscript:`).
  // deno-lint-ignore no-control-regex
  if (/[\x00-\x20\x7f\\]/.test(v)) return false;
  try {
    if (v.startsWith("/")) {
      // A path stays on the app's origin: `//evil.com` and friends resolve elsewhere.
      return !v.startsWith("//") && new URL(v, "https://x.invalid").origin === "https://x.invalid";
    }
    // An absolute URL, written as one: `http:evil.com` and `https:/evil.com` parse, but are not.
    if (!/^https?:\/\/[^/]/i.test(v)) return false;
    const u = new URL(v);
    return (u.protocol === "https:" || u.protocol === "http:") && !!u.hostname;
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
   * configured, its devices. Inside a customer's request, only to a member of that customer. Only the draft's known
   * keys are read; `anyUser` goes in `options`.
   */
  send(
    userId: string,
    draft: ZenNotificationDraft,
    options?: ZenNotificationOptions,
  ): Promise<Record<string, unknown>>;
}

export function createZenNotifications(deps: {
  engine: () => EngineLike | null;
}): ZenNotificationsAPI {
  return {
    async send(userId, draft, options) {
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
      const store = zenithContext.getStore();
      const tenantId = store?.tenantId;
      if (tenantId) {
        const isMember = engine?.tenantManager?.isMember;
        if (typeof isMember !== "function" || !(await isMember(tenantId, userId))) {
          throw refuse(119, "Zen.Notifications: this user is not a member of this tenant.");
        }
      } else if (engine?.tenantManager) {
        // Customers are on and this code has none: any user of the server, only when it says so (audited).
        // From the options alone: a draft built from a client's input cannot carry it.
        if (options?.anyUser !== true) {
          throw refuse(
            119,
            "Zen.Notifications: no customer here; pass send(userId, draft, { anyUser: true }) to notify any user.",
          );
        }
        console.log(JSON.stringify({
          "@timestamp": new Date().toISOString(),
          "log.level": "info",
          "event.kind": "event",
          "event.category": "iam",
          "event.action": "notifications.send_any_user",
          "event.dataset": "zenith.tenant",
          "event.outcome": "success",
          "user.target.id": userId,
          "user.id": store?.auth?.userId ?? null,
          ...(store?.microApp ? { "zenith.app": store.microApp } : {}),
          ...(store?.job ? { "zenith.job": store.job } : {}),
        }));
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
