/**
 * An update answers the whole object in one round trip to MongoDB: Parse operations, relations and dates as a read
 * gives them, `null` when there is no such object.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "update answers the stored object, the same as reading it afterwards",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const client = await new MongoClient(`${MONGO}/?directConnection=true`, {
      monitorCommands: true,
    }).connect();
    const database = client.db(`updread${Date.now()}`);
    const sent: string[] = [];
    client.on("commandStarted", (e) => sent.push(e.commandName));
    try {
      const adapter = createMongoAdapter(database);
      const db = createDb(() => adapter as never);
      const made = await db.create("Thing", { n: 1, tags: ["a"], gone: true });
      const id = made.objectId;
      sent.length = 0;
      const updated = await db.update("Thing", { objectId: id }, {
        n: { __op: "Increment", amount: 4 },
        tags: { __op: "AddUnique", objects: ["a", "b"] },
        gone: { __op: "Delete" },
        when: { __type: "Date", iso: "2026-01-02T03:04:05.000Z" },
        nested: { deep: [1, { x: null }] },
      });
      assertEquals(sent, ["findAndModify"], "one round trip");
      assertEquals(updated, await db.read("Thing", id));
      assertEquals([updated!.n, updated!.tags, "gone" in updated!], [5, ["a", "b"], false]);

      const linked = await db.update("Thing", id, {
        friends: {
          __op: "AddRelation",
          objects: [{ __type: "Pointer", className: "Thing", objectId: id }],
        },
      });
      assertEquals(linked, await db.read("Thing", id));
      assertEquals(await database.collection("_Join:friends:Thing").countDocuments({}), 1);

      assertEquals(await db.update("Thing", "0123456789abcdef01234567", { n: 9 }), null);
      assertEquals(await db.count("Thing"), 1, "an update never creates");

      // By filter, every match is written and the first one answered.
      await db.create("Thing", { n: 5 });
      assertEquals((await db.update("Thing", { n: 5 }, { n: 6 }))!.n, 6);
      assertEquals(await db.count("Thing", { n: 6 }), 2);
    } finally {
      await database.dropDatabase();
      await client.close();
    }
  },
});
