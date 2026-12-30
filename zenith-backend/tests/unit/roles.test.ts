/**
 * `_Role` membership (security/roles.ts): direct and inherited roles, cycles, the depth and size caps, the cache and
 * its invalidation, and how the pipeline puts the roles in `ctx.auth` (or fails with 503 when it cannot read them).
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  invalidateRoleCaches,
  MAX_ROLE_DEPTH,
  resolveRoleNames,
  ROLE_NAME_PATTERN,
  type RoleFinder,
  roleFinderFor,
  RoleResolver,
  roleResolverFor,
} from "../../src/security/roles.ts";
import { resolveAuthentication } from "../../src/core/pipeline.ts";
import { callerFields } from "../../src/core/router.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { checkValidator } from "../../src/traits/cloud/validator.ts";
import { aclAllows } from "../../src/traits/rest/crud.guard.ts";

type Doc = Record<string, any>;
const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });

/** A `_Role` table that answers the two queries the resolver makes, counting them. */
function roleTable(roles: Doc[]) {
  const calls = { n: 0 };
  const find: RoleFinder = async (where, limit) => {
    calls.n++;
    let out: Doc[];
    if (typeof where["users.objectId"] === "string") {
      out = roles.filter((r) =>
        (r.users ?? []).some((u: Doc) => u.objectId === where["users.objectId"])
      );
    } else {
      const ids: string[] = (where["roles.objectId"] as Doc).$in;
      out = roles.filter((r) => (r.roles ?? []).some((c: Doc) => ids.includes(c.objectId)));
    }
    return structuredClone(out.slice(0, limit));
  };
  return { find, calls };
}

Deno.test("roles: direct roles and roles inherited through `roles`, as in Parse", async () => {
  const { find } = roleTable([
    { objectId: "r1", name: "editors", users: [ptr("_User", "ana")] },
    // Members of `editors` are also `staff` (editors is listed in staff's roles), and staff are `everyone`.
    { objectId: "r2", name: "staff", roles: [ptr("_Role", "r1")] },
    { objectId: "r3", name: "everyone", roles: [ptr("_Role", "r2")] },
    { objectId: "r4", name: "admins", users: [ptr("_User", "bob")] },
  ]);
  assertEquals(await resolveRoleNames(find, "ana"), ["editors", "everyone", "staff"]);
  assertEquals(await resolveRoleNames(find, "bob"), ["admins"]);
  assertEquals(await resolveRoleNames(find, "nobody"), []);
});

Deno.test("roles: a cycle ends, and inheritance is cut at the depth limit", async () => {
  const cyc = roleTable([
    { objectId: "a", name: "A", users: [ptr("_User", "u")], roles: [ptr("_Role", "b")] },
    { objectId: "b", name: "B", roles: [ptr("_Role", "a")] },
  ]);
  assertEquals(await resolveRoleNames(cyc.find, "u"), ["A", "B"]);
  assert(cyc.calls.n < 5);

  // A chain longer than the limit: r0 (direct) ← r1 ← r2 … each parent lists the previous one.
  const chain: Doc[] = [{ objectId: "r0", name: "r0", users: [ptr("_User", "u")] }];
  for (let i = 1; i <= MAX_ROLE_DEPTH + 3; i++) {
    chain.push({ objectId: `r${i}`, name: `r${i}`, roles: [ptr("_Role", `r${i - 1}`)] });
  }
  const warnings: string[] = [];
  const names = await resolveRoleNames(roleTable(chain).find, "u", (m) => warnings.push(m));
  assertEquals(names.length, MAX_ROLE_DEPTH + 1);
  assert(warnings.some((w) => w.includes("deeper")));
});

Deno.test("roles: names that cannot appear in an ACL entry are ignored", async () => {
  const { find } = roleTable([
    { objectId: "r1", name: "ok_name", users: [ptr("_User", "u")] },
    { objectId: "r2", name: "bad name:x", users: [ptr("_User", "u")] },
  ]);
  assertEquals(await resolveRoleNames(find, "u"), ["ok_name"]);
});

Deno.test("roles: a name with spaces, as Parse allows, grants its role: ACL entries", async () => {
  const { find } = roleTable([
    { objectId: "r1", name: "Content Editors", users: [ptr("_User", "u")] },
  ]);
  const roles = await resolveRoleNames(find, "u");
  assertEquals(roles, ["Content Editors"]);
  // The ACL guard accepts the same names, so the resolved role opens what its entry grants.
  const caller = { master: false, user: { objectId: "u", roles } };
  assert(aclAllows({ "role:Content Editors": { r: true } }, "r", caller));
  assert(!aclAllows({ "role:Content Editors": { r: true } }, "w", caller));
  assert(ROLE_NAME_PATTERN.test("Content Editors") && !ROLE_NAME_PATTERN.test("bad name:x"));
});

Deno.test("roles: the cache is short-lived, bounded, and cleared by a _Role write", async () => {
  const roles: Doc[] = [{ objectId: "r1", name: "staff", users: [ptr("_User", "u")] }];
  const t = roleTable(roles);
  const resolver = new RoleResolver(t.find, { ttlMs: 60_000, maxEntries: 2 });
  assertEquals(await resolver.rolesOf("u"), ["staff"]);
  const before = t.calls.n;
  assertEquals(await resolver.rolesOf("u"), ["staff"]);
  assertEquals(t.calls.n, before, "served from the cache");

  roles[0].users = [];
  invalidateRoleCaches();
  assertEquals(await resolver.rolesOf("u"), [], "a _Role write is seen at once");

  await resolver.rolesOf("v");
  await resolver.rolesOf("w");
  assert(resolver.size <= 2);

  const expired = new RoleResolver(t.find, { ttlMs: 0 });
  await expired.rolesOf("u");
  const n = t.calls.n;
  await expired.rolesOf("u");
  assert(t.calls.n > n, "an expired entry is read again");
});

Deno.test("roles: a database failure is thrown, not answered as no roles", async () => {
  const resolver = new RoleResolver(async () => {
    throw new Error("db down");
  });
  await assertRejects(() => resolver.rolesOf("u"), Error, "db down");
});

Deno.test("roles: one resolver per database adapter", () => {
  const crud = { find: async () => [] };
  assert(roleResolverFor(crud) === roleResolverFor(crud));
  assert(roleResolverFor(crud) !== roleResolverFor({ find: async () => [] }));
});

Deno.test("roles: the pipeline puts them in ctx.auth, beside directory groups, for ACL, CLP and validators", async () => {
  const { find } = roleTable([
    { objectId: "r1", name: "editors", users: [ptr("_User", "ana")] },
    { objectId: "r2", name: "staff", roles: [ptr("_Role", "r1")] },
  ]);
  const resolver = new RoleResolver(find);
  const auth = {
    verifySession: async (t: string) =>
      t === "good" ? { sub: "ana", roles: [], groups: ["ldap-ops"], via: "session" } : null,
    resolveUserRoles: (id: string) => resolver.rolesOf(id),
  };
  const step = resolveAuthentication(auth);
  const req = new Request("http://x/", { headers: { authorization: "Bearer good" } });
  const ctx = await step(req, { appId: "a" });
  assertEquals(ctx.auth?.roles, ["editors", "staff"]);
  const fields = callerFields(ctx);
  assertEquals(fields.user?.roles.sort(), ["editors", "ldap-ops", "staff"]);
  // Cloud Code validators read the same roles.
  await checkValidator(
    { requireAnyUserRoles: ["staff"] },
    { master: false, user: fields.user },
    {},
  );
  await assertRejects(() =>
    checkValidator({ requireAllUserRoles: ["staff", "admins"] }, {
      master: false,
      user: fields.user,
    }, {})
  );

  // No token, or a token that does not verify: anonymous, and the roles are never read.
  assertEquals((await step(new Request("http://x/"), { appId: "a" })).auth, undefined);
});

Deno.test("roles: the pipeline answers 503 when it cannot read the roles", async () => {
  const step = resolveAuthentication({
    verifySession: async () => ({ sub: "ana" }),
    resolveUserRoles: async () => {
      throw new Error("db down");
    },
  });
  const req = new Request("http://x/", { headers: { authorization: "Bearer good" } });
  const err = await assertRejects(() => step(req, { appId: "a" }), ZenithError);
  assertEquals(err.httpStatus, 503);
});

Deno.test("sessions: one that cannot be checked right now is a 503, except to sign out", async () => {
  const step = resolveAuthentication({
    verifySession: () => Promise.reject(new ZenithError(100 as never, "Try again.", 503)),
  });
  const ask = (path: string) =>
    step(new Request(`http://x${path}`, { headers: { authorization: "Bearer good" } }), {
      appId: "a",
    });
  assertEquals((await assertRejects(() => ask("/classes/Post"), ZenithError)).httpStatus, 503);
  assertEquals((await ask("/logout")).auth, undefined);
});

Deno.test("roles: memberships written as Relations (_Join:users:_Role, _Join:roles:_Role) count too", async () => {
  // What Parse SDKs write: role.getUsers().add(user) and role.getRoles().add(child) are AddRelation operations,
  // which the CRUD keeps in join collections; "staff" also lists alice in its pointer array.
  const tables: Record<string, Doc[]> = {
    "_Role": [
      { objectId: "r1", name: "editors" },
      { objectId: "r2", name: "admins" },
      { objectId: "r3", name: "staff", users: [ptr("_User", "alice")] },
    ],
    "_Join:users:_Role": [{ owningId: "r1", relatedId: "alice" }],
    // "editors" is in the `roles` Relation of "admins", so the members of editors also hold admins (Parse).
    "_Join:roles:_Role": [{ owningId: "r2", relatedId: "r1" }],
  };
  const matches = (row: Doc, where: Doc): boolean =>
    Object.entries(where).every(([k, v]) => {
      const cond = v as Doc;
      if (k === "users.objectId") return (row.users ?? []).some((x: Doc) => x.objectId === v);
      if (k === "roles.objectId") {
        return (row.roles ?? []).some((x: Doc) => cond.$in.includes(x.objectId));
      }
      if (cond && typeof cond === "object" && Array.isArray(cond.$in)) {
        return cond.$in.includes(row[k]);
      }
      return row[k] === v;
    });
  const crud = {
    find: async (collection: string, q: { where?: Doc; limit?: number }) =>
      (tables[collection] ?? []).filter((r) => matches(r, q.where ?? {})).slice(0, q.limit ?? 1000),
  };
  assertEquals(await resolveRoleNames(roleFinderFor(crud), "alice"), [
    "admins",
    "editors",
    "staff",
  ]);
  // A store without join collections: only the arrays count, and nothing is thrown.
  const noJoins = {
    find: async (collection: string, q: { where?: Doc; limit?: number }) => {
      if (collection.startsWith("_Join:")) throw new Error("no such table");
      return crud.find(collection, q);
    },
  };
  assertEquals(await resolveRoleNames(roleFinderFor(noJoins), "alice"), ["staff"]);
});
