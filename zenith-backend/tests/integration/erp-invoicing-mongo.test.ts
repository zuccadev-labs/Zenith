// deno-lint-ignore-file no-explicit-any
/**
 * Invoicing on a real MongoDB with three replicas at once (three connections, three copies of the piece): numbers are
 * consecutive without gaps or repeats, payments never go over what is owed nor refunds over what was paid, a process
 * that dies half way leaves neither, and low stock, the pipeline and the tasks are answered by the database.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { CollaborationTrait } from "../../src/traits/collaboration/collaboration.trait.ts";
import { CRMTrait } from "../../src/traits/crm/crm.trait.ts";
import { ERPTrait } from "../../src/traits/erp/erp.trait.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const team = {
  user: { objectId: "t1", roles: [] },
  master: true,
  masterKey: true,
  adminUserId: "t1",
};
const master = { master: true };

/** Runs `fn` with as many replicas as asked, over one database. */
async function withReplicas(n: number, fn: (replicas: any[], database: any) => Promise<void>) {
  const name = `erpinv${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  const clients = await Promise.all(
    Array.from({ length: n }, () => new MongoClient(`${MONGO}/?directConnection=true`).connect()),
  );
  try {
    const replicas = clients.map((client) => {
      const adapter = createMongoAdapter(client.db(name));
      const db: any = createDb(() => adapter as never);
      const after: Record<string, any> = {}, before: Record<string, any> = {};
      const cloud = {
        define() {},
        beforeSave: (cls: string, f: any) => before[cls] = f,
        afterSave: (cls: string, f: any) => after[cls] = f,
        runBeforeSave: (cls: string, r: any) => before[cls]?.(r),
        runAfterSave: (cls: string, r: any) => after[cls]?.(r),
      };
      const traits: any = { db, cloud };
      for (const T of [CRMTrait, ERPTrait, CollaborationTrait]) {
        Object.assign(traits, (T as any).create({ traits }));
      }
      return { db, erp: traits.erp, team: traits.erp.team, after, traits };
    });
    await fn(replicas, clients[0].db(name));
  } finally {
    await clients[0].db(name).dropDatabase();
    await Promise.all(clients.map((c) => c.close()));
  }
}
const test = (name: string, replicas: number, fn: (r: any[], database: any) => Promise<void>) =>
  Deno.test({
    name: `erp on MongoDB: ${name}`,
    ignore: !MONGO,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: () => withReplicas(replicas, fn),
  });

const account = (r: any) => r.db.create("Account", { name: "Aceros" }).then((a: any) => a.objectId);
const draft = (r: any, accountId: string, price = 100) =>
  r.team.invoices.create({ accountId, lines: [{ description: "Horas", qty: 1, price }] }, team);
const range = (n: number, f: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => f(i + 1));
const five = (n: number) => String(n).padStart(5, "0");

test(
  "120 invoices sent and 60 orders made at once on three replicas are numbered in a row",
  3,
  async (r, database) => {
    const id = await account(r[0]);
    const product = await r[0].db.create("Product", { name: "Viga", salePrice: 5, stockQty: 1 });
    const drafts = await Promise.all(range(130, String).map((_, i) => draft(r[i % 3], id)));
    assert(drafts.every((d) => d.number === undefined), "a draft has no number");
    // Ten drafts are cancelled: they take nothing.
    const [cancelled, sent] = [drafts.slice(0, 10), drafts.slice(10)];
    await Promise.all([
      ...cancelled.map((d, i) =>
        r[i % 3].team.invoices.move(d.objectId, { status: "cancelled" }, team)
      ),
      // Each one is sent twice at once: only one of the two gets in, and it takes one number.
      ...sent.flatMap((d, i) =>
        [0, 1].map((n) =>
          r[(i + n) % 3].team.invoices.move(d.objectId, { status: "sent" }, team).catch(() => null)
        )
      ),
      ...range(60, String).map((_, i) =>
        r[i % 3].team.orders.create({
          type: i % 2 ? "sale" : "purchase",
          items: [{ productId: product.objectId, qty: 1 }],
        }, team)
      ),
    ]);
    const numbers = async (cls: string, where = {}) =>
      (await database.collection(cls).find(where).toArray()).map((d: any) => d.number).sort();
    assertEquals(await numbers("Invoice", { status: "sent" }), range(120, (n) => `INV-${five(n)}`));
    assertEquals(await numbers("Invoice", { status: "cancelled" }), Array(10).fill(undefined));
    assertEquals(await numbers("ErpOrder", { type: "sale" }), range(30, (n) => `ORD-${five(n)}`));
    assertEquals(
      await numbers("ErpOrder", { type: "purchase" }),
      range(30, (n) => `PUR-${five(n)}`),
    );
    assertEquals((await r[1].team.series.list()).results.length, 3, "one series of each kind");
  },
);

test("a write that fails uses no number, and numbers of before stay", 1, async ([r], database) => {
  const id = await account(r);
  await database.collection("Invoice").insertOne({
    number: "INV-1766000000000",
    status: "sent",
    total: 5,
    account: { __type: "Pointer", className: "Account", objectId: id },
  });
  const [a, b] = [await draft(r, id), await draft(r, id)];
  // The process dies when it writes the invoice.
  const { updateIf } = r.db;
  r.db.updateIf = (cls: string, ...rest: any[]) =>
    cls === "Invoice" ? Promise.reject(new Error("down")) : updateIf(cls, ...rest);
  await assertRejects(
    () => r.team.invoices.move(a.objectId, { status: "sent" }, team),
    Error,
    "down",
  );
  r.db.updateIf = updateIf;
  assertEquals(
    (await r.team.invoices.move(b.objectId, { status: "sent" }, team)).number,
    "INV-00001",
  );
  // The master key sends by changing the state: the same rule, and a number of its own is kept.
  assertEquals(
    (await r.erp.updateInvoice(a.objectId, { status: "sent" }, master)).number,
    "INV-00002",
  );
  const own = await r.erp.createInvoice({
    number: "A/7",
    account: { __type: "Pointer", className: "Account", objectId: id },
    lines: [{ description: "x", qty: 1, price: 1 }],
  }, master);
  assertEquals((await r.erp.updateInvoice(own.objectId, { status: "sent" }, master)).number, "A/7");
  assertEquals(
    await database.collection("Invoice").countDocuments({ number: "INV-1766000000000" }),
    1,
  );
});

test("a project sets its series; once used, its prefix and start stay", 2, async (r) => {
  const id = await account(r[0]);
  const series = r[0].team.series;
  const made = await series.create(
    { kind: "invoice", name: "2027", prefix: "2027-", start: 51, digits: 4, isDefault: true },
    team,
  );
  assertEquals([made.next, made.used], ["2027-0051", false]);
  // Both replicas see it at once: nothing is kept in memory.
  const send = async (more = {}) => {
    const d = await draft(r[1], id);
    return (await r[1].team.invoices.move(d.objectId, { status: "sent", ...more }, team)).number;
  };
  assertEquals([await send(), await send()], ["2027-0051", "2027-0052"]);
  for (const change of [{ prefix: "X-" }, { start: 1 }, { digits: 9 }]) {
    await assertRejects(() => series.update(made.objectId, change, team), Error, "already given");
  }
  assertEquals((await series.update(made.objectId, { name: "Año 2027" }, team)).name, "Año 2027");
  for (
    const bad of [
      { prefix: "2027-" }, // another series would write the same numbers
      { prefix: "20" }, // 20 + 271 is 202 + 71
      { prefix: "<b>" },
      { prefix: "Y-", start: 0 },
      { prefix: "Y-", start: 1.5 },
      { prefix: "Y-", used: true },
    ]
  ) {
    await assertRejects(
      () => series.create({ kind: "invoice", name: "x", ...bad }, team),
      Error,
      undefined,
      JSON.stringify(bad),
    );
  }
  const credit = await series.create({ kind: "invoice", name: "Abonos", prefix: "AB-" }, team);
  assertEquals([await send({ seriesId: credit.objectId }), await send()], [
    "AB-00001",
    "2027-0053",
  ]);
  const sale = (await series.list()).results.find((s: any) => s.kind === "sale");
  await assertRejects(() => send({ seriesId: sale.objectId }), Error, "not found");
});

test("payments and refunds at once on three replicas never go over", 3, async (r, database) => {
  const id = await account(r[0]);
  const { objectId } = await draft(r[0], id, 100);
  await r[0].team.invoices.move(objectId, { status: "sent" }, team);
  const many = async (n: number, f: (inv: any) => Promise<any>) =>
    (await Promise.allSettled(range(n, String).map((_, i) => f(r[i % 3].team.invoices))))
      .filter((x) => x.status === "fulfilled").length;
  const sum = async (type: string) =>
    (await database.collection("Payment").find({ type, status: "completed" }).toArray())
      .reduce((s: number, p: any) => s + Math.round(p.amount * 100), 0) / 100;

  const pay = (amount: number) => (inv: any) => inv.pay(objectId, { method: "card", amount }, team);
  assertEquals(await many(30, pay(9.99)), 10, "ten of 9.99 fit in 100");
  let now = await r[1].team.invoices.get(objectId);
  assertEquals([now.status, now.paidAmount, now.pendingAmount], ["sent", 99.9, 0.1]);
  assertEquals(await sum("payment"), 99.9);
  // Something of it is paid: it cannot be cancelled.
  await assertRejects(
    () => r[0].team.invoices.move(objectId, { status: "cancelled" }, team),
    Error,
    "give it back",
  );
  assertEquals((await r[2].team.invoices.pay(objectId, { method: "cash" }, team)).status, "paid");

  const refund = (amount: number, stillOwed = false) => (inv: any) =>
    inv.refund(objectId, { method: "card", amount, reason: "Devuelto", stillOwed }, team);
  assertEquals(await many(20, refund(15)), 6, "six of 15 fit in 100");
  now = await r[0].team.invoices.get(objectId);
  assertEquals([now.status, now.refundedAmount, now.pendingAmount], ["paid", 90, 0]);
  now = await refund(10, true)(r[0].team.invoices);
  assertEquals([now.status, now.pendingAmount, now.paidAt], ["sent", 10, null]);
  assertEquals([await sum("payment"), await sum("refund")], [100, 100]);

  // Each one is in the list, and none that was refused.
  const page = await r[0].team.invoices.payments(objectId, { count: "1", limit: "5" });
  assertEquals([page.count, page.results.length], [18, 5]);
  assertEquals(await database.collection("Payment").countDocuments(), 18);
  await new Promise((done) => setTimeout(done, 100));
  const trail = await database.collection("ERP_Audit").find({ referenceId: objectId }).toArray();
  const of = (action: string) => trail.filter((a: any) => a.action === action).length;
  assertEquals([of("INVOICE_PAYMENT"), of("INVOICE_PAID"), of("INVOICE_REFUNDED")], [10, 1, 7]);
});

test("a payment cut half way counts, or was never made", 1, async ([r], database) => {
  const id = await account(r);
  const { objectId } = await draft(r, id, 50);
  await r.team.invoices.move(objectId, { status: "sent" }, team);
  const { updateIf, read } = r.db;
  // It dies after the invoice counted it and before the payment said so.
  r.db.updateIf = (cls: string, ...rest: any[]) =>
    cls === "Payment" ? Promise.reject(new Error("down")) : updateIf(cls, ...rest);
  await assertRejects(() => r.team.invoices.pay(objectId, { method: "card", amount: 20 }, team));
  // It dies before the invoice counted it, and cannot even clean up.
  r.db.updateIf = (cls: string, ...rest: any[]) =>
    cls === "Invoice" ? Promise.reject(new Error("down")) : updateIf(cls, ...rest);
  const { delete: remove } = r.db;
  r.db.delete = () => Promise.reject(new Error("down"));
  await assertRejects(() => r.team.invoices.pay(objectId, { method: "card", amount: 7 }, team));
  Object.assign(r.db, { updateIf, read, delete: remove });
  assertEquals(await database.collection("Payment").countDocuments({ status: "recording" }), 1);
  const page = await r.team.invoices.payments(objectId, {});
  assertEquals(page.results.map((p: any) => [p.amount, p.status]), [[20, "completed"]]);
  assertEquals((await r.team.invoices.pay(objectId, { method: "card" }, team)).status, "paid");
  assertEquals(
    (await r.team.invoices.payments(objectId, {})).results.map((p: any) => p.amount).sort(),
    [20, 30],
  );
});

test(
  "an invoice paid before, and a payment written with the master key",
  1,
  async ([r], database) => {
    const old = await database.collection("Invoice").insertOne({
      number: "A1",
      status: "paid",
      total: 40,
    });
    const oldId = old.insertedId.toString();
    assertEquals((await r.team.invoices.get(oldId)).paidAmount, 40);
    await assertRejects(
      () => r.team.invoices.refund(oldId, { method: "cash", amount: 41, reason: "x" }, team),
      Error,
      "Only 40",
    );
    const back = await r.team.invoices.refund(
      oldId,
      { method: "cash", amount: 15, reason: "x" },
      team,
    );
    assertEquals([back.status, back.paidAmount, back.refundedAmount], ["paid", 40, 15]);

    const { objectId } = await draft(r, await account(r), 100);
    const write = async (amount: number) => {
      const p = await r.db.create("Payment", {
        amount,
        method: "card",
        status: "completed",
        invoice: { __type: "Pointer", className: "Invoice", objectId },
      });
      // Saved twice: it counts once.
      for (const _ of [1, 2]) await r.after.Payment({ object: p });
      return await r.team.invoices.get(objectId);
    };
    const part = await write(30);
    assertEquals([part.status, part.number, part.pendingAmount], ["sent", "INV-00001", 70]);
    const whole = await write(500);
    assertEquals([whole.status, whole.paidAmount], ["paid", 100], "never over what is owed");
  },
);

test(
  "low stock, the pipeline and the tasks come from the database, each one with its own",
  1,
  async ([r]) => {
    for (
      const [name, stockQty, minStockQty] of [["a", 5, 5], ["b", 6, 5], ["c", 0, 0], ["d", 9, 10]]
    ) {
      await r.db.create("Product", { name, stockQty, minStockQty, salePrice: 1 });
    }
    await r.db.create("Product", { name: "e", salePrice: 1 });
    await r.db.create("Product", { name: "f", salePrice: 1, minStockQty: 2 });
    const low = await r.team.products.list({ low: "1", order: "name", count: "1", limit: "3" });
    assertEquals([low.results.map((p: any) => p.name), low.count], [["a", "d", "f"], 3]);
    assertEquals((await r.team.products.list({ count: "1" })).count, 6);

    const mine = { ACL: { u1: { r: true, w: true } } };
    const deal = (stage: string, amount: number, currency?: string, more = {}) =>
      r.db.create("Deal", { title: `${stage} ${amount}`, stage, amount, currency, ...more });
    await deal("won", 10.1, "EUR", mine);
    await deal("won", 20.2, "EUR");
    await deal("won", 5, "USD", mine);
    await deal("proposal", 7);
    await deal("special", 1, "EUR", { workspaceId: "w1" });
    await r.db.create("WorkspaceMember", {
      user: { __type: "Pointer", className: "_User", objectId: "u2" },
      workspaceId: "w1",
      status: "active",
      role: "guest",
    });
    const as = (id: string) => ({ user: { objectId: id, roles: [] }, auth: { userId: id } });
    const summary = (ctx: any) => r.traits.crm.pipelineSummary(undefined, ctx);
    const all = await summary(master);
    assertEquals(all.stages.map((s: any) => [s.stage, s.count, s.totalAmount, s.deals.length]), [
      ["proposal", 1, 7, 1],
      ["won", 3, 35.3, 3],
      ["special", 1, 1, 1],
    ]);
    assertEquals([all.totalDeals, all.totals], [5, [{ currency: "EUR", amount: 31.3 }, {
      currency: "USD",
      amount: 12,
    }]]);
    const own = await summary(as("u1"));
    assertEquals(own.stages.map((s: any) => [s.stage, s.count, s.deals.length]), [["won", 2, 2]]);
    assertEquals((await summary(as("u2"))).stages.map((s: any) => s.stage), ["special"]);
    assertEquals((await summary(as("u3"))).totalDeals, 0);

    const ptr = (objectId: string) => ({ __type: "Pointer", className: "_User", objectId });
    // The same position in all of them: the pages neither repeat nor lose one.
    for (let i = 0; i < 9; i++) {
      await r.db.create("Task", {
        title: `${i}`,
        position: 1,
        author: ptr("u1"),
        assignee: ptr("u1"),
      });
    }
    await r.db.create("Task", {
      title: "of u2 for u1",
      position: 0,
      author: ptr("u2"),
      assignee: ptr("u1"),
    });
    await r.db.create("Task", { title: "of u2", position: 0, author: ptr("u2") });
    const tasks = (ctx: any, q = {}) => r.traits.collaboration.listTasks(q, ctx);
    const pages = await Promise.all(
      [0, 4, 8].map((skip) => tasks(as("u1"), { skip, limit: 4, count: "1" })),
    );
    assertEquals(pages.map((p) => [p.results.length, p.count]), [[4, 10], [4, 10], [2, 10]]);
    assertEquals(new Set(pages.flatMap((p) => p.results.map((t: any) => t.title))).size, 10);
    assertEquals((await tasks(as("u2"), { count: "1" })).count, 2);
    assertEquals((await tasks(as("u3"), { count: "1" })).count, 0);
    assertEquals(await tasks(master, { limit: 0, count: "1" }), { results: [], count: 11 });
  },
);
