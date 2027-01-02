/**
 * The ai piece: its providers from the configuration, clear errors without one, the limit per user, the tool loop,
 * answers from vectors the caller may read, and its routes.
 */
import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { AITrait } from "../../src/traits/ai/ai.trait.ts";
import { type AiConfig, aiProvidersFromConfig } from "../../src/traits/ai/providers.ts";
import { VectorDBTrait } from "../../src/traits/vectordb/vectordb.trait.ts";
import { RateLimitTrait } from "../../src/traits/security/ratelimit.trait.ts";
import { Zen, ZENITH_ENGINE, zenithContext } from "../../src/core/cloud.ts";
import { fakeDb } from "./_fake_db.ts";
import { fakeLlm, sse } from "./_fake_llm.ts";

const OPTIONS = { sanitizeResources: false, sanitizeOps: false };

const say = (content: string) => ({
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});
const ask = (...calls: Array<[string, unknown]>) => ({
  model: "m",
  choices: [{
    index: 0,
    message: {
      role: "assistant",
      content: null,
      tool_calls: calls.map(([name, args], i) => ({
        id: `c${i}`,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      })),
    },
    finish_reason: "tool_calls",
  }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});

/** The piece with a compatible server at `url` as its only provider. */
function piece(url: string, limits?: AiConfig["limits"]) {
  // deno-lint-ignore no-explicit-any
  const { vectordb } = (VectorDBTrait as any).create({ traits: { db: fakeDb() } });
  // deno-lint-ignore no-explicit-any
  const { ratelimit } = (RateLimitTrait as any).create({ traits: {} });
  // deno-lint-ignore no-explicit-any
  const caps = (AITrait as any).create({ traits: { vectordb, ratelimit } });
  caps.ai_init({
    aiConfig: {
      providers: {
        local: {
          kind: "openai-compatible",
          baseURL: `${url}/v1`,
          model: "m",
          embeddingModel: "e",
        },
      },
      limits,
    },
  });
  return { ...caps, vectordb };
}

Deno.test("aiConfig: keys from the environment, the short form, and what is missing by name", () => {
  const env = (vars: Record<string, string>) => (k: string) => vars[k];
  const both = aiProvidersFromConfig({
    defaultProvider: "main",
    defaultModel: "big",
    providers: {
      main: { kind: "anthropic", model: "small" },
      "local-llm": { kind: "openai-compatible", baseURL: "http://ollama:11434/v1", model: "l" },
    },
  }, env({ ZENITH_AI_MAIN_API_KEY: "k" }));
  assertEquals(both.defaultName, "main");
  assertEquals([...both.providers.values()].map((p) => [p.name, p.kind, p.model]), [
    ["main", "anthropic", "big"],
    ["local-llm", "openai-compatible", "l"],
  ]);
  for (
    const [defaultProvider, vars] of [
      ["anthropic", { ANTHROPIC_API_KEY: "k" }],
      ["openai", { OPENAI_API_KEY: "k" }],
      ["gemini", { GEMINI_API_KEY: "k" }],
      ["ollama", {}],
    ] as const
  ) {
    const r = aiProvidersFromConfig({ defaultProvider, defaultModel: "m" }, env(vars));
    assertEquals([r.defaultName, r.providers.get(defaultProvider)?.model], [defaultProvider, "m"]);
  }
  assertEquals(aiProvidersFromConfig(undefined).providers.size, 0);
  const fails = (config: AiConfig, message: string) =>
    assertThrows(() => aiProvidersFromConfig(config, () => undefined), Error, message);
  fails({ defaultProvider: "openai" }, "set ZENITH_AI_OPENAI_API_KEY or OPENAI_API_KEY");
  fails({ defaultProvider: "x" }, '"x" is not in providers');
  fails({ providers: { a: { kind: "openai-compatible" } } }, "baseURL is required");
  // deno-lint-ignore no-explicit-any
  fails({ providers: { a: { kind: "cohere" as any } } }, "unknown kind");
  assertThrows(
    () =>
      aiProvidersFromConfig(
        { providers: { a: { kind: "anthropic", embeddingModel: "e" } } },
        () => "k",
      ),
    Error,
    "has no embeddings",
  );
});

Deno.test("ai: without a provider every call says so, over HTTP too", async () => {
  // deno-lint-ignore no-explicit-any
  const caps = (AITrait as any).create({ traits: {} });
  caps.ai_init({});
  const e = await assertRejects(
    () => caps.ai.chat(undefined, [{ role: "user", content: "hi" }]),
    Error,
    "No AI provider is configured",
  );
  // deno-lint-ignore no-explicit-any
  assertEquals([(e as any).code, (e as any).httpStatus], [502, 501]);
  // deno-lint-ignore no-explicit-any
  const chat = caps["ai-routes"].find((r: any) => r.path === "/ai/chat");
  for (const stream of [false, true]) {
    const res = await chat.handler(
      new Request("http://x/ai/chat", {
        method: "POST",
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], stream }),
      }),
      {},
    );
    assertEquals([res.status, (await res.json()).code], [501, 502]);
  }
});

Deno.test({
  name:
    "ai.run: the tools run with the caller's context, only the given ones, and failures go back",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    const { ai } = piece(llm.url);
    const seen: unknown[] = [];
    const tools = [
      {
        name: "add",
        description: "Adds",
        parameters: {
          type: "object",
          properties: { a: { type: "number" }, b: { type: "number" } },
          required: ["a", "b"],
        },
        run: (input: { a: number; b: number }, context: unknown) => {
          seen.push([input, context]);
          return { sum: input.a + input.b };
        },
      },
      {
        name: "broken",
        description: "Fails",
        parameters: { type: "object", properties: {} },
        run: () => Promise.reject(new Error("password=1234 refused")),
      },
    ];
    ai.registerTool("secret", { description: "", parameters: { type: "object" } }, () => {
      seen.push("secret ran");
    });
    llm.answer(
      ask(["add", { a: 1, b: 2 }], ["broken", {}], ["secret", {}], ["add", { a: "1" }]),
      say("3"),
    );
    const r = await ai.run(undefined, [{ role: "user", content: "1+2?" }], {
      tools,
      context: { user: "ana" },
    });
    assertEquals([r.reply.text, r.iterations], ["3", 2]);
    assertEquals(seen, [[{ a: 1, b: 2 }, { user: "ana" }]]);
    assertEquals(
      // deno-lint-ignore no-explicit-any
      llm.received[1].body.messages.slice(2).map((m: any) => [m.tool_call_id, m.content]),
      [
        ["c0", '{"sum":3}'],
        ["c1", "The tool failed."],
        ["c2", "There is no tool secret."],
        ["c3", "b is required."],
      ],
    );
    // deno-lint-ignore no-explicit-any
    assertEquals(llm.received[0].body.tools.map((t: any) => t.function.name), ["add", "broken"]);

    // A model that never stops asking, and one that ends with nothing, are errors.
    llm.answer(ask(["add", { a: 1, b: 1 }]), ask(["add", { a: 1, b: 1 }]), say(""));
    const user = [{ role: "user", content: "x" }];
    await assertRejects(
      () => ai.run(undefined, user, { tools, maxIterations: 2 }),
      Error,
      "after 2 replies",
    );
    await assertRejects(() => ai.run(undefined, user, { tools }), Error, "without an answer");
  },
});

Deno.test({
  name: "ai: a user's calls are limited, another's and the server's are not",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    const { ai, vectordb } = piece(llm.url, { perUserPerMinute: 2, perUserPerDay: 3 });
    const before = ZENITH_ENGINE.current;
    ZENITH_ENGINE.current = { ai };
    // deno-lint-ignore no-explicit-any
    const as = (userId: string, fn: () => Promise<any>) =>
      // deno-lint-ignore no-explicit-any
      zenithContext.run({ appId: "app", auth: { userId } } as any, fn);
    try {
      llm.answer(...Array.from({ length: 5 }, () => say("ok")));
      assertEquals((await as("ana", () => Zen.AI.chat("hi"))).text, "ok");
      await as("ana", () => Zen.AI.chat("hi"));
      const e = await assertRejects(() => as("ana", () => Zen.AI.chat("hi")), Error, "Too many");
      // deno-lint-ignore no-explicit-any
      assertEquals([(e as any).code, (e as any).httpStatus], [155, 429]);
      assertEquals((await as("bob", () => Zen.AI.chat("hi"))).text, "ok");
      await as("ana", () => Zen.AI.chat("hi", { useMasterKey: true }));
      await Zen.AI.chat("hi"); // outside a request
      assertEquals(llm.received.length, 5, "a refused call never reaches the provider");
      // An embedding asked for is a call too; the ones of the search and the vectors are the server's.
      llm.answer({ data: [{ index: 0, embedding: [1, 0] }] }, {
        data: [{ index: 0, embedding: [1, 0] }],
      });
      await assertRejects(() => as("ana", () => Zen.AI.embed(["hi"])), Error, "Too many");
      await as("ana", () => vectordb.embed("hi"));
      await as("ana", () => Zen.AI.embed(["hi"], { useMasterKey: true }));
      assertEquals(llm.received.length, 7);
    } finally {
      ZENITH_ENGINE.current = before;
    }
  },
});

Deno.test({
  name: "ai.rag: the model gets the passages, its provider embeds, and a user only gets its own",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    const { ai, vectordb } = piece(llm.url);
    const vector = (embedding: number[]) => ({ data: [{ index: 0, embedding }] });
    await vectordb.createCollection("faq", 2);
    llm.answer(vector([1, 0]), vector([0.9, 0.1]), vector([1, 0]), say("30 days."));
    await vectordb.upsert("faq", "returns", "Returns take 30 days", {}, {
      acl: { "*": { read: true } },
    });
    await vectordb.upsert("faq", "margins", "Our margin is 80%", {}, {
      acl: { boss: { read: true } },
    });
    const r = await ai.rag(undefined, "How long?", {
      collection: "faq",
      caller: { master: false, user: { objectId: "ana", roles: [] } },
    });
    assertEquals([r.text, r.sources.map((s: { id: string }) => s.id)], ["30 days.", ["returns"]]);
    const sent = llm.received.at(-1)!.body.messages;
    assertEquals(sent[0].content.includes("Returns take 30 days"), true);
    assertEquals(JSON.stringify(sent).includes("margin"), false);
    assertEquals(sent[1], { role: "user", content: "How long?" });
  },
});

Deno.test({
  name: "POST /ai/chat: a reply, a stream of events, and one that breaks half way",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    const caps = piece(llm.url);
    const post = async (body: unknown) => {
      // deno-lint-ignore no-explicit-any
      const route = caps["ai-routes"].find((r: any) => r.path === "/ai/chat");
      return await route.handler(
        new Request("http://x/ai/chat", { method: "POST", body: JSON.stringify(body) }),
        {},
      );
    };
    const messages = [{ role: "user", content: "hi" }];
    llm.answer(say("hello"));
    const res = await post({ messages, options: { maxTokens: 9 } });
    assertEquals((await res.json()).text, "hello");
    assertEquals(llm.received[0].body.max_tokens, 9);

    const chunk = (content: string, finish_reason: string | null = null) => ({
      data: { model: "m", choices: [{ index: 0, delta: { content }, finish_reason }] },
    });
    llm.answer(sse([chunk("he"), chunk("llo", "stop")]), sse([chunk("he")]));
    // deno-lint-ignore no-explicit-any
    const events = async (r: Response): Promise<any[]> =>
      (await r.text()).trim().split("\n\n").map((l) => JSON.parse(l.replace(/^data: /, "")));
    const streamed = await post({ messages, stream: true });
    assertEquals(streamed.headers.get("content-type"), "text/event-stream; charset=utf-8");
    const got = await events(streamed);
    assertEquals(got.slice(0, 2), [{ type: "text", text: "he" }, { type: "text", text: "llo" }]);
    assertEquals([got[2].type, got[2].reply.text], ["done", "hello"]);
    const cut = await events(await post({ messages, stream: true }));
    assertEquals([cut[1].type, cut[1].code], ["error", 100]);

    for (const body of [{}, { messages: [] }, { messages: [{ role: "robot", content: "x" }] }]) {
      assertEquals((await post(body)).status, 400);
    }
    // deno-lint-ignore no-explicit-any
    const list = caps["ai-routes"].find((r: any) => r.path === "/ai/providers");
    assertEquals((await (await list.handler(new Request("http://x"), {})).json()).results, [
      { name: "local", kind: "openai-compatible", model: "m", embeddingModel: "e", default: true },
    ]);
  },
});
