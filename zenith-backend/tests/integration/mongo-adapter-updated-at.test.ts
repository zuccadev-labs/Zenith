/**
 * The MongoDB adapter owns `updatedAt`: an update drops the value it receives and stamps the time of the write,
 * so a client cannot backdate or freeze it. Needs ZENITH_TEST_MONGO.
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "mongo adapter: update stamps updatedAt itself and ignores the one it is given",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const client = new MongoClient(MONGO!);
    await client.connect();
    const db = client.db(`zenith_updated_at_${Date.now()}`);
    try {
      const crud = createMongoAdapter(db) as any;
      const created = await crud.insert("Note", { title: "a" });
      const before = Date.now();
      await new Promise((r) => setTimeout(r, 5));
      await crud.update("Note", created.objectId, {
        title: "b",
        updatedAt: new Date("2000-01-01T00:00:00Z"),
      });
      const stored = await db.collection("Note").findOne({});
      assertEquals(stored!.title, "b");
      const at = new Date(stored!.updatedAt).getTime();
      assert(at >= before, `updatedAt ${new Date(at).toISOString()} must be the time of the write`);
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
});
