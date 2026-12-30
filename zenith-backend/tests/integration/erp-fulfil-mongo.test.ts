/**
 * Fulfilling orders on a real MongoDB with several requests at once: an order ships once, stock never goes below zero,
 * and an order that cannot ship gives back what it took.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { ERPTrait } from "../../src/traits/erp/erp.trait.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "erp on MongoDB: simultaneous fulfilments ship each order once and never oversell",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const database = client.db(`erp${Date.now()}`);
    try {
      const adapter = createMongoAdapter(database);
      const db = createDb(() => adapter as never);
      // deno-lint-ignore no-explicit-any
      const fns: Record<string, (r: any) => Promise<unknown>> = {};
      const cloud = {
        define: (name: string, f: typeof fns[string]) => fns[name] = f,
        beforeSave: () => {},
        afterSave: () => {},
      };
      // deno-lint-ignore no-explicit-any
      (ERPTrait as any).create({ traits: { db, cloud } });
      const product = async (name: string, stockQty: number) =>
        (await db.create("Product", { name, stockQty })).objectId as string;
      const order = async (...items: Array<[string, number]>) =>
        (await db.create("ErpOrder", {
          status: "approved",
          items: items.map(([objectId, qty]) => ({
            product: { __type: "Pointer", className: "Product", objectId },
            qty,
          })),
        })).objectId as string;
      const stock = async (id: string) => (await db.read("Product", id))!.stockQty;
      const ship = async (ids: string[]) =>
        (await Promise.allSettled(
          ids.map((orderId) => fns.erp_fulfillOrder({ params: { orderId } })),
        )).filter((r) => r.status === "fulfilled").length;

      const chair = await product("chair", 100);
      const one = await order([chair, 5]);
      assertEquals(await ship(Array(10).fill(one)), 1, "the same order, ten times at once");
      assertEquals(await stock(chair), 95);

      const table = await product("table", 7);
      const many = await Promise.all(Array.from({ length: 10 }, () => order([table, 1])));
      assertEquals([await ship(many), await stock(table)], [7, 0]);

      const short = await order([chair, 5], [table, 1]);
      assertEquals([await ship([short]), await stock(chair)], [0, 95]);
      assertEquals((await db.read("ErpOrder", short))!.status, "approved");
      assertEquals(await ship([await order([chair, 50], [chair, 50])]), 0, "lines are added up");
    } finally {
      await database.dropDatabase();
      await client.close();
    }
  },
});
