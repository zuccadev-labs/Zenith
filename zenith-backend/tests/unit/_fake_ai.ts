/** The `ai` capability for the agents' tests: each reply is a text, or the tools the model asks for. */
import type { AiMessage, AiReply } from "../../src/adapters/ai/types.ts";

export type FakeReply = string | Array<{ name: string; input: Record<string, unknown> }>;

export function aiReply(r: FakeReply): AiReply {
  const text = typeof r === "string" ? r : "";
  const toolCalls = typeof r === "string" ? [] : r.map((c, i) => ({ id: `call_${i}`, ...c }));
  return {
    text,
    toolCalls,
    stopReason: toolCalls.length ? "tool_use" : "stop",
    usage: { inputTokens: 1, outputTokens: 1 },
    model: "fake",
    message: { role: "assistant", content: text, ...(toolCalls.length ? { toolCalls } : {}) },
  } as AiReply;
}

/** Answers with `next(messages, options)`, and keeps what it was asked. */
// deno-lint-ignore no-explicit-any
export function fakeAi(next: (messages: AiMessage[], options: any) => FakeReply) {
  // deno-lint-ignore no-explicit-any
  const calls: Array<{ provider: unknown; messages: AiMessage[]; options: any }> = [];
  return {
    calls,
    // deno-lint-ignore no-explicit-any
    chat: async (provider: unknown, messages: AiMessage[], options: any) => {
      calls.push({ provider, messages: structuredClone(messages), options });
      return await Promise.resolve(aiReply(next(messages, options)));
    },
  };
}
