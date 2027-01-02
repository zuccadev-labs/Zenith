// deno-lint-ignore-file no-unused-vars
/**
 * Google ADK Agents Trait — Agentes AI para CRM, Marketing, Segmentación.
 *
 * Patrón adaptador: el núcleo registra agentes CRM/Marketing preconstruidos.
 * Proyectos externos pueden agregar sus propios agentes vía `registerAgent`.
 * El modelo es el del proyecto (`aiConfig`); un agente puede pedir otro proveedor o modelo.
 *
 * Sesiones (ADR-019): con la capacidad `cells`, cada sesión es una celda `ZenithAgentSession`
 * (binding `AGENT_SESSIONS`, nombre = `sessionId`). La celda guarda el historial en su SQLite, el
 * modelo lo recibe en cada turno y los turnos de una sesión van de uno en uno. `run(agentId, input,
 * ctx, sessionId)` usa ese camino; sin `cells`, el historial es `ADKSession.messages`, en la base de
 * datos. Con celdas, esa lista se sigue escribiendo como espejo de la conversación.
 *
 * Agentes preconstruidos:
 *   - crm_assistant     : Consultas, resúmenes y acciones sobre CRM data
 *   - lead_scorer       : Califica leads con AI basada en historial
 *   - marketing_writer  : Genera emails, posts, campañas desde contexto CRM
 *   - segment_analyzer  : Segmenta usuarios por comportamiento (VectorDB RAG)
 *   - support_agent     : Responde tickets usando base de conocimiento del foro
 */
import {
  describeAnswers,
  describeBodies,
  listOf,
  object,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { zenithContext } from "../../core/context.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { scan } from "../../core/outbox.ts";
import { errRes, jsonObject, jsonRes, now, pathParams, ptr } from "../../core/trait-utils.ts";
import {
  AGENT_SESSIONS_BINDING,
  type AgentMessage,
  type AgentRuntime,
  AgentSessionCell,
  type AgentTurnOutput,
} from "../cells/agent-cell.ts";
import type { CellsApi } from "../cells/api.ts";
import type { AiMessage } from "../../adapters/ai/types.ts";
import type { AiApi } from "../ai/ai.trait.ts";
import type { RunnableTool } from "../ai/tool-loop.ts";
import { accessOf, readQuery } from "../rest/owned-records.ts";
import { runAgentTurn, STEPS } from "./agent-run.ts";

/** Class and binding of the agent session cells. */
export const AGENT_SESSION_CELL = {
  className: "ZenithAgentSession",
  binding: AGENT_SESSIONS_BINDING,
};

/** Definition of an ADK agent, built-in or registered with `adkAgents.registerAgent()`. */
export interface ADKAgentDef {
  /** Unique id used to run the agent (`POST /zen/agents/:agentId/run`). */
  id: string;
  /** Human-readable name. */
  name: string;
  /** What the agent is for, shown when listing agents. */
  description: string;
  /** System prompt that opens every conversation with the agent. */
  systemPrompt: string;
  /** The only tools the agent may call: names given to `registerTool()`, or the tools themselves. */
  tools: Array<string | ADKTool>;
  /** Another model of the provider instead of its default. */
  model?: string;
  /** A name of `aiConfig.providers`; without it, the project's default. */
  provider?: string;
  /** Sampling temperature; without it, the provider's. */
  temperature?: number;
  /** Maximum tokens per model response; without it, the provider's default. */
  maxTokens?: number;
  /** Milliseconds for a whole turn, tools included; 5 minutes by default. */
  timeoutMs?: number;
  /** Tokens, read and written, for a whole turn; 200,000 by default. */
  maxRunTokens?: number;
  /** True for the agents shipped with Zenith (CRM assistant, lead scorer, etc.). */
  isBuiltin: boolean;
  /**
   * Signed-in users may hold their own sessions with this agent (`/zen/agents/:agentId/sessions…`). Only for
   * agents whose tools check `ctx.user` themselves: a tool of yours runs with whatever access it uses. The
   * built-in agents read the whole CRM, so they stay master-only. Off by default.
   */
  userAccess?: boolean;
}

/** A tool an agent can invoke; registered globally with `adkAgents.registerTool()`. */
export interface ADKTool {
  /** Unique tool name the model refers to in a `tool_use` block. */
  name: string;
  /** What the tool does, for the model. */
  description: string;
  /** JSON-schema-like description of each input parameter. */
  parameters: Record<string, { type: string; description: string; required?: boolean }>;
  /** Runs the tool with the model-supplied input and the request context; its result is fed back to the model. */
  handler: (params: any, ctx: any) => Promise<any>;
}

/** A persisted conversation with an agent, stored in the `ADKSession` collection. */
export interface ADKSession {
  /** Unique id of the session. */
  sessionId: string;
  /** Id of the agent the session talks to. */
  agentId: string;
  /** Conversation history, oldest first. */
  messages: Array<{ role: string; content: string; timestamp: string }>;
  /** ISO timestamp of creation. */
  createdAt: string;
  /** ISO timestamp of the last message. */
  updatedAt: string;
}

/**
 * AI agents trait (`ZenithADKAgents`). Provides `adkAgents` (list, register and run agents and
 * tools, create sessions) and `adk_routes` (`/zen/agents...`). An agent asks the project's model
 * (`ai` capability), up to 8 times per turn, and runs the tools of its list that it asks for. Ships
 * built-in CRM/marketing agents: `crm_assistant`, `lead_scorer`, `marketing_writer`,
 * `segment_analyzer` and `support_agent`. Consumes `db`; without `ai`, a run fails with 501.
 *
 * @barrits-trait ZenithADKAgents
 * @barrits-summary ZenithADKAgents
 * @barrits-provides adk_routes, adkAgents
 * @barrits-consumes db
 * @barrits-tags uses:ai, uses:events, uses:search, uses:collaboration, uses:notifications, uses:cells
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const ADKAgentsTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithADKAgents",
  provides: ["adk_routes", "adkAgents"],
  consumes: ["db"],
  tags: [
    "uses:ai",
    "uses:events",
    "uses:search",
    "uses:collaboration",
    "uses:notifications",
    "uses:cells",
  ],
  state: [],
  runtimes: ["deno"],

  summary:
    "Google ADK-compatible AI Agents: CRM Assistant, Lead Scorer, Marketing Writer, Segment Analyzer, Support Agent. Adapter pattern for custom agents.",

  create: (deps: Record<string, any>) => {
    const AGENT_REGISTRY = new Map<string, ADKAgentDef>();
    const TOOL_REGISTRY = new Map<string, ADKTool>();
    /** Another piece a tool works through; without it the model reads why the tool cannot run. */
    const piece = (name: string, feature: string): any => {
      const p = deps.traits[name];
      if (p) return p;
      throw new ZenithError(
        ZenithErrorCode.MISSING_PROVIDER,
        `This tool needs the ${feature} piece, which is off.`,
        501,
      );
    };
    const db = deps.traits["db"];
    const events = deps.traits["events"];
    const cells = deps.traits["cells"] as CellsApi | undefined;

    // Every tool acts as whoever runs the agent (`ctx`): the master key, or a user with its own permissions.
    // ─── Herramientas CRM compartidas ─────────────────────────────────────────

    const crmTools: ADKTool[] = [
      {
        name: "search_contacts",
        description: "Busca contactos CRM por nombre, email o empresa.",
        parameters: { q: { type: "string", description: "Término de búsqueda", required: true } },
        handler: async ({ q }: any, ctx: any) => {
          const term = String(q ?? "").toLowerCase();
          const found: unknown[] = [];
          const mine = readQuery({}, await accessOf(db, ctx));
          for await (const c of scan(db, "Contact", mine, "objectId", 10_000)) {
            if (JSON.stringify(c).toLowerCase().includes(term)) found.push(c);
            if (found.length === 5) break;
          }
          return found;
        },
      },
      {
        name: "get_deal_pipeline",
        description: "Obtiene el resumen del pipeline de deals por stage.",
        parameters: {},
        handler: async (_input: any, ctx: any) => {
          const stages: Record<string, any> = {};
          const mine = readQuery({}, await accessOf(db, ctx));
          for await (const d of scan<Record<string, any>>(db, "Deal", mine, "objectId", 10_000)) {
            if (!stages[d.stage]) stages[d.stage] = { count: 0, total: 0 };
            stages[d.stage].count++;
            stages[d.stage].total += d.amount ?? 0;
          }
          return stages;
        },
      },
      {
        name: "create_task",
        description: "Crea una tarea asignada a un record del CRM.",
        parameters: {
          title: { type: "string", description: "Título de la tarea", required: true },
          targetClassName: {
            type: "string",
            description: "Clase del record (Contact/Deal/...)",
            required: true,
          },
          targetId: { type: "string", description: "objectId del record", required: true },
          dueAt: { type: "string", description: "Fecha límite ISO 8601" },
          priority: { type: "string", description: "low|medium|high|urgent" },
        },
        handler: async (task: any, ctx: any) => {
          // Whoever wrote the record reads the tasks on it: with full access, that would show it anything.
          if (ctx?.master && ctx.notify) {
            throw ZenithErrors.forbidden(
              "An agent a rule runs with asMaster cannot create tasks: the rule has its own create_task action.",
            );
          }
          return await piece("collaboration", "collaboration").createTask(task, ctx);
        },
      },
      {
        name: "send_notification",
        description: "Envía una notificación in-app a un usuario.",
        parameters: {
          userId: { type: "string", description: "objectId del usuario", required: true },
          message: { type: "string", description: "Cuerpo del mensaje", required: true },
          type: { type: "string", description: "info|warning|success|error" },
        },
        handler: async ({ userId, message, type }: any, ctx: any) => {
          if (typeof userId !== "string" || !userId) {
            throw ZenithErrors.validationFailed("userId: the objectId of a user.");
          }
          // `notify`: the people an automation rule names. Its agent reads what anyone may have written, so not even
          // the master key widens that list.
          const named = ctx?.notify as string[] | undefined;
          const self = !ctx?.master && ctx?.user?.objectId === userId;
          if (named ? !self && !named.includes(userId) : !self && !ctx?.master) {
            throw ZenithErrors.forbidden(
              named
                ? "This rule does not let its agent notify that user."
                : "A user's agent can only notify that user.",
            );
          }
          const { objectId } = await piece("notifications", "notifications").create(userId, {
            title: "Zenith",
            body: message,
            type: type ?? "info",
            source: "agent",
          }) ?? {};
          return { sent: !!objectId };
        },
      },
      {
        name: "segment_users",
        description: "Busca contactos y leads por el significado de una descripción.",
        parameters: {
          criteria: {
            type: "string",
            description: "Descripción en lenguaje natural de la segmentación",
            required: true,
          },
        },
        handler: async ({ criteria }: any, ctx: any) => {
          const search = piece("search", "search");
          const crm = search.semanticClasses().filter((c: string) =>
            ["Contact", "Lead"].includes(c)
          );
          // None configured: the search itself says what is missing.
          const { results } = await search.semanticSearch(
            criteria,
            crm.length ? crm : undefined,
            20,
            ctx,
          );
          return { results };
        },
      },
    ];

    // ─── Registrar herramientas compartidas ───────────────────────────────────

    for (const tool of crmTools) TOOL_REGISTRY.set(tool.name, tool);

    // ─── Agentes preconstruidos ───────────────────────────────────────────────

    const BUILTIN_AGENTS: ADKAgentDef[] = [
      {
        id: "crm_assistant",
        name: "CRM Assistant",
        isBuiltin: true,
        description: "Asistente conversacional para consultar y actuar sobre datos CRM.",
        systemPrompt:
          `Eres el asistente CRM de Zenith. Ayudas al equipo de ventas a consultar contactos, deals y leads.
Puedes crear tareas, buscar contactos y revisar el pipeline.
Sé conciso, profesional y orientado a acciones concretas.
Siempre confirma antes de crear o modificar datos.`,
        tools: crmTools.map((t) => t.name),
      },
      {
        id: "lead_scorer",
        name: "Lead Scorer AI",
        isBuiltin: true,
        description: "Analiza leads y propone un score de calificación con justificación.",
        systemPrompt: `Eres un especialista en calificación de leads B2B.
Analiza el historial de actividades, valor del deal, stage actual e industria para generar un score 0-100.
Justifica cada puntuación con datos específicos. Recomienda las siguientes acciones concretas.`,
        tools: ["search_contacts", "get_deal_pipeline"],
      },
      {
        id: "marketing_writer",
        name: "Marketing Writer",
        isBuiltin: true,
        description:
          "Genera emails, posts de blog, campañas y contenido marketing desde contexto CRM.",
        systemPrompt: `Eres un redactor de marketing B2B especializado en contenido personalizado.
Usa los datos del CRM para personalizar mensajes. Escribe en español a menos que se especifique otro idioma.
Mantén un tono profesional pero cercano. Incluye CTAs claros y medibles.`,
        tools: ["search_contacts", "segment_users"],
      },
      {
        id: "segment_analyzer",
        name: "Segment Analyzer",
        isBuiltin: true,
        description:
          "Segmenta la base de usuarios/contactos por comportamiento usando VectorDB RAG.",
        systemPrompt: `Eres un analista de datos especializado en segmentación de clientes.
Usa búsqueda semántica sobre el historial de interacciones para identificar patrones.
Propón segmentos accionables con nombres descriptivos y criterios claros de membresía.`,
        tools: ["segment_users", "search_contacts"],
      },
      {
        id: "support_agent",
        name: "Support Agent",
        isBuiltin: true,
        description:
          "Responde tickets de soporte usando la base de conocimiento del foro y notas CRM.",
        systemPrompt: `Eres un agente de soporte al cliente de nivel 1 para Zenith.
Busca en la base de conocimiento (foro, notas, documentación) antes de responder.
Si no tienes la respuesta, escala al equipo humano. Sé empático y claro.`,
        tools: ["search_contacts", "send_notification"],
      },
    ];

    for (const agent of BUILTIN_AGENTS) AGENT_REGISTRY.set(agent.id, agent);

    /** The tools of `agent`, as the model gets them. */
    const toolsOf = (agent: ADKAgentDef): RunnableTool<any>[] =>
      agent.tools.map((t) => {
        const tool = typeof t === "string" ? TOOL_REGISTRY.get(t) : t;
        if (!tool) {
          throw ZenithErrors.validationFailed(
            `Agent ${agent.id}: there is no tool named ${JSON.stringify(t)} (registerTool).`,
          );
        }
        const params = Object.entries(tool.parameters ?? {});
        return {
          name: tool.name,
          description: tool.description,
          parameters: {
            type: "object",
            properties: Object.fromEntries(
              params.map(([k, { type, description }]) => [k, { type, description }]),
            ),
            required: params.filter(([, p]) => p.required).map(([k]) => k),
          },
          run: (input, ctx) => tool.handler(input, ctx),
        };
      });

    /** Un turno del agente sobre `history` (mensajes anteriores) + `input`. */
    const react = (agent: ADKAgentDef, history: AgentMessage[], input: string, ctx: any) =>
      runAgentTurn(deps.traits["ai"] as AiApi | undefined, {
        provider: agent.provider,
        model: agent.model,
        systemPrompt: agent.systemPrompt,
        history: history
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map(({ role, content }) => ({ role, content }) as AiMessage),
        input,
        tools: toolsOf(agent),
        context: ctx,
        temperature: agent.temperature,
        maxTokens: agent.maxTokens,
        maxIterations: 8,
        timeoutMs: agent.timeoutMs,
        maxRunTokens: agent.maxRunTokens,
        limited: ctx?.limited ?? !ctx?.master,
      });

    // ─── Sesiones como celdas ─────────────────────────────────────────────────

    /** The turn comes back from the cell in the context of the request that asked for it (`agentRun`). */
    const runtime: AgentRuntime = {
      async turn(agentId, history, input) {
        const agent = AGENT_REGISTRY.get(agentId);
        if (!agent) throw ZenithErrors.notFound("ADKAgent", agentId);
        const store = zenithContext.getStore();
        if (!store) return await react(agent, history, input, {});
        // For this turn only: what its tools start is not part of the run.
        const { agentRun, ...request } = store;
        const { auth, tenantId, principal, job } = request;
        // A cell of the project with the `agents` grant: the run is its caller's, without the master key.
        const own = {
          user: auth ? { objectId: auth.userId, roles: auth.roles } : undefined,
          ...{ tenantId, principal, limited: !job },
        };
        return await zenithContext.run(
          request,
          () => react(agent, history, input, agentRun ?? own),
        );
      },
    };
    const sessions = cells?.define(AGENT_SESSION_CELL.className, AgentSessionCell, {
      binding: AGENT_SESSION_CELL.binding,
      env: { AGENT_RUNTIME: runtime },
    });
    const sessionCell = (sessionId: string) => sessions!.getByName(sessionId);

    const checkedInput = (input: unknown): string => {
      if (typeof input === "string" && input.trim()) return input;
      throw ZenithErrors.validationFailed("input: a text.");
    };

    async function runInSession(agentId: string, input: string, ctx: any, sessionId: string) {
      if (!AGENT_REGISTRY.has(agentId)) throw ZenithErrors.notFound("ADKAgent", agentId);
      // Outside a request it is the server's own work, as Zen.DB takes it.
      const request = zenithContext.getStore() ?? { appId: "", job: "agents" };
      const cell = sessionCell(sessionId);
      const r = await zenithContext.run(
        { ...request, agentRun: ctx ?? {} },
        () => cell.turn(agentId, input),
      );
      const result = {
        agentId,
        sessionId,
        finalAnswer: r.finalAnswer,
        iterations: r.iterations,
        durationMs: r.durationMs,
        turn: r.turn,
        backend: "cells" as const,
      };
      // Espejo en ADKSession (la API anterior lo lee de ahí).
      const history = await cell.history();
      await db.update("ADKSession", { objectId: sessionId }, {
        messages: history,
        updatedAt: now(),
      }).catch(() => {});
      if (events) events.emit("ADK.agentCompleted", result);
      return result;
    }

    async function executeAgent(
      agentId: string,
      input: string,
      ctx: any,
      sessionId?: string,
    ): Promise<any> {
      const agent = AGENT_REGISTRY.get(agentId);
      if (!agent) throw ZenithErrors.notFound("ADKAgent", agentId);

      const text = checkedInput(input);

      if (sessionId && sessions) return runInSession(agentId, input, ctx, sessionId);

      const start = Date.now();
      const row = sessionId ? await db.read("ADKSession", sessionId) : null;
      if (sessionId && row?.agentId !== agentId) {
        throw ZenithErrors.notFound("ADKSession", sessionId);
      }
      const history: AgentMessage[] = row?.messages ?? [];
      const { finalAnswer, iterations } = await react(agent, history.slice(-50), text, ctx);

      const result = {
        agentId,
        sessionId,
        finalAnswer,
        iterations,
        durationMs: Date.now() - start,
      };

      // Persistir sesión en DB
      if (sessionId) {
        await db.update("ADKSession", { objectId: sessionId }, {
          // Added by the database: of two turns at once, neither loses the other's messages.
          messages: {
            __op: "Add",
            objects: [
              { role: "user", content: text, timestamp: now() },
              { role: "assistant", content: finalAnswer, timestamp: now() },
            ],
          },
          updatedAt: now(),
        });
      }

      if (events) events.emit("ADK.agentCompleted", result);
      return result;
    }

    /** The caller's user id, if `agentId` is open to users; otherwise the refusal. */
    function userOpen(agentId: string, ctx: any): string {
      const userId = ctx?.user?.objectId;
      if (!userId) throw ZenithErrors.unauthorized("Agent sessions need a signed-in user.");
      const agent = AGENT_REGISTRY.get(agentId);
      if (!agent) throw ZenithErrors.notFound("ADKAgent", agentId);
      if (agent.userAccess !== true) {
        throw ZenithErrors.forbidden("This agent is not open to users (userAccess).");
      }
      return userId;
    }

    const api = {
      listAgents: () => ({
        agents: Array.from(AGENT_REGISTRY.values()).map(({ tools: _, ...a }) => a),
      }),
      getAgent: (id: string) => {
        const a = AGENT_REGISTRY.get(id);
        if (!a) throw ZenithErrors.notFound("ADKAgent", id);
        return a;
      },
      registerAgent: (agent: ADKAgentDef) => {
        AGENT_REGISTRY.set(agent.id, agent);
        return agent;
      },
      registerTool: (tool: ADKTool) => {
        TOOL_REGISTRY.set(tool.name, tool);
        return tool;
      },
      run: executeAgent,

      /** Dónde viven las sesiones: `cells` (celda por sesión) o `db` (`ADKSession.messages`). */
      sessionBackend: (sessions ? "cells" : "db") as "cells" | "db",

      /** El historial de una sesión (celdas) o `ADKSession.messages` (base de datos). */
      async history(agentId: string, sessionId: string) {
        if (sessions) {
          const cell = sessionCell(sessionId);
          const info = await cell.info();
          if (info.agentId !== null && info.agentId !== agentId) {
            throw ZenithErrors.notFound("ADKSession", sessionId);
          }
          return { sessionId, ...info, agentId, history: await cell.history() };
        }
        const row = await db.read?.("ADKSession", sessionId).catch(() => null);
        return { sessionId, agentId, history: row?.messages ?? [] };
      },

      /**
       * Whether `ctx` may use session `sessionId` of `agentId`: the master always; a user only on an agent with
       * `userAccess` and only on a session it created (`ADKSession.userId`). Someone else's session, or one of
       * another agent, is a 404, so its existence does not leak.
       */
      async authorizeSession(agentId: string, sessionId: string, ctx: any) {
        if (ctx?.master) return;
        const userId = userOpen(agentId, ctx);
        const row = await db.read?.("ADKSession", sessionId).catch(() => null);
        if (!row || row.agentId !== agentId || row.userId?.objectId !== userId) {
          throw ZenithErrors.notFound("ADKSession", sessionId);
        }
      },

      async createSession(agentId: string, ctx: any) {
        if (!AGENT_REGISTRY.has(agentId)) throw ZenithErrors.notFound("ADKAgent", agentId);
        return db.create("ADKSession", {
          agentId,
          messages: [],
          userId: ctx.user ? ptr("_User", ctx.user.objectId) : null,
          createdAt: now(),
          updatedAt: now(),
        });
      },
    };

    /** An agent without its prompt: free text, which read-only access does not get. */
    const quiet = ({ systemPrompt: _, ...agent }: any) => agent;

    const adk_routes = [
      {
        method: "GET" as const,
        path: "/zen/agents",
        readOnly: true,
        _openapi: { summary: "Lista los agentes ADK", tags: ["Agents"] },
        handler: (_req: Request, ctx: any) => {
          const { agents } = api.listAgents();
          return jsonRes({ agents: ctx?.readOnly ? agents.map(quiet) : agents });
        },
      },
      {
        method: "GET" as const,
        path: "/zen/agents/:agentId",
        readOnly: true,
        _openapi: { summary: "Lee la definición de un agente", tags: ["Agents"] },
        handler: (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/agents/:agentId", req.url)!;
            const agent = api.getAgent(p.agentId);
            return jsonRes(ctx?.readOnly ? quiet(agent) : agent);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "POST" as const,
        path: "/zen/agents/:agentId/run",
        _openapi: { summary: "Ejecuta un agente con una entrada", tags: ["Agents"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/agents/:agentId/run", req.url)!;
            const b = await jsonObject(req);
            return jsonRes(await api.run(p.agentId, b.input, ctx, b.sessionId));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      // Sessions: open to signed-in users on agents with `userAccess`, each user only on its own sessions
      // (ADKSession.userId); the master on every agent and session. No API key scope: a key is a service,
      // not the user who owns a session.
      {
        access: "user" as const,
        method: "POST" as const,
        path: "/zen/agents/:agentId/sessions",
        _openapi: { summary: "Crea una sesión de conversación con un agente", tags: ["Agents"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/agents/:agentId/sessions", req.url)!;
            if (!ctx?.master) userOpen(p.agentId, ctx);
            return jsonRes(await api.createSession(p.agentId, ctx), 201);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/agents/:agentId/sessions/:sessionId/messages",
        readOnly: false,
        _openapi: { summary: "Historial de una sesión de conversación", tags: ["Agents"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/agents/:agentId/sessions/:sessionId/messages", req.url)!;
            await api.authorizeSession(p.agentId, p.sessionId, ctx);
            return jsonRes(await api.history(p.agentId, p.sessionId));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "POST" as const,
        path: "/zen/agents/:agentId/sessions/:sessionId/messages",
        _openapi: {
          summary: "Un turno de la sesión",
          description: "Uno a la vez por sesión, con su historial.",
          tags: ["Agents"],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/agents/:agentId/sessions/:sessionId/messages", req.url)!;
            await api.authorizeSession(p.agentId, p.sessionId, ctx);
            const b = await jsonObject(req);
            return jsonRes(await api.run(p.agentId, b.input, ctx, p.sessionId));
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    describeBodies(adk_routes, {
      "POST /zen/agents/:agentId/run": object({
        input: "string!",
        sessionId: "string Sigue una conversación que ya existe",
      }),
      "POST /zen/agents/:agentId/sessions": null,
      "POST /zen/agents/:agentId/sessions/:sessionId/messages": object({ input: "string!" }),
    });

    const agent = {
      id: "string!",
      name: "string!",
      description: "string!",
      systemPrompt: "string No sale con acceso de solo lectura",
      model: "string",
      provider: "string",
      temperature: "number",
      maxTokens: "integer",
      timeoutMs: "integer",
      maxRunTokens: "integer",
      isBuiltin: "boolean!",
      userAccess: "boolean",
    };
    const message = object({ role: "string!", content: "string!", timestamp: "date!" });
    const ran = object({
      agentId: "string!",
      sessionId: "string",
      finalAnswer: "string!",
      iterations: STEPS,
      durationMs: "integer!",
      turn: "integer Con cells: el número del turno",
      backend: "string",
    }, { required: ["iterations"] });
    describeAnswers(adk_routes, {
      "GET /zen/agents": object({ agents: listOf(object(agent)) }, { required: ["agents"] }),
      "GET /zen/agents/:agentId": object({
        ...agent,
        tools: {
          type: "array",
          items: {},
          description: "Nombres de herramientas, o la herramienta",
        },
      }, { required: ["tools"] }),
      "POST /zen/agents/:agentId/run": ran,
      "POST /zen/agents/:agentId/sessions": {
        201: stored({ agentId: "String" }, {
          messages: listOf(message),
          userId: "object? Un puntero a _User",
        }),
      },
      "GET /zen/agents/:agentId/sessions/:sessionId/messages": object({
        sessionId: "string!",
        agentId: "string!",
        history: listOf(message),
      }, { additionalProperties: true, required: ["history"] }),
      "POST /zen/agents/:agentId/sessions/:sessionId/messages": ran,
    });

    return { adk_routes, adkAgents: api };
  },
});
