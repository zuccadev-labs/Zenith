/**
 * Parse Server-compatible ACL (Access Control List) and CLP (Class-Level Permissions) enforcement. Role inheritance, public read/write, per-user grants, master key bypass.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { invalidateRoleCaches, RoleResolver } from "../../security/roles.ts";

/**
 * @barrits-trait ZenithACL
 * @barrits-summary ZenithACL
 * @barrits-provides acl, aclEnforcer
 * @barrits-consumes db
 * @barrits-state roleCache
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const ACLTrait = createTraitDescriptor({
  name: "ZenithACL",
  provides: ["acl", "aclEnforcer"],
  consumes: ["db"],
  state: ["roleCache"],
  runtimes: ["deno"],
  summary:
    "Parse Server-compatible ACL (Access Control List) and CLP (Class-Level Permissions) enforcement. Role inheritance, public read/write, per-user grants, master key bypass.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const roles = new RoleResolver((where, limit) => db.find("_Role", where, { limit }));

    const traitApi: any = {
      /** The per-user role cache (security/roles.ts). */
      roleCache: roles,

      checkRead: (aclPolicy: any, user: any): boolean => {
        if (!aclPolicy) return true;
        if (user?.masterKey) return true;
        if (aclPolicy["*"]?.r === true) return true;
        if (!user) return false;
        if (aclPolicy[user.objectId]?.r === true) return true;
        if (user.roles) {
          for (const role of user.roles) {
            if (aclPolicy[`role:${role}`]?.r === true) return true;
          }
        }
        return false;
      },

      checkWrite: (aclPolicy: any, user: any): boolean => {
        if (!aclPolicy) return true;
        if (user?.masterKey) return true;
        if (aclPolicy["*"]?.w === true) return true;
        if (!user) return false;
        if (aclPolicy[user.objectId]?.w === true) return true;
        if (user.roles) {
          for (const role of user.roles) {
            if (aclPolicy[`role:${role}`]?.w === true) return true;
          }
        }
        return false;
      },

      checkFieldRead: (aclPolicy: any, fieldName: string, user: any): boolean => {
        const protectedFields = aclPolicy?.protectedFields?.[fieldName];
        if (!protectedFields) return true;
        if (user?.masterKey) return true;
        if (protectedFields["*"] === true) return true;
        if (user && protectedFields[user.objectId] === true) return true;
        return false;
      },

      hasPublicWriteRestriction: (className: string): boolean => {
        if (className === "_User" || className === "_Role") return true;
        return false;
      },

      /** The user's `_Role` names, inherited ones included: the same resolver as the pipeline (security/roles.ts). */
      resolveRoles: (userId: string): Promise<string[]> => roles.rolesOf(userId),

      /** Forgets cached role sets (every user: inheritance makes one user's change reach others). */
      clearCache: (_userId?: string) => invalidateRoleCaches(),

      createRole: async (name: string, acl: any = { "*": { r: true } }, roles: string[] = []) => {
        const role = await db.create("_Role", {
          name,
          ACL: acl,
          roles: roles.map((r) => ({ __type: "Pointer", className: "_Role", objectId: r })),
        });
        traitApi.clearCache();
        return role;
      },

      addUserToRole: async (roleName: string, userId: string) => {
        const roles = await db.find("_Role", { name: roleName });
        if (roles.length === 0) throw new Error(`role not found: ${roleName}`);
        const role = roles[0];
        const users = role.users || [];
        if (!users.find((u: any) => u.objectId === userId)) {
          users.push({ __type: "Pointer", className: "_User", objectId: userId });
          await db.update("_Role", { objectId: role.objectId }, { users });
        }
        traitApi.clearCache();
      },
    };

    // No routes. Roles are Parse's `/roles`, which the router serves as `/classes/_Role` (core/router.ts):
    // create with POST, add members with PUT and `users: {__op: "AddUnique", objects: [pointer]}`. The
    // `/roles` routes this trait used to declare were shadowed by that alias and never ran.
    return {
      "acl": traitApi,
      "aclEnforcer": traitApi,
    };
  },
});
