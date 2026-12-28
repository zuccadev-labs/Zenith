/**
 * @module @zenith/traits/cells/data-ops
 *
 * What the bindings of data of a cell (data-bindings.ts) do in Zenith, once its grants allow it: an `r2:<NAME>` or
 * `r2:<NAME>/<prefix>` grant is the only way to a bucket, and `d1:<NAME>` to a database, whatever name the cell asks
 * for. The customer is the one of the call, never an argument.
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

/** What the bindings of data use of the engine. */
export interface DataDeps extends R2StoreDeps {
  /** The app. */
  appId: () => string;
  /** The cells of an internal class. */
  cells: (binding: string) => DurableObjectNamespace;
}

/** The cells that keep what a customer has, to delete them with it: workerd cannot list its own. */
export const CELL_DATA_CLASS = "_CellData";
/** What a cell of this kind has to delete everything it keeps. */
interface Erasable {
  erase(): Promise<void>;
}
const MAX_SQL = 100_000;
const MAX_PARAMS = 100;
const MAX_STATEMENTS = 1000;

/** Runs the operations of data of an app's cells. */
export interface DataOps {
  /** Runs `o` in the current context. `body`: the content it brings, when it came by the way of the contents. */
  run(
    o: CellOp,
    body?: ReadableStream<Uint8Array> | null,
  ): Promise<{ value: unknown; body?: ReadableStream<Uint8Array> }>;
  /** Deletes what a customer has, and answers how many of each class. */
  eraseTenant(tenantId: string): Promise<Record<string, number>>;
}

/** The operations whose content travels apart. */
const STREAMED = ["r2.get", "r2.put", "r2.part"];

/** The operations of data over `deps`. */
export function createDataOps(deps: DataDeps): DataOps {
  const r2 = new R2Store(deps);
  const indexed = new WeakSet<object>();
  /** The cell `name` of the customer whose work is running. */
  const cellOf = async <T extends object>(binding: string, kind: string, name: string) => {
    const tenant = zenithContext.getStore()?.tenantId;
    // A customer's id has no colon, so these names never meet.
    if (tenant === undefined) {
      return deps.cells(binding).getByName(`${kind}:${name}`) as unknown as T;
    }
    if (!TENANT_ID_PATTERN.test(tenant)) {
      throw new CellError("bad_request", "not the id of a customer");
    }
    const cell = `${kind}@${tenant}:${name}`;
    const db = deps.db();
    if (!db) throw new CellError("unsupported", "the cells of customers need a database");
    if (!indexed.has(db)) {
      indexed.add(db);
      void ensureIndexes(db, "cells", [[CELL_DATA_CLASS, { tenantId: 1 }]]);
    }
    // Written before the cell has anything.
    const objectId = (await sha256Hex(`${binding}\0${cell}`)).slice(0, 32);
    if (!await db.read(CELL_DATA_CLASS, objectId)) {
      await db.create(CELL_DATA_CLASS, { objectId, binding, cell, tenantId: tenant })
        .catch(async (e: unknown) => {
          if (!await db.read(CELL_DATA_CLASS, objectId)) throw e;
        });
    }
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
  return {
    async run(o, body) {
      const [kind, method] = o.op.split(".");
      const [name, ...args] = o.args;
      if (kind !== "r2" && kind !== "d1") {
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
      if (kind === "d1") return { value: await d1(method, name, args[0], o.requestId ?? null) };
      const space = {
        appId: deps.appId(),
        tenant: zenithContext.getStore()?.tenantId,
        bucket: name,
        prefix: grant.slice(own.length + 1),
      };
      return await r2.run(method, space, args, body ?? null);
    },
    async eraseTenant(tenantId) {
      const db = deps.db();
      const erased = await r2.eraseTenant(tenantId);
      let cells = 0;
      for (;;) {
        const rows = await db.find(CELL_DATA_CLASS, { tenantId }, { limit: 200 });
        if (!rows.length) break;
        for (const { objectId, binding, cell } of rows) {
          await (deps.cells(binding).getByName(cell) as unknown as Erasable).erase();
          await db.delete(CELL_DATA_CLASS, { objectId });
          cells++;
        }
      }
      return {
        ...(erased ? { [OBJECT_CLASS]: erased } : {}),
        ...(cells ? { [CELL_DATA_CLASS]: cells } : {}),
      };
    },
  };
}
