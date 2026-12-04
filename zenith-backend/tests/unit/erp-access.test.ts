/**
 * ERP routes for users: the customer of an order or invoice (and the supplier of an order) reads it; every other
 * ERP route stays with the master key. Another user's order is a 404, and API keys without a session are refused.
 */
import { assertEquals } from "@std/assert";
import { ERPTrait } from "../../src/traits/erp/erp.trait.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

const userPtr = (objectId: string) => ({ __type: "Pointer", className: "_User", objectId });

function setup() {
  const db = memDb();
  const t = (ERPTrait as any).create({ traits: { db } });
  return { db, call: routerFor(t.erp_routes) };
}

Deno.test("erp: the customer reads its orders and invoices; others get a 404", async () => {
  const { call, db } = setup();
  const order = await call(master, "POST", "/zen/erp/orders", {
    type: "sale",
    customer: userPtr("c1"),
    items: [{ qty: 2, price: 5 }],
  });
  assertEquals(order.status, 201);
  assertEquals(order.body.ACL, { c1: { read: true } });
  const purchase = (await call(master, "POST", "/zen/erp/orders", {
    type: "purchase",
    supplier: userPtr("s1"),
    items: [{ qty: 1, price: 1 }],
  })).body;
  const invoice = (await call(master, "POST", "/zen/erp/invoices", {
    customer: userPtr("c1"),
    lines: [{ description: "x", qty: 1, price: 1 }],
  })).body;
  // Written before the routes were open: no ACL, master key only.
  await db.create("ErpOrder", { type: "sale", items: [], customer: userPtr("c1") });

  assertEquals(
    (await call(user("c1"), "GET", `/zen/erp/orders/${order.body.objectId}`)).status,
    200,
  );
  assertEquals(
    (await call(user("c2"), "GET", `/zen/erp/orders/${order.body.objectId}`)).status,
    404,
  );
  assertEquals((await call(user("s1"), "GET", `/zen/erp/orders/${purchase.objectId}`)).status, 200);
  assertEquals(
    (await call(user("c1"), "GET", "/zen/erp/orders")).body.results.map((o: any) => o.objectId),
    [order.body.objectId],
  );
  assertEquals((await call(user("c2"), "GET", "/zen/erp/orders")).body.results, []);
  assertEquals(
    (await call(user("c1"), "GET", `/zen/erp/invoices/${invoice.objectId}`)).status,
    200,
  );
  assertEquals(
    (await call(user("c2"), "GET", `/zen/erp/invoices/${invoice.objectId}`)).status,
    404,
  );
  assertEquals((await call(user("c1"), "GET", "/zen/erp/invoices")).body.results.length, 1);
  assertEquals((await call(master, "GET", "/zen/erp/orders")).body.results.length, 3);

  // Changing the customer moves the ACL with it.
  await call(master, "PUT", `/zen/erp/orders/${order.body.objectId}`, { customer: userPtr("c2") });
  assertEquals(
    (await call(user("c1"), "GET", `/zen/erp/orders/${order.body.objectId}`)).status,
    404,
  );
  assertEquals(
    (await call(user("c2"), "GET", `/zen/erp/orders/${order.body.objectId}`)).status,
    200,
  );
});

Deno.test("erp: writes, stock, fulfilment, invoicing and payroll stay with the master key", async () => {
  const { call } = setup();
  const order = (await call(master, "POST", "/zen/erp/orders", {
    type: "sale",
    customer: userPtr("c1"),
    items: [{ qty: 1, price: 1 }],
  })).body;
  for (
    const [method, path, body] of [
      ["POST", "/zen/erp/orders", { type: "sale", items: [{ qty: 1, price: 1 }] }],
      ["PUT", `/zen/erp/orders/${order.objectId}`, { status: "approved" }],
      ["POST", `/zen/erp/orders/${order.objectId}/fulfill`, {}],
      ["POST", "/zen/erp/invoices", { customer: userPtr("c1"), lines: [] }],
      ["GET", "/zen/erp/products"],
      ["GET", "/zen/erp/employees"],
    ] as const
  ) {
    const s = (await call(user("c1"), method, path, body)).status;
    assertEquals(s === 401 || s === 403, true, `${method} ${path}: ${s}`);
  }
  assertEquals((await call(anon, "GET", "/zen/erp/orders")).status, 401);
  assertEquals((await call(keyOnly, "GET", "/zen/erp/orders")).status, 403);
});

Deno.test("erp: an unexpected failure is a generic 500; the detail stays in the log", async () => {
  const { call, db } = setup();
  db.find = () =>
    Promise.reject(new Error("connection to 10.0.0.12:27017 refused (secret detail)"));
  const quiet = console.error;
  console.error = () => {};
  try {
    const r = await call(master, "GET", "/zen/erp/products");
    assertEquals([r.status, r.body], [500, { code: 1, error: "Internal server error." }]);
  } finally {
    console.error = quiet;
  }
  assertEquals((await call(master, "GET", "/zen/erp/products/missing")).status, 404);
});
