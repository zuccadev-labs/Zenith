import { assertEquals } from "@std/assert";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";

Deno.test("mongo adapter: a document the server gives twice between batches comes once", async () => {
  const docs = Array.from({ length: 150 }, (_, i) => ({ _id: `d${i}` }));
  const cursor = { toArray: () => Promise.resolve([...docs.slice(0, 101), ...docs.slice(99)]) };
  const db = { collection: () => ({ find: () => cursor }) };
  const found = await createMongoAdapter(db as never).find("Thing", {});
  assertEquals(found.map((d) => d.objectId), docs.map((d) => d._id));
});
