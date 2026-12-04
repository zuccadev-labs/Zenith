/**
 * @module @zenith/core/router
 * Router declarativo de Zenith — despacha requests HTTP a los handlers correctos.
 *
 * Los routers se definen como Maps de patrones URL → handlers.
 * No hay dependencia de Express, Oak ni ningún framework externo.
 * Compatible con el URLPattern API nativo de Deno.
 */

import type { ZenithRequestContext } from "./types.ts";
import type { RouteHandler } from "./pipeline.ts";
import { zenithContext } from "./context.ts";

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD";

/**
 * Who may call a route. Deny by default (OWASP): a route that does not say is `master`.
 * - `public`: anyone (health, docs, sign-up and log-in).
 * - `user`: a verified user (`ctx.auth`), an API key, or the master key. The handler still checks
 *   object-level permissions.
 * - `master`: the master key, `Zen-Internal-Token`, or an API key with scope `*`.
 */
import type { RouteAccess, RouteScope } from "./route-collection.ts";
import { missingKeyScope } from "../security/api-keys/scopes.ts";
import {
  collectTraitRoutes,
  CUSTOM_ROUTES_CAPABILITY,
  hasTraitHealthRoute,
  HEALTH_ROUTE,
} from "./route-collection.ts";
import { RUNTIME_FEATURES_CAPABILITY, type RuntimeFeatures } from "./runtime-features.ts";
import {
  type BodyLimit,
  declaredBodyLimit,
  DEFAULT_MAX_BODY_BYTES,
  withBodyLimit,
} from "./body-limit.ts";
export type { RouteAccess, RouteScope };

export interface RouteDefinition {
  method: HttpMethod | "*";
  pattern: URLPattern;
  handler: RouteHandler;
  access: RouteAccess;
  /** What an API key needs here (see RouteScope). */
  scope?: RouteScope;
  /** Feature that owns the route (feature-catalog.ts); while it is off the route answers 404. */
  feature?: string;
  /** Largest body the route reads, if not the router's (body-limit.ts); `"own"` when the handler bounds it. */
  maxBodyBytes?: BodyLimit;
}

const isMaster = (ctx: ZenithRequestContext) =>
  ctx.masterKey === true || (ctx.apiKey?.scopes ?? []).includes("*");

/**
 * `ctx.master` and `ctx.user` — the shape the traits read (ACL, CLP, cloud hooks). Roles are the
 * caller's Parse roles plus its directory groups (FreeIPA/LDAP via engine-auth), so an ACL entry
 * `role:admins` matches members of the `admins` group.
 */
export function callerFields(
  ctx: ZenithRequestContext,
): { master: boolean; user?: { objectId: string; id: string; roles: string[] } } {
  const userId = ctx.auth?.userId;
  if (!userId) return { master: isMaster(ctx) };
  const roles = [...new Set([...(ctx.auth?.roles ?? []), ...(ctx.auth?.groups ?? [])])].map(String);
  return { master: isMaster(ctx), user: { objectId: userId, id: userId, roles } };
}

const forbidden = (error: string): Response =>
  new Response(JSON.stringify({ code: 119, error }), {
    status: 403,
    headers: { "Content-Type": "application/json" },
  });

/** `null` if `ctx` may call a route with `access`, otherwise the refusal. */
export function denied(
  access: RouteAccess,
  ctx: ZenithRequestContext,
  scope?: RouteScope,
): Response | null {
  if (access === "public" || isMaster(ctx)) return null;
  if (access === "user" && ctx.apiKey) {
    // An API key only reaches what its scopes cover. Fail closed: a user route that declares no
    // scope is not open to API keys at all. "per-operation" routes (/batch) check each operation.
    const why = scope === undefined
      ? "This route does not accept API keys."
      : scope === "per-operation"
      ? null
      : missingKeyScope(ctx, scope);
    if (why) return forbidden(why);
    return null;
  }
  if (access === "user" && ctx.auth?.userId) return null;
  const anonymous = !ctx.auth?.userId && !ctx.apiKey;
  return new Response(
    JSON.stringify(
      anonymous
        ? { code: 209, error: "Authentication required." }
        : { code: 119, error: "This operation requires the master key." },
    ),
    { status: anonymous ? 401 : 403, headers: { "Content-Type": "application/json" } },
  );
}

// ─── Builder del Router ────────────────────────────────────────────────────────

export class ZenithRouter {
  private readonly routes: RouteDefinition[] = [];

  /**
   * @param isEnabled Runtime state of features (runtime-features.ts); without it every route is on.
   * @param maxBodyBytes Largest request body a route reads unless it declares its own (body-limit.ts).
   */
  constructor(
    private readonly isEnabled: (feature: string) => boolean = () => true,
    private readonly maxBodyBytes: number = DEFAULT_MAX_BODY_BYTES,
  ) {}

  on(
    method: HttpMethod | "*",
    path: string,
    handler: RouteHandler,
    access: RouteAccess = "master",
    scope?: RouteScope,
    feature?: string,
    maxBodyBytes?: BodyLimit,
  ): this {
    if (!["public", "user", "master"].includes(access)) {
      throw new Error(`route ${method} ${path}: unknown access ${JSON.stringify(access)}`);
    }
    // A streamed upload keeps its own limit however it is mounted (body-limit.ts).
    const bodyLimit = declaredBodyLimit(method, path, maxBodyBytes);
    this.routes.push({
      method,
      pattern: new URLPattern({ pathname: path }),
      handler,
      access,
      ...(scope ? { scope } : {}),
      ...(feature ? { feature } : {}),
      ...(bodyLimit !== undefined ? { maxBodyBytes: bodyLimit } : {}),
    });
    return this;
  }

  /** What is mounted: method, path and access of every route, in order. */
  list(): Array<
    { method: HttpMethod | "*"; path: string; access: RouteAccess; scope?: RouteScope }
  > {
    return this.routes.map((r) => ({
      method: r.method,
      path: r.pattern.pathname,
      access: r.access,
      ...(r.scope ? { scope: r.scope } : {}),
    }));
  }

  get(path: string, handler: RouteHandler): this {
    return this.on("GET", path, handler);
  }

  post(path: string, handler: RouteHandler): this {
    return this.on("POST", path, handler);
  }

  put(path: string, handler: RouteHandler): this {
    return this.on("PUT", path, handler);
  }

  delete(path: string, handler: RouteHandler): this {
    return this.on("DELETE", path, handler);
  }

  /** The pathname the routes see: Parse's aliases (/roles, /users, /installations) become their classes. */
  private static aliased(method: string, pathname: string): string {
    if (pathname.startsWith("/roles")) return pathname.replace("/roles", "/classes/_Role");
    if (pathname.startsWith("/users")) {
      // POST /users is the signup and /users/me is its own route.
      if ((pathname === "/users" && method === "POST") || pathname === "/users/me") return pathname;
      return pathname.replace("/users", "/classes/_User");
    }
    if (pathname.startsWith("/installations")) {
      return pathname.replace("/installations", "/classes/_Installation");
    }
    return pathname;
  }

  /** The first enabled route for this method and pathname, with its match. */
  private resolve(method: string, pathname: string) {
    const path = ZenithRouter.aliased(method, pathname);
    for (const route of this.routes) {
      if (route.method !== "*" && route.method !== method) continue;
      const match = route.pattern.exec({ pathname: path });
      // A feature turned off at runtime: its routes do not exist until it is turned on again.
      if (match && route.feature && !this.isEnabled(route.feature)) continue;
      if (match) return { route, match };
    }
    return undefined;
  }

  /**
   * The template of the route that serves this request (`/classes/:className/:objectId`), or undefined if none
   * does. Metrics label requests with it: one series per route, not per object or per path a scanner tries.
   */
  routeOf(method: string, pathname: string): string | undefined {
    return this.resolve(method, pathname)?.route.pattern.pathname;
  }

  /**
   * Retorna un RouteHandler unificado compatible con el pipeline.
   * Se registrarán primero las rutas más específicas.
   */
  dispatch(): RouteHandler {
    return async (req: Request, ctx: ZenithRequestContext): Promise<Response> => {
      const url = new URL(req.url);
      const found = this.resolve(req.method, url.pathname);
      if (found) {
        const { route, match } = found;
        // Inyectar params en el contexto
        const refusal = denied(route.access, ctx, route.scope);
        if (refusal) return refusal;
        const params = (match.pathname.groups ?? {}) as Record<string, string>;
        const enrichedCtx = { ...ctx, params, ...callerFields(ctx) };
        // Read the body up to the route's limit before the handler sees it: a 413 (code 116) past it.
        const bounded = await withBodyLimit(req, route.maxBodyBytes ?? this.maxBodyBytes);
        // Cloud Code reached from this request (functions, triggers, Zen.DB) sees its app and its user; never the
        // master key, which a Cloud Code query asks for with useMasterKey (core/context.ts).
        return await zenithContext.run(
          { appId: ctx.appId, auth: ctx.auth },
          () => route.handler(bounded, enrichedCtx),
        );
      }
      // 404 si no hay match
      return new Response(
        JSON.stringify({ code: 141, error: `Route not found: ${req.method} ${url.pathname}` }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    };
  }
}

// ─── Routers Estándar de Zenith ────────────────────────────────────────────────

/** Endpoint de salud — equivalente a `/health` de Parse Server */
export const healthHandler: RouteHandler = async (_req, _ctx) => {
  return new Response(
    JSON.stringify({ status: "ok", runtime: "deno", name: "Zenith" }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
};

/**
 * Construye el Router Dinámicamente basándose en los Traits inyectados.
 * Esto permite compilar microservicios agnósticos (ej. un pod solo para Media).
 */
export function buildDynamicRouter(
  deps: Record<string, any>,
  engineRoutes: Array<
    { method: HttpMethod; path: string; handler: RouteHandler; access: RouteAccess }
  > = [],
  opts: { maxBodyBytes?: number } = {},
): ZenithRouter {
  const features = (deps.traits || deps)[RUNTIME_FEATURES_CAPABILITY] as
    | RuntimeFeatures
    | undefined;
  const router = new ZenithRouter(
    features ? (id) => features.isEnabled(id) : undefined,
    opts.maxBodyBytes,
  );
  void features?.start();

  // Rutas de los traits: la misma lista que documenta OpenAPI (route-collection.ts).
  const traitRoutes = collectTraitRoutes(deps.traits || deps);
  // The minimal /health only when no trait serves one (the observability trait's has checks);
  // before, both were mounted and the router always answered with the minimal one.
  if (!hasTraitHealthRoute(traitRoutes)) {
    router.on("GET", HEALTH_ROUTE.path, healthHandler, "public");
  }
  const mounted = new Map<string, number>();
  let extraMounted = false;
  /** Routes outside traits (/zen/api-keys) go before Cloud Code's, which come last and never shadow the engine. */
  const mountExtra = () => {
    if (extraMounted) return;
    extraMounted = true;
    for (const r of engineRoutes) router.on(r.method, r.path, r.handler, r.access);
  };
  for (const { provider, route } of traitRoutes) {
    if (typeof route.handler !== "function") continue;
    if (provider === CUSTOM_ROUTES_CAPABILITY) mountExtra();
    router.on(
      route.method as HttpMethod | "*",
      route.path,
      route.handler as RouteHandler,
      route.access ?? "master",
      route.scope,
      features?.featureOf(provider),
      route.maxBodyBytes as BodyLimit | undefined,
    );
    mounted.set(provider, (mounted.get(provider) ?? 0) + 1);
  }
  mountExtra();
  for (const [provider, n] of mounted) {
    console.log(`[Router] Mounting ${n} routes from capability: ${provider}`);
  }

  return router;
}
