/**
 * Workflows: stored definitions, real cron, steps in order with retries from the one that failed, conditions, the HTTP
 * trigger with its token, and one run per due time with two replicas. Webhooks go to a real local server.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { zenithContext } from "../../src/core/context.ts";
import { createEventBus } from "../../src/traits/events/event-bus.trait.ts";
import { WorkflowTrait } from "../../src/traits/workflow/workflow.trait.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** A replica of the piece over `db`; functions record their calls. */
function replica(db: Any, fns: Record<string, (p: Any, ctx: Any) => unknown> = {}) {
  const events = createEventBus();
  const cloud = {
    run: async (name: string, params: Any, ctx: Any) => {
      if (!fns[name]) throw new Error(`Invalid function: "${name}"`);
      return await fns[name](params, ctx);
    },
  };
  const caps = (WorkflowTrait as Any).create({ traits: { db, events, cloud } });
  caps.workflow.configure({ appId: "a", outbound: { allowHttp: true, allowPrivate: true } });
  return { wf: caps.workflow, events, call: routerFor(caps["workflow-routes"]) };
}
const fn = (name: string, more: Any = {}) => ({
  type: "cloud-function",
  config: { function: name },
  ...more,
});
const manual = { type: "manual" };
const row = (db: Any, name: string) => db.rows._Workflow.find((w: Any) => w.name === name);
/** Makes every row of the piece due now. */
const due = (db: Any, cls: string) => {
  for (const r of db.rows[cls] ?? []) {
    if (r.nextAttemptAt) r.nextAttemptAt = new Date(Date.now() - 1000).toISOString();
  }
};
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  assert(ok(), "timed out");
};

Deno.test("workflow routes: only the master key; the HTTP trigger needs its token", async () => {
  const { call } = replica(memDb());
  for (const ctx of [anon, user("u"), keyOnly]) {
    for (
      const [m, p] of [
        ["GET", "/workflows"],
        ["POST", "/workflows"],
        ["GET", "/workflows/x"],
        ["PUT", "/workflows/x"],
        ["DELETE", "/workflows/x"],
        ["POST", "/workflows/x/execute"],
        ["GET", "/workflows/x/executions"],
        ["POST", "/workflows/x/rotate-token"],
      ]
    ) {
      const { status } = await call(ctx, m, p, m === "GET" ? undefined : {});
      assert(status === 401 || status === 403, `${m} ${p}: ${status}`);
    }
  }
  assertEquals((await call(anon, "POST", "/workflow-hooks/x", {})).status, 403);
});

Deno.test("workflow: a definition survives a restart, and its cron is real cron, run once by two replicas", async () => {
  const db = memDb();
  const seen: Any[] = [];
  const fns = { report: (p: Any, ctx: Any) => void seen.push([p, ctx, zenithContext.getStore()]) };
  const a = replica(db, fns);
  const before = Date.now();
  const { status, body } = await a.call(master, "POST", "/workflows", {
    name: "nightly",
    trigger: { type: "schedule", schedule: "*/5 * * * *" },
    actions: [{ type: "cloud-function", config: { function: "report", params: { a: 1 } } }],
  });
  assertEquals([status, body.defined, body.name], [201, true, "nightly"]);
  const next = Date.parse(body.nextRunAt);
  assertEquals(next % 300_000, 0);
  assert(next > before && next <= before + 300_000, "within five minutes, not five seconds");

  // Two new processes: nothing is due, then both see the due time and one run is made.
  const [b, c] = [replica(db, fns), replica(db, fns)];
  await b.wf.processDue();
  assertEquals(db.rows._WorkflowExecution ?? [], []);
  due(db, "_Workflow");
  await Promise.all([b.wf.processDue(), c.wf.processDue()]);
  await until(() => seen.length > 0);
  await Promise.all([b.wf.processDue(), c.wf.processDue()]);
  assertEquals([seen.length, db.rows._WorkflowExecution.length], [1, 1]);
  const [params, ctx, store] = seen[0];
  assertEquals([params.a, params.workflow.name, ctx.master], [1, "nightly", true]);
  assertEquals([store.appId, store.auth], ["a", undefined]);
  assert(Date.parse(row(db, "nightly").nextAttemptAt) > Date.now());
  const history = (await c.call(master, "GET", "/workflows/nightly/executions")).body;
  assertEquals([history.count, history.results[0].status], [1, "succeeded"]);

  // Defined again as it was, by each boot: its next time does not move. Another time zone does move it.
  const at = row(db, "nightly").nextAttemptAt;
  const same = { trigger: { type: "schedule", schedule: "*/5 * * * *" }, actions: [fn("report")] };
  await b.wf.defineWorkflow("nightly", same);
  assertEquals(row(db, "nightly").nextAttemptAt, at);
  await b.wf.scheduleWorkflow("nightly", "0 9 * * MON", "Europe/Madrid");
  assertEquals(new Date(row(db, "nightly").nextAttemptAt).getUTCDay(), 1);
  await b.wf.disable("nightly");
  due(db, "_Workflow");
  assertEquals(await b.wf.processDue(), 0);
});

Deno.test("workflow: a failed step is retried from there, and the run ends failed when it has no attempts left", async () => {
  const db = memDb();
  const calls: string[] = [];
  let down = true;
  const { wf, call } = replica(db, {
    one: () => void calls.push("one"),
    two: () => {
      calls.push("two");
      if (down) throw new Error("not now");
      return { n: 2 };
    },
    three: (p) => void calls.push(`three:${p.workflow.results[1].result.n}`),
  });
  await wf.defineWorkflow("w", {
    trigger: manual,
    actions: [fn("one"), fn("two"), fn("three")],
    retry: { maxAttempts: 2 },
  });
  const first = (await call(master, "POST", "/workflows/w/execute", { x: 1 })).body;
  assertEquals(
    [first.status, first.attempts, first.results.length, first.error],
    ["pending", 1, 1, "step 1 (cloud-function): not now"],
  );
  assert(Date.parse(first.nextAttemptAt) > Date.now());
  due(db, "_WorkflowExecution");
  await replica(db, { two: () => Promise.reject(new Error("still down")) }).wf.processDue();
  const failed = await wf.execution("w", first.objectId);
  assertEquals([failed.status, failed.attempts], ["failed", 2]);
  assertEquals(calls, ["one", "two"]);

  // By hand, from the step that failed.
  down = false;
  const again =
    (await call(master, "POST", `/workflows/w/executions/${first.objectId}/retry`)).body;
  assertEquals([again.status, again.input, again.error], ["succeeded", { x: 1 }, null]);
  assertEquals(calls, ["one", "two", "two", "three:2"]);
  assertEquals(
    (await call(master, "POST", `/workflows/w/executions/${first.objectId}/retry`)).status,
    400,
  );
});

Deno.test("workflow: a run left halfway by a dead replica goes on in another, without repeating what was done", async () => {
  const db = memDb();
  const calls: string[] = [];
  const { wf } = replica(db, {
    one: () => void calls.push("one"),
    two: () => void calls.push("two"),
  });
  const past = new Date(Date.now() - 1000).toISOString();
  const left = (attempts: number) =>
    db.create("_WorkflowExecution", {
      workflow: "w",
      trigger: { type: "manual" },
      input: "{}",
      actions: [fn("one"), fn("two")],
      results: [{ action: "cloud-function", result: null }],
      chain: ["w"],
      context: { appId: "a" },
      status: "pending",
      attempts,
      maxAttempts: 5,
      nextAttemptAt: past,
      leaseUntil: past,
    });
  const run = await left(1);
  await wf.processDue();
  assertEquals([(await wf.execution("w", run.objectId)).status, calls], ["succeeded", ["two"]]);
  // One that takes its process down every time ends.
  const deadly = await left(5);
  await wf.processDue();
  assertEquals([(await wf.execution("w", deadly.objectId)).status, calls], ["failed", ["two"]]);
});

Deno.test("workflow: conditions, continueOnError, db-write and the webhook", async () => {
  const db = memDb();
  const got: Any[] = [];
  let answer = 200;
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
    got.push([req.headers.get("idempotency-key"), req.headers.get("x-a"), await req.json()]);
    return new Response(null, { status: answer });
  });
  try {
    const { wf } = replica(db);
    const url = `http://127.0.0.1:${server.addr.port}/`;
    await wf.defineWorkflow("w", {
      trigger: manual,
      retry: { maxAttempts: 1 },
      actions: [
        fn("missing", { continueOnError: true }),
        fn("missing", { when: { field: "input.vip", op: "is", value: true } }),
        { type: "db-write", config: { className: "Note", data: { text: "hi" } } },
        {
          type: "send-webhook",
          config: { url, headers: { "x-a": "1" }, payload: { kind: "order" } },
          when: { field: "results.2.id", op: "neq", value: null },
        },
      ],
    });
    const run = await wf.executeWorkflow("w", { order: 7 });
    assertEquals(run.status, "succeeded");
    assertEquals(run.results.map((r: Any) => [r.action, r.skipped, r.status]), [
      ["cloud-function", undefined, undefined],
      ["cloud-function", true, undefined],
      ["db-write", undefined, undefined],
      ["send-webhook", undefined, 200],
    ]);
    assertEquals(run.results[0].error, 'Invalid function: "missing"');
    assertEquals(db.rows.Note[0].text, "hi");
    const [key, header, body] = got[0];
    assertEquals([key, header], [`${run.objectId}:3`, "1"]);
    assertEquals([body.kind, body.input, body.workflow.name], ["order", { order: 7 }, "w"]);

    // A webhook that was not delivered is a failed run.
    answer = 500;
    const failed = await wf.executeWorkflow("w", {});
    assertEquals([failed.status, failed.error], [
      "failed",
      "step 3 (send-webhook): the server answered HTTP 500",
    ]);
    // The outbound guard: without the test's permission, a private address is refused.
    wf.configure({ outbound: {} });
    got.length = 0;
    const blocked = await wf.executeWorkflow("w", {});
    assertEquals([blocked.status, got.length], ["failed", 0]);
  } finally {
    await server.shutdown();
  }
});

Deno.test("workflow: events start it, never from its own steps, as the server and not as the user", async () => {
  const db = memDb();
  const seen: Any[] = [];
  const r: Any = replica(db, {
    note: async (p, ctx) => {
      seen.push([p.workflow.input, ctx.tenantId, zenithContext.getStore()?.auth]);
      await r.events.emit("Order.updated", { objectId: "again" });
    },
  });
  await r.wf.defineWorkflow("orders", {
    trigger: { type: "event", eventName: "Order.*" },
    actions: [fn("note")],
  });
  await zenithContext.run(
    { appId: "a", tenantId: "acme", auth: { userId: "u", roles: [] } } as Any,
    () => r.events.emit("Order.created", { objectId: "o1", "a.b": 1 }),
  );
  await until(() => seen.length > 0);
  await new Promise((x) => setTimeout(x, 30));
  assertEquals(seen, [[{ objectId: "o1", "a.b": 1 }, "acme", undefined]]);
  await r.events.emit("Invoice.created", {});
  await new Promise((x) => setTimeout(x, 20));
  assertEquals(seen.length, 1);
});

Deno.test("workflow: the HTTP trigger takes its token only, once per idempotency key", async () => {
  const db = memDb();
  const seen: Any[] = [];
  const { wf, call } = replica(db, { go: (p, ctx) => void seen.push([p.workflow.input, ctx]) });
  const made = (await call(master, "POST", "/workflows", {
    name: "deploy",
    trigger: { type: "http", path: "/ship-it" },
    actions: [fn("go")],
  })).body;
  assertEquals(made.url, "/workflow-hooks/ship-it");
  assert(made.token.length > 40);
  for (const path of ["/workflows", "/workflows/deploy"]) {
    const text = JSON.stringify((await call(master, "GET", path)).body);
    assert(!text.includes(made.token) && !text.includes("tokenHash"));
  }
  assert(!JSON.stringify(db.rows).includes(made.token), "stored as a hash");

  const none = { code: 119, error: "Unknown workflow or wrong token." };
  assertEquals((await call(anon, "POST", "/workflow-hooks/ship-it", {})).body, none);
  await assertRejects(() => wf.hook("ship-it", "wrong", {}), Error, none.error);
  await assertRejects(() => wf.hook("nope", made.token, {}), Error, none.error);
  // What the caller sends is data: it cannot make itself another user or customer.
  const { executionId } = await wf.hook("ship-it", made.token, { master: false, tenantId: "x" });
  await until(() => seen.length === 1);
  assertEquals(seen[0], [{ master: false, tenantId: "x" }, { master: true }]);
  assertEquals((await wf.execution("deploy", executionId)).trigger, { type: "http" });

  const { token } = (await call(master, "POST", "/workflows/deploy/rotate-token")).body;
  await assertRejects(() => wf.hook("ship-it", made.token, {}), Error, none.error);
  await wf.hook("ship-it", token, {});
  // Another workflow cannot take its path.
  const taken = await call(master, "POST", "/workflows", {
    name: "other",
    trigger: { type: "http", path: "ship-it" },
    actions: [fn("go")],
  });
  assertEquals([taken.status, taken.body.code], [409, 137]);
});

Deno.test("workflow: a definition that could not run is refused, not stored", async () => {
  const db = memDb();
  const { call } = replica(db);
  const ok = { name: "w", trigger: manual, actions: [fn("f")] };
  for (
    const change of [
      { name: "a b" },
      { trigger: { type: "schedule", schedule: "every day" } },
      { trigger: { type: "schedule" } },
      { trigger: { type: "event" } },
      { trigger: { type: "cron" } },
      { trigger: { type: "http", path: "a/b" } },
      { actions: [] },
      { actions: [{ type: "email", config: {} }] },
      { actions: [{ type: "send-webhook", config: { url: "file:///etc/passwd" } }] },
      { actions: [{ type: "db-write", config: { className: "Note" } }] },
      { actions: [fn("f", { when: { field: "x", op: "maybe", value: 1 } })] },
      { retry: { maxAttempts: 0 } },
      { unknown: true },
    ]
  ) {
    const r = await call(master, "POST", "/workflows", { ...ok, ...change });
    assertEquals([r.status, r.body.code], [400, 142], JSON.stringify(change));
  }
  assertEquals(db.rows._Workflow ?? [], []);
  assertEquals((await call(master, "POST", "/workflows/nope/execute", {})).status, 404);
  assertEquals((await call(master, "POST", "/workflows", ok)).status, 201);
  assertEquals((await call(master, "DELETE", "/workflows/w")).body, {});
  assertEquals((await call(master, "GET", "/workflows/w")).status, 404);
});
