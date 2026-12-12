/**
 * @module @zenith/security/permissions
 *
 * Role-based permissions (RBAC). A `_Role` carries `permissions`: names like `apps:publish` or `tenants:manage`,
 * where `*` is everything, `apps:*` every permission of `apps`, and `*:read` every read. Pieces ask for a
 * permission, never for a role name, so an operator can create roles of their own from the admin dashboard.
 *
 * - **Catalogue.** Each piece declares the permissions it checks ({@link registerPermissions}); the dashboard offers
 *   those. A role may only hold known permissions or patterns.
 * - **Base roles** ({@link BASE_ROLES}) are created when missing, the industry's usual six. `superadmin` is always `*`
 *   and only the master key grants it; the others can be edited.
 * - **No escalation.** Whoever manages roles can only create, edit or hand out roles whose permissions they hold
 *   themselves ({@link covers}).
 */

/** The role that holds every permission; only the master key grants it. */
export const SUPERADMIN = "superadmin";

export interface PermissionInfo {
  readonly name: string;
  readonly description: string;
}

const catalogue = new Map<string, PermissionInfo>();

/** Pieces declare the permissions they check, for the dashboard and for validating roles. */
export function registerPermissions(list: readonly PermissionInfo[]): void {
  for (const p of list) catalogue.set(p.name, p);
}

/** Every declared permission, sorted by name. */
export function permissionCatalogue(): PermissionInfo[] {
  return [...catalogue.values()].sort((a, b) => a.name.localeCompare(b.name));
}

registerPermissions([
  { name: "tenants:read", description: "Ver clientes y sus miembros" },
  {
    name: "tenants:manage",
    description: "Crear, cambiar y suspender clientes; añadir y quitar miembros",
  },
  { name: "licenses:read", description: "Ver licencias y el catálogo de micro-apps" },
  { name: "licenses:manage", description: "Dar, cambiar, suspender y revocar licencias" },
  {
    name: "plans:manage",
    description:
      "Cambiar los límites de los planes y dar licencias ilimitadas (o con límites en null). Por defecto, solo superadmin.",
  },
  { name: "usage:read", description: "Ver el consumo y descargar el CSV de facturación" },
  { name: "users:read", description: "Buscar y ver usuarios" },
  { name: "users:manage", description: "Gestionar usuarios" },
  { name: "roles:read", description: "Ver roles, sus permisos y sus usuarios" },
  {
    name: "roles:manage",
    description: "Crear y editar roles y asignarlos (solo con permisos que uno tiene)",
  },
]);

/** The six base roles and their permissions. */
export const BASE_ROLES: ReadonlyArray<
  { name: string; description: string; permissions: string[] }
> = [
  { name: SUPERADMIN, description: "Todo. Solo lo da la master key.", permissions: ["*"] },
  {
    name: "admin",
    description: "Todo salvo gestionar superadministradores.",
    permissions: [
      "tenants:*",
      "licenses:*",
      "usage:read",
      "users:*",
      "devices:*",
      "apps:*",
      "roles:read",
      "roles:manage",
    ],
  },
  {
    name: "developer",
    description: "Publica apps y releases en el catálogo.",
    permissions: ["apps:read", "apps:publish"],
  },
  {
    name: "support",
    description: "Atiende a clientes: ve clientes, usuarios y equipos, y actualiza equipos.",
    permissions: ["tenants:read", "users:read", "devices:read", "devices:manage"],
  },
  {
    name: "billing",
    description: "Licencias y consumo.",
    permissions: ["licenses:*", "usage:read", "tenants:read"],
  },
  { name: "viewer", description: "Solo lectura.", permissions: ["*:read"] },
];

const PERMISSION = /^(\*|\*:[a-z][a-z0-9-]*|[a-z][a-z0-9-]*:(\*|[a-z][a-z0-9-]*))$/;

/**
 * Permissions only `*` (superadmin), the exact name or their own namespace (`plans:*`) give: a pattern like
 * `*:manage` does not, so a role that manages everything else does not lift caps.
 */
export const EXPLICIT_PERMISSIONS: ReadonlySet<string> = new Set(["plans:manage"]);

/** Whether `granted` (one permission or pattern) gives `wanted`. */
export function grants(granted: string, wanted: string): boolean {
  if (granted === "*" || granted === wanted) return true;
  if (EXPLICIT_PERMISSIONS.has(wanted) && granted.startsWith("*:")) return false;
  const [gNs, gAct] = granted.split(":");
  const [wNs, wAct] = wanted.split(":");
  return (gAct === "*" && gNs === wNs) || (gNs === "*" && gAct === wAct);
}

/** Whether any of `held` gives `wanted`. */
export const can = (held: readonly string[], wanted: string): boolean =>
  held.some((g) => grants(g, wanted));

/**
 * Whether `held` covers everything `asked` gives: no role may be created, edited or handed out by someone with fewer
 * permissions. A pattern is covered when the holder has the same pattern or a wider one.
 */
export function covers(held: readonly string[], asked: readonly string[]): boolean {
  return asked.every((a) => {
    if (can(held, a)) return true; // a concrete permission, or a pattern equal to one held
    if (a === "*") return held.includes("*");
    const [ns, act] = a.split(":");
    if (act === "*") return held.includes("*") || held.includes(`${ns}:*`);
    if (ns === "*") return held.includes("*") || held.includes(`*:${act}`);
    return false;
  });
}

/** A role's permissions as stored: known names or valid patterns, deduplicated. Throws on anything else. */
export function validPermissions(list: unknown): string[] {
  if (!Array.isArray(list) || list.length > 200) {
    throw new Error("permissions: a list of at most 200 names.");
  }
  const out = new Set<string>();
  for (const p of list) {
    if (typeof p !== "string" || !PERMISSION.test(p)) {
      throw new Error(`permissions: ${JSON.stringify(p)} is not valid.`);
    }
    const known = p.includes("*") || catalogue.has(p);
    if (!known) throw new Error(`permissions: ${p} is not a declared permission.`);
    out.add(p);
  }
  return [...out];
}
