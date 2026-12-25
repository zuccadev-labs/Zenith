/**
 * Agent orchestrator: agents defined through the API (a prompt, a model and the names of their tools), kept in the
 * database, and run until they answer. The tools are code: `registerTool`, on every server.
 */
import {
  describeAnswers,
  describeBodies,
  empty,
  listOf,
  object,
  ruled,
} from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { errRes, jsonObject, jsonRes, now, pathParams } from "../../core/trait-utils.ts";
import type { AiApi } from "../ai/ai.trait.ts";
import type { RunnableTool } from "../ai/tool-loop.ts";
import { type AgentStep, runAgentTurn, STEPS } from "./agent-run.ts";

/** Where the definitions live, one row per agent. */
const AGENT_CLASS = "_AgentDefinition";

/** An agent registered with the orchestrator (`POST /agents` or `registerAgent`). */
export interface AgentDefinition {
  /** Unique agent name; runs address the agent by it. */
  name: string;
  /** What the agent is for. */
  description?: string;
  /** System prompt sent at the start of every run. */
  systemPrompt: string;
  /** Names of the registered tools the agent may call. */
  tools?: string[];
  /** A name of `aiConfig.providers`; without it, the default one. */
  provider?: string;
  /** Another model of the provider instead of its default. */
  model?: string;
  /** Sampling temperature; without it, the provider's. */
  temperature?: number;
  /** Maximum tokens per model response; without it, the provider's default. */
  maxTokens?: number;
  /** Milliseconds for a whole run, tools included; 5 minutes by default. */
  timeoutMs?: number;
  /** Tokens, read and written, for a whole run; 200,000 by default. */
  maxRunTokens?: number;
  /** Model calls per run at most (default 10); a run's own `maxIterations` takes precedence. */
  maxIterations?: number;
}

/** A tool agents can call during a run. */
export interface AgentTool {
  /** Unique tool name, as referenced from {@linkcode AgentDefinition.tools}. */
  name: string;
  /** What the tool does, for the model. */
  description: string;
  /** JSON Schema of the tool's input parameters. */
  parameters: Record<string, any>;
  /**
   * Executes the tool with the input the model produced and the run's context (`ctx.user`, `ctx.master`: who asks);
   * the resolved value is fed back to the model.
   */
  handler: (params: any, ctx: any) => Promise<any>;
}

/** The outcome of an agent run (`POST /agents/:name/run` or `runAgent`). */
export interface AgentRunResult {
  /** Name of the agent that ran. */
  agentName: string;
  /** Each step: the model's text (`thought`), the tool it asked for and the tool's result or error. */
  iterations: AgentStep[];
  /** The model's answer. A run without one is an error. */
  finalAnswer: string;
  /** Wall-clock duration of the run in milliseconds. */
  durationMs: number;
}

/** The `agent-orchestrator` (and `agents`) capability. */
export interface AgentOrchestratorApi {
  startBackground(): Promise<void>;
  /** Stores the agent; one with that name is replaced. */
  registerAgent(agent: AgentDefinition): Promise<AgentDefinition>;
  listAgents(): Promise<AgentDefinition[]>;
  deleteAgent(name: string): Promise<void>;
  registerTool(tool: AgentTool): void;
  runAgent(
    agentName: string,
    input: string,
    options?: { maxIterations?: number; context?: any },
  ): Promise<AgentRunResult>;
}

const NAME = /^[A-Za-z][\w-]{0,63}$/;
const ITERATIONS = { type: "number", integer: true, min: 1, max: 50 } as const;
const FIELDS: FieldRules = {
  name: { type: "string", max: 64 },
  description: { type: "string", max: 1000 },
  systemPrompt: { type: "string", max: 100_000 },
  tools: { type: "strings", max: 50 },
  provider: { type: "string", max: 64 },
  model: { type: "string", max: 200 },
  temperature: { type: "number", min: 0, max: 2 },
  maxTokens: { type: "number", integer: true, min: 1 },
  timeoutMs: { type: "number", integer: true, min: 1000, max: 3_600_000 },
  maxRunTokens: { type: "number", integer: true, min: 1 },
  maxIterations: ITERATIONS,
};

/** The definition in a row, without what the database adds. */
const definitionOf = (row: Record<string, any>): AgentDefinition =>
  Object.fromEntries(
    Object.keys(FIELDS).filter((k) => row[k] !== undefined && row[k] !== null)
      .map((k) => [k, row[k]]),
  ) as unknown as AgentDefinition;

/**
 * @barrits-trait ZenithAgentOrchestrator
 * @barrits-summary ZenithAgentOrchestrator
 * @barrits-provides agent-orchestrator-routes, agent-orchestrator, agents
 * @barrits-consumes db
 * @barrits-tags uses:ai
 * @barrits-state agentTools
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const AgentOrchestratorTrait = createTraitDescriptor({
  name: "ZenithAgentOrchestrator",
  provides: ["agent-orchestrator-routes", "agent-orchestrator", "agents"],
  consumes: ["db"],
  tags: ["uses:ai"],
  state: ["agentTools"],
  runtimes: ["deno"],
  summary:
    "Agents defined through the API (prompt, model and tools), kept in the database and run until they answer.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const agentTools = new Map<string, AgentTool>();

    const agentNamed = async (name: string): Promise<AgentDefinition> => {
      const row = typeof name === "string" ? await db.findOne(AGENT_CLASS, { name }) : null;
      if (!row) throw ZenithErrors.notFound("Agent", name);
      return definitionOf(row);
    };

    const traitApi: AgentOrchestratorApi = {
      startBackground: () =>
        ensureIndexes(db, "agents", [[AGENT_CLASS, { name: 1 }, { unique: true }]]),

      registerAgent: async (agent) => {
        const fields = pickFields(agent, FIELDS, ["name", "systemPrompt"]);
        if (!NAME.test(fields.name)) {
          throw ZenithErrors.validationFailed(
            "name: a letter, then letters, digits, _ or - (64 at most).",
          );
        }
        // Every field, so that replacing an agent also clears what the new one leaves out.
        const all = Object.fromEntries(Object.keys(FIELDS).map((k) => [k, fields[k] ?? null]));
        const replace = async () => {
          const row = await db.findOne(AGENT_CLASS, { name: fields.name });
          if (row) {
            await db.update(AGENT_CLASS, { objectId: row.objectId }, { ...all, updatedAt: now() });
          }
          return !!row;
        };
        if (!await replace()) {
          try {
            await db.create(AGENT_CLASS, { ...all, createdAt: now(), updatedAt: now() });
          } catch (e) {
            if (!await replace()) throw e; // another server stored it first
          }
        }
        return definitionOf(all);
      },

      listAgents: async () =>
        (await db.find(AGENT_CLASS, {}, { order: "name", limit: 1000 })).map(definitionOf),

      deleteAgent: async (name) => {
        await agentNamed(name);
        await db.delete(AGENT_CLASS, { name });
      },

      registerTool: (tool) => void agentTools.set(tool.name, tool),

      runAgent: async (agentName, input, options = {}) => {
        if (typeof input !== "string" || !input.trim()) {
          throw ZenithErrors.validationFailed("input: a text.");
        }
        const agent = await agentNamed(agentName);
        const maxIterations = pickFields(
          { maxIterations: options.maxIterations },
          { maxIterations: ITERATIONS },
        ).maxIterations ?? agent.maxIterations;
        const tools = (agent.tools ?? []).map((name): RunnableTool<any> => {
          const tool = agentTools.get(name);
          if (!tool) {
            throw ZenithErrors.validationFailed(
              `Agent ${agentName}: there is no tool named ${JSON.stringify(name)} (registerTool).`,
            );
          }
          const { description, parameters, handler } = tool;
          return { name, description, parameters, run: (args, ctx) => handler(args, ctx) };
        });
        const start = Date.now();
        const { finalAnswer, iterations } = await runAgentTurn(
          deps.traits["ai"] as AiApi | undefined,
          {
            provider: agent.provider,
            model: agent.model,
            systemPrompt: agent.systemPrompt,
            input,
            tools,
            context: options.context ?? {},
            temperature: agent.temperature,
            maxTokens: agent.maxTokens,
            maxIterations,
            timeoutMs: agent.timeoutMs,
            maxRunTokens: agent.maxRunTokens,
            limited: !options.context?.master,
          },
        );
        return { agentName, iterations, finalAnswer, durationMs: Date.now() - start };
      },
    };

    const route = (
      method: "GET" | "POST" | "DELETE",
      path: string,
      openapi: Record<string, unknown>,
      run: (req: Request, name: string, ctx: any) => Promise<Response>,
    ) => ({
      method,
      path,
      _openapi: openapi,
      handler: async (req: Request, ctx: any) => {
        try {
          return await run(req, pathParams(path, req.url)?.name ?? "", ctx);
        } catch (e) {
          return errRes(e);
        }
      },
    });

    const agent_orchestrator_routes = [
      route("POST", "/agents", {
        summary: "Guarda un agente",
        description: "Sustituye al que tenga el mismo nombre.",
      }, async (req) => {
        const { name } = await traitApi.registerAgent(await jsonObject(req) as any);
        return jsonRes({ registered: true, name }, 201);
      }),
      route("POST", "/agents/:name/run", {
        summary: "Ejecuta un agente",
        parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { input: { type: "string" }, maxIterations: { type: "integer" } },
                required: ["input"],
              },
            },
          },
        },
      }, async (req, name, ctx) => {
        const { input, maxIterations } = await jsonObject(req) as any;
        return jsonRes(await traitApi.runAgent(name, input, { maxIterations, context: ctx }));
      }),
      {
        ...route("GET", "/agents", {
          summary: "Lista los agentes guardados",
          description: "Con acceso de solo lectura, sin `systemPrompt`.",
        }, async (_req, _name, ctx) => {
          const definitions = await traitApi.listAgents();
          return jsonRes({
            agents: definitions.map((a) => a.name),
            // Free text, which read-only access does not get.
            definitions: ctx?.readOnly
              ? definitions.map(({ systemPrompt: _, ...agent }) => agent)
              : definitions,
          });
        }),
        readOnly: true,
      },
      route("DELETE", "/agents/:name", { summary: "Borra un agente" }, async (_req, name) => {
        await traitApi.deleteAgent(name);
        return jsonRes({});
      }),
    ];

    describeBodies(agent_orchestrator_routes, {
      "POST /agents": ruled(FIELDS, ["name", "systemPrompt"]),
    });

    describeAnswers(agent_orchestrator_routes, {
      "POST /agents": { 201: object({ registered: "boolean!", name: "string!" }) },
      "POST /agents/:name/run": object({
        agentName: "string!",
        iterations: STEPS,
        finalAnswer: "string!",
        durationMs: "integer!",
      }, { required: ["iterations"] }),
      "GET /agents": object({
        agents: "string[]! Sus nombres",
        definitions: listOf(ruled(FIELDS, ["name"])),
      }, { required: ["definitions"] }),
      "DELETE /agents/:name": empty,
    });

    return {
      "agent-orchestrator-routes": agent_orchestrator_routes,
      "agent-orchestrator": traitApi,
      "agents": traitApi,
    };
  },
});
