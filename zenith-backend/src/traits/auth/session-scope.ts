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
 * - its own session: `GET /users/me` (and `/users/me/roles`), `GET /sessions/me`, `POST /logout`, and `GET /health`;
 * - the functions the deployment shares with every scoped session (`engineAuth.scopedSessionFunctions`), such as a
 *   panel's read-only `org_mine`: they run as the user, so their own checks apply. A name a micro-app claims is never
 *   shared: the boot refuses it, and if an app claims it later, ownership wins.
 *
 * Everything else answers 403 with Parse code 119, as an API key outside its scopes does: other apps' functions, the
 * functions no app claims (a panel's own Cloud Code), `/classes`, `/batch`, files, jobs, MCP, and every account
 * route, the handoff itself included (a scoped session never mints new codes). The facade refuses the account routes
 * on its own too (`sessionUser`). Of the sockets, media rooms do not accept a scoped session; LiveQuery accepts it
 * only to subscribe to the classes its app declares (`classes`, {@link scopedClassAllowed}), with ACL, CLP and
 * protected fields applied to every event as for any session.
 *
 * The gate (`session-scope-gate`, order 5) runs before the tenant and licenses gates. It checks every Parse session
 * handle the request presents (`Authorization`, `X-Parse-Session-Token`, `Zen-Session-Token`), not only the one the
 * pipeline verified, so a handler that reads the token itself cannot be reached by sending a second one.
 */
import type { GateContext, RequestGate } from "../../core/gates.ts";
import { appOfClass, appOfFunction, appOfPath, MICRO_APPS } from "../../core/micro-apps.ts";
import { P, scopedSessionRefusal } from "./engine-auth.ts";

const HANDLE = /^r:[0-9a-f]{64}$/;

/** The routes of its own session a scoped session keeps: `METHOD path` of the route template. */
const SESSION_ROUTES = new Set([
  "GET /users/me",
  "GET /users/me/roles",
  "GET /sessions/me",
  "POST /logout",
  "GET /health",
]);

/** No whitespace, no wildcard: one exact Cloud Code function name. */
const SHARED_NAME = /^[^\s*]{1,128}$/;

/**
 * Checks `engineAuth.scopedSessionFunctions`: a list of exact Cloud Code function names (non-empty, no spaces, no
 * `*`, at most 128 characters, at most 100 names), none claimed by a declared micro-app (sharing an app's function
 * would hand it to every other app's sessions). Returns the names; throws on anything else, so the boot stops.
 */
export function sharedFunctionList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const where = "engineAuth.scopedSessionFunctions";
  if (!Array.isArray(value)) throw new Error(`${where} must be a list of function names.`);
  if (value.length > 100) throw new Error(`${where}: at most 100 names.`);
  for (const name of value) {
    if (typeof name !== "string" || !SHARED_NAME.test(name)) {
      throw new Error(
        `${where}: ${JSON.stringify(name)} is not a function name (non-empty, no spaces, no *).`,
      );
    }
    const owner = appOfFunction(name);
    if (owner) {
      throw new Error(
        `${where}: ${name} belongs to the micro-app ${owner.id}; an app's function is never shared.`,
      );
    }
  }
  return [...new Set(value as string[])];
}

/**
 * Whether a session limited to `app` may make the request `g`. `shared` are the functions every scoped session may
 * call (`engineAuth.scopedSessionFunctions`).
 */
export function scopedRouteAllowed(
  app: string,
  g: GateContext,
  shared: ReadonlySet<string> = new Set(),
): boolean {
  if (SESSION_ROUTES.has(`${g.route.method} ${g.route.path}`)) return true;
  // An app that is no longer declared owns nothing: only the session routes above.
  if (!MICRO_APPS.has(app)) return false;
  if (g.route.app) return g.route.app === app;
  if (g.functionName !== undefined) {
    if (g.route.path !== "/functions/:functionName") return false;
    const owner = appOfFunction(g.functionName);
    // A shared function no app claims (an app declared after the boot that claims it takes it back).
    if (!owner) return shared.has(g.functionName);
    return owner.id === app;
  }
  return appOfPath(new URL(g.req.url).pathname)?.id === app;
}

/**
 * Whether a session limited to `app` may read `className` (LiveQuery): only a class the app declares in `classes`,
 * while the app is declared. Server classes can never be declared, so they are never allowed.
 */
export function scopedClassAllowed(app: string, className: string): boolean {
  if (!MICRO_APPS.has(app)) return false;
  return appOfClass(className)?.id === app;
}

/** Every Parse session handle the request carries, whichever header the handler will read. */
export function presentedHandles(req: Request, ctx: { sessionToken?: unknown }): string[] {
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
  shared: () => ReadonlySet<string> = () => new Set(),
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
        if (!scopedRouteAllowed(app, g, shared())) {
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
