/**
 * `/admin/crm` and `/admin/erp`: the operator's team works on everybody's records with a permission instead of the
 * master key. Without it nothing opens, a route takes only the fields it names, and stock, the state of an order and
 * the payment of an invoice change only through their own step.
 */
import { assert, assertEquals } from "@std/assert";
import { ZenithError } from "../../src/core/errors.ts";
import { AdminTrait } from "../../src/traits/admin/admin.trait.ts";
import { CRMTrait } from "../../src/traits/crm/crm.trait.ts";
import { ERPTrait } from "../../src/traits/erp/erp.trait.ts";
import { memDb, routerFor, user } from "./_route_harness.ts";

const PERMISSIONS: Record<string, string[]> = {
  seller: ["crm:*"],
  buyer: ["erp:*"],
  viewer: ["*:read"],
  payroll: ["employees:*"],
  manager: ["*:manage"],
};

function setup(off: string[] = []) {
  const db = memDb();
  const fns: Record<string, any> = {}, before: Record<string, any> = {};
  const cloud = {
    define: (n: string, f: any) => (fns[n] = f),
    beforeSave: (cls: string, f: any) => (before[cls] = f),
    afterSave() {},
    runBeforeSave: async (cls: string, request: any) => await before[cls]?.(request),
    run: (n: string, params: any, ctx: any) => fns[n]({ params, ...ctx }),
  };
  const traits: Record<string, any> = {
    db,
    cloud,
    permissions: {
      of: (roles: string[]) => Promise.resolve(roles.flatMap((r) => PERMISSIONS[r] ?? [])),
    },
  };
  Object.assign(traits, (CRMTrait as any).create({ traits }));
  Object.assign(traits, (ERPTrait as any).create({ traits }));
  const owner: Record<string, string> = {
    crm: "crm",
    crm_routes: "crm",
    erp: "erp",
    erp_routes: "erp",
  };
  traits["runtime-features"] = {
    featureOf: (c: string) => owner[c],
    isEnabled: (id: string) => !off.includes(id),
  };
  const admin = (AdminTrait as any).create({ traits });
  const dispatch = routerFor([
    ...admin["admin-routes"],
    ...traits.crm_routes,
    ...traits.erp_routes,
  ]);
  // The server's pipeline answers what a handler throws.
  const call = (...args: Parameters<typeof dispatch>) =>
    dispatch(...args).catch((e) => {
      if (!(e instanceof ZenithError)) throw e;
      return { status: e.httpStatus, body: e.toJSON() as any };
    });
  return { db, call };
}

const as = (id: string, ...roles: string[]) => {
  const ctx = user(id) as any;
  return { ...ctx, auth: { ...ctx.auth, userId: id, roles } } as any;
};
const seller = as("sara", "seller"), buyer = as("blas", "buyer"), viewer = as("vera", "viewer");
const payroll = as("paz", "payroll"), manager = as("mar", "manager"), nobody = as("carla");

Deno.test("admin crm: a permission opens everybody's records; without it, nothing", async () => {
  const { db, call } = setup();
  await db.create("_User", { username: "sara" });
  const mine = (await call(as("u1"), "POST", "/zen/crm/contacts", {
    name: "Eva",
    email: "eva@example.test",
  })).body;

  for (const who of [nobody, buyer, payroll, manager]) {
    assertEquals((await call(who, "GET", "/admin/crm/contacts")).status, 403);
  }
  for (const who of [nobody, buyer, viewer]) {
    const path = `/admin/crm/contacts/${mine.objectId}`;
    assertEquals((await call(who, "PUT", path, { name: "x" })).status, 403);
    assertEquals((await call(who, "DELETE", path)).status, 403);
  }
  // The person route still separates them: a permission does not change it.
  assertEquals((await call(seller, "GET", "/zen/crm/contacts")).body.results, []);

  const all = await call(viewer, "GET", "/admin/crm/contacts?count=1&limit=1");
  assertEquals([all.status, all.body.count, all.body.results[0].name], [200, 1, "Eva"]);
  const put = await call(seller, "PUT", `/admin/crm/contacts/${mine.objectId}`, {
    title: "Compras",
  });
  assertEquals([put.status, put.body.title, put.body.ACL], [200, "Compras", mine.ACL]);
});

Deno.test("admin crm: the team names no ACL, no score and no owner that does not exist", async () => {
  const { db, call } = setup();
  const leo = await db.create("_User", { username: "leo" });
  const contact = { name: "Eva", email: "eva@example.test" };
  for (
    const extra of [{ ACL: { "*": { read: true } } }, { score: 9 }, { workspaceId: "w1" }, {
      owner: { __type: "Pointer", className: "_User", objectId: "x" },
    }]
  ) {
    assertEquals(
      (await call(seller, "POST", "/admin/crm/contacts", { ...contact, ...extra })).status,
      400,
      JSON.stringify(extra),
    );
  }
  assertEquals(
    (await call(seller, "POST", "/admin/crm/contacts", { ...contact, ownerId: "ghost" })).status,
    404,
  );
  const made = await call(seller, "POST", "/admin/crm/contacts", {
    ...contact,
    ownerId: leo.objectId,
  });
  assertEquals(made.status, 201, JSON.stringify(made.body));
  assertEquals(made.body.owner.objectId, leo.objectId);
  // Its owner reaches it as any person does.
  assertEquals(
    (await call(as(leo.objectId), "GET", `/zen/crm/contacts/${made.body.objectId}`)).status,
    200,
  );
  assertEquals(
    (await call(nobody, "GET", `/zen/crm/contacts/${made.body.objectId}`)).status,
    404,
  );
  const page = (await call(viewer, "GET", "/admin/crm/contacts")).body;
  assertEquals(page.names._User, { [leo.objectId]: "leo" });
});

Deno.test("crm: companies and activities go by their owner; an activity is seen by who sees its subject", async () => {
  const { call } = setup();
  const ana = as("ana"), bob = as("bob");
  const company = (await call(ana, "POST", "/zen/crm/accounts", { name: "Aceros" })).body;
  assertEquals((await call(bob, "GET", `/zen/crm/accounts/${company.objectId}`)).status, 404);
  assertEquals(
    (await call(bob, "POST", "/zen/crm/activities", {
      type: "note",
      subject: "x",
      accountId: company.objectId,
    })).status,
    404,
  );
  const note = await call(seller, "POST", "/admin/crm/activities", {
    type: "note",
    subject: "Llamar en enero",
    accountId: company.objectId,
  });
  assertEquals(note.status, 201, JSON.stringify(note.body));
  const path = `/zen/crm/activities/${note.body.objectId}`;
  assertEquals((await call(ana, "GET", path)).status, 200);
  assertEquals((await call(ana, "PUT", path, { subject: "y" })).status, 403);
  assertEquals((await call(bob, "GET", path)).status, 404);
  assertEquals(
    (await call(seller, "PUT", `/admin/crm/activities/${note.body.objectId}`, { accountId: null }))
      .status,
    400,
  );
});

Deno.test("admin crm: the summary keeps each currency apart", async () => {
  const { db, call } = setup();
  const u = await db.create("_User", { username: "leo" });
  for (const [amount, currency] of [[10, "EUR"], [5.5, "EUR"], [7, "USD"]]) {
    const r = await call(seller, "POST", "/admin/crm/deals", {
      title: "t",
      stage: "proposal",
      amount,
      currency,
      ownerId: u.objectId,
    });
    assertEquals(r.status, 201, JSON.stringify(r.body));
  }
  const s = (await call(viewer, "GET", "/admin/crm/pipeline/summary")).body;
  assertEquals(s.totals, [{ currency: "EUR", amount: 15.5 }, { currency: "USD", amount: 7 }]);
  assertEquals([s.stages[0].count, s.stages[0].deals], [3, undefined]);
});

const product = { sku: "A-1", name: "Tornillo", salePrice: 2, costPrice: 1, stockQty: 5 };

Deno.test("admin erp: stock moves with a reason, never below none, and leaves who did it", async () => {
  const { db, call } = setup();
  for (const who of [nobody, seller, viewer, payroll]) {
    assertEquals((await call(who, "POST", "/admin/erp/products", product)).status, 403);
  }
  // An API key never administers, whatever its scopes.
  assertEquals(
    (await call({ ...buyer, apiKey: { scopes: ["*"] } }, "GET", "/admin/erp/products")).status,
    401,
  );
  const p = (await call(buyer, "POST", "/admin/erp/products", product)).body;
  const path = `/admin/erp/products/${p.objectId}`;
  assertEquals((await call(buyer, "POST", "/admin/erp/products", product)).status, 400);
  assertEquals((await call(buyer, "PUT", path, { stockQty: 999 })).status, 400);
  assertEquals((await call(buyer, "POST", `${path}/stock`, { change: -2 })).status, 400);
  assertEquals(
    (await call(buyer, "POST", `${path}/stock`, { change: -6, reason: "rotas" })).status,
    409,
  );
  const moved = await call(buyer, "POST", `${path}/stock`, { change: -2, reason: "rotas" });
  assertEquals([moved.status, moved.body.stockQty], [200, 3]);
  // Two at once: none is lost.
  await Promise.all(
    [1, 1, 1, 1].map((change) => call(buyer, "POST", `${path}/stock`, { change, reason: "r" })),
  );
  assertEquals((await db.read("Product", p.objectId))!.stockQty, 7);
  const trail = (await db.find("ERP_Audit", { action: "STOCK_MOVED" })) as any[];
  assertEquals(trail.length, 5);
  assert(JSON.stringify(trail[0]).includes("blas"), JSON.stringify(trail[0]));
});

Deno.test("admin erp: an order takes its steps, and only its own step moves the stock", async () => {
  const { db, call } = setup();
  const p = (await call(buyer, "POST", "/admin/erp/products", product)).body;
  const v = (await call(buyer, "POST", "/admin/erp/suppliers", { name: "Norte" })).body;
  const order = async (type: string, qty: number, more = {}) =>
    (await call(buyer, "POST", "/admin/erp/orders", {
      type,
      items: [{ productId: p.objectId, qty }],
      ...more,
    })).body;
  assertEquals(
    (await call(buyer, "POST", "/admin/erp/orders", {
      type: "sale",
      status: "fulfilled",
      items: [{ productId: p.objectId, qty: 1 }],
    })).status,
    400,
  );
  assertEquals(
    (await call(buyer, "POST", "/admin/erp/orders", {
      type: "sale",
      items: [{ productId: "ghost", qty: 1 }],
    })).status,
    404,
  );
  const step = (id: string, what: string, body?: unknown) =>
    call(buyer, "POST", `/admin/erp/orders/${id}/${what}`, body);

  const sale = await order("sale", 4);
  assertEquals([sale.status, sale.subtotal], ["draft", 8]); // the product's own price
  assertEquals((await step(sale.objectId, "fulfill")).status >= 400, true); // still a draft
  assertEquals((await step(sale.objectId, "status", { status: "fulfilled" })).status, 409);
  assertEquals(
    (await step(sale.objectId, "status", { status: "approved" })).body.status,
    "approved",
  );
  assertEquals(
    (await call(buyer, "PUT", `/admin/erp/orders/${sale.objectId}`, { notes: "x" })).status,
    409,
  );
  assertEquals((await step(sale.objectId, "fulfill")).body.status, "fulfilled");
  assertEquals((await db.read("Product", p.objectId))!.stockQty, 1);
  assertEquals((await step(sale.objectId, "fulfill")).status >= 400, true); // once
  assertEquals((await db.read("Product", p.objectId))!.stockQty, 1);

  const purchase = await order("purchase", 10, { vendorId: v.objectId });
  assertEquals([purchase.vendor.objectId, purchase.subtotal], [v.objectId, 10]);
  await step(purchase.objectId, "status", { status: "approved" });
  assertEquals((await step(purchase.objectId, "fulfill")).body.status, "fulfilled");
  assertEquals((await db.read("Product", p.objectId))!.stockQty, 11);

  // One that fails halfway leaves the stock and the order as they were, to be tried again.
  const q = await db.create("Product", { name: "Tuerca", stockQty: 7 });
  const half = (await call(buyer, "POST", "/admin/erp/orders", {
    type: "purchase",
    items: [{ productId: p.objectId, qty: 5 }, { productId: q.objectId, qty: 5 }],
  })).body;
  await step(half.objectId, "status", { status: "approved" });
  const update = db.updateIf;
  let writes = 0;
  db.updateIf = ((...args: Parameters<typeof update>) => {
    if (args[0] === "Product" && ++writes === 2) throw new ZenithError(1, "the database is down");
    return update.apply(db, args);
  }) as typeof update;
  assert((await step(half.objectId, "fulfill")).status >= 400);
  db.updateIf = update;
  assertEquals((await db.read("Product", p.objectId))!.stockQty, 11);
  assertEquals((await db.read("Product", q.objectId))!.stockQty, 7);
  assertEquals((await step(half.objectId, "fulfill")).body.status, "fulfilled");
  assertEquals((await db.read("Product", p.objectId))!.stockQty, 16);
  assertEquals((await db.read("Product", q.objectId))!.stockQty, 12);

  const page = (await call(viewer, "GET", "/admin/erp/orders?count=1")).body;
  assertEquals([page.count, page.names.Supplier], [3, { [v.objectId]: "Norte" }]);
});

Deno.test("admin erp: an invoice is paid once, by its own step, with a payment behind it", async () => {
  const { db, call } = setup();
  const company = await db.create("Account", { name: "Aceros" });
  const lines = [{ description: "Horas", qty: 2, price: 50, tax: 21 }];
  assertEquals((await call(buyer, "POST", "/admin/erp/invoices", { lines })).status, 400);
  const made = await call(buyer, "POST", "/admin/erp/invoices", {
    lines,
    accountId: company.objectId,
  });
  assertEquals([made.status, made.body.total], [201, 121], JSON.stringify(made.body));
  const path = `/admin/erp/invoices/${made.body.objectId}`;
  assertEquals((await call(buyer, "PUT", path, { status: "paid" })).status, 400);
  assertEquals((await call(buyer, "POST", `${path}/payment`, { method: "cash" })).status, 409);
  assertEquals((await call(buyer, "POST", `${path}/status`, { status: "paid" })).status, 409);
  assertEquals((await call(buyer, "POST", `${path}/status`, { status: "sent" })).status, 200);
  const pays = await Promise.all(
    [1, 2].map(() => call(buyer, "POST", `${path}/payment`, { method: "cash" })),
  );
  assertEquals(pays.map((r) => r.status).sort(), [200, 409]);
  assertEquals((await db.find("Payment")).map((x: any) => x.amount), [121]);
  assertEquals((await call(viewer, "POST", `${path}/payment`, { method: "cash" })).status, 403);
});

Deno.test("admin erp: part payments and refunds ask for the permission, an amount and a reason", async () => {
  const { db, call } = setup();
  const company = await db.create("Account", { name: "Aceros" });
  const made = await call(buyer, "POST", "/admin/erp/invoices", {
    lines: [{ description: "Horas", qty: 1, price: 100 }],
    accountId: company.objectId,
  });
  assertEquals([made.body.number, made.body.pendingAmount], [undefined, 100]);
  const path = `/admin/erp/invoices/${made.body.objectId}`;
  const post = (who: any, step: string, body: Record<string, unknown>) =>
    call(who, "POST", `${path}/${step}`, body);
  const sent = await post(buyer, "status", { status: "sent" });
  assert(/^INV-\d+$/.test(sent.body.number), JSON.stringify(sent.body));
  const back = { method: "cash", amount: 5, reason: "Devuelto" };
  for (const who of [viewer, seller, nobody]) {
    assertEquals((await post(who, "payment", { method: "cash", amount: 5 })).status, 403);
    assertEquals((await post(who, "refund", back)).status, 403);
    assertEquals((await call(who, "POST", "/admin/erp/series", {})).status, 403);
    assertEquals((await call(who, "PUT", "/admin/erp/series/x", {})).status, 403);
  }
  assertEquals((await call(nobody, "GET", `${path}/payments`)).status, 403);
  assertEquals((await call(nobody, "GET", "/admin/erp/series")).status, 403);
  for (const amount of [0, -5, 0.001, 10.005, 1e13, "5"]) {
    assertEquals(
      (await post(buyer, "payment", { method: "cash", amount })).status,
      400,
      `${amount}`,
    );
  }
  // Nothing can be written by hand: not the sums, not the number.
  for (const extra of [{ paidAmount: 100 }, { status: "paid" }, { type: "refund" }]) {
    assertEquals((await post(buyer, "payment", { method: "cash", ...extra })).status, 400);
  }
  assertEquals((await call(buyer, "PUT", path, { number: "1" })).status, 400);
  assertEquals((await post(buyer, "refund", back)).status, 409, "nothing was paid");
  const part = await post(buyer, "payment", { method: "cash", amount: 40 });
  assertEquals([part.body.status, part.body.paidAmount, part.body.pendingAmount], ["sent", 40, 60]);
  assertEquals((await post(buyer, "payment", { method: "cash", amount: 60.01 })).status, 409);
  assertEquals((await post(buyer, "status", { status: "cancelled" })).status, 409);
  assertEquals((await post(buyer, "refund", { method: "cash", amount: 5 })).status, 400);
  const given = await post(buyer, "refund", { ...back, amount: 40, stillOwed: true });
  assertEquals([given.body.pendingAmount, given.body.refundedAmount], [100, 40]);
  assertEquals((await post(buyer, "status", { status: "cancelled" })).body.pendingAmount, 0);
  const list = (await call(viewer, "GET", `${path}/payments?count=1`)).body;
  assertEquals([list.count, list.results.map((p: any) => p.type).sort()], [2, [
    "payment",
    "refund",
  ]]);
});

Deno.test("admin erp: salaries need their own permission: no pattern gives it, and the audit does not keep them", async () => {
  const { db, call } = setup();
  const body = {
    name: "Eva",
    email: "eva@example.test",
    role: "Dev",
    department: "IT",
    salary: 41234,
    startDate: "2026-01-01T00:00:00.000Z",
  };
  for (const who of [nobody, buyer, viewer, manager, seller]) {
    assertEquals((await call(who, "GET", "/admin/erp/employees")).status, 403);
    assertEquals((await call(who, "POST", "/admin/erp/employees", body)).status, 403);
  }
  const made = await call(payroll, "POST", "/admin/erp/employees", body);
  assertEquals(made.status, 201, JSON.stringify(made.body));
  const path = `/admin/erp/employees/${made.body.objectId}`;
  assertEquals((await call(payroll, "PUT", path, { salary: 45678 })).body.salary, 45678);
  assertEquals((await call(payroll, "PUT", path, { status: "terminated" })).status, 200);
  assertEquals((await call(payroll, "GET", "/admin/erp/products")).status, 403);
  const trail = JSON.stringify(await db.find("ERP_Audit"));
  assert(!trail.includes("45678") && !trail.includes("41234"), trail);
});

Deno.test("admin: a piece turned off answers 404, and /admin/me lists only the ones that are on", async () => {
  const { call } = setup(["erp"]);
  assertEquals((await call(buyer, "GET", "/admin/erp/products")).status, 404);
  assertEquals((await call(seller, "GET", "/admin/crm/contacts")).status, 200);
  assertEquals((await call(nobody, "GET", "/admin/me")).body.pieces, ["crm"]);
});
