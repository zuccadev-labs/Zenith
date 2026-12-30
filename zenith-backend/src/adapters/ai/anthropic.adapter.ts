/**
 * Claude, over Anthropic's Messages API with its official SDK. The system prompt goes apart from the conversation, all
 * the results of one turn's tools go back in one message, and each turn is replayed as it came (its thinking blocks
 * are signed). `temperature` is never sent: this version of the API refuses it. There are no embeddings.
 */
import { asRequest } from "../../core/context.ts";
import type Anthropic from "@anthropic-ai/sdk";
import {
  type AiAdapter,
  type AiAdapterConfig,
  type AiMessage,
  type AiReply,
  type AiRequest,
  type AiStopReason,
  DEFAULT_TIMEOUT_MS,
  providerError,
  splitSystem,
  toolInput,
} from "./types.ts";

const PROVIDER = "anthropic";
/** The API asks for a limit; thinking counts against it, so a low one can leave no answer. */
const DEFAULT_MAX_TOKENS = 16_000;

const STOP: Record<string, AiStopReason> = {
  end_turn: "end",
  stop_sequence: "end",
  tool_use: "tool_use",
  max_tokens: "length",
  model_context_window_exceeded: "length",
  refusal: "refusal",
};

function turns(messages: Exclude<AiMessage, { role: "system" }>[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  let results: Anthropic.ToolResultBlockParam[] | null = null;
  for (const m of messages) {
    if (m.role === "tool") {
      if (!results) out.push({ role: "user", content: results = [] });
      results.push({
        type: "tool_result",
        tool_use_id: m.toolCallId,
        content: m.content,
        ...(m.isError ? { is_error: true } : {}),
      });
      continue;
    }
    results = null;
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.raw?.provider === PROVIDER) {
      out.push({ role: "assistant", content: m.raw.turn as Anthropic.ContentBlockParam[] });
    } else {
      const content: Anthropic.ContentBlockParam[] = [
        ...(m.content ? [{ type: "text" as const, text: m.content }] : []),
        ...(m.toolCalls ?? []).map((c) => ({
          type: "tool_use" as const,
          id: c.id,
          name: c.name,
          input: c.input ?? {},
        })),
      ];
      if (content.length) out.push({ role: "assistant", content });
    }
  }
  return out;
}

function replyOf(res: Anthropic.Message): AiReply {
  const text = res.content.map((b) => b.type === "text" ? b.text : "").join("");
  const stopReason = STOP[res.stop_reason ?? ""] ?? "other";
  const toolCalls = stopReason === "tool_use"
    ? res.content.flatMap((b) =>
      b.type === "tool_use" ? [{ id: b.id, name: b.name, input: toolInput(b.input) }] : []
    )
    : [];
  return {
    text,
    toolCalls,
    stopReason,
    usage: {
      inputTokens: res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) +
        (res.usage.cache_creation_input_tokens ?? 0),
      outputTokens: res.usage.output_tokens,
    },
    model: res.model,
    message: {
      role: "assistant",
      content: text,
      ...(toolCalls.length ? { toolCalls } : {}),
      raw: { provider: PROVIDER, turn: res.content },
    },
  };
}

/** Claude's adapter. */
export function createAnthropicAdapter(config: AiAdapterConfig): AiAdapter {
  let loaded: Promise<{ client: Anthropic; sdk: typeof Anthropic }> | null = null;
  // The SDK is loaded on the first request: a project without Claude does not pay for it.
  const load = () =>
    loaded ??= asRequest(() => import("@anthropic-ai/sdk")).then(({ default: sdk }) => ({
      sdk,
      client: new sdk({
        apiKey: config.apiKey,
        baseURL: config.baseURL ?? "https://api.anthropic.com",
        timeout: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      }),
    }));

  const bodyOf = (request: AiRequest) => {
    const { system, rest } = splitSystem(request.messages);
    return {
      ...config.params,
      model: request.model,
      max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
      ...(system ? { system } : {}),
      messages: turns(rest),
      ...(request.tools?.length
        ? {
          tools: request.tools.map((t) => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters as Anthropic.Tool.InputSchema,
          })),
        }
        : {}),
    };
  };
  const failure = (sdk: typeof Anthropic, e: unknown) =>
    e instanceof sdk.APIError
      ? providerError(config, e.status, e.message)
      : providerError(config, undefined, String((e as Error)?.message ?? e));

  return {
    async chat(request) {
      const { client, sdk } = await load();
      try {
        return replyOf(await client.messages.create(bodyOf(request), { signal: request.signal }));
      } catch (e) {
        throw failure(sdk, e);
      }
    },
    async *stream(request) {
      const { client, sdk } = await load();
      try {
        const stream = client.messages.stream(bodyOf(request), { signal: request.signal });
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            yield { type: "text", text: event.delta.text };
          }
        }
        yield { type: "done", reply: replyOf(await stream.finalMessage()) };
      } catch (e) {
        throw failure(sdk, e);
      }
    },
  };
}
