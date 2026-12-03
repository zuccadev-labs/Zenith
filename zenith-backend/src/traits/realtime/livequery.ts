/**
 * @module @zenith/traits/realtime/livequery
 *
 * The LiveQuery server: the Parse LiveQuery protocol over a WebSocket at `GET /livequery`, as the client SDK and the
 * Parse SDKs speak it.
 *
 * - `connect` → `connected {clientId}`. The session goes in `sessionToken`; the master key only through the request
 *   headers, which the pipeline accepts from localhost alone (a browser cannot send headers, a server can).
 * - `subscribe {requestId, query: {className, where, keys}, sessionToken?}` → `subscribed`. The same rules as
 *   `GET /classes/:className`: classes starting with `_` are for the master key, the class must exist in the schema,
 *   its CLP must allow `find`, and `where` goes through `clientWhere`. A subscription needs a user session (or the
 *   master key), as `/classes` does.
 * - `update` replaces a subscription's query; `unsubscribe {requestId}` → `unsubscribed`.
 * - Events: `create`, `enter`, `update`, `leave`, `delete` with `{clientId, requestId, object, original?}`. Each one
 *   is checked against the subscriber: the class CLP (`find`) again, and the ACL of the object; `original` is only
 *   sent if the subscriber could read it. An object that matches before and after the write is `update`; only after,
 *   `enter`; only before, `leave`.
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
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { runRegistryTrigger } from "../cloud/registry-triggers.ts";
import {
  aclAllows,
  clientClassName,
  clientWhere,
  clpAllows,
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

export type LiveQueryOp = "create" | "update" | "delete";

export interface LiveQueryLimits extends SocketLimits {
  /** Open LiveQuery sockets on this process. */
  maxConnections: number;
  maxSubscriptionsPerConnection: number;
  /** Time to send `connect` after the socket opens. */
  connectTimeoutMs: number;
  /** How often the sessions of open sockets are checked again; an ended session closes its socket. */
  sessionRecheckMs: number;
}

export const DEFAULT_LIVEQUERY_LIMITS: LiveQueryLimits = {
  ...DEFAULT_SOCKET_LIMITS,
  maxConnections: 10_000,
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
  limits?: Partial<LiveQueryLimits>;
  log?: (message: string, error?: unknown) => void;
}

interface Subscription {
  requestId: number;
  className: string;
  where: Doc;
  keys: string[];
  caller: SocketCaller;
  sessionToken?: string;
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
}

const fail = (code: ZenithErrorCode, msg: string) => new ZenithError(code, msg, 400);
const isCaller = (c: SocketCaller) => c.master || c.user !== null;

export interface LiveQueryServer {
  /** `GET /livequery`: upgrades the request and serves the socket. */
  handleUpgrade(req: Request, ctx: ZenithRequestContext & Record<string, unknown>): Response;
  /** A write happened: tells every subscriber who may see it. `original` is the object before an update. */
  publish(op: LiveQueryOp, className: string, object: Doc, original?: Doc): Promise<void>;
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

  /** The class `caller` may subscribe to, with its CLP; throws 119/103 like `/classes`. */
  const classAllowed = async (className: string, caller: SocketCaller) => {
    clientClassName(className);
    if (caller.master) return;
    if (isServerClass(className)) {
      throw fail(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        `Class ${className} is reserved for the master key.`,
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
  };

  const keysOf = (q: Doc): string[] => {
    const k = q.keys ?? q.fields;
    if (k === undefined || k === null) return [];
    if (Array.isArray(k)) return fieldList(k.map(String).join(","));
    return fieldList(k);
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

  /**
   * A session that ended (log out, revoked) stops receiving events, and a live one gets its user's roles again
   * (`_Role` membership may have changed since it connected): ACL entries `role:<name>` follow them from here on.
   */
  const recheckSessions = async () => {
    for (const conn of [...connections]) {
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
        fresh.set(t, conn.headerCaller.master ? { ...c, master: true } : c);
      }
      if (ended) continue;
      if (conn.sessionToken && fresh.has(conn.sessionToken)) {
        conn.caller = fresh.get(conn.sessionToken)!;
      }
      for (const s of conn.subs.values()) {
        if (s.sessionToken && fresh.has(s.sessionToken)) s.caller = fresh.get(s.sessionToken)!;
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
      caller = conn.headerCaller.master ? { ...c, master: true } : c;
      conn.sessionToken = token;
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
        caller = conn.headerCaller.master ? { ...c, master: true } : c;
      }
      if (!isCaller(caller)) {
        throw fail(ZenithErrorCode.INVALID_SESSION_TOKEN, "Authentication required.");
      }
      const q = msg.query;
      if (!q || typeof q !== "object" || Array.isArray(q)) {
        throw fail(ZenithErrorCode.INVALID_QUERY, "query must be an object.");
      }
      const className = String((q as Doc).className ?? "");
      await classAllowed(className, caller);
      const query: Doc = {
        className,
        where: liveQueryWhere(
          caller.master ? ((q as Doc).where as Doc ?? {}) : clientWhere((q as Doc).where),
        ),
        keys: keysOf(q as Doc),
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
      const keys = Array.isArray(query.keys) ? fieldList((query.keys as string[]).join(",")) : [];
      conn.subs.set(id, {
        requestId: id,
        className,
        where,
        keys,
        caller,
        sessionToken: token ?? conn.sessionToken,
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
        return sendError(
          conn,
          ZenithErrorCode.INVALID_JSON,
          `Unknown op ${JSON.stringify(msg.op)}.`,
          false,
        );
    }
  };

  /** Whether `sub` sees `obj`: it matches and the subscriber may read it. */
  const sees = (sub: Subscription, obj: Doc | undefined) =>
    !!obj && matchesWhere(obj, sub.where) && aclAllows(obj.ACL, "r", sub.caller);

  const deliver = async (
    conn: Connection,
    sub: Subscription,
    event: "create" | "enter" | "update" | "leave" | "delete",
    object: Doc,
    original: Doc | undefined,
  ) => {
    let out = project(object, sub.className, sub.keys);
    let orig = original ? project(original, sub.className, sub.keys) : undefined;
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
    for (const conn of connections) {
      if (!conn.connected) continue;
      for (const sub of conn.subs.values()) {
        if (sub.className !== className) continue;
        try {
          // The CLP may have changed since the subscription.
          await classAllowed(className, sub.caller);
        } catch {
          continue;
        }
        if (op === "create") {
          if (sees(sub, object)) await deliver(conn, sub, "create", object, undefined);
        } else if (op === "delete") {
          if (sees(sub, object)) await deliver(conn, sub, "delete", object, undefined);
        } else {
          const before = sees(sub, original);
          const after = sees(sub, object);
          if (before && after) await deliver(conn, sub, "update", object, original);
          else if (after) await deliver(conn, sub, "enter", object, undefined);
          else if (before) {
            // Left because it stopped matching: the subscriber still reads it, as in Parse. Left because its ACL no
            // longer lets the subscriber read it: `leave` names it and nothing more. Before, it carried the object
            // after the write, so a change that made it private still sent its new fields.
            const readable = aclAllows(object.ACL, "r", sub.caller);
            const out = readable ? object : { objectId: object.objectId };
            await deliver(conn, sub, "leave", out, original);
          }
        }
      }
    }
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
    const { socket, response } = Deno.upgradeWebSocket(upgradeSource(req), {
      idleTimeout: limits.idleTimeoutSeconds,
    });
    const headerCaller = callerOfContext(ctx);
    const conn: Connection = {
      clientId: crypto.randomUUID(),
      socket,
      guard: socketGuard(socket, limits),
      connected: false,
      caller: headerCaller,
      headerCaller,
      subs: new Map(),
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
    stats: () => ({
      connections: connections.size,
      subscriptions: [...connections].reduce((n, c) => n + c.subs.size, 0),
    }),
    closeAll: () => {
      for (const c of connections) c.guard.close(1001, "Server shutting down.");
    },
  };
}
