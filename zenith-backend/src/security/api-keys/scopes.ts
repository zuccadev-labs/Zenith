/**
 * @module @zenith/security/api-keys/scopes
 *
 * Jerarquía de scopes y función de verificación.
 *
 * Modelo (estilo OAuth + Stripe):
 *   - `*` concede TODO (super admin)
 *   - `recurso:*` concede TODAS las ops de un recurso
 *   - `recurso:accion` concede una op específica
 *
 * El wildcard `*` también cubre wildcards de recurso:
 *   - hasScope(["*"], "data:read")        → true
 *   - hasScope(["data:*"], "data:read")  → true
 *   - hasScope(["data:read"], "data:read")→ true
 *   - hasScope(["data:read"], "data:write")→ false
 *
 * Solo los scopes de HIERARCHICAL_SCOPES cubren sus subniveles (`jobs:invoke` cubre `jobs:invoke:nightly`), no al
 * revés; un `data` suelto no cubre `data:delete`:
 *   - hasScope(["jobs:invoke"], "jobs:invoke:nightly") → true
 *   - hasScope(["jobs:invoke:nightly"], "jobs:invoke") → false
 *
 * `functions:invoke:<pattern>` limits a key to some Cloud Code functions: a function name, or a name prefix ending in
 * `*` (`functions:invoke:inv_*`). The `*` is only a trailing prefix marker, never a wildcard on its own:
 *   - hasScope(["functions:invoke"], "functions:invoke:inv_list")       → true
 *   - hasScope(["functions:invoke:inv_*"], "functions:invoke:inv_list") → true
 *   - hasScope(["functions:invoke:inv_*"], "functions:invoke:crm_list") → false
 *   - hasScope(["functions:invoke:inv_list"], "functions:invoke:inv_listAll") → false
 */

import type { ApiKeyPrefix, ApiKeyScope } from "./types.ts";

/** Scopes whose sub-levels they cover (`jobs:invoke` covers `jobs:invoke:<job>`). No other scope does. */
export const HIERARCHICAL_SCOPES: ReadonlySet<string> = new Set([
  "jobs:invoke",
  "functions:invoke",
]);

/** Every scope a key may hold, besides `jobs:invoke:<job>` and `functions:invoke:<pattern>`. */
export const KNOWN_SCOPES: ReadonlySet<string> = new Set([
  "*",
  "admin:*",
  "admin:read",
  "admin:write",
  "data:*",
  "data:read",
  "data:write",
  "data:create",
  "data:delete",
  "data:subscribe",
  "users:*",
  "users:read",
  "users:write",
  "functions:*",
  "functions:invoke",
  "functions:deploy",
  "files:*",
  "files:read",
  "files:write",
  "files:delete",
  "push:*",
  "push:send",
  "analytics:read",
  "webhooks:*",
  "webhooks:read",
  "webhooks:write",
  "tenant:admin",
  "jobs:*",
  "jobs:invoke",
  "keys:*",
  "keys:manage",
]);

/** A job's own scope: letters, digits, `_`, `.`, `-` and `%` (route parameters are percent-encoded). */
const JOB_SCOPE = /^jobs:invoke:[A-Za-z0-9_.%-]{1,128}$/;

/**
 * A function's own scope: `functions:invoke:<name>`, or `functions:invoke:<prefix>*` for every function whose name
 * starts with `<prefix>`. The prefix is never empty (`functions:invoke:*` is refused: `functions:invoke` says that)
 * and `*` only ends it.
 */
const FUNCTION_SCOPE = /^functions:invoke:[A-Za-z0-9_.-]{1,128}\*?$/;

/** The scope an API key needs to run the Cloud Code function `name` (`functions:invoke` covers them all). */
export function functionScope(name: string): ApiKeyScope {
  return `functions:invoke:${name}` as ApiKeyScope;
}

/**
 * Whether `scopes` let a key run at least one function (`functions:invoke`, a `functions:invoke:<pattern>`,
 * `functions:*` or `*`): the door of an endpoint that lists or runs functions, each of which checks its own scope.
 */
export function invokesSomeFunction(scopes: readonly string[]): boolean {
  return hasScope(scopes as ApiKeyScope[], "functions:invoke") ||
    scopes.some((s) => FUNCTION_SCOPE.test(s));
}

/** Whether `scope` is one a key may hold; the first unknown one of `scopes`, or undefined. */
export function unknownScope(scopes: readonly string[]): string | undefined {
  return scopes.find((s) => !KNOWN_SCOPES.has(s) && !JOB_SCOPE.test(s) && !FUNCTION_SCOPE.test(s));
}

/**
 * Whether the granted `functions:invoke:<prefix>*` covers `required`: the scope of a function whose name starts
 * with the prefix, or a narrower pattern. Only a well-formed pattern counts; anything else covers nothing.
 */
function functionPatternCovers(granted: string, required: string): boolean {
  if (!granted.endsWith("*") || !FUNCTION_SCOPE.test(granted)) return false;
  return required.startsWith(granted.slice(0, -1));
}

/**
 * Verifica si un set de scopes concedidos cubre un scope requerido.
 */
export function hasScope(granted: readonly ApiKeyScope[], required: ApiKeyScope): boolean {
  for (const g of granted) {
    if (g === "*") return true;
    if (g === required) return true;
    // Only a scope documented as hierarchical covers its sub-levels (`jobs:invoke` → `jobs:invoke:<job>`). For any
    // other scope a bare `data` must never read as `data:delete`.
    if (HIERARCHICAL_SCOPES.has(g) && required.startsWith(g + ":")) return true;
    if (g.startsWith("functions:invoke:")) {
      if (functionPatternCovers(g, required)) return true;
      continue;
    }
    if (g.endsWith(":*")) {
      const resource = g.slice(0, -2);
      if (required.startsWith(resource + ":") || required === resource) return true;
    }
  }
  return false;
}

/**
 * Verifica múltiples scopes requeridos (AND lógico).
 */
export function hasAllScopes(
  granted: readonly ApiKeyScope[],
  required: readonly ApiKeyScope[],
): boolean {
  return required.every((r) => hasScope(granted, r));
}

/**
 * Verifica múltiples scopes requeridos (OR lógico).
 */
export function hasAnyScope(
  granted: readonly ApiKeyScope[],
  required: readonly ApiKeyScope[],
): boolean {
  return required.some((r) => hasScope(granted, r));
}

/**
 * Normaliza y deduplica un set de scopes. Si se incluye un wildcard
 * más específico junto con `*`, se queda solo con `*`.
 */
export function normalizeScopes(scopes: readonly ApiKeyScope[]): ApiKeyScope[] {
  const set = new Set(scopes);
  if (set.has("*")) return ["*"];
  // Si hay wildcards de recurso, se pueden quitar los específicos
  const wildcards = [...set].filter((s) => s.endsWith(":*"));
  for (const w of wildcards) {
    const resource = w.slice(0, -2);
    for (const specific of [...set]) {
      if (specific !== w && specific.startsWith(resource + ":")) {
        set.delete(specific);
      }
    }
  }
  return [...set];
}

/**
 * Default scopes seguros para cada tipo de key.
 */
export const DEFAULT_SCOPES: Record<ApiKeyPrefix, ApiKeyScope[]> = {
  // Server key: control total del backend (CRUD, users, functions)
  sk: [
    "data:read",
    "data:write",
    "data:create",
    "data:delete",
    "users:read",
    "users:write",
    "files:read",
    "files:write",
    "files:delete",
    "functions:invoke",
    "functions:deploy",
    "push:send",
    "analytics:read",
  ],
  // Publishable key: solo lectura (clientes públicos / SDK)
  pk: [
    "data:read",
    "users:read",
    "files:read",
    "analytics:read",
  ],
  // Restricted key: un solo scope (configurable, default analytics:read)
  rk: [
    "analytics:read",
  ],
  // Device key: no defaults; the device flow gives it its micro-app's functions (tenant.trait.ts, deviceKeys).
  dk: [],
};

/**
 * Rate limits por defecto (requests/min) para cada tipo.
 */
export const DEFAULT_RATE_LIMITS: Record<ApiKeyPrefix, number> = {
  sk: 1000,
  pk: 6000, // cliente público: alto volumen pero solo lectura
  rk: 60, // restricted: bajo
  dk: 600, // a person's device (a CLI, a laptop)
};

/**
 * The scope an API key needs to open LiveQuery subscriptions without a user session (an agent listening for
 * changes). `data:*` and `*` cover it; `data:read` does not: a key opts in to holding sockets open.
 */
export const DATA_SUBSCRIBE_SCOPE = "data:subscribe";

/** The data operations an API key may be scoped to. */
export type DataOperation = "read" | "create" | "write" | "delete";

/**
 * The scope an API key needs for `op` on `className`: `users:*` for `_User`, `data:*` for the rest.
 * Updates and increments are `write`; `create` and `delete` are separate so a key can add without erasing.
 */
export function dataScope(op: DataOperation, className: string): ApiKeyScope {
  if (className === "_User") return op === "read" ? "users:read" : "users:write";
  return `data:${op}`;
}

/**
 * Why the request's API key may not do what needs `scope`, or null if it may (or no API key is
 * involved: sessions and the master key are governed by ACL/CLP and `access`, not by key scopes).
 * When a session and a key arrive together, the key still limits the request.
 */
export function missingKeyScope(
  ctx: { apiKey?: { scopes: readonly string[] } },
  scope: ApiKeyScope,
): string | null {
  if (!ctx.apiKey) return null;
  return hasScope(ctx.apiKey.scopes as ApiKeyScope[], scope)
    ? null
    : `This API key lacks the scope ${scope}.`;
}

/** The scope that lets an API key manage the app's own API keys (`/zen/api-keys`, ADR-024). */
export const KEYS_MANAGE_SCOPE = "keys:manage";

/**
 * Whether a key's scopes let it manage keys: `keys:manage` or `keys:*`, named explicitly. Scope `*` does not count:
 * an unrestricted key still cannot mint keys (ADR-015).
 */
export function managesKeys(scopes: readonly string[]): boolean {
  return scopes.includes(KEYS_MANAGE_SCOPE) || scopes.includes("keys:*");
}

/**
 * Whether a scope, once granted, would cover key management (`keys:manage`, `keys:*` or `*`). A key minted by
 * another key never gets one: delegation stops at one level.
 */
export function grantsKeyManagement(scope: string): boolean {
  return hasScope([scope as ApiKeyScope], KEYS_MANAGE_SCOPE);
}

/** The scope that lets an API key run Cloud Code jobs; `jobs:invoke:<job>` limits it to that job. */
export const JOBS_INVOKE_SCOPE = "jobs:invoke";
