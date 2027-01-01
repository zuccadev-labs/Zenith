/**
 * The ERP order class migration (traits/erp/erp-migrations.ts): ERP orders move from `Order` (shared with the
 * e-commerce plugin) to `ErpOrder` with their objectId, store orders stay, a cut run finishes on the next one, and
 * the rollback moves them back. Also through the migration trait, which the ERP trait registers it with.
 */
import { assertEquals, assertRejects } from "@std/assert";
import {
  ERP_ORDER_CLASS,
  erpOrderClassMigration,
  isErpOrder,
  moveErpOrders,
  restoreErpOrders,
} from "../../src/traits/erp/erp-migrations.ts";
import { ERPTrait } from "../../src/traits/erp/erp.trait.ts";
import { MigrationTrait } from "../../src/traits/migration/migration.trait.ts";
import { fakeDb } from "./_fake_db.ts";

/** fakeDb with paging, insert keeping the objectId, and read; `failDeleteAfter` cuts a run in the middle. */
function memoryDb(seed: Record<string, Record<string, any>[]>) {
  const base = fakeDb();
  Object.assign(base.rows, structuredClone(seed));
  let deletes = 0;
  const db = {
    ...base,
    failDeleteAfter: Infinity,
    find: async (c: string, where: Record<string, unknown> = {}, opts: any = {}) => {
      const all = await base.find(c, where);
      const skip = opts.skip ?? 0;
      return all.slice(skip, opts.limit ? skip + opts.limit : undefined);
    },
    insert: async (c: string, data: Record<string, any>) => {
      (base.rows[c] ??= []).push(structuredClone(data));
      return structuredClone(data);
    },
    delete: async (c: string, where: Record<string, unknown>) => {
      if (++deletes > db.failDeleteAfter) throw new Error("connection lost");
      await base.delete(c, where);
    },
  };
  return db;
}

const erp = (id: string, type = "sale") => ({
  objectId: id,
  type,
  status: "approved",
  items: [{ product: { __type: "Pointer", className: "Product", objectId: "p1" }, qty: 1 }],
  total: 10,
});
const store = (id: string) => ({
  objectId: id,
  type: "sale", // a store order with a field of the same name: still a store order
  status: "paid",
  paymentMethod: "card",
  shippingAddress: { country: "ES" },
  items: [],
});

Deno.test("isErpOrder: only purchase/sale orders without the store's required fields", () => {
  assertEquals(isErpOrder(erp("a")), true);
  assertEquals(isErpOrder(erp("b", "purchase")), true);
  assertEquals(isErpOrder(store("c")), false);
  assertEquals(isErpOrder({ objectId: "d", status: "pending", paymentMethod: "card" }), false);
  assertEquals(isErpOrder({ objectId: "e", type: "refund" }), false);
});

Deno.test("ERP orders move to ErpOrder with their objectId; store orders stay; a second run moves nothing", async () => {
  const db = memoryDb({ Order: [erp("o1"), store("s1"), erp("o2", "purchase")] });
  assertEquals(await moveErpOrders(db), { moved: 2, conflicts: 0 });
  assertEquals(db.rows.Order.map((o) => o.objectId), ["s1"]);
  assertEquals(db.rows[ERP_ORDER_CLASS].map((o) => o.objectId), ["o1", "o2"]);
  assertEquals(db.rows[ERP_ORDER_CLASS][0].items[0].qty, 1);
  assertEquals(await moveErpOrders(db), { moved: 0, conflicts: 0 });
  assertEquals(db.rows[ERP_ORDER_CLASS].length, 2);
});

Deno.test("a run cut between copy and delete finishes on the next run without duplicates", async () => {
  const db = memoryDb({ Order: [erp("o1"), erp("o2")] });
  db.failDeleteAfter = 0;
  await assertRejects(() => moveErpOrders(db), Error, "connection lost");
  // o1 was copied but is still in Order
  assertEquals(db.rows[ERP_ORDER_CLASS].length, 1);
  assertEquals(db.rows.Order.length, 2);
  db.failDeleteAfter = Infinity;
  assertEquals(await moveErpOrders(db), { moved: 2, conflicts: 0 });
  assertEquals(db.rows[ERP_ORDER_CLASS].map((o) => o.objectId).sort(), ["o1", "o2"]);
  assertEquals(db.rows.Order.length, 0);
});

Deno.test("an objectId taken in ErpOrder by another document is a conflict: nothing is lost", async () => {
  const db = memoryDb({
    Order: [erp("o1")],
    [ERP_ORDER_CLASS]: [{ objectId: "o1", note: "not an order" }],
  });
  assertEquals(await moveErpOrders(db), { moved: 0, conflicts: 1 });
  assertEquals(db.rows.Order.length, 1);
  await assertRejects(() => erpOrderClassMigration.up(db, null), Error, "objectId already used");
});

Deno.test("rollback moves every ErpOrder back to Order, also the ones created after the migration", async () => {
  const db = memoryDb({ Order: [erp("o1"), store("s1")] });
  await moveErpOrders(db);
  db.rows[ERP_ORDER_CLASS].push(erp("o9"));
  assertEquals(await restoreErpOrders(db), { moved: 2, conflicts: 0 });
  assertEquals(db.rows.Order.map((o) => o.objectId).sort(), ["o1", "o9", "s1"]);
  assertEquals(db.rows[ERP_ORDER_CLASS].length, 0);
});

Deno.test("the ERP trait registers the migration: run, status and rollback through the migration trait", async () => {
  const db = memoryDb({ Order: [erp("o1"), store("s1")] });
  const { migrations } = (MigrationTrait as any).create({ traits: { db, schema: {} } });
  (ERPTrait as any).create({ traits: { db, migrations } });
  const log = console.log;
  console.log = () => {};
  try {
    await migrations.migrate();
    assertEquals(db.rows[ERP_ORDER_CLASS].map((o) => o.objectId), ["o1"]);
    assertEquals(db.rows._Migration.map((m) => m.name), [
      "erp_001_order_class",
      "erp_002_customer_acl",
    ]);
    await migrations.migrate(); // applied: not run again
    // One of the engine's own: a rollback leaves it; reverting it is an explicit call.
    assertEquals((await migrations.rollback(2)).reverted, 0);
    await migrations.runDown("erp_001_order_class");
    assertEquals(db.rows.Order.map((o) => o.objectId).sort(), ["o1", "s1"]);
  } finally {
    console.log = log;
  }
});

Deno.test("ERP orders are created, read and fulfilled in ErpOrder; Order is left to the store", async () => {
  const db = fakeDb();
  const fns = new Map<string, (r: any) => Promise<any>>();
  const cloud = {
    define: (n: string, f: any) => fns.set(n, f),
    beforeSave: () => {},
    afterSave: () => {},
  };
  const { erp: api } = (ERPTrait as any).create({ traits: { db, cloud } });
  const master = { master: true, user: { objectId: "boss" } };
  const product = await api.createProduct(
    { sku: "A", name: "Pen", salePrice: 2, stockQty: 5 },
    master,
  );
  const order = await api.createOrder({
    type: "sale",
    items: [{ product: { objectId: product.objectId }, qty: 2, price: 2 }],
  }, master);
  assertEquals(db.rows.Order, undefined);
  assertEquals(db.rows[ERP_ORDER_CLASS].length, 1);
  await api.updateOrder(order.objectId, { status: "approved" }, master);
  await fns.get("erp_fulfillOrder")!({ params: { orderId: order.objectId }, master: true });
  assertEquals((await api.getOrder(order.objectId, master)).status, "fulfilled");
  assertEquals((await db.read("Product", product.objectId)).stockQty, 3);
});
