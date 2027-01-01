/**
 * Segments with `$role` rules, cached evaluations that answer the cached list, `isMember` and `segmentsOf` that read
 * one user (never every `_User`), and `usersWithRoles`, which walks role inheritance from the role's side.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { SegmentationTrait } from "../../src/traits/users/segmentation.trait.ts";
import { invalidateRoleCaches, usersWithRoles } from "../../src/security/roles.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { master, memDb, routerFor } from "./_route_harness.ts";

const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });

/**
 * Users u1..u4. Roles: `staff` holds u4 directly; `beta-tester` lists `staff` in its `roles` (so staff members are
 * beta testers too) and holds u1 by pointer array and u2 through the `_Join:users:_Role` collection.
 */
function seed() {
  const db = memDb();
  db.rows["_User"] = [
    { objectId: "u1", plan: "pro", age: 30, tags: ["early"] },
    { objectId: "u2", plan: "free", age: 20, tags: [] },
    { objectId: "u3", plan: "pro", age: 40, tags: ["early"] },
    { objectId: "u4", plan: "pro", age: 50, tags: [] },
  ];
  db.rows["_Role"] = [
    { objectId: "rStaff", name: "staff", users: [ptr("_User", "u4")] },
    {
      objectId: "rBeta",
      name: "beta-tester",
      users: [ptr("_User", "u1")],
      roles: [ptr("_Role", "rStaff")],
    },
  ];
  db.rows["_Join:users:_Role"] = [{ objectId: "j1", owningId: "rBeta", relatedId: "u2" }];
  const reads: string[] = [];
  // MongoDB matches `users.objectId` inside an array of pointers; memDb does not, so those are matched here.
  const inArray = (field: string, wanted: unknown) => (r: Record<string, any>) => {
    const ids = (Array.isArray(r[field]) ? r[field] : []).map((p: any) => p?.objectId);
    const want = (wanted as { $in?: string[] })?.$in ?? [wanted];
    return ids.some((id: string) => want.includes(id));
  };
  const watched = {
    ...db,
    listClasses: () => Promise.resolve(Object.keys(db.rows)),
    find: (c: string, where: Record<string, unknown> = {}, opts: Record<string, unknown> = {}) => {
      reads.push(`${c}:${JSON.stringify(where)}`);
      for (const field of ["users", "roles"]) {
        const key = `${field}.objectId`;
        if (c === "_Role" && key in where) {
          return Promise.resolve(
            structuredClone(db.rows["_Role"].filter(inArray(field, where[key]))),
          );
        }
      }
      return db.find(c, where, opts);
    },
  };
  const seg = (SegmentationTrait as any).create({ traits: { db: watched } }).segmentation;
  invalidateRoleCaches();
  return { db, seg, reads };
}

const finder = (db: ReturnType<typeof memDb>) => (c: string, where: any, limit: number) =>
  db.find(c, where, { limit });

Deno.test("usersWithRoles: direct members, Relation members and members of inheriting roles", async () => {
  const { db } = seed();
  assertEquals(await usersWithRoles(finder(db), ["beta-tester"]), ["u1", "u2", "u4"]);
  assertEquals(await usersWithRoles(finder(db), ["staff"]), ["u4"]);
  assertEquals(await usersWithRoles(finder(db), ["nobody", "bad name!"]), []);
  // A cycle in the role graph ends.
  db.rows["_Role"][0].roles = [ptr("_Role", "rBeta")];
  assertEquals(await usersWithRoles(finder(db), ["staff"]), ["u1", "u2", "u4"]);
});

Deno.test("segments: a $role rule (inherited roles included) combined with field rules", async () => {
  const { seg } = seed();
  await seg.defineSegment("beta-pros", [
    { field: "$role", op: "has", value: "beta-tester" },
    { field: "plan", op: "==", value: "pro" },
  ]);
  assertEquals((await seg.evaluateSegment("beta-pros")).sort(), ["u1", "u4"]);
  assertEquals(await seg.isMember("beta-pros", "u4"), true);
  assertEquals(await seg.isMember("beta-pros", "u2"), false, "a beta tester, but on the free plan");
});

Deno.test("segments: a cache hit answers the cached list, not []", async () => {
  const { seg, reads } = seed();
  await seg.defineSegment("early", [{ field: "tags", op: "contains", value: "early" }]);
  const first = await seg.evaluateSegment("early");
  assertEquals(first.sort(), ["u1", "u3"]);
  const before = reads.length;
  assertEquals((await seg.evaluateSegment("early")).sort(), ["u1", "u3"]);
  assertEquals(reads.length, before, "the hit reads nothing");
  // Redefining drops the cache.
  await seg.defineSegment("early", [{ field: "age", op: ">", value: 35 }]);
  assertEquals((await seg.evaluateSegment("early")).sort(), ["u3", "u4"]);
});

Deno.test("segments: isMember and segmentsOf read one user, never the whole _User class", async () => {
  const { seg, reads } = seed();
  await seg.defineSegment("beta", [{ field: "$role", op: "has", value: "beta-tester" }]);
  await seg.defineSegment("young", [{ field: "age", op: "<", value: 25 }]);
  await seg.defineSegment("free", [{ field: "plan", op: "!=", value: "pro" }]);
  reads.length = 0;
  assertEquals(await seg.isMember("beta", "u4"), true, "inherited through staff");
  assertEquals(await seg.isMember("beta", "u3"), false);
  assertEquals(await seg.isMember("young", "u2"), true);
  assertEquals(await seg.isMember("young", "ghost"), false);
  assertEquals(await seg.segmentsOf("u2"), ["beta", "free", "young"]);
  assertEquals(await seg.segmentsOf("u3"), []);
  assert(
    !reads.some((r) => r === "_User:{}"),
    `no scan of _User: ${reads.filter((r) => r.startsWith("_User")).join(" | ")}`,
  );
  await assertRejects(() => seg.isMember("missing", "u1"), ZenithError, "segment not found");
});

Deno.test("segments: a role change is seen at once (the cached evaluation is dropped)", async () => {
  const { seg, db } = seed();
  await seg.defineSegment("beta", [{ field: "$role", op: "has", value: "beta-tester" }]);
  assertEquals((await seg.evaluateSegment("beta")).sort(), ["u1", "u2", "u4"]);
  db.rows["_Role"][1].users.push(ptr("_User", "u3"));
  invalidateRoleCaches(); // what a write to _Role through Zenith does
  assertEquals((await seg.evaluateSegment("beta")).sort(), ["u1", "u2", "u3", "u4"]);
});

Deno.test("segments: rules a segment cannot evaluate are refused (142)", async () => {
  const { seg } = seed();
  for (
    const rules of [
      [{ field: "$role", op: "==", value: "beta-tester" }],
      [{ field: "$role", op: "has", value: "not a role" }],
      [{ field: "plan", op: "has", value: "pro" }],
      [{ field: "plan", op: "~", value: "pro" }],
      "nope",
      Array.from({ length: 51 }, () => ({ field: "plan", op: "==", value: "pro" })),
    ]
  ) {
    const e = await assertRejects(() => seg.defineSegment("x", rules), ZenithError);
    assertEquals(e.code, 142, JSON.stringify(rules).slice(0, 60));
  }
  await assertRejects(() => seg.defineSegment("bad name", []), ZenithError);
});

Deno.test("segments: usersInSegments is the union of the segments", async () => {
  const { seg } = seed();
  await seg.defineSegment("young", [{ field: "age", op: "<", value: 25 }]);
  await seg.defineSegment("old", [{ field: "age", op: ">", value: 45 }]);
  assertEquals(await seg.usersInSegments(["young", "old"]), ["u2", "u4"]);
});

Deno.test("segments: the routes list them, keep their refreshInterval and delete one", async () => {
  const db = memDb();
  db.rows["_User"] = [{ objectId: "u1", plan: "pro" }];
  const piece = (SegmentationTrait as any).create({ traits: { db } });
  const call = routerFor(piece["segmentation-routes"]);
  const rules = [{ field: "plan", op: "==", value: "pro" }];
  const post = (body: unknown) => call(master, "POST", "/segments", body);
  assertEquals((await post({ name: "team:pro", rules, refreshInterval: 60 })).status, 201);
  assertEquals((await post({ name: "all", rules: [] })).status, 201);
  await assertRejects(() => post({ name: "bad", rules, refreshInterval: -1 }), ZenithError);
  const list = (await call(master, "GET", "/segments")).body.results;
  assertEquals(list.map((s: any) => [s.name, s.refreshInterval]), [["all", 3600], [
    "team:pro",
    60,
  ]]);
  assertEquals("objectId" in list[0], false);
  const at = "/segments/team%3Apro";
  assertEquals((await call(master, "GET", `${at}/evaluate`)).body.userIds, ["u1"]);
  assertEquals((await call(master, "DELETE", at)).status, 204);
  // Gone at once, with its cached evaluation.
  await assertRejects(
    () => call(master, "GET", `${at}/evaluate`),
    ZenithError,
    "segment not found",
  );
  await assertRejects(() => call(master, "DELETE", at), ZenithError, "segment not found");
});

Deno.test("export: a person's sessions are listed without what opens them", async () => {
  const { db, seg } = seed();
  db.rows["_Session"] = [{
    objectId: "s1",
    user: { __type: "Pointer", className: "_User", objectId: "u1" },
    createdWith: { action: "login" },
    tokenHash: "h",
    refresh: "sealed",
    access: "sealed",
    sid: "x",
  }];
  const out = await seg.exportUserData("u1");
  assertEquals(Object.keys(out.relatedObjects._Session[0]).sort(), [
    "createdWith",
    "objectId",
    "user",
  ]);
});
