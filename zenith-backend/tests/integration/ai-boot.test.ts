/**
 * The ai piece in a whole engine: `aiConfig` reaches it at boot, its provider answers and embeds for `vectordb`, a
 * user's calls from Cloud Code are limited across two servers on one MongoDB, and a missing key stops the boot.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/ai-boot.test.ts
 */
import { assertEquals, assertRejects } from "@std/assert";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { zenithContext } from "../../src/core/context.ts";
import { fakeLlm } from "../unit/_fake_llm.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const MASTER = `m-${crypto.randomUUID()}`;

Deno.test({
  name: "ai: configured at boot, embedding for vectordb, one limit per user on two servers",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    await using llm = fakeLlm();
    const appId = `ai${Date.now()}`;
    const start = async (aiConfig: unknown) => {
      const { handler } = await createZenithApp({
        appId,
        masterKey: MASTER,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        rateLimit: { store: "mongo" },
        features: { ai: true, vectordb: true },
        aiConfig,
        // deno-lint-ignore no-explicit-any
      } as any);
      return async (path: string, body: unknown) => {
        const req = new Request(`http://zenith.test${path}`, {
          method: "POST",
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Master-Key": MASTER,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
        // deno-lint-ignore no-explicit-any
        (req as any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json() };
      };
    };
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const say = (content: string) => ({
      model: "m",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    });
    const aiConfig = {
      providers: {
        local: {
          kind: "openai-compatible",
          baseURL: `${llm.url}/v1`,
          model: "m",
          embeddingModel: "e",
        },
      },
      limits: { perUserPerMinute: 1 },
    };
    // The limit counts in fixed minutes: do not start in the last seconds of one.
    const left = 60_000 - (Date.now() % 60_000);
    if (left < 10_000) await new Promise((r) => setTimeout(r, left));
    try {
      const a = await start(aiConfig);
      llm.answer(say("hello"));
      const r = await a("/ai/chat", { messages: [{ role: "user", content: "hi" }] });
      assertEquals([r.status, r.body.text], [200, "hello"]);

      await a("/vectordb/collections", { name: "docs", dimension: 2 });
      const vector = { data: [{ index: 0, embedding: [1, 0] }] };
      llm.answer(vector, vector, say("30 days"));
      assertEquals(
        (await a("/vectordb/collections/docs/upsert", { id: "1", text: "30 days" })).status,
        200,
      );
      const rag = await a("/ai/rag", { query: "how long?", collection: "docs" });
      assertEquals([rag.body.text, rag.body.sources[0].id], ["30 days", "1"]);

      const asAna = () =>
        // deno-lint-ignore no-explicit-any
        zenithContext.run({ appId, auth: { userId: "ana" } } as any, () => Zen.AI.chat("hi"));
      llm.answer(say("one"));
      assertEquals((await asAna()).text, "one");
      await start(aiConfig); // Zen answers through the last server started
      await assertRejects(asAna, Error, "Too many requests");

      await assertRejects(
        () => start({ providers: { x: { kind: "gemini", model: "g" } } }),
        Error,
        "ZENITH_AI_X_API_KEY",
      );
    } finally {
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});
