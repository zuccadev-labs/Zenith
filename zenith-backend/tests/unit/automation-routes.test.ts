/**
 * /zen/automation/*: who may call them, what a rule may say, and rules that really run from the event bus: conditions,
 * class, order, failures, loops, and each app on its own database. The webhook goes to a real local server.
 */
import { assert, assertEquals } from "@std/assert";
import { zenithContext } from "../../src/core/context.ts";
import { AutomationTrait, classOfEvent } from "../../src/traits/automation/automation.trait.ts";
import { createEventBus } from "../../src/traits/events/event-bus.trait.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

function rig() {
  const db = memDb();
  const events = createEventBus(() => {});
  const on = { automation: true };
  /** The piece on this database and bus: a second one is another process. */
  const boot = (bus: unknown = events, traits: Record<string, unknown> = {}) =>
    (AutomationTrait as any).create({
      traits: {
        db,
        events: bus,
        "runtime-features": { isEnabled: () => on.automation },
        ...traits,
      },
    });
  const caps = boot();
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
  return { db, events, on, routes, call, rule, logs, settle, boot, api: caps.automation };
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

/** Makes the stored runs due now, as if their wait (or the lease of a dead process) had ended. */
const due = (db: ReturnType<typeof memDb>, fields: Record<string, unknown> = {}) => {
  for (const r of db.rows._AutomationRun ?? []) {
    Object.assign(r, { nextAttemptAt: "2020-01-01T00:00:00.000Z", ...fields });
  }
};

Deno.test("automation: a failed action is retried alone, and the log ends as it ended", async () => {
  const { api, call, db, events, rule, settle } = rig();
  const seen: Record<string, string[]> = { ok: [], flaky: [] };
  let down = true;
  api.registerAction("ok", (_p: unknown, ctx: any) => {
    seen.ok.push(ctx.idempotencyKey);
  });
  api.registerAction("flaky", (_p: unknown, ctx: any) => {
    seen.flaky.push(ctx.idempotencyKey);
    if (down) throw new Error("not now");
  });
  const inner = [{ type: "ok", params: {} }, { type: "flaky", params: {} }];
  const { body } = await rule("Deal.updated", [
    { type: "ok", params: {} },
    { type: "run_sequence", params: { actions: inner } },
  ]);
  await events.emit("Deal.updated", { objectId: "d1", stage: "won" });
  const [first] = await settle(1);
  assertEquals([first.status, first.actionsRun, first.attempts], ["partial", 1, 1]);
  assert(Date.parse(first.nextAttemptAt) > Date.now(), "the log says when it goes on");
  assertEquals(await api.processDue(), 0, "and not before");

  down = false;
  due(db);
  assertEquals(await api.processDue(), 1);
  const [log, ...others] =
    (await call(master, "GET", `/zen/automation/rules/${body.objectId}/logs`))
      .body.results;
  assertEquals(others, [], "one entry per run");
  assertEquals([log.status, log.actionsRun, log.attempts, log.error, log.nextAttemptAt], [
    "success",
    2,
    2,
    null,
    null,
  ]);
  assertEquals([seen.ok.length, seen.flaky.length], [2, 2], "what worked is not repeated");
  assertEquals(new Set(seen.ok).size, 2, "each step has its key");
  assertEquals(new Set(seen.flaky).size, 1, "and keeps it in every attempt");
  assertEquals(db.rows._AutomationRun, [], "a finished run leaves no row");
  assertEquals([db.rows.AutomationRule[0].runCount, db.rows.AutomationRule[0].errorCount], [1, 0]);
});

Deno.test("automation: an action that never works is given up, and counts as one error", async () => {
  const { api, db, events, rule, settle } = rig();
  await rule("Order.paid", [{ type: "update_record", params: { fields: {} } }]);
  await events.emit("Order.paid", { total: 3 });
  await settle(1);
  for (let i = 0; i < 9; i++) {
    due(db);
    await api.processDue();
  }
  const [log] = db.rows.AutomationLog;
  assertEquals([log.status, log.attempts, log.nextAttemptAt], ["error", 5, null]);
  assertEquals([db.rows.AutomationRule[0].runCount, db.rows.AutomationRule[0].errorCount], [1, 1]);
  assertEquals(db.rows._AutomationRun, []);
});

Deno.test("automation: a rule turned off is not retried", async () => {
  const { api, call, db, events, rule, settle } = rig();
  const { body } = await rule("Order.paid", [{ type: "update_record", params: { fields: {} } }]);
  await events.emit("Order.paid", { total: 3 });
  await settle(1);
  await call(master, "POST", `/zen/automation/rules/${body.objectId}/toggle`);
  due(db);
  await api.processDue();
  assertEquals([db.rows.AutomationLog[0].attempts, db.rows.AutomationLog[0].nextAttemptAt], [
    1,
    null,
  ]);
  assertEquals(db.rows._AutomationRun, []);
});

Deno.test("automation: what a dead process left halfway goes on in another, from where it was", async () => {
  const { api, boot, db, events, rule } = rig();
  await rule("Deal.updated", [task("first"), { type: "hang", params: {} }, task("last")])
    .then((r) => assertEquals(r.status, 400, "an unknown action is refused"));
  api.registerAction("hang", () => new Promise(() => {}));
  await rule("Deal.updated", [task("first"), { type: "hang", params: {} }, task("last")]);
  await events.emit("Deal.updated", { objectId: "d1" });
  for (let i = 0; i < 100 && !db.rows._AutomationRun?.[0]?.done.length; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  const other = boot(createEventBus(() => {})).automation;
  other.registerAction("hang", () => {});
  due(db);
  assertEquals(await other.processDue(), 0, "while the first one holds it, nobody else runs it");
  due(db, { leaseUntil: "2020-01-01T00:00:00.000Z" });
  assertEquals(await other.processDue(), 1);
  assertEquals(db.rows.Task.map((t) => [t.title, t.targetId]), [["first", "d1"], ["last", "d1"]]);
  assertEquals(db.rows.AutomationLog.map((l) => [l.status, l.attempts]), [["success", 2]]);
});

Deno.test("automation: the event of a retried action does not start its rule again", async () => {
  const { api, db, events, rule, settle } = rig();
  let down = true;
  api.registerAction("ping", async () => {
    if (down) throw new Error("not now");
    await events.emit("Ping.sent", { objectId: "p" });
  });
  await rule("Ping.sent", [{ type: "ping", params: {} }]);
  await events.emit("Ping.sent", { objectId: "p" });
  await settle(1);
  down = false;
  due(db);
  await api.processDue();
  assertEquals((await settle(2)).length, 1);
});

Deno.test("automation: a retry keeps the customer of the request that emitted the event", async () => {
  const { api, db, events, rule, settle } = rig();
  const seen: unknown[] = [];
  api.registerAction("who", () => {
    const { tenantId, auth } = zenithContext.getStore() ?? {};
    seen.push([tenantId, auth?.userId]);
    if (seen.length === 1) throw new Error("not now");
  });
  await rule("Deal.updated", [{ type: "who", params: {} }]);
  await zenithContext.run(
    { appId: "a", tenantId: "acme", auth: { userId: "ann", roles: [] } },
    () => events.emit("Deal.updated", { objectId: "d1" }),
  );
  await settle(1);
  due(db);
  await api.processDue();
  // The user's session is not kept: a retry has none.
  assertEquals(seen, [["acme", "ann"], ["acme", undefined]]);
});

Deno.test("automation: a stop waits for the run in progress, and leaves the new ones to another process", async () => {
  const { api, boot, db, events, rule, settle } = rig();
  let open = () => {};
  api.registerAction("slow", () => new Promise<void>((r) => open = r));
  await rule("Deal.updated", [{ type: "slow", params: {} }]);
  await rule("Note.created", [task("later")]);
  await events.emit("Deal.updated", { objectId: "d1" });
  while (!db.rows._AutomationRun?.length) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 5));
  const stopped = api.stopBackground();
  await events.emit("Note.created", { objectId: "n1" });
  while (db.rows._AutomationRun.length < 2) await new Promise((r) => setTimeout(r, 5));
  open();
  await stopped;
  assertEquals((await settle(1)).map((l) => l.status), ["success"]);
  assertEquals(db.rows.Task, undefined);
  assertEquals(await boot(createEventBus(() => {})).automation.processDue(), 1);
  assertEquals(db.rows.Task.map((t) => t.title), ["later"]);
});

Deno.test("automation: a stored event keeps its sensitive fields sealed", async () => {
  const { boot, db } = rig();
  const flip = (from: string, to: string) => (e: any) => {
    assertEquals(e.className, "Patient");
    return Promise.resolve({ ...e, object: { ...e.object, ssn: e.object.ssn.replace(from, to) } });
  };
  const bus = createEventBus(() => {});
  const api = boot(bus, {
    "field-encryption": { sealEvent: flip("open", "sealed"), openEvent: flip("sealed", "open") },
  }).automation;
  let got: unknown;
  let stored: unknown;
  api.registerAction("look", (_p: unknown, ctx: any) => {
    got = ctx.record.ssn;
    stored = db.rows._AutomationRun[0].record.ssn;
  });
  await db.create("AutomationRule", {
    name: "r",
    isActive: true,
    trigger: { event: "Patient.created" },
    actions: [{ type: "look", params: {} }],
  });
  await bus.emit("Patient.created", { objectId: "p1", ssn: "open-123" });
  for (let i = 0; i < 100 && !db.rows.AutomationLog?.length; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assertEquals([got, stored], ["open-123", "sealed-123"]);
});

Deno.test("automation: add_tag puts a tag once, and says what fails", async () => {
  const { db, events, rule, settle, routes } = rig();
  await rule("Deal.updated", [{ type: "add_tag", params: { tagId: "t1" } }], { className: "Deal" });
  await events.emit("Deal.updated", { objectId: "d1", className: "Deal" });
  await settle(1);
  await events.emit("Deal.updated", { objectId: "d1", className: "Deal" });
  assertEquals((await settle(2)).map((l) => l.status), ["success", "success"]);
  assertEquals(db.rows.TagAssignment.map((t) => [t.targetClassName, t.targetId, t.tag.objectId]), [
    ["Deal", "d1", "t1"],
  ]);

  const create = db.create;
  db.create =
    ((c: string, d: any) =>
      c === "TagAssignment" ? Promise.reject(new Error("disk full")) : create(c, d)) as any;
  await events.emit("Deal.updated", { objectId: "d2", className: "Deal" });
  const failed = (await settle(3)).find((l) => l.recordId === "d2")!;
  assertEquals([failed.status, failed.error], ["error", "disk full"]);

  const described = JSON.stringify(routes.find((r) => r.method === "POST")._openapi);
  assert(described.includes("{ field, op, value }"), "the specification names what is read");
});
