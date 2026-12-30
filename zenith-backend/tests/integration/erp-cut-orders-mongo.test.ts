/**
 * Orders cut half way on a real MongoDB: whatever write the server dies at, going forward or giving back, another one ends
 * the order by itself and each product has moved once or not at all. The same for a server that was only asleep and goes on
 * after somebody else ended its order.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
// deno-lint-ignore-file no-explicit-any
import { isMongo } from "./_mongo.ts";
import { assert, assertEquals } from "@std/assert";
import { type Db, MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";
import { erpOn, failingOn, WRITES } from "./_erp_shipper.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const URI = `${MONGO}/?directConnection=true`;
const ana = { master: true, user: { objectId: "ana" } };

const inDb =
  (prefix: string, run: (database: Db, name: string, client: MongoClient) => Promise<void>) =>
  async () => {
    const client = await new MongoClient(URI).connect();
    const name = `${prefix}${Date.now()}`;
    try {
      await run(client.db(name), name, client);
    } finally {
      await client.db(name).dropDatabase();
      await client.close();
    }
  };

/** An approved order of three products of its own: 5 of each, 2 asked. */
async function approved(erp: any, type: string, warehouseId?: string) {
  const products: string[] = [];
  for (let i = 0; i < 3; i++) {
    const p = await erp.team.products.create({
      sku: crypto.randomUUID(),
      name: `p${i}`,
      salePrice: 1,
      stockQty: 0,
    }, ana);
    await erp.team.products.moveStock(p.objectId, {
      change: 5,
      reason: "count",
      ...(warehouseId ? { warehouseId } : {}),
    }, ana);
    products.push(p.objectId);
  }
  const order = await erp.team.orders.create({
    type,
    ...(warehouseId ? { warehouseId } : {}),
    items: products.map((productId) => ({ productId, qty: 2 })),
  }, ana);
  await erp.team.orders.move(order.objectId, { status: "approved" }, ana);
  return { id: order.objectId as string, type, products };
}

/** The order says what its products say, and the movements add up to it. */
async function agree(
  erp: any,
  database: Db,
  o: Awaited<ReturnType<typeof approved>>,
  where: string,
) {
  const order = await erp.team.orders.get(o.id);
  assert(["approved", "fulfilled"].includes(order.status), `${where}: ${order.status}`);
  assertEquals([order.stockRun, order.stockRunAt, order.stockUndo, order.stockBy], [
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  const moved = order.status === "fulfilled" ? (o.type === "sale" ? -2 : 2) : 0;
  for (const id of o.products) {
    assertEquals(
      (await erp.team.products.get(id)).stockQty,
      5 + moved,
      `${where}: ${order.status}`,
    );
    const { results } = await erp.team.movements({ productId: id, orderId: o.id });
    assertEquals(results.reduce((n: number, m: any) => n + m.change, 0), moved, where);
    assert(results.every((m: any) => m.user.objectId === "ana"), "still by who asked for it");
  }
  assertEquals(
    await database.collection("ErpStockMovement").countDocuments({
      "order.objectId": o.id,
      status: "recording",
    }),
    0,
    `${where}: nothing half written`,
  );
  return order.status as string;
}
/** As if the minute an order is left alone had passed. */
const later = (database: Db, id: string) =>
  database.collection("ErpOrder").updateOne(
    { "stockRunAt": { $exists: true }, items: { $exists: true }, status: "fulfilling", ...of(id) },
    { $set: { stockRunAt: 0 } },
  );
const of = (id: string) => ({ $expr: { $eq: [{ $toString: "$_id" }, id] } });

Deno.test({
  name:
    "erp: an order whose server is killed at any of its writes is ended by another, on two replicas at once",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: inDb("erpcut", async (database, name) => {
    const a = erpOn(database), b = erpOn(database);
    const { objectId: shop } = await a.team.warehouses.create({ name: "Shop" }, ana);
    const program = new URL("./_erp_shipper.ts", import.meta.url).pathname;
    const cut = async (type: string, at: number, back: boolean) => {
      const o = await approved(a, type, at % 2 ? shop : undefined);
      const { signal } = await new Deno.Command(Deno.execPath(), {
        args: [
          ...["run", "-A", "--no-check", "--frozen", program],
          ...[URI, name, o.id, String(at), ...(back ? [o.products[2]] : [])],
        ],
        stdout: "null",
        stderr: "null",
      }).output();
      const where = `${type}${back ? ", giving back" : ""}, killed at its write ${at}`;
      const left = (await a.team.orders.get(o.id)).status;
      if (left === "fulfilling") {
        await a.resume();
        assertEquals((await a.team.orders.get(o.id)).status, left, "nobody takes it so soon");
        await later(database, o.id);
        await Promise.all([a.resume(), b.resume()]);
        // Another of these orders may have taken this one at the same time.
        for (const until = Date.now() + 20_000; Date.now() < until;) {
          if ((await a.team.orders.get(o.id)).status !== left) break;
          await new Promise((r) => setTimeout(r, 20));
        }
      }
      const status = await agree(a, database, o, where);
      if (status === "approved") {
        await b.team.orders.fulfill(o.id, ana);
        assertEquals(await agree(a, database, o, `${where}, and again`), "fulfilled");
      }
      return { killed: signal === "SIGKILL", left };
    };
    for (const [type, back] of [["sale", false], ["purchase", false], ["sale", true]] as const) {
      let halves = 0;
      for (let at = 0, killed = true; killed; at += 4) {
        const some = await Promise.all([0, 1, 2, 3].map((i) => cut(type, at + i, back)));
        halves += some.filter((r) => r.left === "fulfilling").length;
        killed = some.every((r) => r.killed);
      }
      assert(halves >= 12, `${type}: ${halves} orders were half way`);
    }
  }),
});

Deno.test({
  name:
    "erp: a server that was asleep half way through an order moves nothing after another ended it",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: inDb("erpasleep", async (database) => {
    const awake = erpOn(database);
    for (const [back, theirs] of [[false, false], [true, false], [false, true]]) {
      for (let at = 0, slept = true; slept; at++) {
        const o = await approved(awake, "sale");
        let n = 0;
        slept = false;
        let wake = () => {};
        let asleep = () => {};
        const sleeping = new Promise<void>((r) => asleep = r);
        const fail = failingOn(back ? o.products[2] : undefined);
        const sleepy = erpOn(database, async (method, args) => {
          if (n++ === at) {
            slept = true;
            asleep();
            await new Promise<void>((r) => wake = r);
          }
          fail(method, args);
        });
        const run = sleepy.team.orders.fulfill(o.id, ana).catch(() => {});
        await Promise.race([sleeping, run]);
        // Somebody else ends it meanwhile: forwards, or back because there is no stock left.
        await later(database, o.id);
        const take = (change: number) =>
          awake.team.products.moveStock(o.products[1], { change, reason: "count" }, ana)
            .then(() => true, () => false);
        const short = theirs && slept && await take(-4);
        await awake.resume();
        if (short) await take(4);
        wake();
        await run;
        await later(database, o.id);
        await awake.resume();
        await agree(awake, database, o, `asleep at ${at}, back ${back}, theirs ${theirs}`);
        assert(at < 300);
      }
    }
  }),
});

Deno.test({
  name: "erp: an order that goes back is not taken by a server that was about to write",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: inDb("erpfence", async (database) => {
    const erp = erpOn(database);
    const o = await approved(erp, "sale");
    /** Stops just before it takes the second product, once. */
    const stopping = (then: () => void = () => {}) => {
      let go = () => {}, stopped = () => {}, once = false;
      const there = new Promise<void>((r) => stopped = r);
      const other = erpOn(database, async (method, args) => {
        if (method !== "updateIf" || args[0] !== "Product" || args[1] !== o.products[1]) return;
        if (once) return;
        once = true;
        stopped();
        await new Promise<void>((r) => go = r);
        then();
      });
      return { other, there, go: () => go() };
    };
    const first = stopping(() => {
      throw new Error("the disk is full");
    });
    const second = stopping();
    const asked = first.other.team.orders.fulfill(o.id, ana).catch(() => {});
    await first.there;
    await later(database, o.id);
    const resumed = second.other.resume();
    await second.there;
    first.go();
    await asked;
    second.go();
    await resumed;
    assertEquals(await agree(erp, database, o, "after going back"), "approved");
  }),
});

Deno.test({
  name: "erp: a server that starts ends the orders that were left half way, without being asked",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: inDb("erpboot", async (database, name, client) => {
    const erp = erpOn(database);
    const o = await approved(erp, "sale");
    let n = 0;
    const dead = erpOn(database, (method) => {
      if (WRITES.includes(method) && n++ >= 6) return new Promise(() => {});
    });
    void dead.team.orders.fulfill(o.id, ana);
    while (n <= 6) await new Promise((r) => setTimeout(r, 5));
    await later(database, o.id);
    const app = await createZenithApp({
      appId: name,
      masterKey: crypto.randomUUID() + crypto.randomUUID(),
      serverURL: "http://localhost:1/parse",
      port: 1,
      databaseURI: `${MONGO}/${name}?directConnection=true`,
    } as any);
    for (const until = Date.now() + 20_000; Date.now() < until;) {
      if ((await erp.team.orders.get(o.id)).status !== "fulfilling") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assertEquals(await agree(erp, database, o, "after the boot"), "fulfilled");
    const plan = JSON.stringify(
      await database.collection("Product").find({ "stockElsewhere.x": { $exists: true } })
        .explain(),
    );
    assert(
      !(await isMongo(database)) || plan.includes('"IXSCAN"'),
      "what a warehouse has is found by an index",
    );
    await dropApp(client, name, app);
  }),
});
