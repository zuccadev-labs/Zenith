/**
 * @module @zenith/traits/auth/session-scope
 *
 * Sessions limited to one micro-app (ADR-022). A handoff code asked for with `app` (`POST /account/handoff`) is
 * redeemed into a Parse session whose `_Session` row carries `app`: the scope lives on the server, with the session,
 * so a client cannot drop it, and a refresh keeps it.
 *
 * Such a session reaches only:
 *
 * - the Cloud Code functions of its app (`/functions/:name`, by the app's `functions` prefix or names);
 * - the routes of its app (its `routes` prefixes, or an inbound route of the app);
 * - its own session: `GET /users/me`, `GET /sessions/me`, `POST /logout`, and `GET /health`.
 *
 * Everything else answers 403 with Parse code 119, as an API key outside its scopes does: other apps' functions, the
 * functions no app claims (a panel's own Cloud Code), `/classes`, `/batch`, files, jobs, MCP, and every account
 * route, the handoff itself included (a scoped session never mints new codes). The facade refuses the account routes
 * on its own too (`sessionUser`), and the sockets (LiveQuery, media rooms) do not accept a scoped session.
 *
 * The gate (`session-scope-gate`, order 5) runs before the tenant and licenses gates. It checks every Parse session
 * handle the request presents (`Authorization`, `X-Parse-Session-Token`, `Zen-Session-Token`), not only the one the
 * pipeline verified, so a handler that reads the token itself cannot be reached by sending a second one.
 */
import type { GateContext, RequestGate } from "../../core/gates.ts";
import { appOfFunction, appOfPath, MICRO_APPS } from "../../core/micro-apps.ts";
import { P, scopedSessionRefusal } from "./engine-auth.ts";

const HANDLE = /^r:[0-9a-f]{64}$/;

/** The routes of its own session a scoped session keeps: `METHOD path` of the route template. */
const SESSION_ROUTES = new Set([
  "GET /users/me",
  "GET /sessions/me",
  "POST /logout",
  "GET /health",
]);

/** Whether a session limited to `app` may make the request `g`. */
export function scopedRouteAllowed(app: string, g: GateContext): boolean {
  if (SESSION_ROUTES.has(`${g.route.method} ${g.route.path}`)) return true;
  // An app that is no longer declared owns nothing: only the session routes above.
  if (!MICRO_APPS.has(app)) return false;
  if (g.route.app) return g.route.app === app;
  if (g.functionName !== undefined) {
    return g.route.path === "/functions/:functionName" &&
      appOfFunction(g.functionName)?.id === app;
  }
  return appOfPath(new URL(g.req.url).pathname)?.id === app;
}

/** Every Parse session handle the request carries, whichever header the handler will read. */
function presentedHandles(req: Request, ctx: { sessionToken?: unknown }): string[] {
  const out = new Set<string>();
  const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  for (
    const t of [
      bearer,
      ctx?.sessionToken,
      req.headers.get("x-parse-session-token"),
      req.headers.get("zen-session-token"),
    ]
  ) {
    if (typeof t === "string" && HANDLE.test(t)) out.add(t);
  }
  return [...out];
}

/**
 * The gate: refuses a request that carries a session limited to a micro-app when the route is not that app's.
 * `sessionApp` tells the app of a session handle (the facade's `sessionApp`), `undefined` when it has none.
 */
export function sessionScopeGate(
  sessionApp: (token: string) => Promise<string | undefined>,
): RequestGate {
  return {
    order: 5,
    async before(g) {
      const ctx = g.ctx;
      if (ctx?.masterKey === true) return;
      const apps = new Set<string>();
      if (typeof ctx?.auth?.app === "string" && ctx.auth.app) apps.add(ctx.auth.app);
      for (const token of presentedHandles(g.req, ctx)) {
        let app: string | undefined;
        try {
          app = await sessionApp(token);
        } catch (_e) {
          // The session cannot be read now: the pipeline and the handler cannot verify it either.
          app = undefined;
        }
        if (app) apps.add(app);
      }
      for (const app of apps) {
        if (!scopedRouteAllowed(app, g)) {
          return new Response(
            JSON.stringify({
              code: P.OPERATION_FORBIDDEN,
              error: scopedSessionRefusal(app).message,
            }),
            { status: 403, headers: { "Content-Type": "application/json" } },
          );
        }
      }
    },
  };
}
