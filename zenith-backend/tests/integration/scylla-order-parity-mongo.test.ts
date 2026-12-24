/**
 * The ScyllaDB adapter sorts in memory (CQL cannot): the same rows, sorted by MongoDB itself and by the ScyllaDB
 * adapter over a simulated client, have to come out in the same order. Needs ZENITH_TEST_MONGO_URI.
 */
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { type CqlClient, createScyllaAdapter } from "../../src/adapters/database/scylla.adapter.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO_URI");

const VALUES: unknown[] = [
  undefined,
  null,
  3,
  -1.5,
  20,
  "b",
  "B",
  "a",
  "ab",
  "ñ",
  "\u{1F600}",
  "\uFF5E",
  "",
  true,
  false,
  new Date("2026-02-01T00:00:00Z"),
  new Date("1999-02-01T00:00:00Z"),
  [],
  [7, 1],
  [2, 30],
  ["z"],
  { __type: "Pointer", className: "_User", objectId: "u2" },
  { __type: "Pointer", className: "_User", objectId: "u1" },
  { a: { b: 2 } },
  { a: { b: 1 } },
  { a: [{ b: 5 }, { b: 0 }] },
  { a: [3, { b: 5 }] },
  { a: [] },
  { a: [{ b: [] }, { b: 9 }] },
];

Deno.test({
  name: "scylla order: the same order as MongoDB, for every type, missing values and paths",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const mongo = await new MongoClient(MONGO!).connect();
    const db = mongo.db(`zenith_it_order_${Date.now()}`);
    try {
      const rows = VALUES.map((v, i) => ({
        id: `o${String(i).padStart(2, "0")}`,
        n: i % 3,
        ...(v === undefined ? {} : { v }),
      }));
      await db.collection<{ _id: string }>("T").insertMany(
        rows.map(({ id, ...rest }) => ({ _id: id, ...rest })),
      );
      const real = createMongoAdapter(db);
      const fake = createScyllaAdapter({
        execute: () => Promise.resolve({ rows: rows.map((r) => ({ ...r })).reverse() }),
      } as unknown as CqlClient);
      // objectId last: MongoDB does not say how it orders ties.
      for (
        const order of [
          "v,objectId",
          "-v,objectId",
          "n,-v,objectId",
          "-n,v,-objectId",
          "v.a.b,objectId",
          "-v.a.b,objectId",
          "v.objectId,objectId",
        ]
      ) {
        const page = { order, skip: 3, limit: 24 };
        assertEquals(
          (await fake.find("T", page)).map((o) => o.objectId),
          (await real.find("T", page)).map((o) => o.objectId),
          order,
        );
      }
    } finally {
      await db.dropDatabase();
      await mongo.close();
    }
  },
});
