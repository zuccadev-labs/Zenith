/**
 * An ERP on a MongoDB of the tests whose every access to the database goes through `before` (erp-cut-orders-mongo.test.ts).
 * Run as a program, it fulfils an order and kills its own process just before one of its accesses.
 */
// deno-lint-ignore-file no-explicit-any
import { type Db, MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { ERPTrait } from "../../src/traits/erp/erp.trait.ts";

export const WRITES = ["create", "insert", "update", "updateIf", "delete"];

export function erpOn(
  database: Db,
  before: (method: string, args: any[]) => void | Promise<void> = () => {},
) {
  const adapter = createMongoAdapter(database);
  const real = createDb(() => adapter as never) as any;
  const db = new Proxy(real, {
    get: (target, name: string) => {
      const f = target[name];
      if (typeof f !== "function" || name === "supports") return f;
      return async (...args: any[]) => {
        if (args[0] !== "ERP_Audit") await before(name, args);
        return await f.apply(target, args);
      };
    },
  });
  const fns: Record<string, any> = {};
  const cloud = {
    define: (name: string, f: any) => fns[name] = f,
    run: (name: string, params: unknown, ctx: any) => fns[name]({ params, ...ctx }),
    beforeSave: () => {},
    afterSave: () => {},
  };
  return (ERPTrait as any).create({ traits: { db, cloud } }).erp;
}

/** Makes the change of the stock of `product` fail once: the order has to give back what it took. */
export function failingOn(product: string | undefined) {
  let failed = false;
  return (method: string, args: any[]) => {
    if (
      method === "updateIf" && args[0] === "Product" && args[1] === product && !failed
    ) {
      failed = true;
      throw new Error("the disk is full");
    }
  };
}

if (import.meta.main) {
  const [uri, name, order, at, bad] = Deno.args;
  const client = await new MongoClient(uri).connect();
  let n = 0;
  const fail = failingOn(bad);
  const erp = erpOn(client.db(name), (method, args) => {
    if (WRITES.includes(method) && n++ === Number(at)) Deno.kill(Deno.pid, "SIGKILL");
    fail(method, args);
  });
  await erp.team.orders.fulfill(order, { master: true, user: { objectId: "ana" } }).catch(() => {});
  Deno.exit(0); // it had fewer writes than that
}
