/**
 * @module @zenith/traits/cells/data-ops
 *
 * What the bindings of data of a cell (data-bindings.ts) do in Zenith, once its grants allow it: an `r2:<NAME>` or
 * `r2:<NAME>/<prefix>` grant is the only way to a bucket, and `d1:<NAME>` to a database and `workflow:<NAME>` to a
 * workflow, whatever name the cell asks for. The customer is the one of the call, never an argument.
 */
import { zenithContext } from "../../core/context.ts";
import { sha256Hex } from "../../core/crypto.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { ZenithErrors } from "../../core/errors.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import type { CellOp } from "./bindings.ts";
import { D1_CELL_CLASS, type D1Statement, type ZenithD1Cell } from "./d1.ts";
import { OBJECT_CLASS, R2Store, type R2StoreDeps } from "./r2-store.ts";
import { CellError, type DurableObjectNamespace } from "./types.ts";
import { WORKFLOW_BINDING, type WorkflowCell, workflowMs, type WorkflowNew } from "./workflow.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** What the bindings of data use of the engine. */
export interface DataDeps extends R2StoreDeps {
  /** The app. */
  appId: () => string;
  /** The cells of an internal class. */
  cells: (binding: string) => DurableObjectNamespace;
  /** The class of an internal binding: `local` keeps the cells by it. */
  className: (binding: string) => string;
  /** Deletes what a cell keeps, also when the configuration no longer has its class. */
  erase: (cell: { binding: string; cell: string; className: string }) => Promise<void>;
  /** Deletes the entries of a customer in every `kv:` namespace. */
  eraseKv: (tenantId: string) => Promise<void>;
}

/** The cells that keep what a customer has, to delete them with it: workerd cannot list its own. */
export const CELL_DATA_CLASS = "_CellData";
/** The last time each cron trigger fired, and whose replica did it. */
export const CELL_CRON_CLASS = "_CellCron";
const RECORDED_MS = 60_000;
const MAX_SQL = 100_000;
const MAX_PARAMS = 100;
const MAX_STATEMENTS = 1000;
const MAX_INSTANCES = 100;
const MAX_RETENTION_MS = 30 * 24 * 3600_000;
/** How often an instance of a customer is looked at, in case it has been deleted by its age. */
const CHECK_MS = 30 * 24 * 3600_000;
const WORKFLOW_ID = /^[a-zA-Z0-9_][a-zA-Z0-9-_]{0,99}$/;
const INSTANCE_METHODS = [
  ...["status", "pause", "resume", "terminate", "restart", "delete", "sendEvent"],
];

/** Runs the operations of data of an app's cells. */
export interface DataOps {
  /** Runs `o` in the current context. `body`: the content it brings, when it came by the way of the contents. */
  run(
    o: CellOp,
    body?: ReadableStream<Uint8Array> | null,
  ): Promise<{ value: unknown; body?: ReadableStream<Uint8Array> }>;
  /** Deletes what a customer has, and answers how many of each class. */
  eraseTenant(tenantId: string): Promise<Record<string, number>>;
  /** Whether the cron cell `owner` fires the trigger of `at`: one of them does, and again if it is asked twice. */
  claimCron(owner: string, binding: string, cron: string, at: number): Promise<boolean>;
}

/** The operations whose content travels apart. */
const STREAMED = ["r2.get", "r2.put", "r2.part"];

/** The operations of data over `deps`. */
export function createDataOps(deps: DataDeps): DataOps {
  const r2 = new R2Store(deps);
  const indexed = new WeakSet<object>();
  /**
   * The databases of customers whose record this process has seen, and until when it is not read again: another replica
   * may delete the customer, and one with the same id may come later.
   */
  const recorded = new Map<string, number>();
  /** What was erased of each customer, until it is asked again. */
  const erasedOnce = new Map<string, Any[]>();
  /** The cell `name` of the customer whose work is running. `isNew`: it is going to keep something. */
  const cellOf = async <T extends object>(
    binding: string,
    kind: string,
    name: string,
    isNew = true,
  ) => {
    const tenant = zenithContext.getStore()?.tenantId;
    // A customer's id has no colon, so these names never meet.
    if (tenant === undefined) {
      return deps.cells(binding).getByName(`${kind}:${name}`) as unknown as T;
    }
    if (!TENANT_ID_PATTERN.test(tenant)) {
      throw new CellError("bad_request", "not the id of a customer");
    }
    const cell = `${kind}@${tenant}:${name}`;
    if (!isNew) return deps.cells(binding).getByName(cell) as unknown as T;
    const db = deps.db();
    if (!db) throw new CellError("unsupported", "the cells of customers need a database");
    if (!indexed.has(db)) {
      indexed.add(db);
      void ensureIndexes(db, "cells", [
        [CELL_DATA_CLASS, { tenantId: 1 }],
        [CELL_DATA_CLASS, { binding: 1, checkAt: 1 }],
      ]);
    }
    // Written before the cell has anything.
    const objectId = (await sha256Hex(`${binding}\0${cell}`)).slice(0, 32);
    if ((recorded.get(objectId) ?? 0) > Date.now()) {
      return deps.cells(binding).getByName(cell) as unknown as T;
    }
    if (!await db.read(CELL_DATA_CLASS, objectId)) {
      await db.create(CELL_DATA_CLASS, {
        ...{ objectId, binding, cell, tenantId: tenant, className: deps.className(binding) },
        ...(kind === "wf" ? { checkAt: Date.now() + CHECK_MS } : {}),
      })
        .catch(async (e: unknown) => {
          if (!await db.read(CELL_DATA_CLASS, objectId)) throw e;
        });
    }
    // Not the instances of workflows: each is new, and there is no end to them.
    if (kind === "d1") recorded.set(objectId, Date.now() + RECORDED_MS);
    return deps.cells(binding).getByName(cell) as unknown as T;
  };
  const d1 = async (method: string, name: string, sent: unknown, id: string | null) => {
    const bad = (why: string) => new CellError("bad_request", `D1_ERROR: ${why}`);
    const check = (sql: unknown) => {
      if (typeof sql !== "string" || !sql.trim()) throw bad("a statement is a text");
      if (new TextEncoder().encode(sql).length > MAX_SQL) {
        throw bad(`a statement is ${MAX_SQL} bytes at most`);
      }
    };
    // Checked before: a call that is refused does not make the database.
    if (method === "exec") {
      if (typeof sent !== "string") throw bad("exec(): a text");
      sent.split("\n").forEach((line) => line.trim() && check(line));
    } else if (method === "batch") {
      if (!Array.isArray(sent) || !sent.length || sent.length > MAX_STATEMENTS) {
        throw bad(`1 to ${MAX_STATEMENTS} statements`);
      }
      for (const s of sent as D1Statement[]) {
        check(s?.sql);
        if (!Array.isArray(s.params) || s.params.length > MAX_PARAMS) {
          throw bad(`a statement has ${MAX_PARAMS} parameters at most`);
        }
      }
    } else throw new CellError("bad_request", `no operation "d1.${method}"`);
    const cell = await cellOf<ZenithD1Cell>(`__${D1_CELL_CLASS}`, "d1", name);
    if (method === "exec") return await cell.exec(id, sent as string);
    return await cell.batch(id, sent as D1Statement[]);
  };
  /** Forgets the instances that were deleted by their age. Each new one looks at a few, so there is no timer. */
  const sweep = async (binding: string) => {
    const db = deps.db();
    const old = await db.find(CELL_DATA_CLASS, { binding, checkAt: { $lte: Date.now() } }, {
      limit: 5,
    });
    for (const { objectId, cell } of old) {
      const there = await (deps.cells(binding).getByName(cell) as unknown as WorkflowCell)
        .act(null, "status").then(() => true, (e: CellError) => e.code !== "not_found");
      if (!there) await db.delete(CELL_DATA_CLASS, { objectId });
      else await db.update(CELL_DATA_CLASS, objectId, { checkAt: Date.now() + CHECK_MS });
    }
  };
  const workflow = async (method: string, name: string, args: Any[], request: string | null) => {
    const bad = (why: string) => new CellError("bad_request", why);
    const binding = `${WORKFLOW_BINDING}${name}`;
    const known = (id: unknown) => {
      if (typeof id === "string" && WORKFLOW_ID.test(id)) return id;
      throw bad(
        "an instance's id has up to 100 letters, digits, - and _, and does not start with - (instance.invalid_id)",
      );
    };
    const list = (what: unknown): Any[] => {
      if (Array.isArray(what) && what.length && what.length <= MAX_INSTANCES) return what;
      throw bad(`1 to ${MAX_INSTANCES} instances at once (body)`);
    };
    const cell = (id: string, isNew = false) => cellOf<WorkflowCell>(binding, "wf", id, isNew);
    const act = async (id: string, what: string, arg?: unknown) => {
      const own = await cell(id);
      const answer = await own.act(request, what, arg);
      const tenant = zenithContext.getStore()?.tenantId;
      if (what === "delete" && tenant !== undefined) {
        await deps.db().delete(CELL_DATA_CLASS, { binding, cell: `wf@${tenant}:${id}` });
      }
      return answer;
    };
    if (method === "create") {
      const entries: WorkflowNew[] = list(args[0]);
      for (const o of entries) {
        known(o?.id);
        for (const key of Object.keys(o)) {
          if (!["id", "params", "retention"].includes(key)) {
            throw bad(`create(): there is no option "${key}" (body)`);
          }
        }
        for (const [key, value] of Object.entries(o.retention ?? {})) {
          if (key !== "successRetention" && key !== "errorRetention") {
            throw bad(`create(): there is no retention.${key} (body)`);
          }
          if (value !== undefined && workflowMs(value, `retention.${key}`) > MAX_RETENTION_MS) {
            throw bad(`create(): retention.${key} is 30 days at most (body)`);
          }
        }
      }
      if (zenithContext.getStore()?.tenantId !== undefined) await sweep(binding);
      return await Promise.all(entries.map(async ({ id, params, retention }, i) => {
        if (entries.findIndex((o) => o.id === id) < i) {
          return { code: 10415, message: `"${id}" is twice in the list (instance.already_exists)` };
        }
        const made = await (await cell(id, true)).create(request, { id, params, retention });
        if (made) return {};
        return { code: 10405, message: `there is an instance "${id}" (instance.already_exists)` };
      }));
    }
    if (method === "act") {
      const [id, what, arg] = args;
      known(id);
      if (!INSTANCE_METHODS.includes(what)) throw bad(`an instance has no "${what}"`);
      if (what === "sendEvent" && !WORKFLOW_ID.test(String(arg?.type))) {
        throw bad("sendEvent(): type, up to 100 letters, digits, - and _");
      }
      return await act(id, what, arg);
    }
    if (method === "delete") {
      const ids = list(args[0]).map(known);
      const done = new Map<string, Any>();
      await Promise.all([...new Set(ids)].map(async (id) => {
        const error = await act(id, "delete").then(() => null, (e: CellError) => e);
        if (error && error.code !== "not_found") throw error;
        done.set(id, error && { id, code: 10404, message: error.message });
      }));
      return {
        deleted: ids.filter((id) => !done.get(id)).map((id) => ({ id })),
        errors: ids.flatMap((id) => done.get(id) ?? []),
      };
    }
    throw bad(`no operation "workflow.${method}"`);
  };
  return {
    async run(o, body) {
      const [kind, method] = o.op.split(".");
      const [name, ...args] = o.args;
      if (!["r2", "d1", "workflow"].includes(kind)) {
        throw new CellError("bad_request", `no operation "${o.op}"`);
      }
      const own = `${kind}:${name}`;
      const grant = o.grants.find((g) => g === own || (kind === "r2" && g.startsWith(`${own}/`)));
      if (typeof name !== "string" || name.includes("/") || !grant) {
        throw ZenithErrors.forbidden(`${o.cls} has no "${own}" grant (cells.grants.${o.cls})`);
      }
      if (STREAMED.includes(o.op) !== (body !== undefined)) {
        throw new CellError("bad_request", `${o.op}: contents go by their own route`);
      }
      if (kind === "workflow") {
        return { value: await workflow(method, name, args, o.requestId ?? null) };
      }
      if (kind === "d1") return { value: await d1(method, name, args[0], o.requestId ?? null) };
      const space = {
        appId: deps.appId(),
        tenant: zenithContext.getStore()?.tenantId,
        bucket: name,
        prefix: grant.slice(own.length + 1),
      };
      return await r2.run(method, space, args, body ?? null);
    },
    async claimCron(owner, binding, cron, at) {
      const db = deps.db();
      if (!db?.updateIf) return true; // without a database there is one replica
      const objectId = (await sha256Hex(JSON.stringify([deps.appId(), binding, cron]))).slice(
        0,
        32,
      );
      const row = await db.read(CELL_CRON_CLASS, objectId);
      if (row && row.at >= at) return row.at === at && row.owner === owner;
      if (row) return !!await db.updateIf(CELL_CRON_CLASS, objectId, { at: row.at }, { at, owner });
      return await db.create(CELL_CRON_CLASS, { objectId, binding, cron, at, owner })
        .then(() => true, () => false);
    },
    async eraseTenant(tenantId) {
      const db = deps.db();
      const erased = await r2.eraseTenant(tenantId);
      await deps.eraseKv(tenantId);
      // The tenant piece asks twice. Another replica may have written meanwhile in a database whose record is gone.
      for (const row of erasedOnce.get(tenantId) ?? []) await deps.erase(row);
      const gone: Any[] = [];
      let cells = 0;
      for (;;) {
        const rows = await db.find(CELL_DATA_CLASS, { tenantId }, { limit: 200 });
        if (!rows.length) break;
        for (const row of rows) {
          await deps.erase(row);
          await db.delete(CELL_DATA_CLASS, { objectId: row.objectId });
          recorded.delete(row.objectId);
          if (row.cell.startsWith("d1@")) gone.push(row);
          cells++;
        }
      }
      if (gone.length) erasedOnce.set(tenantId, gone);
      else erasedOnce.delete(tenantId);
      return {
        ...(erased ? { [OBJECT_CLASS]: erased } : {}),
        ...(cells ? { [CELL_DATA_CLASS]: cells } : {}),
      };
    },
  };
}
