/**
 * A customer's own AI service, through syncbin's engine-llm (0.10.0 or later): the address, the key and the model go
 * with each call and nothing is stored in the engine. It resolves the address itself and connects only to public ones,
 * so what a customer writes cannot reach this server's network.
 */
import type { Feature } from "@zuccadev-labs/syncbin-ffi";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import {
  type AiAdapter,
  type AiMessage,
  type AiReply,
  type AiRequest,
  type AiStopReason,
  DEFAULT_TIMEOUT_MS,
  toolInput,
} from "./types.ts";

/** What a customer's calls need, as engine-llm's `connection` takes it. */
export interface EngineLlmConnection {
  service: string;
  key: string;
  model: string;
  base?: string;
  api?: string;
  limits?: { rpm?: number; tpm?: number; rpd?: number };
}

export type LlmEngine = Pick<Feature, "callAsync">;

/**
 * Calls waiting for a model at once. Each holds one of Deno's blocking threads (32, shared with files and DNS) until the
 * model answers. shortcut: per process and refused past it; use engine-llm's socket when more are needed.
 */
const MAX_AT_ONCE = 12;
const MAX_AT_ONCE_PER_SCOPE = 4;
const running = new Map<string, number>();
let total = 0;

const STOP: Record<string, AiStopReason> = {
  stop: "end",
  toolCalls: "tool_use",
  length: "length",
};

function messageOf(m: AiMessage) {
  if (m.role === "tool") {
    return { role: m.role, toolCallId: m.toolCallId, name: m.name, content: m.content };
  }
  if (m.role !== "assistant") return { role: m.role, content: m.content };
  return {
    role: m.role,
    content: m.content,
    ...(m.toolCalls?.length
      ? {
        toolCalls: m.toolCalls.map((c) => ({ id: c.id, name: c.name, arguments: c.input ?? {} })),
      }
      : {}),
  };
}

const NAME = "The organization's AI service";

/** engine-llm's failure as the caller sees it. Its messages start with a stable code; the rest goes to the log. */
function failure(e: unknown, scope: string, key: string): Error {
  const detail = (e instanceof Error ? e.message : String(e)).replaceAll(key, "***").slice(0, 500);
  console.error(`[ai] customer ${scope}: ${detail}`);
  const said = /^([a-z_]+):/.exec(detail)?.[1];
  const failed = (msg: string, http = 502, code = ZenithErrorCode.CONNECTION_FAILED) =>
    new ZenithError(code, `${NAME} ${msg}`, http, said ? { reason: said } : undefined);
  switch (said) {
    case "bad_key":
      return failed("refused its key.");
    case "rate_limited":
      return failed(
        "is over its rate limit. Try again later.",
        503,
        ZenithErrorCode.REQUEST_LIMIT_EXCEEDED,
      );
    case "quota_exceeded":
      return failed(
        "has no quota or credit left.",
        503,
        ZenithErrorCode.REQUEST_LIMIT_EXCEEDED,
      );
    case "model_unknown":
      return failed("does not know the model.");
    case "blocked_address":
      return failed("is not at a public https address.");
    case "timeout":
      return failed("took too long to answer.", 504, ZenithErrorCode.TIMEOUT);
    case "unsupported":
      return failed("cannot do what was asked.");
    default:
      return failed("did not answer.");
  }
}

/** The adapter of one customer. `scope`: whose limits, pauses and usage the engine counts, never who is asking. */
export function createEngineLlmAdapter(
  engine: LlmEngine,
  scope: string,
  connection: EngineLlmConnection,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): AiAdapter {
  const chat = async (r: AiRequest): Promise<AiReply> => {
    r.signal?.throwIfAborted();
    if (total >= MAX_AT_ONCE || (running.get(scope) ?? 0) >= MAX_AT_ONCE_PER_SCOPE) {
      throw ZenithErrors.rateLimited();
    }
    total++;
    running.set(scope, (running.get(scope) ?? 0) + 1);
    const answer = engine.callAsync<{
      text: string;
      promptTokens: number;
      completionTokens: number;
      toolCalls?: Array<{ id: string; name: string; arguments: unknown }>;
      finishReason?: string;
    }>("chat", {
      messages: r.messages.map(messageOf),
      ...(r.tools?.length ? { tools: r.tools } : {}),
      ...(r.maxTokens ? { maxTokens: r.maxTokens } : {}),
      timeoutSeconds: Math.min(Math.max(Math.ceil(timeoutMs / 1000), 1), 300),
      scope,
      connection: { ...connection, model: r.model },
    }).finally(() => {
      total--;
      const left = running.get(scope)! - 1;
      if (left) running.set(scope, left);
      else running.delete(scope);
    });
    let out: Awaited<typeof answer>;
    try {
      out = await untilAborted(answer, r.signal);
    } catch (e) {
      if (r.signal?.aborted) throw r.signal.reason;
      throw failure(e, scope, connection.key);
    }
    const toolCalls = (out.toolCalls ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      input: toolInput(c.arguments),
    }));
    const stopReason = toolCalls.length ? "tool_use" : STOP[out.finishReason ?? "stop"] ?? "other";
    return {
      text: out.text,
      toolCalls,
      stopReason,
      usage: { inputTokens: out.promptTokens, outputTokens: out.completionTokens },
      model: r.model,
      message: {
        role: "assistant",
        content: out.text,
        ...(toolCalls.length ? { toolCalls } : {}),
      },
    };
  };
  return {
    chat,
    // shortcut: the engine's library answers once per call, so the text comes in one piece; its socket has pieces.
    async *stream(r) {
      const reply = await chat(r);
      if (reply.text) yield { type: "text", text: reply.text };
      yield { type: "done", reply };
    },
  };
}

/** Stops waiting when `signal` ends. The engine cannot be stopped: the call goes on to its timeout and still counts. */
async function untilAborted<T>(answer: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await answer;
  const { promise, reject } = Promise.withResolvers<never>();
  const stop = () => reject(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([answer, promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
