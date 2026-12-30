/**
 * Exporting and erasing a user's data on a real MongoDB: only what is theirs, by `userId` or a `user` pointer, without
 * reading everybody's; and segments over more users than one page.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { SegmentationTrait } from "../../src/traits/users/segmentation.trait.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name:
    "user data on MongoDB: export and erasure take only the user's rows, without reading the rest",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const database = client.db(`userdata${Date.now()}`);
    try {
      const adapter = createMongoAdapter(database);
      const db = createDb(() => adapter as never);
      const read = db.find;
      let rows = 0;
      const traits = {
        db: {
          ...db,
          find: async (...args: Parameters<typeof read>) => {
            const found = await read(...args);
            rows += found.length;
            return found;
          },
        },
      };
      // deno-lint-ignore no-explicit-any
      const { segmentation: api } = (SegmentationTrait as any).create({ traits });
      const ana = await db.create("_User", { username: "ana", plan: "pro" });
      const id = ana.objectId;
      await database.collection("_User").insertMany(
        Array.from(
          { length: 2500 },
          (_, i) => ({ username: `u${i}`, plan: i % 2 ? "pro" : "free" }),
        ),
      );
      await database.collection("Note").insertMany(
        Array.from({ length: 3000 }, (_, i) => ({ userId: `u${i}`, text: "not hers" })),
      );
      const pointer = { __type: "Pointer", className: "_User", objectId: id };
      await db.create("Note", { userId: id, text: "one" });
      await db.create("Note", { user: pointer, text: "two" });
      await db.create("Order", { user: pointer });
      await db.create("Order", { userId: [id, "other"], text: "a list is not an owner" });

      const data = await api.exportUserData(id);
      const texts = data.relatedObjects.Note.map((n: { text: string }) => n.text).sort();
      assertEquals([texts, data.relatedObjects.Order.length], [["one", "two"], 1]);
      assert(rows < 20, `${rows} rows read`);

      const done = await api.deleteUserData(id);
      assertEquals(done.deletedFrom.sort(), ["Note", "Order", "_User"]);
      assertEquals(await db.count("Note"), 3000);
      assertEquals([await db.count("Order"), await db.count("_User")], [1, 2500]);

      await db.create("_Segment", {
        name: "pro",
        rules: [{ field: "plan", op: "==", value: "pro" }],
      });
      assertEquals((await api.evaluateSegment("pro")).length, 1250);
    } finally {
      await database.dropDatabase();
      await client.close();
    }
  },
});
