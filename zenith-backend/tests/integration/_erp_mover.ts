/** A process that moves units between two warehouses until somebody kills it (erp-warehouses-mongo.test.ts). */
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { ERPTrait } from "../../src/traits/erp/erp.trait.ts";

const [uri, database, product, a, b] = Deno.args;
const client = await new MongoClient(uri).connect();
const adapter = createMongoAdapter(client.db(database));
const db = createDb(() => adapter as never);
// deno-lint-ignore no-explicit-any
const { products } = (ERPTrait as any).create({ traits: { db } }).erp.team;
console.log("ready");
const go = async (from: string, to: string) => {
  for (;;) {
    await products.transfer(product, {
      fromWarehouseId: from,
      toWarehouseId: to,
      qty: 1,
      reason: "until it dies",
    }, {}).catch(() => {}); // it was empty
  }
};
await Promise.all([go(a, b), go(a, b), go(b, a)]);
