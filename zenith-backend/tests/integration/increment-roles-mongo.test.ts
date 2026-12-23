/**
 * Against a real MongoDB: `Zen.DB.increment` (the adapter's `findOneAndUpdate` with `$inc`) never loses a concurrent
 * increment and each caller sees its own value; the role readers (security/roles.ts) find holders in pointer arrays
 * (`users.objectId` inside an array of Pointers) and in `_Join:<field>:_Role`, both ways round. Needs
 * ZENITH_TEST_MONGO; skipped without it.
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { ZenAppRegistry, ZenDB, zenithContext } from "../../src/core/cloud.ts";
import { invalidateRoleCaches, roleResolverFor, usersWithRoles } from "../../src/security/roles.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });

async function withDb(name: string, fn: (db: any, crud: any) => Promise<void>) {
  const client = new MongoClient(MONGO!);
  await client.connect();
  const db = client.db(`zenith_${name}_${Date.now()}`);
  try {
    await fn(db, createMongoAdapter(db) as any);
  } finally {
    await db.dropDatabase();
    await client.close();
  }
}

Deno.test({
  name: "mongo: concurrent Zen.DB.increment calls give the exact total and distinct values",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withDb("increment", async (db, crud) => {
      const created = await crud.insert("Counter", { name: "invoices", value: 0 });
      const app = `inc${Date.now()}`;
      ZenAppRegistry.set(app, { db: crud });
      try {
        const N = 100;
        const values = await zenithContext.run(
          { appId: app } as any,
          () =>
            Promise.all(
              Array.from(
                { length: N },
                () =>
                  ZenDB.increment("Counter", created.objectId, "value", 1, { useMasterKey: true }),
              ),
            ),
        );
        const stored = await db.collection("Counter").findOne({});
        assertEquals(stored!.value, N, "no increment lost");
        assertEquals(new Set(values).size, N, "every caller got its own value");
        assertEquals(Math.max(...values), N);
        // Negative amounts, a missing field counted from 0, and the adapter's null for a missing object.
        assertEquals(
          await zenithContext.run(
            { appId: app } as any,
            () => ZenDB.increment("Counter", created.objectId, "value", -5, { useMasterKey: true }),
          ),
          N - 5,
        );
        assertEquals(await crud.increment("Counter", created.objectId, {}, "fresh", 3), 3);
        assertEquals(await crud.increment("Counter", "nope", {}, "value", 1), null);
        assertEquals(
          await crud.increment("Counter", created.objectId, { name: "other" }, "value", 1),
          null,
          "conditions that do not hold write nothing",
        );
        assertEquals((await db.collection("Counter").findOne({}))!.value, N - 5);
      } finally {
        ZenAppRegistry.delete(app);
      }
    }),
});

Deno.test({
  name:
    "mongo: role holders in pointer arrays and _Join collections, from the user's side and the role's",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    withDb("roles", async (_db, crud) => {
      // staff holds u4 by pointer array; beta-tester holds u1 by pointer array, u2 through _Join:users:_Role, and
      // lists staff in its `roles`, so u4 is a beta tester too.
      const staff = await crud.insert("_Role", { name: "staff", users: [ptr("_User", "u4")] });
      const beta = await crud.insert("_Role", {
        name: "beta-tester",
        users: [ptr("_User", "u1")],
        roles: [ptr("_Role", staff.objectId)],
      });
      await crud.insert("_Join:users:_Role", { owningId: beta.objectId, relatedId: "u2" });
      invalidateRoleCaches();

      const resolver = roleResolverFor(crud);
      assertEquals([...await resolver.rolesOf("u4")].sort(), ["beta-tester", "staff"]);
      assertEquals([...await resolver.rolesOf("u1")], ["beta-tester"]);
      assertEquals([...await resolver.rolesOf("u2")], ["beta-tester"]);
      assertEquals([...await resolver.rolesOf("u3")], []);

      const find = (c: string, where: Record<string, unknown>, limit: number) =>
        crud.find(c, { where, limit });
      assertEquals(await usersWithRoles(find, ["beta-tester"]), ["u1", "u2", "u4"]);
      assertEquals(await usersWithRoles(find, ["staff"]), ["u4"]);
      assertEquals(await usersWithRoles(find, ["staff", "beta-tester"]), ["u1", "u2", "u4"]);
      assertEquals(await usersWithRoles(find, ["nobody"]), []);
      assert(true);
    }),
});
