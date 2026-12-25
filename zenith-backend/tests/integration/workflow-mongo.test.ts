/**
 * Workflows in two replicas of an app on MongoDB: a due time makes one run, an idempotency key too, and the background
 * work of a replica started later goes on with a run whose replica is gone.
 *
 * Needs ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999.
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "workflows on MongoDB: once across replicas, idempotency keys and a dead replica",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `wf${Date.now()}`;
    const booted: any[] = [];
    const boot = async () => {
      const { engine } = await createZenithApp({
        appId,
        masterKey: crypto.randomUUID() + crypto.randomUUID(),
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { workflow: true },
      } as any);
      booted.push(engine);
      return engine as any;
    };
    const until = async (what: string, ok: () => Promise<boolean>) => {
      for (let i = 0; i < 150; i++) {
        if (await ok()) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`timed out: ${what}`);
    };
    const client = await new MongoClient(MONGO!).connect();
    const mongo = client.db(appId);
    try {
      const ran: string[] = [];
      // Master only, as every function without a validator: a workflow runs it as the server.
      Zen.Cloud.define("wfStep", async (req) => {
        ran.push(String(req.params.tag));
        await Zen.DB.insert("WfLog", { tag: req.params.tag }, { useMasterKey: true });
        return { tag: req.params.tag };
      });
      const [a, b] = [await boot(), await boot()];
      const step = (tag: string) => ({
        type: "cloud-function",
        config: { function: "wfStep", params: { tag } },
      });
      await until("the indexes", async () => {
        const list = await mongo.collection("_WorkflowExecution").indexes().catch(() => []);
        return list.some((i) => i.expireAfterSeconds === 30 * 86_400);
      });

      // Both replicas define it, as two boots of the same code do.
      const nightly = {
        trigger: { type: "schedule", schedule: "0 3 * * *" },
        actions: [step("n")],
      };
      await Promise.all([a, b].map((e) => e.workflow.defineWorkflow("nightly", nightly)));
      assertEquals(await a.db.count("_Workflow", {}), 1);
      const { objectId } = await a.db.findOne("_Workflow", { name: "nightly" });
      for (let i = 1; i <= 5; i++) {
        await a.db.update("_Workflow", { objectId }, {
          nextAttemptAt: new Date(Date.now() - 1000 - i).toISOString(),
        });
        await until(
          `run ${i}`,
          async () => await a.db.count("_WorkflowExecution", { status: "succeeded" }) >= i,
        );
      }
      await new Promise((r) => setTimeout(r, 1500)); // both have polled again
      assertEquals(ran.length, 5);
      assertEquals(await a.db.count("_WorkflowExecution", {}), 5);
      assertEquals(await a.db.count("WfLog", {}), 5);

      const { token } = await a.workflow.defineWorkflow("hook", {
        trigger: { type: "http" },
        actions: [step("h")],
      });
      const ids = await Promise.all(
        [a, b, a, b].map((e) => e.workflow.hook("hook", token, {}, "delivery-1")),
      );
      assertEquals(new Set(ids.map((x) => x.executionId)).size, 1);
      await until(
        "the hook",
        async () => (await a.workflow.execution("hook", ids[0].executionId)).status === "succeeded",
      );
      assertEquals(ran.filter((t) => t === "h").length, 1);

      // Both stop; a run that one of them had halfway waits for a new process.
      await Promise.all([stopBackground(a), stopBackground(b)]);
      const past = new Date(Date.now() - 1000).toISOString();
      await mongo.collection("_WorkflowExecution").insertOne({
        _id: "left" as any,
        workflow: "hook",
        trigger: { type: "manual" },
        input: "{}",
        actions: [step("done"), step("rest")],
        results: [{ action: "cloud-function", result: null }],
        chain: ["hook"],
        context: { appId },
        status: "pending",
        attempts: 1,
        maxAttempts: 5,
        nextAttemptAt: past,
        leaseUntil: past,
        createdAt: new Date(),
      });
      ran.length = 0;
      const c = await boot();
      assertEquals((await c.workflow.list()).map((w: any) => w.name), ["hook", "nightly"]);
      await until(
        "the takeover",
        async () => (await c.workflow.execution("hook", "left")).status === "succeeded",
      );
      assertEquals(ran, ["rest"]);
      assert((await c.workflow.get("nightly")).nextRunAt > new Date().toISOString());
    } finally {
      await Promise.all(booted.map((e) => stopBackground(e)));
      await mongo.dropDatabase();
      await client.close();
    }
  },
});
