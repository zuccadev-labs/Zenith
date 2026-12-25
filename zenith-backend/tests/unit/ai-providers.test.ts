/**
 * What each model provider receives, field by field, and how its answers read, against a local HTTP server: a whole
 * turn with tools, streaming, embeddings and failures. The shapes are those of the providers' documentation of
 * December 2026.
 */
import { assertEquals, assertRejects } from "@std/assert";
import { createAnthropicAdapter } from "../../src/adapters/ai/anthropic.adapter.ts";
import { createGeminiAdapter } from "../../src/adapters/ai/gemini.adapter.ts";
import { createOpenAIAdapter } from "../../src/adapters/ai/openai.adapter.ts";
import type {
  AiAdapter,
  AiEvent,
  AiMessage,
  AiReply,
  AiTool,
} from "../../src/adapters/ai/types.ts";
import { fakeLlm, sse } from "./_fake_llm.ts";

const OPTIONS = { sanitizeResources: false, sanitizeOps: false };
const weather: AiTool = {
  name: "weather",
  description: "The weather of a city",
  parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
};
const opening: AiMessage[] = [
  { role: "system", content: "Be brief." },
  { role: "user", content: "Madrid or Paris?" },
];
/** The conversation after `reply` asked for two cities. */
const withResults = (reply: AiReply): AiMessage[] => [
  ...opening,
  reply.message,
  { role: "tool", toolCallId: reply.toolCalls[0].id, name: "weather", content: "sunny" },
  {
    role: "tool",
    toolCallId: reply.toolCalls[1].id,
    name: "weather",
    content: "The tool failed.",
    isError: true,
  },
];
const collect = async (a: AiAdapter, model: string) => {
  const events: AiEvent[] = [];
  for await (const e of a.stream({ model, messages: opening })) events.push(e);
  const done = events.pop() as Extract<AiEvent, { type: "done" }>;
  return { texts: events.map((e) => e.type === "text" ? e.text : e), reply: done.reply };
};

Deno.test({
  name: "Claude: system apart, no temperature, turns replayed whole, results together",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    const a = createAnthropicAdapter({ name: "claude", apiKey: "sk-test", baseURL: llm.url });
    const content = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "t1", name: "weather", input: { city: "Madrid" } },
      { type: "tool_use", id: "t2", name: "weather", input: { city: "Paris" } },
    ];
    const message = { id: "m", type: "message", role: "assistant", model: "claude-test" };
    llm.answer(
      {
        ...message,
        content,
        stop_reason: "tool_use",
        usage: { input_tokens: 10, output_tokens: 5 },
      },
      {
        ...message,
        content: [{ type: "text", text: "Madrid." }],
        stop_reason: "end_turn",
        usage: { input_tokens: 20, output_tokens: 2, cache_read_input_tokens: 7 },
      },
    );
    const first = await a.chat({
      model: "claude-test",
      messages: opening,
      tools: [weather],
      temperature: 0.2,
    });
    assertEquals(first.stopReason, "tool_use");
    assertEquals(first.toolCalls, [
      { id: "t1", name: "weather", input: { city: "Madrid" } },
      { id: "t2", name: "weather", input: { city: "Paris" } },
    ]);
    const tools = [{
      name: "weather",
      description: weather.description,
      input_schema: weather.parameters,
    }];
    assertEquals(llm.received[0].path, "/v1/messages");
    assertEquals(llm.received[0].headers["authorization"], "Bearer sk-test");
    assertEquals(typeof llm.received[0].headers["anthropic-version"], "string");
    assertEquals(llm.received[0].body, {
      model: "claude-test",
      max_tokens: 16000,
      system: "Be brief.",
      messages: [{ role: "user", content: "Madrid or Paris?" }],
      tools,
    });

    const second = await a.chat({
      model: "claude-test",
      messages: withResults(first),
      tools: [weather],
      maxTokens: 50,
    });
    assertEquals(llm.received[1].body, {
      model: "claude-test",
      max_tokens: 50,
      system: "Be brief.",
      messages: [
        { role: "user", content: "Madrid or Paris?" },
        { role: "assistant", content },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "t1", content: "sunny" },
            {
              type: "tool_result",
              tool_use_id: "t2",
              content: "The tool failed.",
              is_error: true,
            },
          ],
        },
      ],
      tools,
    });
    assertEquals([second.text, second.stopReason, second.model], ["Madrid.", "end", "claude-test"]);
    assertEquals(second.usage, { inputTokens: 27, outputTokens: 2 });
    assertEquals(a.embed, undefined);
  },
});

Deno.test({
  name: "Claude: a streamed reply, and a refusal",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    const a = createAnthropicAdapter({ name: "claude", apiKey: "k", baseURL: llm.url });
    const start = {
      id: "m",
      type: "message",
      role: "assistant",
      model: "claude-test",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 4, output_tokens: 1 },
    };
    const event = (type: string, rest: Record<string, unknown>) => ({
      event: type,
      data: { type, ...rest },
    });
    llm.answer(sse([
      event("message_start", { message: start }),
      event("content_block_start", { index: 0, content_block: { type: "text", text: "" } }),
      event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "Ma" } }),
      event("content_block_delta", { index: 0, delta: { type: "text_delta", text: "drid" } }),
      event("content_block_stop", { index: 0 }),
      event("message_delta", {
        delta: { stop_reason: "refusal", stop_sequence: null },
        usage: { output_tokens: 3 },
      }),
      event("message_stop", {}),
    ]));
    const { texts, reply } = await collect(a, "claude-test");
    assertEquals(llm.received[0].body.stream, true);
    assertEquals(texts, ["Ma", "drid"]);
    assertEquals([reply.text, reply.stopReason], ["Madrid", "refusal"]);
    assertEquals(reply.usage, { inputTokens: 4, outputTokens: 3 });
  },
});

Deno.test({
  name: "OpenAI and compatible servers: tools by function, one result per message, the token field",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    Deno.env.set("OPENAI_ORG_ID", "org-of-somebody");
    const calls = [
      {
        id: "c1",
        type: "function",
        function: { name: "weather", arguments: '{"city": "Madrid"}' },
      },
      { id: "c2", type: "function", function: { name: "weather", arguments: "{broken" } },
    ];
    const answer = (message: unknown, finish_reason: string) => ({
      id: "x",
      object: "chat.completion",
      model: "gpt-test",
      choices: [{ index: 0, message, finish_reason }],
      usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 },
    });
    const a = createOpenAIAdapter({
      name: "openai",
      apiKey: "sk-test",
      baseURL: `${llm.url}/v1`,
      compatible: false,
      params: { reasoning_effort: "low" },
    });
    llm.answer(
      answer({ role: "assistant", content: null, tool_calls: calls }, "tool_calls"),
      answer({ role: "assistant", content: "Madrid." }, "stop"),
    );
    const first = await a.chat({
      model: "gpt-test",
      messages: opening,
      tools: [weather],
      maxTokens: 100,
      temperature: 0.2,
    });
    // Arguments that are not JSON reach the caller as such, not as a call without arguments.
    assertEquals(first.toolCalls, [
      { id: "c1", name: "weather", input: { city: "Madrid" } },
      { id: "c2", name: "weather", input: null },
    ]);
    const tools = [{ type: "function", function: { ...weather } }];
    assertEquals(llm.received[0].path, "/v1/chat/completions");
    assertEquals(llm.received[0].headers["authorization"], "Bearer sk-test");
    assertEquals(llm.received[0].headers["openai-organization"], undefined);
    assertEquals(llm.received[0].body, {
      model: "gpt-test",
      messages: opening,
      max_completion_tokens: 100,
      temperature: 0.2,
      reasoning_effort: "low",
      tools,
    });
    const second = await a.chat({
      model: "gpt-test",
      messages: withResults(first),
      tools: [weather],
    });
    assertEquals(llm.received[1].body.messages, [
      ...opening,
      { role: "assistant", content: null, tool_calls: calls },
      { role: "tool", tool_call_id: "c1", content: "sunny" },
      { role: "tool", tool_call_id: "c2", content: "The tool failed." },
    ]);
    assertEquals([second.text, second.stopReason], ["Madrid.", "end"]);
    assertEquals(second.usage, { inputTokens: 9, outputTokens: 4 });

    // A server without a key gets none, and the older token field; some end a turn with tools as `stop`.
    const local = createOpenAIAdapter({
      name: "local",
      baseURL: `${llm.url}/v1`,
      compatible: true,
    });
    llm.answer(answer({ role: "assistant", content: "", tool_calls: [calls[0]] }, "stop"));
    const r = await local.chat({ model: "m", messages: opening, maxTokens: 7 });
    assertEquals(r.stopReason, "tool_use");
    assertEquals(llm.received[2].headers["authorization"], undefined);
    assertEquals(llm.received[2].body, { model: "m", messages: opening, max_tokens: 7 });
    Deno.env.delete("OPENAI_ORG_ID");
  },
});

Deno.test({
  name: "OpenAI: a streamed reply with a tool call in pieces, a cut one, and embeddings in order",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    const a = createOpenAIAdapter({
      name: "openai",
      apiKey: "k",
      baseURL: `${llm.url}/v1`,
      compatible: false,
    });
    const chunk = (delta: unknown, finish_reason: string | null = null) => ({
      data: { id: "x", model: "gpt-test", choices: [{ index: 0, delta, finish_reason }] },
    });
    const call = (f: Record<string, string>, id?: string) => ({
      tool_calls: [{ index: 0, ...(id ? { id, type: "function" } : {}), function: f }],
    });
    llm.answer(
      sse([
        chunk({ role: "assistant", content: "Let me " }),
        chunk({ content: "see." }),
        chunk(call({ name: "weather", arguments: "" }, "c1")),
        chunk(call({ arguments: '{"city":' })),
        chunk(call({ arguments: '"Rome"}' })),
        chunk({}, "tool_calls"),
        {
          data: {
            id: "x",
            model: "gpt-test",
            choices: [],
            usage: { prompt_tokens: 3, completion_tokens: 8, total_tokens: 11 },
          },
        },
        { data: "[DONE]" },
      ]),
      sse([chunk({ content: "half an ans" })]),
      {
        object: "list",
        model: "e",
        data: [{ index: 1, embedding: [3, 4] }, { index: 0, embedding: [1, 2] }],
      },
    );
    const { texts, reply } = await collect(a, "gpt-test");
    assertEquals(llm.received[0].body, {
      model: "gpt-test",
      messages: opening,
      stream: true,
      stream_options: { include_usage: true },
    });
    assertEquals(texts, ["Let me ", "see."]);
    assertEquals(reply.toolCalls, [{ id: "c1", name: "weather", input: { city: "Rome" } }]);
    assertEquals(reply.usage, { inputTokens: 3, outputTokens: 8 });
    await assertRejects(() => collect(a, "gpt-test"), Error, "does not answer");

    assertEquals(await a.embed!(["a", "b"], { model: "e", dimensions: 2 }), [[1, 2], [3, 4]]);
    assertEquals(llm.received[2].path, "/v1/embeddings");
    assertEquals(llm.received[2].body, {
      model: "e",
      input: ["a", "b"],
      encoding_format: "float",
      dimensions: 2,
    });
  },
});

Deno.test({
  name: "Gemini: the key in its header, signed parts replayed, results as function responses",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    const a = createGeminiAdapter({ name: "gemini", apiKey: "g-key", baseURL: llm.url });
    const parts = [
      { text: "thinking…", thought: true },
      {
        functionCall: { id: "g1", name: "weather", args: { city: "Madrid" } },
        thoughtSignature: "sig",
      },
      { functionCall: { name: "weather", args: { city: "Paris" } } },
    ];
    const answer = (p: unknown[]) => ({
      candidates: [{ content: { role: "model", parts: p }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 2, thoughtsTokenCount: 5 },
      modelVersion: "gemini-test-001",
    });
    llm.answer(answer(parts), answer([{ text: "Madrid." }]));
    const first = await a.chat({
      model: "gemini-test",
      messages: opening,
      tools: [weather],
      maxTokens: 90,
      temperature: 0.1,
    });
    assertEquals([first.text, first.stopReason], ["", "tool_use"]);
    assertEquals(first.usage, { inputTokens: 6, outputTokens: 7 });
    assertEquals(llm.received[0].path, "/models/gemini-test:generateContent");
    assertEquals(llm.received[0].headers["x-goog-api-key"], "g-key");
    const user = { role: "user", parts: [{ text: "Madrid or Paris?" }] };
    assertEquals(llm.received[0].body, {
      systemInstruction: { parts: [{ text: "Be brief." }] },
      contents: [user],
      tools: [{
        functionDeclarations: [{
          name: "weather",
          description: weather.description,
          parametersJsonSchema: weather.parameters,
        }],
      }],
      generationConfig: { maxOutputTokens: 90, temperature: 0.1 },
    });

    const second = await a.chat({ model: "models/gemini-test", messages: withResults(first) });
    assertEquals(llm.received[1].path, "/models/gemini-test:generateContent");
    assertEquals(llm.received[1].body.contents, [
      user,
      { role: "model", parts },
      {
        role: "user",
        parts: [
          { functionResponse: { id: "g1", name: "weather", response: { result: "sunny" } } },
          { functionResponse: { name: "weather", response: { error: "The tool failed." } } },
        ],
      },
    ]);
    assertEquals([second.text, second.stopReason, second.model], [
      "Madrid.",
      "end",
      "gemini-test-001",
    ]);
  },
});

Deno.test({
  name: "Gemini: a streamed reply, a blocked prompt, a cut stream and batched embeddings",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    const a = createGeminiAdapter({ name: "gemini", apiKey: "k", baseURL: llm.url });
    const piece = (text: string, more: Record<string, unknown> = {}) => ({
      data: { candidates: [{ content: { role: "model", parts: [{ text }] }, ...more }] },
    });
    llm.answer(
      sse([piece("Ma"), piece("drid", { finishReason: "STOP" })]),
      sse([{ data: { promptFeedback: { blockReason: "SAFETY" } } }]),
      sse([piece("half an ans")]),
      { embeddings: [{ values: [1, 2] }, { values: [3, 4] }] },
    );
    const { texts, reply } = await collect(a, "gemini-test");
    assertEquals(llm.received[0].path, "/models/gemini-test:streamGenerateContent?alt=sse");
    assertEquals([texts, reply.text, reply.stopReason], [["Ma", "drid"], "Madrid", "end"]);
    assertEquals((await collect(a, "gemini-test")).reply.stopReason, "refusal");
    await assertRejects(() => collect(a, "gemini-test"), Error, "does not answer");

    assertEquals(await a.embed!(["a", "b"], { model: "gemini-e", dimensions: 2 }), [
      [1, 2],
      [3, 4],
    ]);
    assertEquals(llm.received[3].path, "/models/gemini-e:batchEmbedContents");
    assertEquals(
      llm.received[3].body.requests[1],
      {
        model: "models/gemini-e",
        content: { parts: [{ text: "b" }] },
        embedContentConfig: { outputDimensionality: 2 },
      },
    );
  },
});

Deno.test({
  name: "a provider's failure says what kind it was, never the provider's words or the key",
  ...OPTIONS,
  fn: async () => {
    await using llm = fakeLlm();
    const adapters: AiAdapter[] = [
      createAnthropicAdapter({ name: "p", apiKey: "secret-key", baseURL: llm.url }),
      createOpenAIAdapter({ name: "p", apiKey: "secret-key", baseURL: llm.url, compatible: true }),
      createGeminiAdapter({ name: "p", apiKey: "secret-key", baseURL: llm.url }),
    ];
    const log: string[] = [];
    const error = console.error;
    console.error = (...args) => void log.push(args.join(" "));
    for (const a of adapters) {
      for (
        const [status, http, says] of [[401, 502, "refused its credentials"], [
          400,
          502,
          "answered HTTP 400",
        ]] as const
      ) {
        llm.answer(Response.json({ error: { message: "account secret-key" } }, { status }));
        const e = await assertRejects(
          () => a.chat({ model: "m", messages: opening }),
          Error,
          says,
        );
        assertEquals(e.message.includes("secret-key"), false);
        // deno-lint-ignore no-explicit-any
        assertEquals((e as any).httpStatus, http);
      }
    }
    console.error = error;
    assertEquals([log.length, log.some((l) => l.includes("secret-key"))], [6, false]);
  },
});
