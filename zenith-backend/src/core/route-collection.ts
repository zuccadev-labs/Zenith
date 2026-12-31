/**
 * @module @zenith/core/route-collection
 *
 * The one rule for "which routes does this engine serve". The router mounts what this returns and
 * the OpenAPI generator documents the same list, so the spec cannot drift from the server.
 *
 * A trait exposes routes under any capability whose key contains "routes" (`crud-routes`,
 * `user_routes`, `routes`…). Routes outside traits (`/health`, `/zen/api-keys`) are listed here
 * and in `security/api-keys/routes.ts`, and both the router and the generator take them from there.
 */

import type { ApiKeyScope } from "../security/api-keys/types.ts";
import type { InboundSpec } from "./inbound.ts";
import type { RouteReadOnly } from "../security/read-only.ts";

/** Who may call a route. Unset means "master": closed unless the trait opens it. */
export type RouteAccess = "public" | "user" | "master";

/**
 * What an API key needs to call a `user` route: one scope (`data:read`…), or "per-operation" when
 * the handler checks each operation itself (/batch). A `user` route without it rejects API keys.
 */
export type RouteScope = ApiKeyScope | "per-operation";

/** A route as traits declare it. `handler` is absent only in spec-only entries. */
export interface TraitRoute {
  method: string;
  path: string;
  access?: RouteAccess;
  scope?: RouteScope;
  handler?: unknown;
  /** Largest body the route reads, if not the server's `maxBodyBytes`; `"own"` when its handler bounds it. */
  maxBodyBytes?: number | "own";
  /**
   * The route serves clients that cannot send `X-Parse-Application-Id` (an MCP client, RFC 9728 discovery): without
   * the header, the request is the server's app. Access is still the route's.
   */
  appIdOptional?: boolean;
  /**
   * Whether read-only master access reaches the route (security/read-only.ts). Unset, only a `GET` that is not
   * `master` is served; a route that writes nothing and answers no secrets declares `true`.
   */
  readOnly?: RouteReadOnly;
  /** An inbound route of a micro-app: verified by `tenantFrom`, licensed and metered (core/inbound.ts). */
  inbound?: InboundSpec;
  _openapi?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Whether a capability key holds routes. */
export function isRoutesKey(key: string): boolean {
  return key.toLowerCase().includes("routes");
}

function isRoute(r: unknown): r is TraitRoute {
  if (!r || typeof r !== "object") return false;
  const o = r as Record<string, unknown>;
  return typeof o.method === "string" && typeof o.path === "string";
}

/**
 * The capability of the routes Cloud Code defines (`Zen.API.defineRoute`, the cloud trait's `express`). They come
 * last: the router serves the first match, so an app route never shadows one of the engine's.
 */
export const CUSTOM_ROUTES_CAPABILITY = "custom-routes";

/** Routes whose pattern would take requests of others (`/events/:eventName`): after everything, the app's included. */
export const FALLBACK_ROUTES_CAPABILITY = "fallback-routes";

/** Every route the composed traits expose, with the capability it came from (Cloud Code's and the fallbacks last). */
export function collectTraitRoutes(
  traits: Record<string, unknown>,
): Array<{ provider: string; route: TraitRoute }> {
  const out: Array<{ provider: string; route: TraitRoute }> = [];
  const last: Array<{ provider: string; route: TraitRoute }> = [];
  const fallback: Array<{ provider: string; route: TraitRoute }> = [];
  for (const [key, given] of Object.entries(traits)) {
    // Cloud Code's are a function: they depend on the app, and are defined after the engine is composed.
    const value = key === CUSTOM_ROUTES_CAPABILITY && typeof given === "function" ? given() : given;
    if (!isRoutesKey(key) || !Array.isArray(value)) continue;
    const into = key === CUSTOM_ROUTES_CAPABILITY
      ? last
      : key === FALLBACK_ROUTES_CAPABILITY
      ? fallback
      : out;
    for (const route of value) if (isRoute(route)) into.push({ provider: key, route });
  }
  return [...out, ...last, ...fallback];
}

/** `GET /health`, mounted by the router itself. */
export const HEALTH_ROUTE: TraitRoute = {
  method: "GET",
  path: "/health",
  readOnly: true,
  access: "public",
  _openapi: {
    tag: "Meta",
    summary: "Health check",
    answers: {
      "200": {
        description: "The server is up",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                status: { type: "string" },
                runtime: { type: "string" },
                name: { type: "string" },
              },
              required: ["status", "runtime", "name"],
            },
          },
        },
      },
    },
  },
};

/** Whether a trait already serves `GET /health` (then the router does not mount {@link HEALTH_ROUTE}). */
export function hasTraitHealthRoute(routes: Array<{ route: TraitRoute }>): boolean {
  return routes.some(({ route }) =>
    route.method.toUpperCase() === "GET" && route.path === HEALTH_ROUTE.path
  );
}
