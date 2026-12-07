/**
 * @module @zenith/traits/rbac
 *
 * Permissions of `_Role`s (security/permissions.ts): what a set of role names may do, read from each role's
 * `permissions` field and cached until a role changes. At start it creates the base roles that are missing and gives
 * the base permissions to a base role that has none yet (a role created before RBAC); it never overwrites
 * permissions an operator edited, except `superadmin`, which is always `*`.
 *
 * Without this piece every check fails closed: only `superadmin` passes.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { BASE_ROLES, can, permissionCatalogue, SUPERADMIN } from "../../security/permissions.ts";
import { invalidateRoleCaches, roleCacheGeneration } from "../../security/roles.ts";

type Doc = Record<string, any>;
const CACHE_MS = 30_000;

/** The permissions of `roles`, with this piece or without it (then only superadmin holds any). */
export async function permissionsFor(
  caps: Record<string, any>,
  roles: readonly string[],
): Promise<string[]> {
  if (roles.includes(SUPERADMIN)) return ["*"];
  return (await caps["permissions"]?.of?.(roles).catch(() => [])) ?? [];
}

export const RbacTrait = createTraitDescriptor({
  name: "ZenithRbac",
  provides: ["permissions"],
  consumes: ["db"],
  summary: "Roles con permisos (RBAC): roles base y personalizados",
  create: (deps: Record<string, any>) => {
    const caps = (deps.traits ?? deps) as Record<string, any>;
    const db = () => caps["db"];
    let cache = new Map<string, string[]>();
    let cacheGen = -1;
    let cacheAt = 0;

    const of = async (roles: readonly string[]): Promise<string[]> => {
      if (roles.includes(SUPERADMIN)) return ["*"];
      if (!roles.length) return [];
      if (cacheGen !== roleCacheGeneration() || Date.now() - cacheAt > CACHE_MS) {
        cache = new Map();
        cacheGen = roleCacheGeneration();
        cacheAt = Date.now();
      }
      const out = new Set<string>();
      const missing = roles.filter((r) => !cache.has(r));
      if (missing.length) {
        // Every role at once: few documents, and no query operator the database layers do not all share.
        const docs: Doc[] = await db().find("_Role", {}, { limit: 1000 });
        for (const r of missing) {
          const d = docs.find((x) => x.name === r);
          cache.set(r, Array.isArray(d?.permissions) ? d.permissions.map(String) : []);
        }
      }
      for (const r of roles) for (const p of cache.get(r) ?? []) out.add(p);
      return [...out];
    };

    const seed = async () => {
      const d = db();
      if (!d) return;
      for (const base of BASE_ROLES) {
        try {
          const existing: Doc | null = await d.findOne("_Role", { name: base.name });
          if (!existing) {
            await d.create("_Role", {
              name: base.name,
              ACL: {},
              permissions: base.permissions,
              description: base.description,
              base: true,
            });
          } else if (base.name === SUPERADMIN || !Array.isArray(existing.permissions)) {
            await d.update("_Role", existing.objectId, {
              permissions: base.permissions,
              description: existing.description ?? base.description,
              base: true,
            });
          }
        } catch (e) {
          console.warn(`[rbac] base role ${base.name}: ${(e as Error).message}`);
        }
      }
      invalidateRoleCaches();
    };

    return {
      permissions: {
        of,
        can: async (roles: readonly string[], wanted: string) => can(await of(roles), wanted),
        catalogue: permissionCatalogue,
        baseRoles: () => BASE_ROLES,
        seed,
        startBackground: seed,
      },
    };
  },
});
