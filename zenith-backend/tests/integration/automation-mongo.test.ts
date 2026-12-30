/**
 * Automation rules in two replicas of an app on MongoDB: every event runs its rule once, a failed action is retried by
 * the background work, and a run left by a dead replica goes on in another one without repeating what was done.
 *
 * Needs ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999.
 */
import { assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "automation on MongoDB: two replicas, retries and a dead replica",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `auto${Date.now()}`;
    const boot = async () => {
      const { engine } = await createZenithApp({
        appId,
        masterKey: crypto.randomUUID() + crypto.randomUUID(),
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        liveQuery: { fanout: "mongo" },
      } as any);
      return engine as any;
    };
    const [a, b] = [await boot(), await boot()];
    const db = a.db;
    const until = async (what: string, ok: () => Promise<boolean>) => {
      for (let i = 0; i < 150; i++) {
        if (await ok()) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`timed out: ${what}`);
    };
    try {
      const ran: string[] = [];
      let down = true;
      for (const [name, app] of [["a", a], ["b", b]] as const) {
        app.automation.registerAction("mark", (_p: unknown, ctx: any) => {
          ran.push(`${name}:${ctx.record.objectId}`);
        });
        app.automation.registerAction("flaky", (_p: unknown, ctx: any) => {
          if (down) throw new Error("not now");
          ran.push(`flaky:${ctx.record.objectId}`);
        });
      }
      const rule = (event: string, ...types: string[]) =>
        a.automation.create({
          name: event,
          trigger: { event },
          actions: types.map((type) => ({ type, params: {} })),
        }, {});

      // Many at once: one run each, and nothing is left behind.
      const many = await rule("Lot.sent", "mark");
      const ids = Array.from({ length: 40 }, (_, i) => `d${i}`);
      await Promise.all(ids.map((objectId) => a.events.emit("Lot.sent", { objectId })));
      const logs = (ruleId: string) => db.find("AutomationLog", { ruleId }, { limit: 100 });
      await until("40 logs", async () => (await logs(many.objectId)).length === 40);
      await until("no runs", async () => await db.count("_AutomationRun", {}) === 0);
      assertEquals(ran.map((r) => r.slice(2)).sort(), [...ids].sort());
      // Each run is counted just after its row is gone.
      const counted = async () => (await db.read("AutomationRule", many.objectId)).runCount;
      await until("40 counted", async () => await counted() >= 40);
      assertEquals(await counted(), 40);

      // A change made in one replica counts in the other at once, not when its copy of the rules expires.
      await new Promise((r) => setTimeout(r, 1000)); // both listen
      await b.events.emit("Warm.up", { objectId: "w" }); // b holds a copy of the rules
      const fresh = await rule("Fresh.sent", "mark");
      await new Promise((r) => setTimeout(r, 700));
      ran.length = 0;
      await b.events.emit("Fresh.sent", { objectId: "f1" });
      await until("the new rule in b", async () => (await logs(fresh.objectId)).length === 1);
      assertEquals(ran, ["b:f1"]);
      await a.automation.update(fresh.objectId, { isActive: false }, {});
      await new Promise((r) => setTimeout(r, 700));
      await b.events.emit("Fresh.sent", { objectId: "f2" });
      await new Promise((r) => setTimeout(r, 300));
      assertEquals(ran, ["b:f1"], "switched off in a, so off in b");

      // The background work of either replica retries what failed.
      const retried = await rule("Bill.sent", "mark", "flaky");
      ran.length = 0;
      await a.events.emit("Bill.sent", { objectId: "bill" });
      await until("the first attempt", async () => (await logs(retried.objectId)).length === 1);
      assertEquals((await logs(retried.objectId))[0].status, "partial");
      down = false;
      await until("the retry", async () => (await logs(retried.objectId))[0].status === "success");
      assertEquals(ran, ["a:bill", "flaky:bill"]);

      // A replica that died halfway: its row is there, with the first step done and a lease that has ended.
      const past = new Date(Date.now() - 1000).toISOString();
      const left = await rule("Ship.sent", "mark", "flaky");
      ran.length = 0;
      await db.create("_AutomationRun", {
        ruleId: left.objectId,
        triggerEvent: "Ship.sent",
        record: { objectId: "ship" },
        actions: left.actions,
        done: ["0"],
        chain: [left.objectId],
        durationMs: 0,
        status: "pending",
        attempts: 1,
        nextAttemptAt: past,
        leaseUntil: past,
      });
      await until("the takeover", async () => (await logs(left.objectId)).length === 1);
      assertEquals(ran, ["flaky:ship"], "once, and without repeating the first step");
      const [log] = await logs(left.objectId);
      assertEquals([log.status, log.attempts], ["success", 2]);
      await until("no runs at the end", async () => await db.count("_AutomationRun", {}) === 0);
    } finally {
      await Promise.all([a, b].map((e) => e.automation.stopBackground()));
    }
  },
});
