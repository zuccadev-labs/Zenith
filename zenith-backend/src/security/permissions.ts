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

import { AppMap } from "../core/app-scope.ts";

/** The role that holds every permission; only the master key grants it. */
export const SUPERADMIN = "superadmin";

/** A permission of the catalogue, with what it allows. */
export interface PermissionInfo {
  /** The permission's name (`plans:manage`…). */
  readonly name: string;
  /** What it allows, for a panel. */
  readonly description: string;
}

const catalogue = new AppMap<string, PermissionInfo>();

/** Pieces declare the permissions they check, for the dashboard and for validating roles. Every app's. */
export function registerPermissions(list: readonly PermissionInfo[]): void {
  for (const p of list) catalogue.set(p.name, p, "");
}

/** Names cloud code declared ({@link declarePermissions}); every other entry of the catalogue comes from a piece. */
const declaredByCode = new AppMap<string, true>();
/** A concrete permission cloud code may declare: `area:action`, no pattern. */
const CODE_PERMISSION = /^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/;

/**
 * Cloud code declares the permissions its own functions check (`Zen.Permissions.declare`), so roles can hold them
 * and the dashboard offers them. Only concrete names (`area:action`); a name a piece declared is refused, so code
 * cannot redefine what a built-in permission means. Declaring a name again (a reload) replaces its description.
 * Throws on anything invalid, before changing the catalogue.
 */
export function declarePermissions(list: readonly PermissionInfo[]): void {
  if (!Array.isArray(list) || list.length > 100) {
    throw new Error("Zen.Permissions.declare: a list of at most 100 permissions.");
  }
  const clean: PermissionInfo[] = [];
  for (const p of list) {
    const name = (p as Partial<PermissionInfo>)?.name;
    const description = typeof p?.description === "string" ? p.description.trim() : "";
    if (typeof name !== "string" || !CODE_PERMISSION.test(name)) {
      throw new Error(
        `Zen.Permissions.declare: ${JSON.stringify(name)} is not a permission (area:action).`,
      );
    }
    if (!description || description.length > 200) {
      throw new Error(
        `Zen.Permissions.declare: ${name} needs a description of 1 to 200 characters.`,
      );
    }
    if (catalogue.has(name) && !declaredByCode.has(name)) {
      throw new Error(`Zen.Permissions.declare: ${name} is declared by a piece.`);
    }
    clean.push({ name, description });
  }
  for (const p of clean) {
    catalogue.set(p.name, p);
    declaredByCode.set(p.name, true);
  }
}

/** Every declared permission, sorted by name. */
export function permissionCatalogue(): PermissionInfo[] {
  return [...catalogue.values()].sort((a, b) => a.name.localeCompare(b.name));
}

registerPermissions([
  { name: "tenants:read", description: "Ver clientes y sus miembros" },
  {
    name: "tenants:manage",
    description: "Crear, cambiar, suspender y borrar clientes; añadir, invitar y quitar miembros",
  },
  {
    name: "licenses:read",
    description: "Ver licencias, suscripciones y el catálogo de micro-apps",
  },
  {
    name: "licenses:manage",
    description: "Dar, cambiar, suspender y revocar licencias; suscribir y cancelar",
  },
  {
    name: "payments:refund",
    description: "Devolver dinero de las facturas pagadas",
  },
  {
    name: "plans:manage",
    description:
      "Cambiar los límites de los planes y dar licencias ilimitadas (o con límites en null). Por defecto, solo superadmin.",
  },
  { name: "usage:read", description: "Ver el consumo y descargar el CSV de facturación" },
  { name: "users:read", description: "Buscar y ver usuarios" },
  { name: "users:manage", description: "Cerrar las sesiones de otra persona" },
  {
    name: "accounts:manage",
    description: "Crear cuentas, bloquearlas y borrarlas",
  },
  { name: "roles:read", description: "Ver roles, sus permisos y sus usuarios" },
  {
    name: "roles:manage",
    description: "Crear y editar roles y asignarlos (solo con permisos que uno tiene)",
  },
  {
    name: "audit:read",
    description:
      "Ver el registro de auditoría: qué hizo cada persona del equipo y desde qué dirección",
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
      "accounts:manage",
      "payments:refund",
      "devices:*",
      "apps:*",
      "cms:*",
      "crm:*",
      "erp:*",
      "employees:*",
      "automation:*",
      "push:read",
      "push:send",
      "community:*",
      "workspaces:*",
      "system:*",
      "logs:read",
      "roles:read",
      "roles:manage",
      "audit:read",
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
    permissions: ["licenses:*", "payments:refund", "usage:read", "tenants:read"],
  },
  { name: "viewer", description: "Solo lectura.", permissions: ["*:read"] },
];

const PERMISSION = /^(\*|\*:[a-z][a-z0-9-]*|[a-z][a-z0-9-]*:(\*|[a-z][a-z0-9-]*))$/;

/**
 * Permissions only `*` (superadmin), the exact name or their own namespace (`plans:*`) give: a pattern like
 * `*:manage` or `*:read` does not, so a role that manages everything else does not lift caps, nor one that sees
 * everything else sees salaries, what each person of the team does or the server's log.
 */
export const EXPLICIT_PERMISSIONS: ReadonlySet<string> = new Set([
  "plans:manage",
  "employees:read",
  "employees:manage",
  "audit:read",
  "logs:read",
  "push:send",
]);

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
