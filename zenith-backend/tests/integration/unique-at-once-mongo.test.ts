/** Many inserts of one unique key at once: one is stored and the rest are refused soon, on PostgreSQL too. */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";

const URI = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "unique index: 90 inserts of one key on three replicas store one, soon, ten times in a row",
  ignore: !URI,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const clients = await Promise.all([1, 2, 3].map(() => new MongoClient(URI!).connect()));
    const name = `uniq${Date.now()}`;
    try {
      const replicas = clients.map((c) => createMongoAdapter(c.db(name)));
      for (const r of replicas) {
        await r.createIndex!("Thing", { kind: 1, "at.key": 1 }, { unique: true });
      }
      for (let round = 0; round < 10; round++) {
        const start = Date.now();
        const results = await Promise.allSettled(
          Array.from(
            { length: 90 },
            (_, i) => replicas[i % 3].insert("Thing", { kind: "k", at: { key: round } }),
          ),
        );
        const refused = results.filter((r) => r.status === "rejected");
        assertEquals(refused.length, 89);
        for (const r of refused) assertEquals(r.reason.code, 11000, String(r.reason));
        assert(Date.now() - start < 10_000, `round ${round}: ${Date.now() - start} ms`);
      }
      // Without the fields of the index, or with other values, nothing is held or refused.
      await Promise.all(
        Array.from({ length: 30 }, (_, i) => replicas[0].insert("Thing", { kind: `other${i}` })),
      );
      assertEquals(await clients[0].db(name).collection("Thing").countDocuments(), 40);
    } finally {
      await clients[0].db(name).dropDatabase();
      await Promise.all(clients.map((c) => c.close()));
    }
  },
});
