/** One run of an agent, shared by `agents.adk` and `agents.orchestrator`: its prompt, its tools and the steps it took. */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { listOf, object } from "../../core/openapi-body.ts";
import type { OpenApiSchema } from "../../core/openapi-generator.ts";
import type { AiMessage } from "../../adapters/ai/types.ts";
import type { AiApi } from "../ai/ai.trait.ts";
import { type RunnableTool, runToolLoop } from "../ai/tool-loop.ts";

/** A step of a run: what the model wrote, the tool it asked for and what the tool answered. */
export interface AgentStep {
  thought: string;
  action?: { tool: string; input: unknown };
  observation?: unknown;
}

/** The steps of a run, as the routes describe them. */
export const STEPS: OpenApiSchema = listOf(object({
  thought: "string!",
  action: object({ tool: "string!", input: "any" }),
  observation: "any Lo que devolvió la herramienta",
}));

/** What a run needs from the agent and from whoever asks. */
export interface AgentRun<C> {
  /** A name of `aiConfig.providers`; without it, the default one. */
  provider?: string;
  model?: string;
  systemPrompt: string;
  /** Earlier messages of the conversation. */
  history?: AiMessage[];
  input: string;
  /** The only tools that can run. */
  tools: RunnableTool<C>[];
  /** What each tool gets as its second argument. */
  context: C;
  temperature?: number;
  maxTokens?: number;
  maxIterations?: number;
  /** Milliseconds for the whole run (5 minutes by default). */
  timeoutMs?: number;
  /** Tokens, read and written, for the whole run (200,000 by default). */
  maxRunTokens?: number;
  /** `false`: the server's own work, outside the limit of model calls per user. */
  limited?: boolean;
}

const TIMEOUT_MS = 5 * 60_000;
const MAX_RUN_TOKENS = 200_000;

const observationOf = (output: string, isError: boolean): unknown => {
  if (isError) return { error: output };
  try {
    return JSON.parse(output);
  } catch {
    return output;
  }
};

/** Runs an agent to its answer. A failure of the model is an error of the run, never an answer. */
export async function runAgentTurn<C>(
  ai: AiApi | undefined,
  run: AgentRun<C>,
): Promise<{ finalAnswer: string; iterations: AgentStep[] }> {
  if (!ai) {
    throw new ZenithError(
      ZenithErrorCode.MISSING_PROVIDER,
      "Agents need a language model: turn on the ai piece (features.ai) and configure a provider (aiConfig).",
      501,
    );
  }
  const { provider, model, temperature, maxTokens, limited, timeoutMs = TIMEOUT_MS } = run;
  const deadline = new AbortController();
  const timer = setTimeout(
    () =>
      deadline.abort(
        new ZenithError(ZenithErrorCode.TIMEOUT, "The agent ran out of time (timeoutMs).", 504),
      ),
    timeoutMs,
  );
  const replies: Array<{ thought: string; calls: number }> = [];
  const { reply, toolRuns } = await runToolLoop<C>({
    chat: async (messages, tools) => {
      const r = await ai.chat(provider, messages, {
        model,
        temperature,
        maxTokens,
        limited,
        tools,
        signal: deadline.signal,
      });
      replies.push({ thought: r.text, calls: r.toolCalls.length });
      return r;
    },
    messages: [
      { role: "system", content: run.systemPrompt },
      ...(run.history ?? []),
      { role: "user", content: run.input },
    ],
    tools: run.tools,
    context: run.context,
    maxIterations: run.maxIterations,
    maxTokens: run.maxRunTokens ?? MAX_RUN_TOKENS,
    signal: deadline.signal,
  }).finally(() => clearTimeout(timer));
  const pending = [...toolRuns];
  const iterations = replies.flatMap(({ thought, calls }): AgentStep[] =>
    calls === 0 ? [{ thought }] : pending.splice(0, calls).map((t, i) => ({
      thought: i === 0 ? thought : "",
      action: { tool: t.tool, input: t.input },
      observation: observationOf(t.output, t.isError),
    }))
  );
  return { finalAnswer: reply.text, iterations };
}
