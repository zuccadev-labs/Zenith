/**
 * Cloud Code linked in a binary runs before the engine is composed: what it registers reaches the pieces at boot.
 * Needs ZENITH_TEST_MONGO.
 */
// deno-lint-ignore-file no-explicit-any
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp, Zen } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "Zen.Queue, Zen.Email and Zen.Agents registered before the engine work once it starts",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `cloudreg${Date.now()}`;
    Zen.Queue.registerWorker("early", async ({ n }: { n: number }, { jobId }) => {
      const saved = await Zen.DB.insert("EarlyJob", { n, jobId });
      return { saved: saved.objectId };
    });
    Zen.Email.registerAdapter({
      provider: "custom",
      fetchMessages: () => Promise.resolve([]),
      sendMessage: () => Promise.resolve({ messageId: "m" }),
    });
    Zen.Agents.registerAgent({
      id: "early",
      name: "Early",
      description: "",
      systemPrompt: "",
      isBuiltin: false,
      tools: [],
    } as any);

    const { engine } = await createZenithApp({
      appId,
      masterKey: crypto.randomUUID() + crypto.randomUUID(),
      serverURL: "http://localhost:1/parse",
      port: 1,
      databaseURI: `${MONGO}/?directConnection=true`,
    } as any);
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const db = client.db(appId);
    try {
      const { jobId } = await Zen.Queue.enqueue("early", { n: 7 });
      let job = await Zen.Queue.get(jobId);
      for (let i = 0; i < 100 && job?.status === "pending" || job?.status === "running"; i++) {
        await new Promise((r) => setTimeout(r, 100));
        job = await Zen.Queue.get(jobId);
      }
      assertEquals(job?.status, "completed", JSON.stringify(job));
      assertEquals((await db.collection("EarlyJob").findOne({ jobId }))?.n, 7);
      const channel = await (engine as any).db.create("EmailChannel", {
        email: "a@example.com",
        provider: "custom",
        status: "active",
      });
      assertEquals(await Zen.Email.sync(channel.objectId), { synced: 0, threads: 0 });
      assertEquals(
        !!(engine as any).adkAgents.getAgent("early"),
        true,
      );
    } finally {
      (engine as any).queue.stopBackground?.();
      await db.dropDatabase().catch(() => {});
      await client.close();
    }
  },
});
