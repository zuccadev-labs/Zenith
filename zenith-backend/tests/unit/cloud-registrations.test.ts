/**
 * What Cloud Code registers at load: workers of the queue, adapters of mail and calendar, agents. In a compiled binary
 * it runs before the engine is composed; the engine gets it when there is one, and so do the next ones.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { Zen, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { applyRegistrations } from "../../src/core/cloud-registrations.ts";
import { zenithContext } from "../../src/core/context.ts";
import { createJobQueueTrait } from "../../src/traits/queue/job.queue.trait.ts";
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
    applyRegistrations(one, "app1");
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
    applyRegistrations(engine("two"), "app2");
    assert(got.includes("two mail imap") && got.includes("two mail gmail"));

    ZENITH_ENGINE.current = {};
    assertThrows(() => Zen.Queue.registerWorker("x", () => {}), Error, "features.queue");
    assertThrows(() => Zen.Queue.registerWorker("zen.event", () => {}), TypeError);
    await assertRejects(() => Zen.Queue.enqueue("zen.event", {}), TypeError);
  } finally {
    ZENITH_ENGINE.current = before;
  }
});
