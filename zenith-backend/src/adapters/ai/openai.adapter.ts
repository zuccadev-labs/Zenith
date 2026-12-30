/**
 * OpenAI, and any server with its Chat Completions API (Ollama, vLLM, LM Studio…), with the official SDK. They differ
 * in one name: OpenAI's own API takes `max_completion_tokens`, the others the older `max_tokens`.
 */
import { asRequest } from "../../core/context.ts";
import type OpenAI from "openai";
import {
  type AiAdapter,
  type AiAdapterConfig,
  type AiMessage,
  type AiReply,
  type AiRequest,
  type AiStopReason,
  DEFAULT_TIMEOUT_MS,
  providerError,
  toolInput,
} from "./types.ts";

type Completions = OpenAI.Chat.Completions.ChatCompletionMessageParam;
type FunctionCall = OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall;

const PROVIDER = "openai";

const STOP: Record<string, AiStopReason> = {
  stop: "end",
  tool_calls: "tool_use",
  length: "length",
  content_filter: "refusal",
};

function turnOf(m: AiMessage): Completions {
  if (m.role === "tool") {
    return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  }
  if (m.role !== "assistant") return { role: m.role, content: m.content };
  const calls = m.raw?.provider === PROVIDER
    ? m.raw.turn as FunctionCall[]
    : m.toolCalls?.map((c) => ({
      id: c.id,
      type: "function" as const,
      function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
    }));
  return {
    role: "assistant",
    content: m.content || null,
    ...(calls?.length ? { tool_calls: calls } : {}),
  };
}

function replyOf(r: {
  text: string;
  refusal?: string | null;
  calls: FunctionCall[];
  finish: string | null | undefined;
  usage?: OpenAI.CompletionUsage | null;
  model: string;
}): AiReply {
  let stopReason: AiStopReason = r.refusal ? "refusal" : STOP[r.finish ?? ""] ?? "other";
  // Some compatible servers end a turn with tool calls as `stop`.
  if (stopReason === "end" && r.calls.length) stopReason = "tool_use";
  const calls = stopReason === "tool_use" ? r.calls : [];
  const toolCalls = calls.map((c) => ({
    id: c.id,
    name: c.function.name,
    input: toolInput(c.function.arguments),
  }));
  return {
    text: r.text,
    toolCalls,
    stopReason,
    usage: {
      inputTokens: r.usage?.prompt_tokens ?? 0,
      outputTokens: r.usage?.completion_tokens ?? 0,
    },
    model: r.model,
    message: {
      role: "assistant",
      content: r.text,
      ...(calls.length ? { toolCalls, raw: { provider: PROVIDER, turn: calls } } : {}),
    },
  };
}

/** The adapter of OpenAI (`compatible: false`) or of a server with its API, which needs `baseURL`. */
export function createOpenAIAdapter(config: AiAdapterConfig & { compatible: boolean }): AiAdapter {
  let loaded: Promise<{ client: OpenAI; sdk: typeof OpenAI }> | null = null;
  const load = () =>
    loaded ??= asRequest(() => import("openai")).then(({ default: sdk }) => ({
      sdk,
      client: new sdk({
        apiKey: config.apiKey ?? "none",
        baseURL: config.baseURL ?? "https://api.openai.com/v1",
        // From the environment otherwise: another account's, or sent to a server that is not OpenAI.
        organization: null,
        project: null,
        timeout: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        ...(config.apiKey ? {} : { defaultHeaders: { Authorization: null } }),
      }),
    }));
  const bodyOf = (request: AiRequest) => ({
    ...config.params,
    model: request.model,
    messages: request.messages.map(turnOf),
    ...(request.maxTokens === undefined ? {} : {
      [config.compatible ? "max_tokens" : "max_completion_tokens"]: request.maxTokens,
    }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
    ...(request.tools?.length
      ? {
        tools: request.tools.map((t) => ({
          type: "function" as const,
          function: { name: t.name, description: t.description, parameters: t.parameters },
        })),
      }
      : {}),
  });
  const failure = (sdk: typeof OpenAI, e: unknown) =>
    e instanceof sdk.APIError
      ? providerError(config, e.status, e.message)
      : providerError(config, undefined, String((e as Error)?.message ?? e));

  return {
    async chat(request) {
      const { client, sdk } = await load();
      let res: OpenAI.Chat.Completions.ChatCompletion;
      try {
        res = await client.chat.completions.create(bodyOf(request), { signal: request.signal });
      } catch (e) {
        throw failure(sdk, e);
      }
      const choice = res.choices?.[0];
      if (!choice) throw providerError(config, undefined, "the reply has no choices");
      return replyOf({
        text: choice.message.content ?? "",
        refusal: choice.message.refusal,
        calls: (choice.message.tool_calls ?? []).filter((c) => c.type === "function"),
        finish: choice.finish_reason,
        usage: res.usage,
        model: res.model,
      });
    },

    async *stream(request) {
      const { client, sdk } = await load();
      let text = "", refusal = "", model = request.model;
      let finish: string | null = null;
      let usage: OpenAI.CompletionUsage | null | undefined;
      const calls: FunctionCall[] = [];
      try {
        const stream = await client.chat.completions.create(
          { ...bodyOf(request), stream: true, stream_options: { include_usage: true } },
          { signal: request.signal },
        );
        for await (const chunk of stream) {
          model = chunk.model || model;
          usage = chunk.usage ?? usage;
          const choice = chunk.choices?.[0]; // the last chunk only has the usage
          if (!choice) continue;
          finish = choice.finish_reason ?? finish;
          refusal += choice.delta.refusal ?? "";
          for (const d of choice.delta.tool_calls ?? []) {
            const c = calls[d.index] ??= {
              id: "",
              type: "function",
              function: { name: "", arguments: "" },
            };
            c.id ||= d.id ?? "";
            c.function.name ||= d.function?.name ?? "";
            c.function.arguments += d.function?.arguments ?? "";
          }
          if (choice.delta.content) {
            text += choice.delta.content;
            yield { type: "text", text: choice.delta.content };
          }
        }
      } catch (e) {
        throw failure(sdk, e);
      }
      // A connection cut half way ends the stream too, without a reason: that is not an answer.
      if (!finish) throw providerError(config, undefined, "the stream ended early");
      yield {
        type: "done",
        reply: replyOf({ text, refusal, calls: calls.filter(Boolean), finish, usage, model }),
      };
    },

    async embed(texts, { model, dimensions }) {
      const { client, sdk } = await load();
      try {
        const res = await client.embeddings.create({
          model,
          input: texts,
          encoding_format: "float",
          ...(dimensions ? { dimensions } : {}),
        });
        return [...res.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
      } catch (e) {
        throw failure(sdk, e);
      }
    },
  };
}
