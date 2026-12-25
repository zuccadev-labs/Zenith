/**
 * What Cloud Code registers at load: workers of the queue, adapters of mail and calendar, agents. In a compiled binary
 * it runs before the engine is composed; the engine gets it when there is one, and so do the next ones.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { Zen, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { applyRegistrations, settleRegistrations } from "../../src/core/cloud-registrations.ts";
import { zenithContext } from "../../src/core/context.ts";
import { createJobQueueTrait } from "../../src/traits/queue/job.queue.trait.ts";
import { CacheTrait } from "../../src/traits/cache/cache.trait.ts";
import { ComplianceTrait } from "../../src/traits/compliance/compliance.trait.ts";
import { CircuitBreakerTrait } from "../../src/traits/resilience/circuit.breaker.trait.ts";
import { memDb } from "./_route_harness.ts";

const queueOn = () => (createJobQueueTrait() as any).create({ traits: { db: memDb() } }).queue;

Deno.test("Zen.Queue, Zen.Email, Zen.Calendar and Zen.Agents register before and after the engine", async () => {
  const before = ZENITH_ENGINE.current;
  const got: string[] = [];
  const engine = (name: string) => ({
    queue: queueOn(),
    emailSync: { registerAdapter: (a: any) => got.push(`${name} mail ${a.provider}`) },
    calendarSync: { registerAdapter: (a: any) => got.push(`${name} calendar ${a.provider}`) },
    adkAgents: {
      registerAgent: (a: any) => got.push(`${name} agent ${a.id}`),
      registerTool: (t: any) => got.push(`${name} tool ${t.name}`),
    },
  });
  const runs: unknown[] = [];
  try {
    ZENITH_ENGINE.current = null;
    // As in a compiled binary: no engine yet.
    Zen.Queue.registerWorker("early", (data, job) => {
      runs.push([data, typeof job.jobId, job.attempt, zenithContext.getStore()]);
      if (job.attempt === 1) throw new Error("again");
      return "done";
    });
    Zen.Email.registerAdapter({ provider: "imap" } as any);
    Zen.Calendar.registerAdapter({ provider: "caldav" } as any);
    Zen.Agents.registerTool({ name: "t" } as any);
    Zen.Agents.registerAgent({ id: "a" } as any);
    await assertRejects(() => Zen.Queue.enqueue("early"), Error, "not started");

    const one = engine("one");
    ZENITH_ENGINE.current = one;
    await applyRegistrations(one, "app1");
    assertEquals(got, ["one mail imap", "one calendar caldav", "one tool t", "one agent a"]);

    const job = await Zen.Queue.enqueue("early", { n: 1 });
    assertEquals((await one.queue.processNext())!.status, "pending");
    const row = (await Zen.Queue.get(job.jobId))!;
    assertEquals([row.attempts, row.lastError], [1, "again"]);
    assertEquals(runs, [[{ n: 1 }, "string", 1, { appId: "app1", job: "early" }]]);

    // As in `zen dev`: the engine is there. The next one composed gets everything.
    got.length = 0;
    Zen.Email.registerAdapter({ provider: "gmail" } as any);
    assertEquals(got, ["one mail gmail"]);
    await applyRegistrations(engine("two"), "app2");
    assert(got.includes("two mail imap") && got.includes("two mail gmail"));

    ZENITH_ENGINE.current = {};
    assertThrows(() => Zen.Queue.registerWorker("x", () => {}), Error, "features.queue");
    assertThrows(() => Zen.Queue.registerWorker("zen.event", () => {}), TypeError);
    await assertRejects(() => Zen.Queue.enqueue("zen.event", {}), TypeError);
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

Deno.test("Zen.Automation and Zen.Workflows: run as the server, wait for the database, and stop a wrong boot", async () => {
  const before = ZENITH_ENGINE.current;
  const actions = new Map<string, any>();
  const defined: any[] = [];
  let answer: () => Promise<unknown> = () => Promise.resolve({});
  const engine = {
    automation: { registerAction: (t: string, h: any) => void actions.set(t, h) },
    workflow: {
      defineWorkflow: async (name: string, w: any) => {
        await answer();
        defined.push([name, w.actions.length]);
      },
    },
  };
  const daily = {
    trigger: { type: "schedule", schedule: "0 8 * * *" },
    actions: [{ type: "cloud-function", config: { function: "daily" } }],
  } as const;
  const seen: any[] = [];
  try {
    ZENITH_ENGINE.current = null;
    Zen.Automation.registerAction("charge", (params, run) => {
      seen.push([params, run, zenithContext.getStore()]);
    });
    await Zen.Workflows.define("daily", { ...daily, actions: [...daily.actions] });
    await applyRegistrations(engine, "app1");
    assertEquals(defined, [["daily", 1]]);

    // In the request of the user whose write fired the rule: the action is the server's, in the same customer.
    await zenithContext.run(
      { appId: "app1", tenantId: "acme", auth: { userId: "u1", roles: [] } } as any,
      () =>
        actions.get("charge")({ amount: 5 }, {
          db: {},
          deps: {},
          record: { objectId: "d1" },
          triggerEvent: "Deal.updated",
          ruleId: "r1",
          actor: { userId: "u1" },
          idempotencyKey: "k",
        }),
    );
    assertEquals(seen, [[
      { amount: 5 },
      {
        record: { objectId: "d1" },
        event: "Deal.updated",
        ruleId: "r1",
        userId: "u1",
        idempotencyKey: "k",
      },
      { appId: "app1", tenantId: "acme", job: "charge" },
    ]]);

    // Development: not waited for by the module, and the boot hears of it.
    ZENITH_ENGINE.current = engine;
    answer = () => Promise.reject(new Error("schedule: not a cron expression"));
    void Zen.Workflows.define("wrong", { ...daily, actions: [...daily.actions] }).catch(() => {});
    await assertRejects(() => settleRegistrations(), Error, "not a cron");
    // The same name again replaces it: the engines to come get the good one, once.
    answer = () => Promise.resolve({});
    await Zen.Workflows.define("wrong", { ...daily, actions: [...daily.actions] });
    await settleRegistrations();
    defined.length = 0;
    await applyRegistrations(engine, "app2");
    assertEquals(defined, [["daily", 1], ["wrong", 1]]);
    await assertRejects(
      () => Zen.Workflows.define("hook", { ...daily, trigger: { type: "http" }, actions: [] }),
      TypeError,
      "token",
    );
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

Deno.test("Zen.Cache, Zen.Resilience and Zen.Compliance reach their pieces", async () => {
  const before = ZENITH_ENGINE.current;
  const db = memDb();
  const make = (t: any, name: string) => t.create({ traits: { db } })[name];
  try {
    ZENITH_ENGINE.current = {
      cache: make(CacheTrait, "cache"),
      resilience: make(CircuitBreakerTrait, "resilience"),
      compliance: make(ComplianceTrait, "compliance"),
    };
    let calls = 0;
    const work = () => Zen.Cache.wrap("k", () => Promise.resolve(++calls), { tags: ["t"] });
    assertEquals([await work(), await work(), await Zen.Cache.get("k")], [1, 1, 1]);
    assertEquals(await Zen.Cache.invalidateByTag("t"), 1);
    assertEquals(await work(), 2);

    const down = () =>
      Zen.Resilience.execute("rates", () => Promise.reject(new Error("503")), { threshold: 1 });
    await assertRejects(down, Error, "503");
    await assertRejects(down, Error, "circuit breaker open");

    const entry = { actor: "u1", action: "read", resource: "Invoice", resourceId: "i1" };
    const saved = await Zen.Compliance.recordAudit(
      { ...entry, objectId: "mine", timestamp: "2000-01-01", signature: "x" } as any,
    );
    const [row] = await db.find("_AuditLog", {});
    assert(saved.timestamp > "2026" && row.timestamp === saved.timestamp, "the server's moment");
    assert(row.signature.length === 64);
    await assertRejects(
      () => Zen.Compliance.recordAudit({ ...entry, actor: "" }),
      TypeError,
      "actor",
    );
    ZENITH_ENGINE.current = {};
    await assertRejects(() => Zen.Cache.get("k"), Error, "features.cache");
  } finally {
    ZENITH_ENGINE.current = before;
  }
});
