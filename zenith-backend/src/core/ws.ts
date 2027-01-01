/**
 * @module @zenith/core/ws
 *
 * What the WebSocket servers (LiveQuery, the media room) share: the upgrade from inside a route, the session
 * check, and the guards every socket gets (message size, message rate, a slow reader).
 *
 * The upgrade runs inside the normal handler, after the pipeline (Application ID, rate limit, master key or API
 * key from the headers) and the router, so `zen dev`, a compiled app and the monorepo boot serve the same thing.
 * The monorepo boot hands the handler a rewritten request without its mount path; `Deno.upgradeWebSocket` only
 * accepts the request the server received, so the boot attaches it as `__upgradeSource`.
 */
import { resolveAuthentication } from "./pipeline.ts";
import { callerFields, principalOf } from "./router.ts";
import type { ZenithPrincipal, ZenithRequestContext } from "./types.ts";
import { tenantMemberOf } from "../security/tenant-acl.ts";
import { wireJson } from "./trait-utils.ts";

/** The caller of a socket, in the shape the CRUD guard (`aclAllows`, `clpAllows`) reads. */
export interface SocketCaller {
  master: boolean;
  user: { objectId: string; roles: string[] } | null;
  /** The customer whose `tenant:<id>` entries the caller holds (security/tenant-acl.ts). */
  tenantId?: string;
  /** The API key of the upgrade request, when it came with one (never its secret). */
  apiKey?: { id: string; scopes: readonly string[]; tenantId?: string; device?: true };
  /** The micro-app a scoped session is limited to (ADR-022, session-scope.ts); absent for a full session. */
  app?: string;
}

/** Limits shared by the socket servers. */
export interface SocketLimits {
  /** Largest message accepted, in bytes; a larger one closes the socket (1009). */
  maxMessageBytes: number;
  /** Messages a client may send per {@link rateWindowMs}; more closes the socket (1008). */
  maxMessagesPerWindow: number;
  rateWindowMs: number;
  /** Bytes waiting to be sent before the server gives up on a slow reader (1013). */
  maxBufferedBytes: number;
  /** Seconds without a pong before Deno closes the socket (it pings by itself). */
  idleTimeoutSeconds: number;
}

export const DEFAULT_SOCKET_LIMITS: SocketLimits = {
  maxMessageBytes: 64 * 1024,
  maxMessagesPerWindow: 200,
  rateWindowMs: 10_000,
  maxBufferedBytes: 1024 * 1024,
  idleTimeoutSeconds: 60,
};

export const isUpgrade = (req: Request) =>
  (req.headers.get("upgrade") ?? "").toLowerCase() === "websocket";

/** The request `Deno.upgradeWebSocket` accepts: the one the server received (see the module note). */
export function upgradeSource(req: Request): Request {
  return (req as unknown as { __upgradeSource?: Request }).__upgradeSource ?? req;
}

export const jsonResponse = (status: number, code: number, error: string) =>
  new Response(JSON.stringify({ code, error }), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** The caller the pipeline resolved from the request headers (master key, `*` API key, session header). */
export function callerOfContext(ctx: ZenithRequestContext & Record<string, unknown>): SocketCaller {
  const f = callerFields(ctx);
  const principal = (ctx.principal as ZenithPrincipal | undefined) ?? principalOf(ctx);
  const tenantId = tenantMemberOf(ctx.tenantId, principal);
  const key = ctx.apiKey;
  return {
    master: f.master,
    user: f.user ? { objectId: f.user.objectId, roles: f.user.roles } : null,
    ...(tenantId ? { tenantId } : {}),
    ...(key
      ? {
        apiKey: {
          id: key.id,
          scopes: [...key.scopes],
          ...(key.tenantId ? { tenantId: key.tenantId } : {}),
          ...(key.kind === "device" ? { device: true as const } : {}),
        },
      }
      : {}),
  };
}

/**
 * Turns a session token into a caller the same way the HTTP pipeline does (`resolveAuthentication`: the session,
 * then the user's roles and directory groups). `null` if the token is not a valid session.
 */
export function sessionAuthenticator(
  authService: unknown,
  /** Keep sessions limited to a micro-app, marked with `app`, for a socket that checks them (LiveQuery). */
  opts: { appSessions?: boolean } = {},
): (token: string) => Promise<SocketCaller | null> {
  const step = resolveAuthentication(authService);
  const service = authService as {
    mfaHolds?: (auth: NonNullable<ZenithRequestContext["auth"]>) => Promise<boolean>;
  } | undefined;
  return async (token: string) => {
    if (typeof token !== "string" || !token || token.length > 4096) return null;
    const ctx = await step(new Request("http://zenith.local/"), {
      appId: "",
      sessionToken: token,
    } as ZenithRequestContext);
    if (!ctx.auth?.userId) return null;
    // The MFA policy gate only sees HTTP requests; a session it holds back opens no socket either.
    if (await service?.mfaHolds?.(ctx.auth)) return null;
    // A session limited to one micro-app (a handoff with `app`) reaches that app's functions and routes. Of the
    // sockets, only LiveQuery takes it (`appSessions`), and then only for the app's own classes (livequery.ts).
    if (ctx.auth.app && !opts.appSessions) return null;
    const f = callerFields(ctx);
    return {
      master: false,
      user: { objectId: f.user!.objectId, roles: f.user!.roles },
      ...(ctx.auth.app ? { app: String(ctx.auth.app) } : {}),
    };
  };
}

/** Per-socket guard: size, rate and slow reader. `accept` returns the text of a message, or null if it closed. */
export function socketGuard(socket: WebSocket, limits: SocketLimits) {
  let windowStart = Date.now();
  let count = 0;
  const close = (code: number, reason: string) => {
    try {
      socket.close(code, reason);
    } catch { /* already closed */ }
  };
  return {
    accept(data: unknown): string | null {
      if (typeof data !== "string") {
        close(1003, "Text messages only.");
        return null;
      }
      if (new TextEncoder().encode(data).length > limits.maxMessageBytes) {
        close(1009, "Message too large.");
        return null;
      }
      const now = Date.now();
      if (now - windowStart > limits.rateWindowMs) {
        windowStart = now;
        count = 0;
      }
      if (++count > limits.maxMessagesPerWindow) {
        close(1008, "Too many messages.");
        return null;
      }
      return data;
    },
    send(message: unknown): boolean {
      if (socket.readyState !== WebSocket.OPEN) return false;
      if (socket.bufferedAmount > limits.maxBufferedBytes) {
        close(1013, "Client is not reading.");
        return false;
      }
      try {
        socket.send(wireJson(message));
        return true;
      } catch {
        return false;
      }
    },
    close,
  };
}
