/**
 * Customers' own AI services: what is stored and shown, whose key goes out, what is refused, and engine-llm's answers
 * and failures as the ai piece gives them. The real library: tests/integration/ai-tenant-mongo.test.ts.
 */
import { assertEquals, assertRejects } from "@std/assert";
import {
  createEngineLlmAdapter,
  type LlmEngine,
} from "../../src/adapters/ai/engine-llm.adapter.ts";
import { AITrait } from "../../src/traits/ai/ai.trait.ts";
import { AI_CONNECTION_CLASS, tenantAi } from "../../src/traits/ai/tenant-connections.ts";
import { zenithContext } from "../../src/core/cloud.ts";
import { fakeDb } from "./_fake_db.ts";

const KEY = "sk-customer-secret-1";
const SERVICES = [
  { id: "openai", name: "OpenAI", textModels: ["m"], custom: false, apis: ["chat"] },
  { id: "gemini", name: "Gemini", textModels: [], custom: false, apis: ["live", "gemini"] },
  { id: "custom", name: "Own", textModels: [], custom: true, apis: ["chat"] },
  { id: "ollama", name: "Ollama", textModels: [], custom: false, apis: ["ollama"] },
];
// deno-lint-ignore no-explicit-any
type Any = any;

function fakeEngine(chat: (args: Any) => unknown = () => ({})) {
  const calls: Any[] = [];
  const engine = {
    callAsync: async (op: string, args?: Any) => {
      if (op === "providers") return SERVICES;
      calls.push(args);
      return {
        text: "hi",
        promptTokens: 3,
        completionTokens: 2,
        finishReason: "stop",
        ...(await chat(args) as object),
      };
    },
  } as unknown as LlmEngine;
  return { engine, calls };
}

/** Runs `fn` with the key that encrypts credentials, or without it. */
async function withSecret(value: string | null, fn: () => Promise<void>) {
  const name = "ZENITH_CHANNEL_SECRETS_KEY";
  const before = Deno.env.get(name);
  value === null ? Deno.env.delete(name) : Deno.env.set(name, value);
  try {
    await fn();
  } finally {
    before === undefined ? Deno.env.delete(name) : Deno.env.set(name, before);
  }
}
const SECRET = "x".repeat(40);
const ask = [{ role: "user" as const, content: "q" }];

Deno.test("tenant AI: the key is stored encrypted, never shown, and only its customer's goes out", async () => {
  await withSecret(SECRET, async () => {
    const db = fakeDb();
    const { engine, calls } = fakeEngine();
    const t = tenantAi(db, engine, {});
    const seen = await t.api.set("a", { service: "openai", model: "m", key: KEY });
    await t.api.set("b", { service: "gemini", model: "g", key: "sk-other", limits: { rpm: 5 } });
    assertEquals(seen.hasKey, true);
    for (const shown of [seen, await t.api.get("a"), await db.find(AI_CONNECTION_CLASS, {})]) {
      assertEquals(JSON.stringify(shown).includes(KEY), false);
    }
    const reply = await (await t.provider("a")).adapter.chat({ model: "m", messages: ask });
    assertEquals([reply.text, reply.stopReason, reply.usage], ["hi", "end", {
      inputTokens: 3,
      outputTokens: 2,
    }]);
    await (await t.provider("b")).adapter.chat({ model: "g", messages: ask });
    assertEquals(calls.map((c) => [c.scope, c.connection]), [
      ["a", { service: "openai", key: KEY, model: "m" }],
      ["b", { service: "gemini", key: "sk-other", model: "g", api: "gemini", limits: { rpm: 5 } }],
    ]);
    // Nothing a customer sets opens this server's network.
    assertEquals(calls.some((c) => "allowHosts" in c.connection), false);
    assertEquals([await t.api.remove("a"), await t.api.remove("a")], [true, false]);
    await assertRejects(() => t.provider("a"), Error, "has not set its AI service");
    await assertRejects(() => t.provider(undefined), Error, "no customer");
  });
});

Deno.test("tenant AI: the stored key stays only while the service and the address do", async () => {
  await withSecret(SECRET, async () => {
    const t = tenantAi(fakeDb(), fakeEngine().engine, {});
    const own = { service: "custom", baseURL: "https://ai.example.com/v1/", model: "m" };
    await assertRejects(() => t.api.set("a", own), Error, "key is required");
    assertEquals((await t.api.set("a", { ...own, key: KEY })).baseURL, "https://ai.example.com/v1");
    assertEquals((await t.api.set("a", { ...own, model: "n" })).model, "n");
    await assertRejects(
      () => t.api.set("a", { ...own, baseURL: "https://evil.example.com/v1" }),
      Error,
      "key is required",
    );
    await assertRejects(
      () => t.api.set("a", { service: "openai", model: "m" }),
      Error,
      "key is required",
    );
  });
});

Deno.test("tenant AI: what a customer may not write", async () => {
  await withSecret(SECRET, async () => {
    const t = tenantAi(fakeDb(), fakeEngine().engine, {});
    const ok = { service: "custom", baseURL: "https://ai.example.com", model: "m", key: KEY };
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ baseURL: "http://ai.example.com" }, "baseURL"],
      [{ baseURL: "https://u:p@ai.example.com" }, "baseURL"],
      [{ baseURL: undefined }, "baseURL"],
      [{ service: "ollama" }, "service"],
      [{ service: "nope" }, "service"],
      [{ allowHosts: ["http://127.0.0.1"] }, "allowHosts"],
      [{ limits: { rpm: 0 } }, "limits"],
      [{ limits: { other: 1 } }, "limits"],
      [{ model: "" }, "model"],
      [{ key: "a\nb" }, "key"],
      [{ key: "" }, "key"],
    ];
    for (const [change, said] of cases) {
      await assertRejects(() => t.api.set("a", { ...ok, ...change } as Any), Error, said);
    }
    assertEquals(await t.api.get("a"), null);
    assertEquals((await t.api.services()).map((s) => s.id), ["openai", "gemini", "custom"]);
  });
});

Deno.test("tenant AI: tools and their results travel; failures keep the engine's code, not the key", async () => {
  const { engine, calls } = fakeEngine((a) => {
    if (a.messages[0].content === "fail") throw new Error(`rate_limited: retryAfter=9; ${KEY}`);
    return { finishReason: "toolCalls", toolCalls: [{ id: "c", name: "f", arguments: { a: 1 } }] };
  });
  const adapter = createEngineLlmAdapter(engine, "a", { service: "openai", key: KEY, model: "m" });
  const tools = [{ name: "f", description: "d", parameters: { type: "object" } }];
  const reply = await adapter.chat({ model: "m", messages: ask, tools });
  assertEquals([reply.stopReason, reply.toolCalls], ["tool_use", [{
    id: "c",
    name: "f",
    input: { a: 1 },
  }]]);
  await adapter.chat({
    model: "m",
    messages: [...ask, reply.message, { role: "tool", toolCallId: "c", name: "f", content: "r" }],
  });
  assertEquals(calls[1].messages.slice(1), [
    { role: "assistant", content: "hi", toolCalls: [{ id: "c", name: "f", arguments: { a: 1 } }] },
    { role: "tool", toolCallId: "c", name: "f", content: "r" },
  ]);
  const said: string[] = [];
  const log = console.error;
  console.error = (m: string) => said.push(m);
  try {
    const e = await assertRejects(() =>
      adapter.chat({ model: "m", messages: [{ role: "user", content: "fail" }] })
    ) as Any;
    assertEquals([e.httpStatus, e.code, e.extra], [503, 155, { reason: "rate_limited" }]);
    assertEquals(`${e.message}${said}`.includes(KEY), false);
  } finally {
    console.error = log;
  }
});

Deno.test("tenant AI: a customer's waiting calls leave room for the others, and an abort stops the wait", async () => {
  const gate = Promise.withResolvers<object>();
  const { engine } = fakeEngine(() => gate.promise);
  const of = (scope: string) =>
    createEngineLlmAdapter(engine, scope, { service: "openai", key: KEY, model: "m" });
  const request = { model: "m", messages: ask };
  const busy = Array.from({ length: 4 }, () => of("a").chat(request));
  await assertRejects(() => of("a").chat(request), Error, "Too many requests");
  const stop = new AbortController();
  const other = of("b").chat({ ...request, signal: stop.signal });
  stop.abort(new Error("gone"));
  await assertRejects(() => other, Error, "gone");
  gate.resolve({});
  assertEquals((await Promise.all(busy)).length, 4);
  assertEquals((await of("a").chat(request)).text, "hi"); // their places are free again
});

Deno.test("tenant AI: off, the name means nothing; the project's key never stands in", async () => {
  const { ai } = (AITrait as Any).create({ traits: { db: fakeDb() } });
  assertEquals(ai.tenants, undefined);
  await zenithContext.run({ appId: "x", tenantId: "a" } as Any, async () => {
    await assertRejects(() => ai.chat("tenant", ask), Error, 'no AI provider named "tenant"');
  });
});
