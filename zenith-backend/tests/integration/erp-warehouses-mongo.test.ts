/**
 * Warehouses on a real MongoDB with two engines at once: no unit is lost or doubled by simultaneous sales, transfers and
 * counts, nor by a process killed in the middle, and the movements say how each warehouse came to have what it has.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createZenithApp } from "../../src/mod.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { ERPTrait } from "../../src/traits/erp/erp.trait.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const URI = `${MONGO}/?directConnection=true`;
const master = crypto.randomUUID() + crypto.randomUUID();
const point = (className: string, objectId: string) => ({
  __type: "Pointer",
  className,
  objectId,
});

async function boot(appId: string) {
  const { handler } = await createZenithApp({
    appId,
    masterKey: master,
    serverURL: "http://localhost:1/parse",
    port: 1,
    databaseURI: `${MONGO}/${appId}?directConnection=true`,
    features: { erp: true },
  } as any);
  return async (method: string, path: string, body?: unknown) => {
    const req = new Request(`http://zenith.test/zen/erp${path}`, {
      method,
      headers: {
        "X-Parse-Application-Id": appId,
        "X-Parse-Master-Key": master,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    (req as any).__socketAddr = { hostname: "127.0.0.1" };
    const res = await handler!(req);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
}
type Call = Awaited<ReturnType<typeof boot>>;

/** What the warehouses of a product have, by the breakdown and by adding up its movements: they must agree. */
async function places(call: Call, product: string): Promise<Record<string, number>> {
  const stock = async () => (await call("GET", `/inventory/${product}/stock`)).body;
  const body = await stock();
  const now = Object.fromEntries(
    body.warehouseBreakdown.map((w: any) => [w.warehouse.objectId, w.quantity]),
  );
  assertEquals(
    Object.values<number>(now).reduce((a, b) => a + b, 0),
    body.globalStock,
    "the total is what the warehouses have",
  );
  const added: Record<string, number> = Object.fromEntries(Object.keys(now).map((k) => [k, 0]));
  for (let skip = 0;; skip += 500) {
    const page = await call(
      "GET",
      `/inventory/movements?productId=${product}&limit=500&skip=${skip}&order=objectId`,
    );
    for (const m of page.body.results) {
      if (m.from) added[m.from.objectId] -= m.qty;
      if (m.to) added[m.to.objectId] += m.qty;
    }
    if (page.body.results.length < 500) break;
  }
  // The last write of a process that was killed may land while this reads: what counts is a moment when nothing moves.
  const after = await stock();
  if (JSON.stringify(after) !== JSON.stringify(body)) return places(call, product);
  assertEquals(added, now, "the movements add up to what there is");
  return now;
}

Deno.test({
  name:
    "erp warehouses: two engines sell, count and transfer at once without losing or doubling a unit",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const appId = `erpwh${Date.now()}`;
    const client = await new MongoClient(URI).connect();
    try {
      const [a, b] = [await boot(appId), await boot(appId)];
      const make = async (path: string, body: unknown) => {
        const r = await a("POST", path, body);
        assertEquals(r.status, 201, JSON.stringify(r.body));
        return r.body.objectId as string;
      };
      const product = (name: string, stockQty: number) =>
        make("/products", { sku: name, name, salePrice: 1, stockQty });
      const order = async (type: string, id: string, qty: number, warehouse?: string) => {
        const o = await make("/orders", {
          type,
          items: [{ product: point("Product", id), qty, price: 1 }],
          ...(warehouse ? { warehouse: point("Warehouse", warehouse) } : {}),
        });
        await a("PUT", `/orders/${o}`, { status: "approved" });
        return o;
      };
      const ok = async (calls: Array<Promise<{ status: number }>>) =>
        (await Promise.all(calls)).filter((r) => r.status === 200).length;
      const ship = (call: Call, o: string) => call("POST", `/orders/${o}/fulfill`);

      // Nobody made a warehouse: everything as before.
      const chair = await product("chair", 100);
      assertEquals((await ship(a, await order("sale", chair, 10))).status, 200);
      const plain = (await a("GET", `/products/${chair}`)).body;
      assertEquals([plain.stockQty, plain.stockElsewhere], [90, undefined]);
      assertEquals((await a("GET", `/inventory/${chair}/stock`)).body.warehouseBreakdown, []);
      assertEquals((await a("GET", "/warehouses")).body.results, []);
      // One from before this version, that has no movement.
      await client.db(appId).collection<any>("Product").insertOne({
        _id: "old",
        name: "old",
        stockQty: 7,
      });

      // The first two, one in each engine at once: one main warehouse, with all there was.
      const [north, south] = (await Promise.all([
        a("POST", "/warehouses", { name: "North" }),
        b("POST", "/warehouses", { name: "South", code: "S" }),
      ])).map((r) => r.body.objectId as string);
      const all = (await b("GET", "/warehouses?count=1")).body;
      assertEquals(all.count, 3);
      assertEquals(
        all.results.filter((w: any) => w.isDefault).map((w: any) => w.objectId),
        ["main"],
      );
      assertEquals(await places(a, chair), { main: 90, [north]: 0, [south]: 0 });
      const old = (await a("GET", `/inventory/old/stock`)).body;
      assertEquals([old.globalStock, old.warehouseBreakdown[0].quantity], [7, 7]);

      const transfer = (call: Call, id: string, from: string, to: string, qty: number) =>
        call("POST", `/products/${id}/transfer`, {
          fromWarehouseId: from,
          toWarehouseId: to,
          qty,
          reason: "restock",
        });
      // Twenty ask for 10 of the 90 there are.
      assertEquals(
        await ok(
          Array.from(
            { length: 20 },
            (_, i) => transfer(i % 2 ? a : b, chair, "main", i % 3 ? north : south, 10),
          ),
        ),
        9,
      );
      const after = await places(b, chair);
      assertEquals([after.main, after[north] + after[south]], [0, 90]);
      // The nine that won may all have gone north: the south one sells some below.
      assertEquals((await transfer(a, chair, north, south, 10)).status, 200);
      const none = await transfer(a, chair, "main", north, 1);
      assertEquals([none.status, none.body], [409, {
        reason: "not_enough_stock",
        products: [{ productId: chair, name: "chair", there: 0, asked: 1 }],
        code: 119,
        error: "There are 0 in it: 1 cannot be taken.",
      }]);

      // Sales, purchases, counts and transfers of the same product, all at once.
      const table = await product("table", 0);
      await a("POST", `/products/${table}/stock`, {
        change: 30,
        reason: "count",
        warehouseId: north,
      });
      const sales = await Promise.all(
        Array.from({ length: 12 }, () => order("sale", table, 3, north)),
      );
      const buys = await Promise.all(
        Array.from({ length: 4 }, () => order("purchase", table, 5, south)),
      );
      const [sold, bought, lost] = await Promise.all([
        ok(sales.flatMap((o) => [ship(a, o), ship(b, o)])),
        ok(buys.flatMap((o) => [ship(a, o), ship(b, o)])),
        ok(Array.from({ length: 5 }, (_, i) =>
          (i % 2 ? a : b)("POST", `/products/${table}/stock`, {
            change: -1,
            reason: "broken",
            warehouseId: south,
          }))),
        ok(Array.from({ length: 6 }, (_, i) => transfer(i % 2 ? a : b, table, north, south, 1))),
      ]);
      assertEquals(bought, 4, "each purchase comes in once");
      const left = await places(a, table);
      assert(left[north] >= 0 && left[south] >= 0);
      assertEquals(left.main + left[north] + left[south], 30 - sold * 3 + bought * 5 - lost);
      const stuck = (await a(
        "GET",
        `/orders?where=${encodeURIComponent(JSON.stringify({ type: "sale", status: "approved" }))}`,
      )).body.results.length;
      assertEquals(sold + stuck, 12, "an order ships once or stays approved");

      // Another warehouse has them, not this one.
      const far = await order("sale", chair, 5);
      const short = await ship(a, far);
      assertEquals([short.status, short.body], [400, {
        reason: "not_enough_stock",
        products: [{ productId: chair, name: "chair", there: 0, asked: 5 }],
        code: 102,
        error: "Not enough stock:\n'chair': there are 0, 5 are needed.",
      }]);
      assertEquals(
        (await a("PUT", `/orders/${far}`, { warehouse: point("Warehouse", south) })).status,
        200,
      );
      assertEquals((await ship(a, far)).status, 200);
      const twice = await ship(a, far);
      assertEquals([twice.status, twice.body.code, twice.body.reason, twice.body.status], [
        400,
        102,
        "wrong_state",
        "fulfilled",
      ]);
      const [m] = (await a("GET", `/inventory/movements?orderId=${far}`)).body.results;
      assertEquals(
        [m.type, m.qty, m.change, m.from.objectId, m.to, m.product.objectId],
        ["sale", 5, -5, south, undefined, chair],
      );

      // Closed: it sells nothing and takes nothing in, but it can be emptied.
      assertEquals((await a("PUT", "/warehouses/main", { status: "inactive" })).status, 409);
      await a("PUT", `/warehouses/${south}`, { status: "inactive" });
      assertEquals((await transfer(a, chair, north, south, 1)).status, 400);
      const has = (await places(a, chair))[south];
      assertEquals((await transfer(a, chair, south, "main", has)).status, 200);
      const inMain = (await a("GET", "/warehouses/main/stock?count=1")).body;
      assertEquals(
        inMain.results.map((p: any) => [p.name, p.quantity]),
        [["chair", has], ["old", 7]],
      );
      assertEquals(
        (await a("GET", `/warehouses/${south}/stock`)).body.results.map((p: any) => p.name),
        ["table"],
      );

      // The master key writes the total: the main one takes the difference, and where the rest is stays.
      const before = await places(a, chair);
      await b("PUT", `/products/${chair}`, {
        stockQty: { __op: "Increment", amount: 4 },
        stockElsewhere: {},
        name: "Chair",
      });
      assertEquals(await places(a, chair), { ...before, main: before.main + 4 });
      const total = (await a("GET", `/products/${chair}`)).body.stockQty;
      await a("PUT", `/products/${chair}`, { stockQty: total - 1 });
      assertEquals(await places(a, chair), { ...before, main: before.main + 3 });
    } finally {
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name:
    "erp warehouses: a process killed while it transfers has moved each unit or not, never half",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const appId = `erpkill${Date.now()}`;
    const client = await new MongoClient(URI).connect();
    try {
      const call = await boot(appId);
      const id = (await call("POST", "/products", {
        sku: "k",
        name: "k",
        salePrice: 1,
        stockQty: 50,
      })).body.objectId;
      const north = (await call("POST", "/warehouses", { name: "North" })).body.objectId;
      const mover = new URL("./_erp_mover.ts", import.meta.url).pathname;
      let moved = 0;
      for (let i = 0; i < 8; i++) {
        const child = new Deno.Command(Deno.execPath(), {
          args: ["run", "-A", "--no-check", "--frozen", mover, URI, appId, id, "main", north],
          stdout: "piped",
          stderr: "null",
        }).spawn();
        const out = child.stdout.getReader();
        await out.read(); // ready
        const written = () => client.db(appId).collection("ErpStockMovement").countDocuments();
        for (const until = Date.now() + 20_000; await written() === moved;) {
          assert(Date.now() < until, "it moves nothing");
        }
        await new Promise((r) => setTimeout(r, Math.random() * 100));
        child.kill("SIGKILL");
        await child.status;
        await out.cancel();
        const now = await places(call, id);
        assertEquals(now.main + now[north], 50);
        moved = await written();
      }
    } finally {
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name: "erp warehouses: the team sells from one of them, and each movement says who, when and why",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const client = await new MongoClient(URI).connect();
    const database = client.db(`erpteam${Date.now()}`);
    try {
      const adapter = createMongoAdapter(database);
      const db = createDb(() => adapter as never);
      const fns: Record<string, (r: any) => Promise<unknown>> = {};
      const cloud = {
        define: (name: string, f: any) => fns[name] = f,
        run: (name: string, params: unknown, ctx: any) => fns[name]({ params, ...ctx }),
        beforeSave: () => {},
        afterSave: () => {},
      };
      const { team } = (ERPTrait as any).create({ traits: { db, cloud } }).erp;
      const ctx = { master: true, adminUserId: "ana", user: { objectId: "ana" } };
      const product = await team.products.create({
        sku: "s",
        name: "s",
        salePrice: 1,
        stockQty: 4,
      }, ctx);
      const { objectId: shop } = await team.warehouses.create({ name: "Shop" }, ctx);
      await team.products.moveStock(product.objectId, {
        change: 3,
        reason: "found",
        warehouseId: shop,
      }, ctx);
      const order = await team.orders.create({
        type: "sale",
        warehouseId: shop,
        items: [{ productId: product.objectId, qty: 2 }],
      }, ctx);
      assertEquals(order.warehouse.objectId, shop);
      await team.orders.move(order.objectId, { status: "approved" }, ctx);
      await team.orders.fulfill(order.objectId, ctx);
      const { results } = await team.movements({ order: "createdAt" });
      assertEquals(
        results.map((m: any) => [m.type, m.change, m.reason, m.user.objectId]),
        [
          ["initial", 4, undefined, "ana"],
          ["adjustment", 3, "found", "ana"],
          ["sale", -2, undefined, "ana"],
        ],
      );
      // Two processes that died: one after moving the units, that counts, and one before.
      const { lastMovement } = await team.products.get(product.objectId);
      await db.update("ErpStockMovement", { objectId: lastMovement }, { status: "recording" });
      const { objectId: _id, ...never } = results[1];
      await db.create("ErpStockMovement", { ...never, status: "recording" });
      assertEquals((await team.movements({ order: "createdAt" })).results.length, 3);
      assert(results.every((m: any) => Date.parse(m.createdAt) > Date.now() - 60_000));
      assertEquals(
        (await team.products.warehouses(product.objectId)).results.map((w: any) => [
          w.warehouseName,
          w.quantity,
        ]),
        [["General", 4], ["Shop", 1]],
      );
    } finally {
      await database.dropDatabase();
      await client.close();
    }
  },
});
