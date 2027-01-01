/**
 * @module @zenith/traits/realtime/livequery
 *
 * The LiveQuery server: the Parse LiveQuery protocol over a WebSocket at `GET /livequery`, as the client SDK and the
 * Parse SDKs speak it.
 *
 * - `connect` → `connected {clientId}`. The session goes in `sessionToken`; the master key only through the request
 *   headers, which the pipeline accepts from localhost alone (a browser cannot send headers, a server can).
 * - `subscribe {requestId, query: {className, where, keys, watch}, sessionToken?}` → `subscribed`. The same rules as
 *   `GET /classes/:className`: classes starting with `_` are for the master key, the class must exist in the schema,
 *   its CLP must allow `find`, and `where` goes through `clientWhere`. A subscription needs a user session (or the
 *   master key), as `/classes` does.
 * - `update` replaces a subscription's query; `unsubscribe {requestId}` → `unsubscribed`.
 * - Events: `create`, `enter`, `update`, `leave`, `delete` with `{clientId, requestId, object, original?}`. Each one
 *   is checked against the subscriber: the class CLP (`find`) again, and the ACL of the object; `original` is only
 *   sent if the subscriber could read it. An object that matches before and after the write is `update`; only after,
 *   `enter`; only before, `leave`. With `watch`, an `update` or a `create` is sent only if one of those fields changed,
 *   as the subscriber sees them: a protected field never tells that it did.
 * - `error {code, error, reconnect}`.
 *
 * Cloud Code: `beforeConnect` (key `LiveQuery`), `beforeSubscribe` (key: the class; it may change `request.query`)
 * and `afterLiveQueryEvent` (key `LiveQuery`; `request.sendEvent = false` drops the event, and it may change
 * `request.object`). A trigger that throws refuses the connection or the subscription. `onLiveQueryEvent` (key
 * `LiveQuery`) observes the server, as in Parse Server: `ws_connect`, `ws_disconnect`, `connect`, `subscribe` (also
 * for `update`), `unsubscribe`, `connect_error` and `subscribe_error`, with the `clients` and `subscriptions` of this
 * process. It does not block the socket, and what it throws is only logged.
 *
 * Events come from the writes of `/classes` and `/batch` (the CRUD calls {@link LiveQueryServer.publish}) in this
 * process. With several replicas, a client only hears about writes made on the replica it is connected to.
 *
 * Customers (multiTenant piece, ADR-022): a connection belongs to the customer of its upgrade request (an API key's,
 * or `Zen-Tenant-Id` checked by the tenant gate) or to the one its `connect` names (`tenantId`, checked here: the
 * user must be a member, the key must belong to it). In a class declared tenant-scoped
 * (`Zen.Cloud.defineSchema(…, { tenantScoped: true })`) an object reaches only the subscribers of its `tenantId`
 * (one without a customer, only those without one; the master key without a customer sees all); other classes are
 * filtered by their ACL alone, as before. A member also holds that customer's `tenant:<id>` ACL entries. Removing a
 * member (`_TenantMember` delete, carried by the fan-out) closes its sockets in that customer; a customer suspended or
 * removed closes them at the next recheck. A `superadmin` may watch a customer it is not a member of when it asks
 * (`connect` with `actAsOperator: true`, or `Zen-Act-As-Operator: 1` on the upgrade request): audited, without that
 * customer's `tenant:<id>` entries, checked again at every recheck.
 *
 * Channels (channels.ts): messages between clients and presence, with the `channel_*` operations. They are Zenith's own:
 * a Parse SDK never sends them.
 *
 * API keys: a key in the upgrade request's headers, with scopes `data:subscribe` and `data:read`, subscribes without
 * a user session; it sees what `/classes` shows a key (objects without an ACL, or whose ACL grants `*` or its
 * customer). A revoked or expired key, like an ended session, closes its socket at the next recheck.
 */
import { limitAddressOf } from "../../core/net.ts";
import { isDeepStrictEqual } from "node:util";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { runRegistryTrigger } from "../cloud/registry-triggers.ts";
import {
  aclAllows,
  clientClassName,
  clientWhere,
  clpAllows,
  clpRowAllows,
  type Doc,
  fieldList,
  isServerClass,
} from "../rest/crud.guard.ts";
import {
  callerOfContext,
  DEFAULT_SOCKET_LIMITS,
  isUpgrade,
  jsonResponse,
  type SocketCaller,
  socketGuard,
  type SocketLimits,
  upgradeSource,
} from "../../core/ws.ts";
import type { ZenithRequestContext } from "../../core/types.ts";
import { liveQueryWhere, matchesWhere } from "./match.ts";
import type { ChannelHub } from "./channels.ts";
import { DATA_SUBSCRIBE_SCOPE, hasScope } from "../../security/api-keys/scopes.ts";
import { checkProtectedQuery, hideProtectedFields } from "../rest/protected-fields.ts";
import type { ApiKeyScope } from "../../security/api-keys/types.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import { isTenantScoped } from "../../core/cloud-schema.ts";
import { scopedClassAllowed } from "../auth/session-scope.ts";
import { fileRefs } from "../storage/storage.trait.ts";

/** The class of customers' members (tenant.trait.ts): its deletes close the removed member's sockets. */
export const TENANT_MEMBER_CLASS = "_TenantMember";

/** What LiveQuery needs from the multiTenant piece. */
export interface LiveQueryTenants {
  getTenant(tenantId: string): Promise<{ status?: string } | null>;
  memberRole(tenantId: string, userId: string): Promise<string | null>;
}

export type LiveQueryOp = "create" | "update" | "delete";

export interface LiveQueryLimits extends SocketLimits {
  /** Open LiveQuery sockets on this process. */
  maxConnections: number;
  /** Of them, the ones of one user. */
  maxConnectionsPerUser: number;
  /** Of them, the ones of one client address. */
  maxConnectionsPerIp: number;
  maxSubscriptionsPerConnection: number;
  /** Time to send `connect` after the socket opens. */
  connectTimeoutMs: number;
  /** How often the sessions of open sockets are checked again; an ended session closes its socket. */
  sessionRecheckMs: number;
}

export const DEFAULT_LIVEQUERY_LIMITS: LiveQueryLimits = {
  ...DEFAULT_SOCKET_LIMITS,
  maxConnections: 10_000,
  maxConnectionsPerUser: 100,
  maxConnectionsPerIp: 1000,
  maxSubscriptionsPerConnection: 100,
  connectTimeoutMs: 10_000,
  sessionRecheckMs: 5 * 60_000,
};

type Trigger = typeof runRegistryTrigger;

export interface LiveQueryDeps {
  schema: { resolve: (className: string) => Promise<Doc | null> };
  /** A session token → the caller, or null (see core/ws.ts `sessionAuthenticator`). */
  authenticate: (token: string) => Promise<SocketCaller | null>;
  runTrigger?: Trigger;
  /**
   * The multiTenant piece, read at call time; null or absent without it. With it, objects carrying `tenantId` only
   * reach subscribers of that customer.
   */
  tenants?: () => LiveQueryTenants | null | undefined;
  /** Whether an API key still works (not revoked, not expired); checked with the sessions. */
  apiKeyActive?: (keyId: string) => Promise<boolean>;
  /** Whether a user is `superadmin` (from `_Role`, never from a token's claims): who may act as the operator. */
  isOperator?: (userId: string) => Promise<boolean>;
  /**
   * A last check of a subscription's `where` (the fieldEncryption piece: what it may ask of sensitive fields); a
   * ZenithError it throws is the subscription's error (102).
   */
  whereGuard?: (className: string, where: Doc) => Promise<void>;
  /**
   * Fresh URLs, in place, for the files of `objects` that `caller` may read, and none for the rest (the storage
   * piece): the stored `url` is the one its writer was given. Without it, every file goes without its `url`.
   */
  signFiles?: (objects: Doc[], caller: SocketCaller, base?: string) => Promise<void>;
  /** The address the files of this request are served from. */
  fileBase?: (req: Request) => string | undefined;
  /** The channels of these sockets; without it, their operations are unknown. */
  channels?: ChannelHub;
  limits?: Partial<LiveQueryLimits>;
  log?: (message: string, error?: unknown) => void;
}

interface Subscription {
  requestId: number;
  className: string;
  where: Doc;
  keys: string[];
  /** Fields whose change makes an `update` (or a `create`) worth sending; none, all of them. */
  watch: string[];
  caller: SocketCaller;
  sessionToken?: string;
  /** The connection's customer, when it has one. */
  tenantId?: string;
}

interface Connection {
  clientId: string;
  socket: WebSocket;
  guard: ReturnType<typeof socketGuard>;
  connected: boolean;
  caller: SocketCaller;
  /** Caller from the request headers (master key, `*` API key, session header). */
  headerCaller: SocketCaller;
  sessionToken?: string;
  installationId?: string;
  subs: Map<number, Subscription>;
  /** The customer of the upgrade request (`ctx.tenantId`, checked by the pipeline and the tenant gate). */
  headerTenant?: string;
  /** The connection's customer, fixed at `connect`. */
  tenantId?: string;
  /** The upgrade request came as the operator (`Zen-Act-As-Operator: 1`, accepted by the tenant gate). */
  headerOperator?: boolean;
  /** The connection's user watches `tenantId` as the operator, not as a member. */
  operator?: boolean;
  /** The client's address as the pipeline resolved it for the upgrade request (`ctx.clientIp`), for audit lines. */
  clientIp?: string;
  /** Where the files of its events are served from. */
  fileBase?: string;
}

const fail = (code: ZenithErrorCode, msg: string) => new ZenithError(code, msg, 400);
/** An API key that may subscribe without a user session: `data:subscribe`, and `data:read` for what it reads. */
const subscribingKey = (c: SocketCaller) =>
  !!c.apiKey && hasScope(c.apiKey.scopes as ApiKeyScope[], DATA_SUBSCRIBE_SCOPE) &&
  hasScope(c.apiKey.scopes as ApiKeyScope[], "data:read" as ApiKeyScope);
/**
 * Whether `c` may subscribe at all. An API key's scopes bound what it reaches even with a user session beside it,
 * as on REST (router.ts `denied`): with a key, the key must be a subscribing one.
 */
const isCaller = (c: SocketCaller) => c.master || (c.apiKey ? subscribingKey(c) : c.user !== null);

export interface LiveQueryServer {
  /** `GET /livequery`: upgrades the request and serves the socket. */
  handleUpgrade(req: Request, ctx: ZenithRequestContext & Record<string, unknown>): Response;
  /** A write happened: tells every subscriber who may see it. `original` is the object before an update. */
  publish(op: LiveQueryOp, className: string, object: Doc, original?: Doc): Promise<void>;
  /** Closes the sockets of `userId` in `tenantId` and drops its subscriptions there (member removed). */
  dropMember(tenantId: string, userId: string): void;
  /** Open sockets and subscriptions, for metrics and tests. */
  stats(): { connections: number; subscriptions: number };
  /** Closes every socket (shutdown). */
  closeAll(): void;
}

export function createLiveQueryServer(deps: LiveQueryDeps): LiveQueryServer {
  const limits: LiveQueryLimits = { ...DEFAULT_LIVEQUERY_LIMITS, ...deps.limits };
  const runTrigger: Trigger = deps.runTrigger ?? runRegistryTrigger;
  const log = deps.log ?? ((m: string, e?: unknown) => console.error(`[LiveQuery] ${m}`, e ?? ""));
  const connections = new Set<Connection>();
  let recheck: ReturnType<typeof setInterval> | undefined;

  const hookCaller = (c: SocketCaller) => ({ user: c.user ?? undefined, master: c.master });

  /**
   * The caller of a session token sent on a socket whose upgrade request came with `header`: the master key stays
   * master; an API key stays on the caller, so its scopes still bound what the session reaches (REST does the same).
   * A device key is its device, never a person: a session sent along is refused (pipeline.ts resolveAuthentication).
   */
  const withHeader = (c: SocketCaller, header: SocketCaller): SocketCaller => {
    if (header.master) return { ...c, master: true };
    if (header.apiKey?.device) {
      throw fail(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        "A device key cannot carry a user session.",
      );
    }
    return header.apiKey ? { ...c, apiKey: header.apiKey } : c;
  };

  const counts = () => ({
    clients: connections.size,
    subscriptions: [...connections].reduce((n, c) => n + c.subs.size, 0),
  });

  /** `onLiveQueryEvent` (Parse Server): observes; it never blocks the socket and what it throws is only logged. */
  const notify = (event: string, conn: Connection, extra: Doc = {}) => {
    const request: Doc = {
      event,
      ...counts(),
      clientId: conn.clientId,
      sessionToken: conn.sessionToken,
      useMasterKey: conn.caller.master,
      ...hookCaller(conn.caller),
      installationId: conn.installationId,
      className: undefined,
      ...extra,
    };
    try {
      void runTrigger("onLiveQueryEvent", "LiveQuery", request).catch((e) =>
        log(`onLiveQueryEvent (${event}) failed`, e)
      );
    } catch (e) {
      log(`onLiveQueryEvent (${event}) failed`, e);
    }
  };
  const errorOf = (code: number, message: string) => ({ error: { code, message } });

  const sendError = (
    conn: Connection,
    code: number,
    error: string,
    reconnect: boolean,
    requestId?: number,
  ) =>
    conn.guard.send({
      op: "error",
      clientId: conn.clientId,
      ...(requestId !== undefined ? { requestId } : {}),
      code,
      error,
      reconnect,
    });

  /**
   * The class `caller` may subscribe to, with its CLP; throws 119/103 like `/classes`. Returns the CLP whose
   * `protectedFields` apply to the caller (none for the master key).
   */
  const classAllowed = async (className: string, caller: SocketCaller): Promise<Doc | null> => {
    clientClassName(className);
    if (caller.master) return null;
    if (isServerClass(className)) {
      throw fail(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        `Class ${className} is reserved for the master key.`,
      );
    }
    // A session limited to a micro-app follows only its app's classes, as it reaches only its app's routes.
    if (caller.app && !scopedClassAllowed(caller.app, className)) {
      throw fail(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        `This session is limited to the micro-app ${caller.app}; ${className} is not one of its classes.`,
      );
    }
    const def = await deps.schema.resolve(className);
    if (!def) {
      throw fail(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        `This user is not allowed to access non-existent class: ${className}`,
      );
    }
    if (!clpAllows(def.clp as Doc | undefined, "find", caller)) {
      throw fail(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        `Permission denied for action find on class ${className}.`,
      );
    }
    return (def.clp ?? null) as Doc | null;
  };

  const fieldsOf = (k: unknown): string[] => {
    if (k === undefined || k === null) return [];
    return fieldList(Array.isArray(k) ? k.map(String).join(",") : k);
  };
  const keysOf = (q: Doc): string[] => {
    return fieldsOf(q.keys ?? q.fields);
  };

  const project = (obj: Doc, className: string, keys: string[]): Doc => {
    const base = { ...obj, className, __type: "Object" };
    if (!keys.length) return base;
    const keep = new Set(["objectId", "createdAt", "updatedAt", "className", "__type", ...keys]);
    return Object.fromEntries(Object.entries(base).filter(([k]) => keep.has(k)));
  };

  const ensureRecheck = () => {
    if (recheck !== undefined || connections.size === 0) return;
    recheck = setInterval(() => void recheckSessions(), limits.sessionRecheckMs);
    Deno.unrefTimer?.(recheck as unknown as number);
  };
  const stopRecheckIfIdle = () => {
    if (connections.size === 0 && recheck !== undefined) {
      clearInterval(recheck);
      recheck = undefined;
    }
  };

  const NOT_MEMBER = "You are not a member of this tenant.";
  const NO_LONGER_MEMBER = "You are no longer a member of this tenant.";

  /**
   * `caller` in the customer `tenantId`: its `tenant:<id>` entries, or the refusal (a ZenithError). The master key
   * may name any customer; a key only its own; a user only one it is a member of, and only an active customer.
   * Without the multiTenant piece no customer can be named: fail closed.
   */
  const inTenant = async (
    caller: SocketCaller,
    tenantId: string,
    asOperator?: Connection,
  ): Promise<SocketCaller> => {
    const tenants = deps.tenants?.() ?? null;
    if (!tenants) {
      throw fail(ZenithErrorCode.OPERATION_FORBIDDEN, "Tenants are not enabled on this server.");
    }
    const tenant = await tenants.getTenant(tenantId);
    if (!tenant) throw fail(ZenithErrorCode.OBJECT_NOT_FOUND, "Tenant not found.");
    if (caller.master) return caller;
    // An API key belongs to one customer, with or without a session beside it.
    if (
      caller.apiKey && caller.apiKey.tenantId !== undefined && caller.apiKey.tenantId !== tenantId
    ) {
      throw fail(ZenithErrorCode.OPERATION_FORBIDDEN, "This API key belongs to another tenant.");
    }
    if (tenant.status === "suspended") {
      throw fail(ZenithErrorCode.OPERATION_FORBIDDEN, "This tenant is suspended.");
    }
    if (caller.user) {
      const role = await tenants.memberRole(tenantId, caller.user.objectId);
      if (role === null || role === undefined) {
        if (!asOperator) throw fail(ZenithErrorCode.OPERATION_FORBIDDEN, NOT_MEMBER);
        // The operator: `superadmin` in `_Role`, audited either way, and never the customer's `tenant:<id>`.
        const ok = !!deps.isOperator &&
          await deps.isOperator(caller.user.objectId).catch(() => false);
        auditOperator(
          caller.user.objectId,
          tenantId,
          ok ? "success" : "failure",
          asOperator.clientIp,
        );
        if (!ok) throw fail(ZenithErrorCode.OPERATION_FORBIDDEN, NOT_MEMBER);
        asOperator.operator = true;
        const { tenantId: _t, ...rest } = caller;
        return rest;
      }
      return { ...caller, tenantId };
    }
    if (caller.apiKey) {
      if (caller.apiKey.tenantId !== tenantId) {
        throw fail(ZenithErrorCode.OPERATION_FORBIDDEN, "This API key belongs to another tenant.");
      }
      return { ...caller, tenantId };
    }
    throw fail(ZenithErrorCode.INVALID_SESSION_TOKEN, "Authentication required.");
  };

  /** One JSON line per operator decision on a socket, as the tenant gate writes them (`zenith.tenant`). */
  const auditOperator = (
    userId: string,
    tenantId: string,
    outcome: "success" | "failure",
    clientIp?: string,
  ) =>
    console.log(JSON.stringify({
      "@timestamp": new Date().toISOString(),
      "log.level": outcome === "success" ? "info" : "warn",
      "event.kind": "event",
      "event.category": "iam",
      "event.action": "tenant.act_as_operator",
      "event.dataset": "zenith.tenant",
      "event.outcome": outcome,
      "user.id": userId,
      "tenant.id": tenantId,
      "url.path": "/livequery",
      ...(clientIp ? { "client.ip": clientIp } : {}),
      ...(outcome === "failure" ? { reason: "not_superadmin" } : {}),
    }));

  /** Whether the connection's customer still exists and is active; a failed lookup counts as no. */
  const tenantActive = async (tenantId: string): Promise<boolean> => {
    const tenants = deps.tenants?.() ?? null;
    if (!tenants) return false;
    const t = await tenants.getTenant(tenantId).catch(() => null);
    return !!t && t.status !== "suspended";
  };

  /** Whether the user may still be in the connection: a member, or (an operator connection) still superadmin. */
  const stillIn = async (conn: Connection, userId: string): Promise<boolean> =>
    conn.operator && userId === (conn.caller.user?.objectId ?? "")
      ? !!deps.isOperator && await deps.isOperator(userId).catch(() => false)
      : await stillMember(conn.tenantId!, userId);

  /** Whether the user is still a member of `tenantId`; a failed lookup counts as no (fail closed). */
  const stillMember = async (tenantId: string, userId: string): Promise<boolean> => {
    const tenants = deps.tenants?.() ?? null;
    if (!tenants) return false;
    const role = await tenants.memberRole(tenantId, userId).catch(() => null);
    return role !== null && role !== undefined;
  };

  /** Ends a connection: the error first (no reconnect), then the close. */
  const shut = (conn: Connection, code: number, error: string, closeCode: number) => {
    sendError(conn, code, error, false);
    conn.guard.close(closeCode, error);
  };

  /**
   * A session that ended (log out, revoked) stops receiving events, and a live one gets its user's roles again
   * (`_Role` membership may have changed since it connected): ACL entries `role:<name>` follow them from here on.
   * A revoked or expired API key closes its socket, and a user who left the connection's customer loses it too.
   */
  const recheckSessions = async () => {
    for (const conn of [...connections]) {
      // A customer suspended or removed since: its sockets close, key-only ones too (the master key's stay).
      if (conn.tenantId && !conn.caller.master && !(await tenantActive(conn.tenantId))) {
        shut(conn, ZenithErrorCode.OPERATION_FORBIDDEN, "This tenant is suspended.", 4003);
        continue;
      }
      const key = conn.caller.apiKey ?? conn.headerCaller.apiKey;
      if (key && deps.apiKeyActive) {
        const ok = await deps.apiKeyActive(key.id).catch(() => false);
        if (!ok) {
          shut(conn, ZenithErrorCode.INVALID_SESSION_TOKEN, "API key revoked or expired.", 4001);
          continue;
        }
      }
      const tokens = new Set<string>();
      if (conn.sessionToken) tokens.add(conn.sessionToken);
      for (const s of conn.subs.values()) if (s.sessionToken) tokens.add(s.sessionToken);
      const fresh = new Map<string, SocketCaller>();
      let ended = false;
      for (const t of tokens) {
        const c = await deps.authenticate(t).catch(() => null);
        if (!c) {
          sendError(conn, ZenithErrorCode.INVALID_SESSION_TOKEN, "Session expired.", true);
          conn.guard.close(4001, "Session expired.");
          ended = true;
          break;
        }
        let withKey: SocketCaller;
        try {
          withKey = withHeader(c, conn.headerCaller);
        } catch {
          sendError(conn, ZenithErrorCode.OPERATION_FORBIDDEN, "Refused.", false);
          conn.guard.close(4003, "Refused.");
          ended = true;
          break;
        }
        if (conn.tenantId && !withKey.master) {
          if (!(await stillIn(conn, c.user!.objectId))) {
            fresh.set(t, { ...withKey, user: null, tenantId: undefined });
            continue;
          }
          const operator = conn.operator && c.user!.objectId === conn.caller.user?.objectId;
          fresh.set(t, operator ? withKey : { ...withKey, tenantId: conn.tenantId });
        } else fresh.set(t, withKey);
      }
      if (ended) continue;
      if (conn.sessionToken && fresh.has(conn.sessionToken)) {
        const c = fresh.get(conn.sessionToken)!;
        if (!c.user && !c.master) {
          shut(conn, ZenithErrorCode.OPERATION_FORBIDDEN, NO_LONGER_MEMBER, 4003);
          continue;
        }
        conn.caller = c;
      } else if (conn.tenantId && conn.caller.user && !conn.caller.master) {
        // A session from the upgrade request's headers: no token to recheck, the membership still is.
        if (!(await stillIn(conn, conn.caller.user.objectId))) {
          shut(conn, ZenithErrorCode.OPERATION_FORBIDDEN, NO_LONGER_MEMBER, 4003);
          continue;
        }
      }
      for (const [id, s] of conn.subs) {
        if (!s.sessionToken || !fresh.has(s.sessionToken)) continue;
        const c = fresh.get(s.sessionToken)!;
        if (!c.user && !c.master) {
          conn.subs.delete(id);
          sendError(conn, ZenithErrorCode.OPERATION_FORBIDDEN, NO_LONGER_MEMBER, false, id);
        } else s.caller = c;
      }
      await deps.channels?.recheck(conn);
    }
  };

  /** A member left `tenantId` (`_TenantMember` deleted, on any replica): its sockets and subscriptions there end. */
  const dropMember = (tenantId: unknown, userId: unknown) => {
    if (typeof tenantId !== "string" || typeof userId !== "string") return;
    for (const conn of [...connections]) {
      if (conn.tenantId !== tenantId) continue;
      if (conn.caller.user?.objectId === userId && !conn.caller.master) {
        shut(conn, ZenithErrorCode.OPERATION_FORBIDDEN, NO_LONGER_MEMBER, 4003);
        continue;
      }
      for (const [id, sub] of conn.subs) {
        if (sub.caller.user?.objectId === userId && !sub.caller.master) {
          conn.subs.delete(id);
          sendError(conn, ZenithErrorCode.OPERATION_FORBIDDEN, NO_LONGER_MEMBER, false, id);
        }
      }
    }
  };

  /**
   * A `_User` was deleted (on any replica; the auth purge sync deletes accounts engine-auth dropped): every socket of
   * that user closes (4001, as an ended session) and its subscriptions on other sockets end.
   */
  const dropUser = (userId: unknown) => {
    if (typeof userId !== "string" || !userId) return;
    for (const conn of [...connections]) {
      if (conn.caller.user?.objectId === userId && !conn.caller.master) {
        shut(conn, ZenithErrorCode.INVALID_SESSION_TOKEN, "Session ended.", 4001);
        continue;
      }
      for (const [id, sub] of conn.subs) {
        if (sub.caller.user?.objectId === userId && !sub.caller.master) {
          conn.subs.delete(id);
          sendError(conn, ZenithErrorCode.INVALID_SESSION_TOKEN, "Session ended.", false, id);
        }
      }
    }
  };

  const onConnect = async (conn: Connection, msg: Doc) => {
    if (conn.connected) {
      return sendError(
        conn,
        ZenithErrorCode.LIVEQUERY_SUBSCRIPTION_ERROR,
        "Already connected.",
        false,
      );
    }
    let caller = conn.headerCaller;
    const token = typeof msg.sessionToken === "string" && msg.sessionToken
      ? msg.sessionToken
      : undefined;
    if (token) {
      const c = await deps.authenticate(token);
      if (!c) {
        sendError(conn, ZenithErrorCode.INVALID_SESSION_TOKEN, "Invalid session token.", false);
        notify(
          "connect_error",
          conn,
          errorOf(ZenithErrorCode.INVALID_SESSION_TOKEN, "Invalid session token."),
        );
        return conn.guard.close(4001, "Invalid session token.");
      }
      try {
        caller = withHeader(c, conn.headerCaller);
      } catch (e) {
        const err = e as ZenithError;
        sendError(conn, err.code, err.message, false);
        notify("connect_error", conn, errorOf(err.code, err.message));
        return conn.guard.close(4003, "Refused: device key.");
      }
      conn.sessionToken = token;
    }
    // The connection's customer: the one `connect` names, else the upgrade request's. Checked for this caller.
    const asked = msg.tenantId;
    const tenantId = asked === undefined || asked === null ? conn.headerTenant : asked;
    if (tenantId !== undefined) {
      try {
        if (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId)) {
          throw fail(ZenithErrorCode.INVALID_QUERY, "tenantId must be a tenant id.");
        }
        // The operator asks for it: in `connect`, or on the upgrade request the tenant gate accepted.
        const asOperator = msg.actAsOperator === true ||
          (conn.headerOperator === true && tenantId === conn.headerTenant);
        caller = await inTenant(caller, tenantId, asOperator ? conn : undefined);
        conn.tenantId = tenantId;
      } catch (e) {
        const err = e instanceof ZenithError
          ? e
          : fail(ZenithErrorCode.OPERATION_FORBIDDEN, "Tenant check failed.");
        if (!(e instanceof ZenithError)) log("tenant check failed", e);
        sendError(conn, err.code, err.message, false);
        notify("connect_error", conn, errorOf(err.code, err.message));
        return conn.guard.close(4003, "Refused: tenant.");
      }
    } else {
      // No customer: no `tenant:<id>` entries either.
      const { tenantId: _t, ...rest } = caller;
      caller = rest;
    }
    conn.installationId = typeof msg.installationId === "string" ? msg.installationId : undefined;
    try {
      await runTrigger("beforeConnect", "LiveQuery", {
        ...hookCaller(caller),
        clientId: conn.clientId,
        installationId: conn.installationId,
        sessionToken: token,
      });
    } catch (e) {
      const message = (e as Error)?.message ?? "Refused.";
      sendError(conn, ZenithErrorCode.SCRIPT_FAILED, message, false);
      notify("connect_error", conn, errorOf(ZenithErrorCode.SCRIPT_FAILED, message));
      return conn.guard.close(4003, "Refused by beforeConnect.");
    }
    const userId = caller.user?.objectId;
    if (
      userId &&
      countOpen((c) => c !== conn && c.connected && c.caller.user?.objectId === userId) >=
        limits.maxConnectionsPerUser
    ) {
      const message = "Too many LiveQuery connections of this user.";
      sendError(conn, ZenithErrorCode.LIVEQUERY_QUOTA_EXCEEDED, message, false);
      notify("connect_error", conn, errorOf(ZenithErrorCode.LIVEQUERY_QUOTA_EXCEEDED, message));
      return conn.guard.close(4003, message);
    }
    conn.caller = caller;
    conn.connected = true;
    conn.guard.send({ op: "connected", clientId: conn.clientId });
    notify("connect", conn);
  };

  /** subscribe and update (same request id, new query). */
  const onSubscribe = async (conn: Connection, msg: Doc, replace: boolean) => {
    const requestId = msg.requestId;
    if (!Number.isSafeInteger(requestId) || (requestId as number) < 0) {
      return sendError(conn, ZenithErrorCode.INVALID_JSON, "requestId must be an integer.", false);
    }
    const id = requestId as number;
    try {
      if (!conn.connected) {
        throw fail(ZenithErrorCode.LIVEQUERY_SUBSCRIPTION_ERROR, "Send connect first.");
      }
      if (!replace && conn.subs.has(id)) {
        throw fail(ZenithErrorCode.LIVEQUERY_SUBSCRIPTION_ERROR, `requestId ${id} is in use.`);
      }
      if (replace && !conn.subs.has(id)) {
        throw fail(ZenithErrorCode.LIVEQUERY_SUBSCRIPTION_ERROR, `No subscription ${id}.`);
      }
      if (!replace && conn.subs.size >= limits.maxSubscriptionsPerConnection) {
        throw fail(
          ZenithErrorCode.LIVEQUERY_QUOTA_EXCEEDED,
          `At most ${limits.maxSubscriptionsPerConnection} subscriptions per connection.`,
        );
      }
      let caller = conn.caller;
      const token = typeof msg.sessionToken === "string" && msg.sessionToken
        ? msg.sessionToken
        : undefined;
      if (token && token !== conn.sessionToken) {
        const c = await deps.authenticate(token);
        if (!c) throw fail(ZenithErrorCode.INVALID_SESSION_TOKEN, "Invalid session token.");
        caller = withHeader(c, conn.headerCaller);
        // In a customer's connection, another session must be a member of it too.
        if (conn.tenantId) caller = await inTenant(caller, conn.tenantId);
      }
      if (!isCaller(caller)) {
        if (caller.apiKey) {
          throw fail(
            ZenithErrorCode.OPERATION_FORBIDDEN,
            `This API key needs the scopes ${DATA_SUBSCRIBE_SCOPE} and data:read.`,
          );
        }
        throw fail(ZenithErrorCode.INVALID_SESSION_TOKEN, "Authentication required.");
      }
      const q = msg.query;
      if (!q || typeof q !== "object" || Array.isArray(q)) {
        throw fail(ZenithErrorCode.INVALID_QUERY, "query must be an object.");
      }
      const className = String((q as Doc).className ?? "");
      const clp = await classAllowed(className, caller);
      const query: Doc = {
        className,
        where: liveQueryWhere(
          caller.master ? ((q as Doc).where as Doc ?? {}) : clientWhere((q as Doc).where),
        ),
        keys: keysOf(q as Doc),
        watch: fieldsOf((q as Doc).watch),
      };
      await runTrigger("beforeSubscribe", className, {
        ...hookCaller(caller),
        query,
        requestId: id,
        clientId: conn.clientId,
        installationId: conn.installationId,
      }).catch((e) => {
        throw fail(ZenithErrorCode.SCRIPT_FAILED, (e as Error)?.message ?? "Refused.");
      });
      // The trigger may narrow the query; what it leaves goes through the same checks.
      const where = liveQueryWhere(
        caller.master ? (query.where as Doc ?? {}) : clientWhere(query.where),
      );
      // As /classes: no matching on a field the class protects from the caller (events would tell its value).
      if (clp) checkProtectedQuery(className, clp, caller, where);
      await deps.whereGuard?.(className, where);
      const keys = Array.isArray(query.keys) ? fieldsOf(query.keys) : [];
      const watch = Array.isArray(query.watch) ? fieldsOf(query.watch) : [];
      conn.subs.set(id, {
        requestId: id,
        className,
        where,
        keys,
        watch,
        caller,
        sessionToken: token ?? conn.sessionToken,
        ...(conn.tenantId ? { tenantId: conn.tenantId } : {}),
      });
      conn.guard.send({ op: "subscribed", clientId: conn.clientId, requestId: id });
      notify("subscribe", conn, {
        requestId: id,
        className,
        sessionToken: token ?? conn.sessionToken,
      });
    } catch (e) {
      const err = e instanceof ZenithError
        ? e
        : fail(ZenithErrorCode.LIVEQUERY_SUBSCRIPTION_ERROR, "Subscription failed.");
      if (!(e instanceof ZenithError)) log("subscribe failed", e);
      sendError(conn, err.code, err.message, false, id);
      notify("subscribe_error", conn, { requestId: id, ...errorOf(err.code, err.message) });
    }
  };

  const onUnsubscribe = (conn: Connection, msg: Doc) => {
    const id = msg.requestId as number;
    const sub = conn.subs.get(id);
    if (!sub || !conn.subs.delete(id)) {
      return sendError(
        conn,
        ZenithErrorCode.LIVEQUERY_SUBSCRIPTION_ERROR,
        `No subscription ${String(id)}.`,
        false,
        Number.isSafeInteger(id) ? id : undefined,
      );
    }
    conn.guard.send({ op: "unsubscribed", clientId: conn.clientId, requestId: id });
    notify("unsubscribe", conn, {
      requestId: id,
      className: sub.className,
      sessionToken: sub.sessionToken,
    });
  };

  /** A `channel_*` operation, for whoever may subscribe. */
  const onChannel = async (conn: Connection, msg: Doc, channels: ChannelHub) => {
    try {
      if (!conn.connected) {
        throw fail(ZenithErrorCode.LIVEQUERY_SUBSCRIPTION_ERROR, "Send connect first.");
      }
      if (!isCaller(conn.caller)) {
        throw conn.caller.apiKey
          ? fail(
            ZenithErrorCode.OPERATION_FORBIDDEN,
            `This API key needs the scopes ${DATA_SUBSCRIBE_SCOPE} and data:read.`,
          )
          : fail(ZenithErrorCode.INVALID_SESSION_TOKEN, "Authentication required.");
      }
      await channels.handle(conn, msg);
    } catch (e) {
      const err = e instanceof ZenithError
        ? e
        : fail(ZenithErrorCode.LIVEQUERY_SUBSCRIPTION_ERROR, "The operation failed.");
      if (!(e instanceof ZenithError)) log(`${msg.op} failed`, e);
      const id = msg.requestId;
      sendError(
        conn,
        err.code,
        err.message,
        true,
        Number.isSafeInteger(id) ? id as number : undefined,
      );
    }
    // The socket closed while this was being answered: onclose found nothing to leave.
    if (!connections.has(conn)) channels.drop(conn);
  };

  const onMessage = async (conn: Connection, data: unknown) => {
    const text = conn.guard.accept(data);
    if (text === null) return;
    let msg: Doc;
    try {
      msg = JSON.parse(text);
      if (!msg || typeof msg !== "object" || Array.isArray(msg)) throw new Error();
    } catch {
      return sendError(conn, ZenithErrorCode.INVALID_JSON, "Messages are JSON objects.", false);
    }
    switch (msg.op) {
      case "connect":
        return await onConnect(conn, msg);
      case "subscribe":
        return await onSubscribe(conn, msg, false);
      case "update":
        return await onSubscribe(conn, msg, true);
      case "unsubscribe":
        return onUnsubscribe(conn, msg);
      default:
        if (deps.channels && typeof msg.op === "string" && msg.op.startsWith("channel_")) {
          return await onChannel(conn, msg, deps.channels);
        }
        return sendError(
          conn,
          ZenithErrorCode.INVALID_JSON,
          `Unknown op ${JSON.stringify(msg.op)}.`,
          false,
        );
    }
  };

  /**
   * Whether the object's customer lets `sub` see it. Only in a class declared tenant-scoped: an object reaches the
   * subscribers of its `tenantId`, and the master key when it chose none; a connection without a customer sees none
   * of the class. In any other class only the ACL decides, as before customers.
   */
  const tenantAllows = (sub: Subscription, obj: Doc): boolean => {
    if (!isTenantScoped(sub.className)) return true;
    if (sub.caller.master && sub.tenantId === undefined) return true;
    // Only the connection's customer; a connection without one sees none (as /classes and Zen.DB).
    const t = obj.tenantId;
    return sub.tenantId !== undefined && typeof t === "string" && t === sub.tenantId;
  };

  /** Whether `sub` may read `obj`: its customer, its ACL and the pointer permissions of `find` (none in `clp` null). */
  const mayRead = (sub: Subscription, obj: Doc, clp: Doc | null) =>
    tenantAllows(sub, obj) && aclAllows(obj.ACL, "r", sub.caller) &&
    clpRowAllows(clp, "find", sub.caller, obj);

  /** Whether `sub` sees `obj`: it matches and the subscriber may read it. */
  const sees = (sub: Subscription, obj: Doc | undefined, clp: Doc | null) =>
    !!obj && matchesWhere(obj, sub.where) && mayRead(sub, obj, clp);

  /** The objects with the file URLs of `caller`. Copied when they hold a file: other subscribers get the same rows. */
  const withFileUrls = async (
    [object, original]: [Doc, Doc | undefined],
    caller: SocketCaller,
    base?: string,
  ): Promise<[Doc, Doc | undefined]> => {
    if (!fileRefs([object, original]).length) return [object, original];
    const copies = structuredClone([object, original]) as [Doc, Doc | undefined];
    if (deps.signFiles) await deps.signFiles(copies.filter((o) => !!o) as Doc[], caller, base);
    else for (const f of fileRefs(copies)) delete f.url;
    return copies;
  };

  const deliver = async (
    conn: Connection,
    sub: Subscription,
    event: "create" | "enter" | "update" | "leave" | "delete",
    object: Doc,
    original: Doc | undefined,
    clp: Doc | null = null,
  ) => {
    // Without the fields the class protects from the subscriber, before `keys` projects (protected-fields.ts).
    const hide = (o: Doc) => clp ? hideProtectedFields(sub.className, clp, sub.caller, o) : o;
    const [now, before] = [hide(object), original && hide(original)];
    if (
      sub.watch.length && (event === "update" || event === "create") &&
      !sub.watch.some((f) => !isDeepStrictEqual(now[f], before?.[f]))
    ) return;
    let out = project(now, sub.className, sub.keys);
    let orig = before ? project(before, sub.className, sub.keys) : undefined;
    try {
      const request: Doc = {
        ...hookCaller(sub.caller),
        event,
        object: out,
        original: orig,
        clientId: conn.clientId,
        requestId: sub.requestId,
        installationId: conn.installationId,
        sendEvent: true,
      };
      const { ran } = await runTrigger("afterLiveQueryEvent", "LiveQuery", request);
      if (ran) {
        if (request.sendEvent === false) return;
        out = (request.object as Doc) ?? out;
        orig = request.original as Doc | undefined;
      }
    } catch (e) {
      log(`afterLiveQueryEvent failed; ${event} not sent`, e);
      return;
    }
    try {
      [out, orig] = await withFileUrls([out, orig], sub.caller, conn.fileBase);
    } catch (e) {
      log(`signing the files failed; ${event} not sent`, e);
      return;
    }
    conn.guard.send({
      op: event,
      clientId: conn.clientId,
      requestId: sub.requestId,
      object: out,
      ...(orig ? { original: orig } : {}),
    });
  };

  const publish = async (op: LiveQueryOp, className: string, object: Doc, original?: Doc) => {
    if (connections.size === 0) return;
    if (className === TENANT_MEMBER_CLASS && op === "delete") {
      dropMember(object?.tenantId, object?.userId);
    }
    if (className === "_User" && op === "delete") dropUser(object?.objectId);
    for (const conn of connections) {
      if (!conn.connected) continue;
      for (const sub of conn.subs.values()) {
        if (sub.className !== className) continue;
        let clp: Doc | null;
        try {
          // The CLP may have changed since the subscription, its protectedFields too.
          clp = await classAllowed(className, sub.caller);
          if (clp) checkProtectedQuery(className, clp, sub.caller, sub.where);
        } catch {
          continue;
        }
        if (op === "create") {
          if (sees(sub, object, clp)) await deliver(conn, sub, "create", object, undefined, clp);
        } else if (op === "delete") {
          if (sees(sub, object, clp)) await deliver(conn, sub, "delete", object, undefined, clp);
        } else {
          const before = sees(sub, original, clp);
          const after = sees(sub, object, clp);
          if (before && after) await deliver(conn, sub, "update", object, original, clp);
          else if (after) await deliver(conn, sub, "enter", object, undefined, clp);
          else if (before) {
            // Left because it stopped matching: the subscriber still reads it, as in Parse. Left because its ACL or
            // its pointers no longer let the subscriber read it: `leave` names it and nothing more. Before, it carried the object
            // after the write, so a change that made it private still sent its new fields.
            // An object moved to another customer is not readable either: `leave` names it only.
            const readable = mayRead(sub, object, clp);
            const out = readable ? object : { objectId: object.objectId };
            await deliver(conn, sub, "leave", out, original, clp);
          }
        }
      }
    }
  };

  const countOpen = (which: (c: Connection) => boolean) => {
    let n = 0;
    for (const c of connections) if (which(c)) n++;
    return n;
  };

  const handleUpgrade = (req: Request, ctx: ZenithRequestContext & Record<string, unknown>) => {
    if (!isUpgrade(req)) {
      return jsonResponse(426, ZenithErrorCode.INVALID_JSON, "Expected a WebSocket upgrade.");
    }
    if (connections.size >= limits.maxConnections) {
      return jsonResponse(
        503,
        ZenithErrorCode.LIVEQUERY_QUOTA_EXCEEDED,
        "Too many LiveQuery connections.",
      );
    }
    const clientIp = typeof ctx.clientIp === "string" && ctx.clientIp ? ctx.clientIp : undefined;
    // Not behind a proxy Zenith was not told about: every client would count as that one address.
    const told = ctx.clientIpSource !== "relayed" && ctx.clientIpSource !== "unknown" &&
      !/^(127\.|::1$)/.test(clientIp ?? "");
    const place = clientIp && told && limitAddressOf(clientIp);
    if (
      place &&
      countOpen((c) => !!c.clientIp && limitAddressOf(c.clientIp) === place) >=
        limits.maxConnectionsPerIp
    ) {
      return jsonResponse(
        429,
        ZenithErrorCode.LIVEQUERY_QUOTA_EXCEEDED,
        "Too many LiveQuery connections from this address.",
      );
    }
    const { socket, response } = Deno.upgradeWebSocket(upgradeSource(req), {
      idleTimeout: limits.idleTimeoutSeconds,
    });
    const headerCaller = callerOfContext(ctx);
    const headerTenant = typeof ctx.tenantId === "string" && ctx.tenantId
      ? ctx.tenantId
      : undefined;
    const headerOperator = (ctx.principal as { operator?: boolean } | undefined)?.operator === true;
    const conn: Connection = {
      clientId: crypto.randomUUID(),
      socket,
      guard: socketGuard(socket, limits),
      connected: false,
      caller: headerCaller,
      headerCaller,
      subs: new Map(),
      ...(headerTenant ? { headerTenant } : {}),
      ...(headerOperator ? { headerOperator } : {}),
      ...(clientIp ? { clientIp } : {}),
      fileBase: deps.fileBase?.(req),
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Messages are handled one at a time, in order: a subscribe that awaits the schema is not overtaken.
    let queue: Promise<unknown> = Promise.resolve();
    socket.onopen = () => {
      connections.add(conn);
      ensureRecheck();
      notify("ws_connect", conn);
      timer = setTimeout(() => {
        if (!conn.connected) conn.guard.close(4000, "connect not received.");
      }, limits.connectTimeoutMs);
    };
    socket.onmessage = (e) => {
      queue = queue.then(() => onMessage(conn, e.data)).catch((err) => log("message failed", err));
    };
    socket.onclose = () => {
      clearTimeout(timer);
      conn.subs.clear();
      deps.channels?.drop(conn);
      const opened = connections.delete(conn);
      stopRecheckIfIdle();
      if (opened) notify("ws_disconnect", conn);
    };
    socket.onerror = () => {/* onclose follows */};
    return response;
  };

  return {
    handleUpgrade,
    publish,
    dropMember,
    stats: () => ({
      connections: connections.size,
      subscriptions: [...connections].reduce((n, c) => n + c.subs.size, 0),
    }),
    closeAll: () => {
      for (const c of connections) c.guard.close(1001, "Server shutting down.");
    },
  };
}
