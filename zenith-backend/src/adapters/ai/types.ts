/**
 * What the ai piece and a model provider say to each other, the same for every provider: messages, tools, replies
 * and their streaming. Each adapter of this folder translates it to its provider's API.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";

/** A tool the model asked to run. */
export interface AiToolCall {
  /** The call's id, which its result carries back. */
  id: string;
  name: string;
  /** The arguments, or null when the model wrote something that is not a JSON object. */
  input: Record<string, unknown> | null;
}

/** A message of a conversation. */
export type AiMessage =
  /** Instructions. Every system message goes before the conversation, wherever it is. */
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | {
    role: "assistant";
    content: string;
    toolCalls?: AiToolCall[];
    /**
     * The turn as its provider wrote it (thinking blocks, signatures), which it wants back unchanged. Only that
     * provider reads it.
     */
    raw?: { provider: string; turn: unknown };
  }
  /** The result of a tool call of the assistant turn before it. */
  | { role: "tool"; toolCallId: string; name: string; content: string; isError?: boolean };

/** A tool as the model sees it. */
export interface AiTool {
  name: string;
  description: string;
  /** JSON Schema of its arguments (`type: "object"`). */
  parameters: Record<string, unknown>;
}

/** One request to a model. */
export interface AiRequest {
  model: string;
  messages: AiMessage[];
  tools?: AiTool[];
  /** Tokens the reply may take. */
  maxTokens?: number;
  /** Not every model takes it: Claude's API refuses it, so its adapter leaves it out. */
  temperature?: number;
  signal?: AbortSignal;
}

/**
 * Why a reply ended. `tool_use`: it wants `toolCalls` run. `length`: cut by the token limit. `refusal`: the provider or
 * the model declined. `other`: any other reason of the provider.
 */
export type AiStopReason = "end" | "tool_use" | "length" | "refusal" | "other";

/** A model's reply. */
export interface AiReply {
  text: string;
  /** Filled only when `stopReason` is `tool_use`. */
  toolCalls: AiToolCall[];
  stopReason: AiStopReason;
  usage: { inputTokens: number; outputTokens: number };
  /** The model that answered, as the provider names it. */
  model: string;
  /** The turn, to put in the next request. */
  message: Extract<AiMessage, { role: "assistant" }>;
}

/** An event of a streamed reply: pieces of text, then the whole reply. */
export type AiEvent = { type: "text"; text: string } | { type: "done"; reply: AiReply };

/** A provider's adapter. */
export interface AiAdapter {
  chat(request: AiRequest): Promise<AiReply>;
  stream(request: AiRequest): AsyncGenerator<AiEvent>;
  /** One vector per text. Missing when the provider has no embeddings. */
  embed?(texts: string[], options: { model: string; dimensions?: number }): Promise<number[][]>;
}

/** Settings every adapter takes. */
export interface AiAdapterConfig {
  /** Name in errors and logs. */
  name: string;
  apiKey?: string;
  /** Base URL, when it is not the provider's own. */
  baseURL?: string;
  /** Per-request timeout, ms (2 minutes by default). */
  timeoutMs?: number;
  /** Fields added to every chat request as they are: options of that provider's API this piece does not know. */
  params?: Record<string, unknown>;
}

export const DEFAULT_TIMEOUT_MS = 120_000;

/** `messages` without its system messages, and those joined. */
export function splitSystem(messages: AiMessage[]): {
  system: string;
  rest: Exclude<AiMessage, { role: "system" }>[];
} {
  const system: string[] = [];
  const rest: Exclude<AiMessage, { role: "system" }>[] = [];
  for (const m of messages) m.role === "system" ? system.push(m.content) : rest.push(m);
  return { system: system.join("\n\n"), rest };
}

/** A tool call's arguments: an object, or null. */
export function toolInput(value: unknown): Record<string, unknown> | null {
  let v = value;
  if (typeof v === "string") {
    try {
      v = v.trim() ? JSON.parse(v) : {};
    } catch {
      return null;
    }
  }
  return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

/**
 * A provider's failure as the client sees it: what kind it was, never the provider's own words, which go to the log
 * (they may name the account or quote the prompt).
 */
export function providerError(
  { name, apiKey }: AiAdapterConfig,
  status: number | undefined,
  detail: string,
): Error {
  const said = (apiKey ? detail.replaceAll(apiKey, "***") : detail).slice(0, 500);
  console.error(`[ai] ${name}: ${status ? `HTTP ${status} ` : ""}${said}`);
  const failed = (msg: string, http = 502, code = ZenithErrorCode.CONNECTION_FAILED) =>
    new ZenithError(code, `The AI provider ${name} ${msg}`, http);
  if (status === 401 || status === 403) return failed("refused its credentials.");
  if (status === 429) {
    return failed(
      "is over its rate limit. Try again later.",
      503,
      ZenithErrorCode.REQUEST_LIMIT_EXCEEDED,
    );
  }
  if (status !== undefined) return failed(`answered HTTP ${status}.`);
  return /time.?out/i.test(detail)
    ? failed("took too long to answer.", 504, ZenithErrorCode.TIMEOUT)
    : failed("does not answer.");
}
