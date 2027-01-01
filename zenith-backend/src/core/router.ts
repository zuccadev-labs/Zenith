/**
 * @module @zenith/core/router
 * Router declarativo de Zenith — despacha requests HTTP a los handlers correctos.
 *
 * Los routers se definen como Maps de patrones URL → handlers.
 * No hay dependencia de Express, Oak ni ningún framework externo.
 * Compatible con el URLPattern API nativo de Deno.
 */

import type { ZenithPrincipal, ZenithRequestContext } from "./types.ts";
import { type RouteHandler, SIGN_UP_CLASS_PATH } from "./pipeline.ts";
import { zenithContext } from "./context.ts";
import { deviceOf } from "./device.ts";
import { openTenantGrant } from "../security/secrets/tenant-transit.ts";
import {
  classify,
  collectGates,
  type GateContext,
  type RequestGate,
  runAfter,
  runBefore,
} from "./gates.ts";

/** A path parameter as the handler reads it. The gates must see that name, not another spelling of it. */
const decoded = (raw: string): string => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw; // malformed: the handler refuses it
  }
};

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
import {
  cloneWithRawBody,
  INBOUND_DROPPED_CONTEXT,
  inboundIdentity,
  type InboundSpec,
  type RequestWithRawBody,
  withRawBody,
} from "./inbound.ts";
import {
  readOnlyRefusal,
  readOnlyResponse,
  readOnlyServes,
  type RouteReadOnly,
} from "../security/read-only.ts";
export type { RouteAccess, RouteScope };

export interface RouteDefinition {
  method: HttpMethod | "*";
  pattern: URLPattern;
  /** The template's segments when it only has literals and whole `:param` segments; null for any other pattern. */
  segments: string[] | null;
  handler: RouteHandler;
  access: RouteAccess;
  /** What an API key needs here (see RouteScope). */
  scope?: RouteScope;
  /** Feature that owns the route (feature-catalog.ts); while it is off the route answers 404. */
  feature?: string;
  /** Largest body the route reads, if not the router's (body-limit.ts); `"own"` when the handler bounds it. */
  maxBodyBytes?: BodyLimit;
  /** Clients of this route may omit the app header (route-collection.ts, TraitRoute.appIdOptional). */
  appIdOptional?: boolean;
  /** An inbound route of a micro-app (core/inbound.ts): verified by the route, licensed and metered. */
  inbound?: InboundSpec;
  /** What read-only master access gets here (security/read-only.ts). */
  readOnly?: RouteReadOnly;
  /** A route of Cloud Code: nothing is known of what its handler does. */
  custom?: boolean;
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

/**
 * Who calls, whatever the credential (ADR-022): what Cloud Code receives as `request.principal` and what the
 * gates meter. A principal already set (a customer's OAuth token, multiTenant) is kept.
 */
export function principalOf(ctx: ZenithRequestContext): ZenithPrincipal | undefined {
  if (ctx.principal) return ctx.principal;
  if (ctx.masterKey === true) {
    return ctx.readOnly ? { kind: "master", readOnly: true } : { kind: "master" };
  }
  // A device key is the device, never its owner, even next to a session.
  const k = ctx.apiKey;
  if (k?.kind === "device" && k.ownerId && k.tenantId && k.app && k.device && k.expiresAt) {
    return {
      kind: "device",
      keyId: k.id,
      userId: k.ownerId,
      tenantId: k.tenantId,
      app: k.app,
      name: k.device.name,
      platform: k.device.platform,
      scopes: k.scopes,
      metadata: k.metadata ?? {},
      expiresAt: k.expiresAt,
    };
  }
  if (ctx.auth?.userId) {
    return {
      kind: "user",
      userId: ctx.auth.userId,
      roles: callerFields(ctx).user?.roles ?? [],
      ...(ctx.tenantId ? { tenantId: ctx.tenantId } : {}),
      ...(ctx.auth.mfa === true ? { mfa: true as const } : {}),
      ...(typeof ctx.auth.authTime === "number" ? { authTime: ctx.auth.authTime } : {}),
    };
  }
  if (ctx.apiKey) {
    return {
      kind: "apiKey",
      keyId: ctx.apiKey.id,
      scopes: ctx.apiKey.scopes,
      metadata: ctx.apiKey.metadata ?? {},
      ...(ctx.apiKey.tenantId ? { tenantId: ctx.apiKey.tenantId } : {}),
    };
  }
  return undefined;
}

/** The label an audit record gives the caller (`ctx.actor`): only public identifiers, never a credential. */
export function actorOf(principal: ZenithPrincipal): string {
  switch (principal.kind) {
    case "master":
      return principal.readOnly ? "master:readonly" : "master";
    case "user":
      return `user:${principal.userId}`;
    case "apiKey":
      return `key:${principal.keyId}`;
    case "device":
      return `device:${principal.keyId}`;
    case "inbound":
      return `inbound:${principal.app}`;
    case "oauth":
      return `oauth:${principal.sub}`;
  }
}

const forbidden = (error: string, reason?: string): Response =>
  new Response(JSON.stringify({ code: 119, error, reason }), {
    status: 403,
    headers: { "Content-Type": "application/json" },
  });

/**
 * The scope a request needs, with the route's path parameters filled in: `jobs:invoke:{jobName}` on
 * `/jobs/nightly` needs `jobs:invoke:nightly`, which `jobs:invoke`, `jobs:*` and `*` cover (scopes.ts). A value
 * is percent-encoded, `:` and `*` included, so a parameter can never name another scope's sub-level.
 */
export function scopeFor(
  scope: RouteScope | undefined,
  params: Record<string, string | undefined>,
): RouteScope | undefined {
  if (!scope || !scope.includes("{")) return scope;
  return scope.replace(/\{(\w+)\}/g, (_m, name: string) => {
    const v = params[name];
    // A matched route always has its parameters; `{missing}` only keeps the scope well-formed.
    if (v === undefined || v === "") return "{missing}";
    return encodeURIComponent(v).replace(/\*/g, "%2A");
  }) as RouteScope;
}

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

/** The segments of a template made only of literals and whole `:param` segments, or null. */
function plainSegments(path: string): string[] | null {
  if (!path.startsWith("/")) return null;
  const segments = path.split("/").slice(1);
  return segments.every((s) => /^(:[A-Za-z_]\w*|[\w.~-]*)$/.test(s)) ? segments : null;
}

// ─── Builder del Router ────────────────────────────────────────────────────────

export class ZenithRouter {
  private readonly routes: RouteDefinition[] = [];

  /**
   * @param isEnabled Runtime state of features (runtime-features.ts); without it every route is on.
   * @param maxBodyBytes Largest request body a route reads unless it declares its own (body-limit.ts).
   */
  /**
   * @param gates The request gates of the composed pieces (gates.ts), read once on the first request.
   */
  constructor(
    private readonly isEnabled: (feature: string) => boolean = () => true,
    private readonly maxBodyBytes: number = DEFAULT_MAX_BODY_BYTES,
    private readonly gates: () => RequestGate[] = () => [],
  ) {}

  private gateList?: RequestGate[];
  /** Routes by number of segments and first segment, in mounting order; rebuilt after a route is added. */
  private index?: { byStart: Map<string, RouteDefinition[]>; firsts: Set<string> };

  on(
    method: HttpMethod | "*",
    path: string,
    handler: RouteHandler,
    access: RouteAccess = "master",
    scope?: RouteScope,
    feature?: string,
    maxBodyBytes?: BodyLimit,
    opts: {
      appIdOptional?: boolean;
      inbound?: InboundSpec;
      readOnly?: RouteReadOnly;
      custom?: boolean;
    } = {},
  ): this {
    if (!["public", "user", "master"].includes(access)) {
      throw new Error(`route ${method} ${path}: unknown access ${JSON.stringify(access)}`);
    }
    // A streamed upload keeps its own limit however it is mounted (body-limit.ts).
    const bodyLimit = declaredBodyLimit(method, path, maxBodyBytes);
    if (opts.inbound) {
      // An inbound route verifies its own caller from the body, so it is public and its body is read here.
      if (
        access !== "public" || bodyLimit === "own" || typeof opts.inbound.tenantFrom !== "function"
      ) {
        throw new Error(
          `route ${method} ${path}: an inbound route is public, reads a bounded body and has tenantFrom`,
        );
      }
    }
    this.index = undefined;
    this.routes.push({
      method,
      segments: plainSegments(path),
      pattern: new URLPattern({ pathname: path }),
      handler,
      access,
      ...(scope ? { scope } : {}),
      ...(feature ? { feature } : {}),
      ...(bodyLimit !== undefined ? { maxBodyBytes: bodyLimit } : {}),
      // A webhook sender (GitHub, Gitea, Shopify) cannot send the app header: the route serves the server's app.
      ...(opts.appIdOptional || opts.inbound ? { appIdOptional: true } : {}),
      ...(opts.inbound ? { inbound: opts.inbound } : {}),
      ...(opts.readOnly !== undefined ? { readOnly: opts.readOnly } : {}),
      ...(opts.custom ? { custom: true } : {}),
    });
    return this;
  }

  /** What is mounted: method, path and access of every route, in order. */
  list(): Array<
    {
      method: HttpMethod | "*";
      path: string;
      access: RouteAccess;
      scope?: RouteScope;
      readOnly?: RouteReadOnly;
    }
  > {
    return this.routes.map((r) => ({
      method: r.method,
      path: r.pattern.pathname,
      access: r.access,
      ...(r.scope ? { scope: r.scope } : {}),
      ...(r.readOnly !== undefined ? { readOnly: r.readOnly } : {}),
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
      // POST /users is the signup; /users/me and /users/me/roles are routes of their own.
      if (
        (pathname === "/users" && method === "POST") || pathname === "/users/me" ||
        pathname === "/users/me/roles"
      ) return pathname;
      return pathname.replace("/users", "/classes/_User");
    }
    if (pathname.startsWith("/installations")) {
      return pathname.replace("/installations", "/classes/_Installation");
    }
    return pathname;
  }

  /**
   * The routes that may serve `path`, in mounting order. It only leaves out routes that cannot match (another number
   * of segments, or another literal): URLPattern still decides. Trying every pattern took 40 % of the CPU of a read.
   */
  private candidates(path: string): { routes: readonly RouteDefinition[]; asked: string[] | null } {
    // Anything URLPattern could normalize before comparing goes through the whole list.
    if (!/^\/[\w.~%!$&'()*+,;=:@/-]*$/.test(path) || /(^|\/)(\.|%2e){1,2}(\/|$)/i.test(path)) {
      return { routes: this.routes, asked: null };
    }
    const asked = path.split("/").slice(1);
    const index = this.index ??= {
      byStart: new Map(),
      firsts: new Set(this.routes.flatMap((r) => r.segments ? [r.segments[0]] : [])),
    };
    // Unknown first segments share one entry, so what a scanner tries does not fill the memory.
    const first = index.firsts.has(asked[0]) ? asked[0] : "";
    // The longest template has fewer segments than this; longer paths share one entry too.
    const count = Math.min(asked.length, 32);
    const key = `${count}/${first}`;
    let routes = index.byStart.get(key);
    if (!routes) {
      routes = this.routes.filter(({ segments }) =>
        !segments || segments.length >= 32 ||
        (segments.length === asked.length && (segments[0] === first || segments[0].startsWith(":")))
      );
      index.byStart.set(key, routes);
    }
    return { routes, asked };
  }

  /** The first enabled route for this method and pathname, with its match. */
  private resolve(method: string, pathname: string) {
    const path = ZenithRouter.aliased(method, pathname);
    const { routes, asked } = this.candidates(path);
    for (const route of routes) {
      if (route.method !== "*" && route.method !== method) continue;
      if (asked && route.segments?.some((s, i) => !s.startsWith(":") && s !== asked[i])) continue;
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
   * Whether the route of this request is an inbound route (core/inbound.ts). The server does not rewrite its body
   * as a Parse JS SDK request: the route needs it as it came, and its own body limit applies.
   */
  isInbound(method: string, pathname: string): boolean {
    return this.resolve(method, pathname)?.route.inbound !== undefined;
  }

  /** Whether the route of this request lets clients omit the app header (an MCP client sends only Authorization). */
  appIdOptional(method: string, pathname: string): boolean {
    return this.resolve(method, pathname)?.route.appIdOptional === true;
  }

  /**
   * Retorna un RouteHandler unificado compatible con el pipeline.
   * Se registrarán primero las rutas más específicas.
   */
  dispatch(): RouteHandler {
    return async (req: Request, ctx: ZenithRequestContext): Promise<Response> => {
      const url = new URL(req.url);
      // Parse signs up on `POST /classes/_User` too: the Dart SDK does. The master key writes the class itself there,
      // and an API key needs the scopes of the class.
      const signUp = req.method === "POST" && url.pathname === SIGN_UP_CLASS_PATH &&
        !isMaster(ctx) &&
        !ctx.apiKey;
      const found = (signUp ? this.resolve("POST", "/users") : undefined) ??
        this.resolve(req.method, url.pathname);
      if (found) {
        const { route, match } = found;
        const started = performance.now();
        const gates = this.gateList ??= this.gates();
        const params = (match.pathname.groups ?? {}) as Record<string, string>;
        const principal = principalOf(ctx);
        const enrichedCtx: Record<string, unknown> = {
          ...ctx,
          params,
          ...callerFields(ctx),
          ...(principal ? { principal, actor: actorOf(principal) } : {}),
        };
        const g: GateContext = {
          req,
          ctx: enrichedCtx,
          route: {
            method: req.method,
            path: route.pattern.pathname,
            access: route.access,
            ...(route.inbound ? { app: route.inbound.app } : {}),
          },
          ...(route.pattern.pathname.startsWith("/functions/") && params.functionName
            ? { functionName: decoded(params.functionName) }
            : {}),
        };
        const finish = (res: Response): Response => {
          if (gates.length) {
            runAfter(gates, g, {
              status: res.status,
              result: classify(res.status, enrichedCtx.outcome),
              durationMs: performance.now() - started,
            });
          }
          return res;
        };
        const refusal = denied(route.access, ctx, scopeFor(route.scope, params));
        if (refusal) return finish(refusal);
        if (ctx.readOnly && !readOnlyServes(route.readOnly)) {
          return finish(
            readOnlyRefusal(`${req.method} ${route.pattern.pathname}`).toResponse(),
          );
        }
        let read: Request | undefined;
        if (route.inbound) {
          // An inbound route (core/inbound.ts): the caller's own credentials do not count, only what the route
          // verifies from the request. The body is read first, since the verification needs it.
          for (const k of INBOUND_DROPPED_CONTEXT) delete enrichedCtx[k as string];
          enrichedCtx.master = false;
          try {
            read = await withRawBody(
              await withBodyLimit(req, route.maxBodyBytes ?? this.maxBodyBytes),
            );
          } catch (e) {
            runAfter(gates, g, { status: 413, result: "error", durationMs: 0 });
            throw e;
          }
          // tenantFrom runs in the request's app and as nobody (no session): Zen.DB reads the right app, and
          // Zen.Cloud.run there is a request's call, not a job's. It gets a copy, so the handler can read the body.
          const inbound = route.inbound;
          const verify = cloneWithRawBody(read as RequestWithRawBody);
          // The leave to name a customer (Vault forTenant) is a grant in tenantFrom's ctx, not an ambient flag:
          // calls, triggers and timers tenantFrom starts do not inherit it, and it closes when tenantFrom returns.
          const grant = openTenantGrant();
          let answer: unknown;
          try {
            answer = await zenithContext.run(
              { appId: ctx.appId, inboundUnverified: true },
              () => inbound.tenantFrom(verify, { ...enrichedCtx, tenantGrant: grant.grant }),
            );
          } finally {
            grant.close();
          }
          const who = inboundIdentity(answer);
          if (!who) {
            return finish(
              new Response(
                JSON.stringify({ code: 209, error: "The request could not be verified." }),
                { status: 401, headers: { "Content-Type": "application/json" } },
              ),
            );
          }
          const principal: ZenithPrincipal = {
            kind: "inbound",
            app: route.inbound.app,
            tenantId: who.tenantId,
          };
          enrichedCtx.tenantId = who.tenantId;
          enrichedCtx.principal = principal;
          enrichedCtx.actor = actorOf(principal);
          enrichedCtx.inbound = {
            app: route.inbound.app,
            tenantId: who.tenantId,
            context: who.context ?? {},
          };
        }
        // Gates (licenses, quotas) run after the route's access: they can refuse, never open.
        if (gates.length) {
          const cut = await runBefore(gates, g);
          if (cut) return finish(cut);
        }
        // An inbound route runs only under a license in force of its app: without one (or without the licenses
        // piece, which grants it) it is refused, never served unlicensed.
        if (
          route.inbound &&
          (enrichedCtx.license as { app?: string } | undefined)?.app !== route.inbound.app
        ) {
          return finish(
            forbidden(`license required: ${route.inbound.app}`, "license_required"),
          );
        }
        try {
          // Read the body up to the route's limit before the handler sees it: a 413 (code 116) past it.
          const bounded = read ?? await withBodyLimit(req, route.maxBodyBytes ?? this.maxBodyBytes);
          // Cloud Code reached from this request (functions, triggers, Zen.DB) sees its app and its user; never the
          // master key, which a Cloud Code query asks for with useMasterKey (core/context.ts).
          const answer = await zenithContext.run(
            {
              appId: ctx.appId,
              // An inbound route dropped the caller's session: Cloud Code it reaches runs as nobody.
              auth: route.inbound ? undefined : ctx.auth,
              device: deviceOf(req.headers.get("user-agent"), ctx.clientVersion),
              client: { ip: ctx.clientIp, source: ctx.clientIpSource },
              // The customer and principal after the gates, so Zen.Cloud.run keeps them. Never a master
              // principal: Cloud Code does not inherit the master key.
              ...(typeof enrichedCtx.tenantId === "string"
                ? { tenantId: enrichedCtx.tenantId }
                : {}),
              ...(enrichedCtx.principal &&
                  (enrichedCtx.principal as ZenithPrincipal).kind !== "master"
                ? { principal: enrichedCtx.principal as ZenithPrincipal }
                : {}),
            },
            () => route.handler(bounded, enrichedCtx as unknown as ZenithRequestContext),
          );
          return finish(ctx.readOnly ? await readOnlyResponse(answer, route.readOnly) : answer);
        } catch (e) {
          if (gates.length) {
            runAfter(gates, g, {
              status: 500,
              result: "error",
              durationMs: performance.now() - started,
            });
          }
          throw e;
        }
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
    {
      method: HttpMethod;
      path: string;
      handler: RouteHandler;
      access: RouteAccess;
      scope?: RouteScope;
    }
  > = [],
  opts: { maxBodyBytes?: number } = {},
): ZenithRouter {
  const features = (deps.traits || deps)[RUNTIME_FEATURES_CAPABILITY] as
    | RuntimeFeatures
    | undefined;
  const router = new ZenithRouter(
    features ? (id) => features.isEnabled(id) : undefined,
    opts.maxBodyBytes,
    () => collectGates(deps.traits || deps),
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
    for (const r of engineRoutes) router.on(r.method, r.path, r.handler, r.access, r.scope);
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
      {
        appIdOptional: route.appIdOptional === true,
        ...(route.inbound ? { inbound: route.inbound as InboundSpec } : {}),
        ...(route.readOnly !== undefined ? { readOnly: route.readOnly } : {}),
        custom: provider === CUSTOM_ROUTES_CAPABILITY,
      },
    );
    mounted.set(provider, (mounted.get(provider) ?? 0) + 1);
  }
  mountExtra();
  for (const [provider, n] of mounted) {
    console.log(`[Router] Mounting ${n} routes from capability: ${provider}`);
  }

  return router;
}
