/**
 * @module @zenith/traits/cells/bindings
 *
 * What a cell with `grants` does in Zenith, whatever runtime it is on: a local cell calls {@linkcode runCellOp}
 * directly, and one on workerd through `POST /zen/cells/bindings` (cells.trait.ts). It runs in the context of whom the
 * cell works for (grant.ts), so `env.DB` is `Zen.DB` (CLP, ACL, triggers, tenant isolation), the model's calls count
 * against that user, and `env.FUNCTIONS` runs the function as that user.
 */
import { ZenCloud, ZenDB, zenServer, zenWriter } from "../../core/cloud.ts";
import { isTenantScoped } from "../../core/cloud-schema.ts";
import { zenithContext } from "../../core/context.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import type { DeliveryDb } from "../../security/inbound-replay.ts";
import type { AiMessage } from "../../adapters/ai/types.ts";
import type { AiApi, AiChatOptions } from "../ai/ai.trait.ts";
import {
  clientClassName,
  clientOrder,
  clientPaging,
  clientWhere,
  isServerClass,
} from "../rest/crud.guard.ts";
import { idempotencyCaller, onceRequest } from "../rest/idempotency.ts";
import type { AgentRuntime } from "./agent-cell.ts";
import type { DataOps } from "./data-ops.ts";
import { type CellErrorInfo, cellErrorInfo } from "./portable.ts";
import { type JobQueueLike, sendToQueue } from "./queue.ts";
import { boundedEvents } from "./stream.ts";
import { CellError } from "./types.ts";

type Doc = Record<string, unknown>;

/** The engine's pieces the bindings use. */
export interface BindingDeps {
  /** The app's database, for the calls that must run once. */
  db?: () => DeliveryDb | undefined;
  /** The `ai` piece. */
  ai?: () => AiApi | undefined;
  /** The `queue` piece. */
  jobs: () => JobQueueLike;
  /** The agents' runtime, when the `adkAgents` piece is on. */
  agents?: () => AgentRuntime | undefined;
  /** The bindings of data (`r2:`, `d1:`, `workflow:`), which read their own grants. */
  data?: DataOps;
}

/** One operation of a cell. */
export interface CellOp {
  /** The binding of its class. */
  cls: string;
  /** The grants of that class (`cells.grants`). */
  grants: readonly string[];
  /** `db.find`, `ai.chat`, `functions.run`, `agents.turn`, `queue.send`… */
  op: string;
  /** Its arguments. */
  args: unknown[];
  /** The id of the call: with it, a write that is asked for again is not done again. */
  requestId?: string;
}

const WRITES = new Set(["insert", "update", "updateIf", "increment", "delete"]);
/** How long a repeat is recognised: far longer than a cell keeps trying. */
const ONCE_SECONDS = 600;

export const CELL_STATUS: Record<string, number> = {
  not_found: 404,
  bad_id: 400,
  bad_request: 400,
  capacity: 503,
  storage_limit: 507,
  timeout: 504,
  unsupported: 501,
  closed: 503,
  reset: 503,
  remote: 502,
};

/** Parse's code of each failure, for the HTTP answers. */
const CELL_PARSE_CODE: Record<string, ZenithErrorCode> = {
  not_found: ZenithErrorCode.OBJECT_NOT_FOUND,
  bad_id: ZenithErrorCode.VALIDATION_ERROR,
  bad_request: ZenithErrorCode.VALIDATION_ERROR,
  capacity: ZenithErrorCode.REQUEST_LIMIT_EXCEEDED,
  storage_limit: ZenithErrorCode.EXCEEDED_COLLECTION_QUOTA,
  timeout: ZenithErrorCode.TIMEOUT,
  unsupported: ZenithErrorCode.COMMAND_UNAVAILABLE,
  closed: ZenithErrorCode.CONNECTION_FAILED,
  reset: ZenithErrorCode.CONNECTION_FAILED,
  remote: ZenithErrorCode.CONNECTION_FAILED,
};
export const cellParseCode = (code: unknown): ZenithErrorCode =>
  CELL_PARSE_CODE[String(code)] ?? ZenithErrorCode.INTERNAL_SERVER_ERROR;

/** The HTTP status of a failure of the cells runtime. */
export const cellStatus = (code: unknown): number => CELL_STATUS[String(code)] ?? 500;

/** An error of an operation, as the cell gets it in both runtimes. */
export function opError(e: unknown): Required<CellErrorInfo> {
  const info = cellErrorInfo(e);
  const code = info.code ?? 1;
  return {
    name: info.name,
    message: info.message,
    code,
    httpStatus: info.httpStatus ?? (info.name === "CellError" ? cellStatus(code) : 500),
  };
}

const denied = (cls: string, grant: string) =>
  ZenithErrors.forbidden(`${cls} has no "${grant}" grant (cells.grants.${cls})`);
const object = (v: unknown, what: string): Doc => {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw ZenithErrors.validationFailed(`${what}: an object`);
  }
  return v as Doc;
};
/** The options of `given` that a cell may set. */
const only = (given: unknown, names: string[]): Doc => {
  const o = given === undefined || given === null ? {} : object(given, "options");
  const other = Object.keys(o).filter((k) => !names.includes(k) && o[k] !== undefined);
  if (other.length) {
    throw ZenithErrors.validationFailed(`unknown option(s): ${other.join(", ")}`);
  }
  return o;
};

/** Runs `op` for the cell class `o.cls` in the current context, if its grants allow it. */
export async function runCellOp(deps: BindingDeps, o: CellOp): Promise<unknown> {
  const [piece, method] = o.op.split(".");
  const has = (grant: string) => {
    if (!o.grants.includes(grant)) throw denied(o.cls, grant);
  };
  if (piece === "db") {
    has("db");
    return await runDb(deps, o, method);
  }
  if (piece === "ai") {
    has("ai");
    return await runAi(deps, method, o.args);
  }
  if (o.op === "functions.run") {
    const [name, params] = o.args;
    has(`function:${name}`);
    const userId = zenithContext.getStore()?.auth?.userId;
    return await ZenCloud.run(
      String(name),
      object(params ?? {}, "params"),
      userId ? { user: { objectId: userId } } : {},
    );
  }
  if (o.op === "agents.turn") {
    has("agents");
    const runtime = deps.agents?.();
    if (!runtime) throw new CellError("unsupported", "env.AGENT_RUNTIME needs the agents piece");
    const [agentId, history, input] = o.args as Parameters<AgentRuntime["turn"]>;
    return await runtime.turn(String(agentId), history ?? [], String(input ?? ""), null);
  }
  if (o.op === "queue.send") {
    const [name, messages] = o.args as [string, Array<{ body: unknown; delaySeconds?: number }>];
    has(`queue:${name}`);
    const once = o.requestId && `cells:${o.cls}:${await scopeOf(o)}:${o.requestId}`;
    return await sendToQueue(deps.jobs(), name, messages, once || undefined);
  }
  if (deps.data && ["r2", "d1", "workflow"].includes(piece)) return (await deps.data.run(o)).value;
  throw new CellError("bad_request", `no operation "${o.op}"`);
}

/**
 * The events of `op` for the cell class `o.cls`, run in the current context. `signal` ends the model's call.
 */
export function runCellStream(
  deps: BindingDeps,
  o: CellOp,
  signal?: AbortSignal,
): AsyncGenerator<unknown> {
  if (o.op !== "ai.stream") throw new CellError("bad_request", `no stream "${o.op}"`);
  if (!o.grants.includes("ai")) throw denied(o.cls, "ai");
  const ai = aiOf(deps);
  const { provider, options } = aiOptions(o.args[1], ["tools"]);
  const messages = conversation(o.args[0]);
  return boundedEvents((s) => ai.stream(provider, messages, { ...options, signal: s }), signal);
}

/** Who asks: a request id of somebody else is another request. */
async function scopeOf(o: CellOp): Promise<string> {
  const store = zenithContext.getStore();
  const text = JSON.stringify([store?.appId, o.cls, o.op, store?.job, idempotencyCaller(store)]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash, 0, 12), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ─── env.DB ───────────────────────────────────────────────────────────────────

async function runDb(deps: BindingDeps, o: CellOp, method: string): Promise<unknown> {
  const { args } = o;
  const cls = clientClassName(args[0]);
  // The engine's own rows (jobs, sessions, audit) are of every customer: a cell reaches them through a function.
  if (isServerClass(cls) && !["_User", "_Role"].includes(cls)) {
    throw ZenithErrors.forbidden(`${cls} is not a class a cell reaches`);
  }
  const at = { find: 2, findOne: 2, count: 2, insert: 2, update: 3, updateIf: 4, delete: 2 };
  const { useMasterKey } = only(
    method === "increment" ? args[4] : args[at[method as keyof typeof at]],
    ["useMasterKey"],
  );
  if (useMasterKey === true && !o.grants.includes("db:server")) throw denied(o.cls, "db:server");
  const options = { useMasterKey: useMasterKey === true };

  // The server works for one customer here: it sees and writes that customer's rows, not every one's as in a job.
  const tenant = zenithContext.getStore()?.tenantId;
  const own = tenant && isTenantScoped(cls) && zenServer(options.useMasterKey) ? tenant : undefined;
  const scoped = (where: unknown): Doc => {
    const w = clientWhere(where);
    if (!own) return w;
    return Object.keys(w).length ? { $and: [w, { tenantId: own }] } : { tenantId: own };
  };

  if (!WRITES.has(method)) {
    const q = object(args[1] ?? {}, "query");
    const query = { ...q, where: scoped(q.where) };
    if (method === "count") return await ZenDB.count(cls, query, options);
    if (method === "findOne") return await ZenDB.findOne(cls, query, options);
    if (method !== "find") throw new CellError("bad_request", `no operation "db.${method}"`);
    clientOrder(q.order);
    return await ZenDB.find(cls, { ...query, ...clientPaging(q.limit, q.skip) }, options);
  }

  const mine = (data: unknown): Doc => {
    const doc = object(data, "the object");
    if (own && doc.tenantId !== undefined && doc.tenantId !== own) {
      throw ZenithErrors.forbidden("tenantId: this cell works for another customer");
    }
    return doc;
  };
  const id = String(args[1]);
  const read = async (objectId: string) =>
    await ZenDB.findOne(cls, { where: scoped({ objectId }) }, options);
  const write = async (): Promise<unknown> => {
    if (method === "insert") {
      return await ZenDB.insert(
        cls,
        { ...mine(args[1]), ...(own ? { tenantId: own } : {}) },
        options,
      );
    }
    if (own && !await read(id)) throw ZenithErrors.notFound(cls, id);
    if (method === "update") return await ZenDB.update(cls, id, mine(args[2]), options);
    if (method === "updateIf") {
      return await ZenDB.updateIf(cls, id, scoped(args[2]), mine(args[3]), options);
    }
    if (method === "increment") {
      const amount = args[3] === undefined ? 1 : args[3] as number;
      return await ZenDB.increment(cls, id, args[2] as string, amount, options);
    }
    await ZenDB.delete(cls, id, options);
  };
  if (!o.requestId) return await write();
  const value = await once(deps, o, write, async (oid) => await read(oid) ?? { objectId: oid });
  return method === "delete" ? undefined : value;
}

/**
 * Runs `write` once per request id. The row keeps how it ended (the object's id, the number or the error, never the
 * object), so a repeat gets the same answer; while the first one runs, or if its server stopped halfway, 159.
 */
async function once(
  deps: BindingDeps,
  o: CellOp,
  write: () => Promise<unknown>,
  read: (objectId: string) => Promise<unknown>,
): Promise<unknown> {
  const db = deps.db?.();
  if (!db) throw new CellError("unsupported", "env.DB needs the database");
  type End = { value?: unknown; error?: unknown };
  let end: End;
  try {
    end = await onceRequest<End>(db, {
      scope: `cells\0${await scopeOf(o)}`,
      requestId: o.requestId!,
      ttlSeconds: ONCE_SECONDS,
      leaseMs: ONCE_SECONDS * 1000,
      note: (answer) => {
        const { value, error } = answer as End;
        if (error !== undefined) return { error: opError(error) };
        const objectId = (value as Doc | null | undefined)?.objectId;
        return typeof objectId === "string" ? { objectId } : { value: value ?? null };
      },
    }, async () => {
      try {
        return { value: await write() };
      } catch (error) {
        // Noted too: a trigger can fail after the object is stored.
        return { error: error ?? new Error("error") };
      }
    });
  } catch (e) {
    const noted = (e as ZenithError)?.extra?.result as
      | { objectId?: string; value?: unknown; error?: CellErrorInfo }
      | undefined;
    if (!noted || (e as ZenithError).code !== ZenithErrorCode.DUPLICATE_REQUEST) throw e;
    if (noted.error) throw Object.assign(new Error(noted.error.message), noted.error);
    return noted.objectId ? await read(noted.objectId) : noted.value;
  }
  if (end.error !== undefined) throw end.error;
  return end.value;
}

// ─── env.AI ───────────────────────────────────────────────────────────────────

const conversation = (messages: unknown): AiMessage[] =>
  typeof messages === "string" ? [{ role: "user", content: messages }] : messages as AiMessage[];

const aiOf = (deps: BindingDeps): AiApi => {
  const ai = deps.ai?.();
  if (ai) return ai;
  throw new ZenithError(ZenithErrorCode.MISSING_PROVIDER, "env.AI needs the ai piece.", 503);
};

/** The options a cell sets. Whom the call counts against, and what `rag` may read, are not among them. */
const aiOptions = (sent: unknown, more: string[]) => {
  const { provider, ...options } = only(sent, [
    ...["provider", "model", "maxTokens", "temperature"],
    ...more,
  ]);
  return { provider: provider as string | undefined, options: options as AiChatOptions };
};

async function runAi(deps: BindingDeps, method: string, args: unknown[]): Promise<unknown> {
  const ai = aiOf(deps);
  if (method === "embed") {
    return await ai.embed(args[0] as string[], only(args[1], ["provider", "model"]));
  }
  const given = (more: string[]) => aiOptions(args[1], more);
  if (method === "chat") {
    const { provider, options } = given(["tools"]);
    return await ai.chat(provider, conversation(args[0]), options);
  }
  if (method === "run") {
    const { provider, options } = given(["tools", "maxIterations"]);
    const tools = options.tools ?? [];
    if (!Array.isArray(tools) || tools.some((t) => typeof t !== "string")) {
      throw ZenithErrors.validationFailed(
        "tools: names of tools registered in Zenith; a function does not leave the cell",
      );
    }
    return await ai.run(provider, conversation(args[0]), { ...options, tools: tools as string[] });
  }
  if (method === "rag") {
    const { provider, options } = given(["collection", "topK", "filter"]);
    const caller = await zenWriter();
    return await ai.rag(provider, String(args[0] ?? ""), {
      ...options,
      caller,
      // The server, in a customer's work: only that customer's passages.
      ...(caller.master && caller.requestTenant ? { tenantId: caller.requestTenant } : {}),
    });
  }
  throw new CellError("bad_request", `no operation "ai.${method}"`);
}
