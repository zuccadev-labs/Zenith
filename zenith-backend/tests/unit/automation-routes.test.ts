/**
 * /zen/automation/*: who may call them, what a rule may say, and rules that really run from the event bus: conditions,
 * class, order, failures, loops, and each app on its own database. The webhook goes to a real local server.
 */
import { assert, assertEquals } from "@std/assert";
import { AutomationTrait, classOfEvent } from "../../src/traits/automation/automation.trait.ts";
import { createEventBus } from "../../src/traits/events/event-bus.trait.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

function rig() {
  const db = memDb();
  const events = createEventBus(() => {});
  const on = { automation: true };
  const caps = (AutomationTrait as any).create({
    traits: { db, events, "runtime-features": { isEnabled: () => on.automation } },
  });
  const routes = Object.entries(caps).find(([k]) => k.includes("routes"))![1] as any[];
  const call = routerFor(routes);
  const rule = (event: string, actions: unknown[], trigger = {}) =>
    call(master, "POST", "/zen/automation/rules", {
      name: "r",
      trigger: { event, ...trigger },
      actions,
    });
  const logs = () => db.rows.AutomationLog ?? [];
  /** Waits until `n` runs are logged, or the time is up. */
  const settle = async (n: number) => {
    for (let i = 0; i < 100 && logs().length < n; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
    return logs();
  };
  return { db, events, on, routes, call, rule, logs, settle };
}
const task = (title = "t") => ({ type: "create_task", params: { title } });

Deno.test("automation: every route is master-only", async () => {
  const { routes, call, db } = rig();
  assert(routes.length >= 7);
  for (const r of routes) {
    const p = r.path.replace(/:\w+/g, "x");
    for (const [ctx, status] of [[anon, 401], [user("u1"), 403], [keyOnly, 403]] as const) {
      const res = await call(ctx, r.method, p, r.method === "GET" ? undefined : {});
      assertEquals(res.status, status, `${r.method} ${r.path}`);
    }
  }
  assertEquals(db.rows.AutomationRule, undefined);
});

Deno.test("automation: a rule that could not run is refused with a 400", async () => {
  const { call, db } = rig();
  const ok = { name: "r", trigger: { event: "Deal.updated" }, actions: [task()] };
  const bad: unknown[] = [
    undefined,
    [],
    {},
    { ...ok, name: "" },
    { ...ok, runCount: 9 },
    { ...ok, objectId: "x" },
    { ...ok, actions: [] },
    { ...ok, actions: "create_task" },
    { ...ok, actions: [{ type: "launch_rocket" }] },
    { ...ok, actions: [null] },
    { ...ok, actions: [{ type: "wait", params: { hours: 2 } }] },
    { ...ok, actions: [{ type: "wait", params: { seconds: "x" } }] },
    { ...ok, actions: [{ type: "run_sequence", params: { actions: [{ type: "nope" }] } }] },
    { ...ok, trigger: { event: "" } },
    { ...ok, trigger: "Deal.updated" },
    { ...ok, trigger: { event: "cron:0 9 * * 1" } },
    { ...ok, trigger: { event: "x", conditions: { field: "a", op: "like", value: 1 } } },
    { ...ok, trigger: { event: "x", conditions: { and: [{ field: "a", op: "$gt" }] } } },
    { ...ok, trigger: { event: "x", conditions: { and: {} } } },
  ];
  for (const b of bad) {
    const r = await call(master, "POST", "/zen/automation/rules", b);
    assertEquals(r.status, 400, JSON.stringify(b));
  }
  assertEquals(db.rows.AutomationRule ?? [], []);
  const made = await call(master, "POST", "/zen/automation/rules", ok);
  assertEquals(made.status, 201);
  const path = `/zen/automation/rules/${made.body.objectId}`;
  for (const b of [{ runCount: 0 }, { actions: [{ type: "nope" }] }, { trigger: {} }]) {
    assertEquals((await call(master, "PUT", path, b)).status, 400, JSON.stringify(b));
  }
  assertEquals((await call(master, "PUT", path, { name: "other" })).body.name, "other");
  assertEquals((await call(master, "GET", "/zen/automation/rules/none")).status, 404);
});

Deno.test("automation: an event runs the rules that match it, with their conditions and class", async () => {
  const { events, rule, settle, db, call } = rig();
  await rule("Deal.*", [task("all")]);
  await rule("Deal.updated", [task("won")], {
    conditions: { and: [{ field: "stage", op: "eq", value: "won" }] },
  });
  await rule("Deal.updated", [task("single")], {
    conditions: { field: "stage", op: "eq", value: "lost" },
  });
  await rule("*", [task("contacts")], { className: "Contact" });
  const inactive = await rule("Deal.updated", [task("off")]);
  await call(master, "POST", `/zen/automation/rules/${inactive.body.objectId}/toggle`);

  await events.emit("Deal.updated", { objectId: "d1", stage: "won" });
  await settle(2);
  assertEquals(db.rows.Task.map((t) => t.title).sort(), ["all", "won"]);
  assertEquals([db.rows.Task[0].targetClassName, db.rows.Task[0].targetId], ["Deal", "d1"]);

  // Another class whose name starts the same.
  await events.emit("Dealership.updated", { objectId: "x", stage: "won" });
  await events.emit("CRM.contactCreated", { objectId: "c1" });
  await settle(3);
  assertEquals(db.rows.Task.length, 3);
  assertEquals([db.rows.Task[2].title, db.rows.Task[2].targetClassName], ["contacts", "Contact"]);
});

Deno.test("automation: an action without a record to work on fails instead of touching another", async () => {
  const { events, rule, settle, db } = rig();
  const contact = await db.create("Contact", { name: "Ann" });
  const deal = await db.create("Deal", { name: "Big" });
  const mark = { type: "update_record", params: { fields: { marked: true } } };
  await rule("Order.paid", [mark]);
  await rule("Deal.updated", [mark]);
  await events.emit("Order.paid", { total: 3 });
  await settle(1);
  assertEquals((await db.read("Contact", contact.objectId))?.marked, undefined);
  await events.emit("Deal.updated", { objectId: deal.objectId });
  const logs = await settle(2);
  assertEquals(logs.map((l) => l.status), ["error", "success"]);
  assertEquals((await db.read("Deal", deal.objectId))?.marked, true);
});

Deno.test("automation: the log tells success, partial and error apart", async () => {
  const { call, rule } = rig();
  const fails = { type: "update_record", params: { fields: {} } };
  const run = async (actions: unknown[]) => {
    const { body } = await rule("Never.fired", actions);
    const r = await call(master, "POST", `/zen/automation/rules/${body.objectId}/test`, {});
    return [r.body.log.status, r.body.log.actionsRun];
  };
  assertEquals(await run([task()]), ["success", 1]);
  assertEquals(await run([task(), fails]), ["partial", 1]);
  assertEquals(await run([fails, task()]), ["partial", 1]);
  assertEquals(await run([fails]), ["error", 0]);
  assertEquals(await run([{ type: "run_sequence", params: { actions: [task(), fails] } }]), [
    "error",
    0,
  ]);
});

Deno.test("automation: a rule whose action fires its own event runs once", async () => {
  const { events, rule, settle } = rig();
  // Without the emailSync piece, send_email emits Email.send: the event these rules wait for.
  const mail = { type: "send_email", params: { to: "a@example.com", subject: "s", body: "b" } };
  await rule("Email.send", [mail]);
  await rule("Email.*", [mail]);
  await events.emit("Email.send", { to: "a" });
  // Each rule once for the event, and once for the one the other caused.
  assertEquals((await settle(4)).length, 4);
  await events.emit("Email.send", { to: "a" });
  assertEquals((await settle(8)).length, 8, "and again with the next event");
});

Deno.test("automation: off at runtime, no rule runs", async () => {
  const { events, rule, settle, on } = rig();
  await rule("Deal.updated", [task()]);
  on.automation = false;
  await events.emit("Deal.updated", { objectId: "d" });
  assertEquals((await settle(1)).length, 0);
});

Deno.test("automation: two apps in one process write each to its own database", async () => {
  const a = rig(), b = rig();
  await a.rule("Deal.updated", [task("from a")]);
  await a.events.emit("Deal.updated", { objectId: "d" });
  await a.settle(1);
  assertEquals(a.db.rows.Task.map((t) => t.title), ["from a"]);
  assertEquals(b.db.rows.Task, undefined);
});

Deno.test("automation: a webhook that is not delivered is a failed action", async () => {
  const got: string[] = [];
  let status = 200;
  const http = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    got.push(await req.text());
    return new Response("", { status });
  });
  const host = `127.0.0.1:${http.addr.port}`;
  const { call, rule } = rig();
  const { body } = await rule("Never.fired", [{
    type: "send_webhook",
    params: { url: `http://${host}/hook` },
  }]);
  const run = async () => {
    const r = await call(master, "POST", `/zen/automation/rules/${body.objectId}/test`, { a: 1 });
    return r.body.log.status;
  };
  try {
    assertEquals(await run(), "error", "a private address is refused");
    assertEquals(got.length, 0);
    Deno.env.set("ZENITH_WEBHOOKS_ALLOW_HOSTS", `http://${host}`);
    assertEquals([await run(), got.length], ["success", 1]);
    status = 500;
    assertEquals(await run(), "error");
  } finally {
    Deno.env.delete("ZENITH_WEBHOOKS_ALLOW_HOSTS");
    await http.shutdown();
  }
});

Deno.test("automation: the class of an event", () => {
  assertEquals(
    ["Deal.updated", "CRM.dealUpdated", "CRM.contactCreated", "Order.paid", "Email.send"].map(
      classOfEvent,
    ),
    ["Deal", "Deal", "Contact", undefined, undefined],
  );
});

Deno.test("automation: events do not read the rules each time, and a change to a rule counts at once", async () => {
  const { db, events, rule, settle, call, logs } = rig();
  let reads = 0;
  const find = db.find;
  db.find = (cls: string, ...rest: unknown[]) => {
    if (cls === "AutomationRule") reads++;
    return (find as any)(cls, ...rest);
  };
  for (let i = 0; i < 20; i++) await events.emit("Note.updated", { objectId: `n${i}` });
  await settle(0);
  assertEquals(reads, 1, "one read for twenty events");

  // Created, turned off, turned on and deleted: the next event already knows.
  const { body } = await rule("Note.updated", [task()]);
  await events.emit("Note.updated", { objectId: "a" });
  assertEquals((await settle(1)).length, 1);
  await call(master, "POST", `/zen/automation/rules/${body.objectId}/toggle`);
  await events.emit("Note.updated", { objectId: "b" });
  assertEquals((await settle(1)).length, 1);
  await call(master, "POST", `/zen/automation/rules/${body.objectId}/toggle`);
  await Promise.all(["c", "d", "e"].map((objectId) => events.emit("Note.updated", { objectId })));
  assertEquals((await settle(4)).length, 4);
  // Runs at the same time are all counted.
  assertEquals(db.rows.AutomationRule[0].runCount, 4);
  await call(master, "DELETE", `/zen/automation/rules/${body.objectId}`);
  await events.emit("Note.updated", { objectId: "f" });
  await settle(4);
  assertEquals(logs().length, 4);
});

Deno.test("automation: a failed read of the rules is not remembered", async () => {
  const { db, events, rule, settle } = rig();
  await rule("Note.updated", [task()]);
  const find = db.find;
  db.find = () => Promise.reject(new Error("database away"));
  await events.emit("Note.updated", { objectId: "a" });
  await settle(0);
  db.find = find;
  await events.emit("Note.updated", { objectId: "b" });
  assertEquals((await settle(1)).length, 1);
});
