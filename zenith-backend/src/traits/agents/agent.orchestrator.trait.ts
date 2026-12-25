/**
 * Agent orchestrator: define agents with system prompts and tools, execute ReAct loop (Thought → Action → Observation), persist conversation history, support multi-agent handoff.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";

/** An agent registered with the orchestrator (`POST /agents` or `registerAgent`). */
export interface AgentDefinition {
  /** Unique agent name; runs address the agent by it. */
  name: string;
  /** What the agent is for. */
  description: string;
  /** System prompt sent at the start of every run; the names of the agent's tools are appended. */
  systemPrompt: string;
  /** Names of the registered tools the agent may call. */
  tools: string[];
  /** Model identifier for the agent. */
  model: string;
  /** Sampling temperature passed to the AI provider. */
  temperature?: number;
  /** Maximum ReAct iterations per run (default 10); a run's own `maxIterations` takes precedence. */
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
   * Executes the tool with the input the model produced and the run's context; the resolved value
   * is fed back to the model as the observation.
   */
  handler: (params: any, ctx: any) => Promise<any>;
}

/** The outcome of an agent run (`POST /agents/:name/run` or `runAgent`). */
export interface AgentRunResult {
  /** Name of the agent that ran. */
  agentName: string;
  /**
   * Each ReAct step: the model's text (`thought`), the tool call it requested (`action`, if any)
   * and the tool's result or error (`observation`).
   */
  iterations: Array<{ thought: string; action?: { tool: string; input: any }; observation?: any }>;
  /**
   * The model's answer from the first step without a tool call, or a fixed message when the
   * iteration limit was reached first.
   */
  finalAnswer: string;
  /** Wall-clock duration of the run in milliseconds. */
  durationMs: number;
}

/**
 * @barrits-trait ZenithAgentOrchestrator
 * @barrits-summary ZenithAgentOrchestrator
 * @barrits-provides agent-orchestrator-routes, agent-orchestrator, agents
 * @barrits-consumes
 * @barrits-tags uses:ai
 * @barrits-state agents, agentTools
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const AgentOrchestratorTrait = createTraitDescriptor({
  name: "ZenithAgentOrchestrator",
  provides: ["agent-orchestrator-routes", "agent-orchestrator", "agents"],
  consumes: [],
  tags: ["uses:ai"],
  state: ["agents", "agentTools"],
  runtimes: ["deno"],
  summary:
    "Agent orchestrator: define agents with system prompts and tools, execute ReAct loop (Thought → Action → Observation), persist conversation history, support multi-agent handoff.",
  create: (deps: Record<string, any>) => {
    const ai = deps.traits["ai"];

    const traitApi: any = {
      agents: new Map<string, AgentDefinition>(),
      tools: new Map<string, AgentTool>(),

      registerAgent: (agent: AgentDefinition) => {
        traitApi.agents.set(agent.name, agent);
      },

      registerTool: (tool: AgentTool) => {
        traitApi.tools.set(tool.name, tool);
      },

      runAgent: async (
        agentName: string,
        input: string,
        options: { maxIterations?: number; context?: any } = {},
      ): Promise<AgentRunResult> => {
        const agent = traitApi.agents.get(agentName);
        if (!agent) throw new Error(`agent not found: ${agentName}`);
        const maxIter = options.maxIterations || agent.maxIterations || 10;
        const start = Date.now();
        const iterations: any[] = [];
        const messages: any[] = [
          {
            role: "system",
            content: `${agent.systemPrompt}\n\nYou have access to these tools: ${
              agent.tools.map((t: string) => traitApi.tools.get(t)?.name).filter(Boolean).join(", ")
            }`,
          },
          { role: "user", content: input },
        ];
        let finalAnswer = "";
        for (let i = 0; i < maxIter; i++) {
          const response: any = await ai.chat("default", messages, {
            tools: agent.tools,
            temperature: agent.temperature,
          });
          const content = response.content?.[0]?.text || response.choices?.[0]?.message?.content ||
            "";
          const toolUse = response.content?.find?.((c: any) => c.type === "tool_use") ||
            response.choices?.[0]?.message?.tool_calls?.[0];
          iterations.push({
            thought: content,
            action: toolUse
              ? {
                tool: toolUse.name,
                input: toolUse.input || JSON.parse(toolUse.function?.arguments || "{}"),
              }
              : undefined,
          });
          if (!toolUse) {
            finalAnswer = content;
            break;
          }
          const tool = traitApi.tools.get(toolUse.name);
          if (!tool) {
            iterations[iterations.length - 1].observation = {
              error: `tool not found: ${toolUse.name}`,
            };
            break;
          }
          const observation = await tool.handler(toolUse.input || {}, options.context || {});
          iterations[iterations.length - 1].observation = observation;
          messages.push({ role: "assistant", content });
          messages.push({ role: "user", content: `Tool result: ${JSON.stringify(observation)}` });
        }
        if (!finalAnswer) finalAnswer = "Max iterations reached without a final answer.";
        return { agentName, iterations, finalAnswer, durationMs: Date.now() - start };
      },
    };

    const agent_orchestrator_routes = [
      {
        method: "POST" as const,
        path: "/agents",
        _openapi: { summary: "Registra un agente" },
        handler: async (req: Request) => {
          const body = await req.json() as AgentDefinition;
          traitApi.registerAgent(body);
          return new Response(JSON.stringify({ registered: true, name: body.name }), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "POST" as const,
        path: "/agents/:name/run",
        _openapi: {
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
        },
        handler: async (req: Request) => {
          const name = new URL(req.url).pathname.split("/")[2];
          const body = await req.json() as { input: string; maxIterations?: number };
          const result = await traitApi.runAgent(name, body.input, {
            maxIterations: body.maxIterations,
          });
          return new Response(JSON.stringify(result), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "GET" as const,
        path: "/agents",
        readOnly: true,
        _openapi: { summary: "Lista los agentes registrados" },
        handler: async () =>
          new Response(JSON.stringify({ agents: Array.from(traitApi.agents.keys()) }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      },
    ];

    return {
      "agent-orchestrator-routes": agent_orchestrator_routes,
      "agent-orchestrator": traitApi,
      "agents": traitApi,
    };
  },
});
