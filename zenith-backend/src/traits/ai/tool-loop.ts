/**
 * The conversation with a model that uses tools: it asks for some, they run, it gets every result, and so on until it
 * answers. Shared by `ai.run` and by the agents.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import type { AiMessage, AiReply, AiTool, AiToolCall } from "../../adapters/ai/types.ts";

/** A tool that runs. `C` is what the caller gives each run (who asks, for example). */
export interface RunnableTool<C = unknown> extends AiTool {
  run(input: Record<string, unknown>, context: C): unknown;
}

/** One tool the model ran, for whoever wants to show or log it. */
export interface AiToolRun {
  tool: string;
  input: Record<string, unknown> | null;
  /** What it returned, as the model read it. */
  output: string;
  isError: boolean;
}

/** The end of a conversation with tools. */
export interface AiRunResult {
  /** The model's last reply. */
  reply: AiReply;
  toolRuns: AiToolRun[];
  /** Model calls it took. */
  iterations: number;
  usage: { inputTokens: number; outputTokens: number };
}

/** Characters of a result the model reads: a tool that returns a whole table would fill its context. */
const MAX_OUTPUT = 50_000;

/** What is wrong with `input` for `schema` (required fields and the types of the first level), or null. */
export function invalidInput(
  schema: Record<string, unknown>,
  input: Record<string, unknown>,
): string | null {
  const properties = (schema.properties ?? {}) as Record<string, { type?: unknown }>;
  for (const k of (schema.required ?? []) as string[]) {
    if (input[k] === undefined) return `${k} is required.`;
  }
  const typeOf = (v: unknown) =>
    v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? "number" : typeof v;
  for (const [k, v] of Object.entries(input)) {
    if (!Object.hasOwn(properties, k)) {
      if (schema.additionalProperties === false) return `${k} is not a parameter.`;
      continue;
    }
    const type = properties[k]?.type;
    if (typeof type !== "string" || type === "null") continue;
    const ok = type === "integer" ? Number.isInteger(v) : typeOf(v) === type;
    if (!ok) return `${k} must be ${type}.`;
  }
  return null;
}

/** A tool's failure as the model reads it: an error meant for a client as it is, anything else without its cause. */
function failureText(tool: string, e: unknown): string {
  if (typeof (e as { httpStatus?: unknown })?.httpStatus === "number") return (e as Error).message;
  console.error(`[ai] tool ${tool} failed:`, e);
  return "The tool failed.";
}

const asText = (v: unknown) => typeof v === "string" ? v : JSON.stringify(v) ?? "null";

/**
 * Runs the conversation to its end. Only `tools` can run, whatever the model asks for; one that fails answers the
 * model with an error, and it decides what to do. Throws when the model declines, runs out of tokens before
 * answering, or still wants tools after `maxIterations` replies.
 */
export async function runToolLoop<C>(options: {
  chat: (messages: AiMessage[], tools: AiTool[]) => Promise<AiReply>;
  messages: AiMessage[];
  tools: RunnableTool<C>[];
  context: C;
  /** Model calls at most (10 by default). */
  maxIterations?: number;
  /** Tokens (read and written) after which no other call is made. Without it, no limit. */
  maxTokens?: number;
  /** Ends the wait for the model or a tool, and the run, with its reason. */
  signal?: AbortSignal;
}): Promise<AiRunResult> {
  const { chat, tools, context, maxIterations = 10, maxTokens = Infinity, signal } = options;
  const messages = [...options.messages];
  /** `work()`, or the signal's reason if it comes first. */
  const inTime = <T>(work: () => T | Promise<T>): Promise<T> => {
    if (!signal) return Promise.resolve(work());
    signal.throwIfAborted();
    const { promise, reject } = Promise.withResolvers<never>();
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    return Promise.race([work(), promise]).finally(() => signal.removeEventListener("abort", stop));
  };
  const byName = new Map(tools.map((t) => [t.name, t]));
  const seen: AiTool[] = tools.map(({ name, description, parameters }) => ({
    name,
    description,
    parameters,
  }));
  const toolRuns: AiToolRun[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };

  const runOne = async (call: AiToolCall): Promise<AiToolRun> => {
    const done = (output: string, isError: boolean) => ({
      tool: call.name,
      input: call.input,
      output: output.length > MAX_OUTPUT ? `${output.slice(0, MAX_OUTPUT)}… (cut)` : output,
      isError,
    });
    const tool = byName.get(call.name);
    if (!tool) return done(`There is no tool ${call.name}.`, true);
    if (!call.input) return done("The arguments are not a JSON object.", true);
    const input = call.input;
    const invalid = invalidInput(tool.parameters, input);
    if (invalid) return done(invalid, true);
    try {
      return done(asText(await inTime(() => tool.run(input, context))), false);
    } catch (e) {
      signal?.throwIfAborted();
      return done(failureText(call.name, e), true);
    }
  };

  for (let i = 1; i <= maxIterations; i++) {
    const reply = await inTime(() => chat(messages, seen));
    usage.inputTokens += reply.usage.inputTokens;
    usage.outputTokens += reply.usage.outputTokens;
    if (reply.stopReason === "refusal") {
      throw new ZenithError(ZenithErrorCode.SCRIPT_FAILED, "The model declined to answer.", 422);
    }
    if (reply.stopReason !== "tool_use") {
      if (reply.text) return { reply, toolRuns, iterations: i, usage };
      throw new ZenithError(
        ZenithErrorCode.SCRIPT_FAILED,
        reply.stopReason === "length"
          ? "The model ran out of tokens before answering (maxTokens)."
          : "The model ended without an answer.",
        502,
      );
    }
    if (usage.inputTokens + usage.outputTokens >= maxTokens) {
      throw new ZenithError(
        ZenithErrorCode.SCRIPT_FAILED,
        `The run used its ${maxTokens} tokens without an answer.`,
        422,
      );
    }
    messages.push(reply.message);
    // One at a time and in order: two calls of a turn may touch the same object.
    for (const call of reply.toolCalls) {
      const run = await runOne(call);
      toolRuns.push(run);
      messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: run.output,
        ...(run.isError ? { isError: true } : {}),
      });
    }
  }
  throw new ZenithError(
    ZenithErrorCode.SCRIPT_FAILED,
    `The model still wanted tools after ${maxIterations} replies (maxIterations).`,
    422,
  );
}
