/**
 * Parse Server-compatible ACL (Access Control List) and CLP (Class-Level Permissions) enforcement. Role inheritance, public read/write, per-user grants, master key bypass.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";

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

    const traitApi: any = {
      roleCache: new Map<string, Set<string>>(),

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

      resolveRoles: async (userId: string): Promise<string[]> => {
        if (traitApi.roleCache.has(userId)) return Array.from(traitApi.roleCache.get(userId)!);
        const roles = await db.find("_Role", {
          users: { __type: "Pointer", className: "_User", objectId: userId },
        });
        const roleNames: string[] = [];
        for (const role of roles) {
          roleNames.push(role.name);
          if (role.roles) {
            for (const sub of role.roles) roleNames.push(sub.name || sub);
          }
        }
        traitApi.roleCache.set(userId, new Set(roleNames));
        return roleNames;
      },

      clearCache: (userId?: string) => {
        if (userId) traitApi.roleCache.delete(userId);
        else traitApi.roleCache.clear();
      },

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
        traitApi.clearCache(userId);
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
