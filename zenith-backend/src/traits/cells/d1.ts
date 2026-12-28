/**
 * @module @zenith/traits/cells/d1
 *
 * `env.<NAME>` of a `d1:<NAME>` grant: Cloudflare's `D1Database`. Each database is one cell of the internal class
 * `ZenithD1`, so its SQLite has one writer wherever the calls come from, as D1's own databases are Durable Objects.
 * The calls of a class go through Zenith (data-ops.ts), which decides if it may, and not to that cell directly.
 *
 * Differences from Cloudflare: neither `withSession()` nor `dump()` (they throw), one call and its answer carry 1 MiB
 * at most, and `meta.rows_read` counts on `local` the rows that come back, not the ones SQLite went through.
 */
import { cellEncode, cellFailure } from "./portable.ts";
import type { CellEnv, DurableObjectState } from "./types.ts";

/** The internal cell class of the databases. */
export const D1_CELL_CLASS = "ZenithD1";

/** What a statement did. */
export interface D1Meta {
  /** Who answered: always `zenith`. */
  served_by: string;
  /** Milliseconds in the database. */
  duration: number;
  /** Rows it changed. */
  changes: number;
  /** The id of the last row inserted in this database. */
  last_row_id: number;
  /** Whether it changed something. */
  changed_db: boolean;
  /** Bytes of the database afterwards. */
  size_after: number;
  /** Rows read. */
  rows_read: number;
  /** Rows written. */
  rows_written: number;
}

/** The answer to a statement. */
export interface D1Result<T = Record<string, unknown>> {
  /** Always true: what fails throws. */
  success: true;
  /** What it did. */
  meta: D1Meta;
  /** Its rows. */
  results: T[];
}

/** The answer of `exec()`. */
export interface D1ExecResult {
  /** How many lines it ran. */
  count: number;
  /** Milliseconds in the database. */
  duration: number;
}

/** A statement, maybe with its parameters. */
export interface D1PreparedStatement {
  /** The same statement with these parameters: null, numbers, texts, booleans (0 or 1) or bytes. */
  bind(...values: unknown[]): D1PreparedStatement;
  /** The first row, or its column `column`; `null` without rows. */
  first<T = Record<string, unknown>>(): Promise<T | null>;
  /** The column `column` of the first row; `null` without rows. */
  first<T = unknown>(column: string): Promise<T | null>;
  /** Runs it. */
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  /** The same as `run()`. */
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  /** Its rows as lists, with the names of the columns first if `columnNames`. */
  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]>;
}

/** `env.MY_DB`: Cloudflare's `D1Database`. */
export interface D1Database {
  /** A statement. Nothing runs yet. */
  prepare(query: string): D1PreparedStatement;
  /** Runs the statements in order in one transaction: if one fails, none is done. */
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
  /** Runs each line of `query` as a statement, without parameters. One that fails stops there; the ones before stay. */
  exec(query: string): Promise<D1ExecResult>;
}

/** A statement as it travels. */
export interface D1Statement {
  sql: string;
  params: unknown[];
}

/** The answer to one as it travels: two columns may have one name. */
export interface D1Rows {
  columns: string[];
  rows: unknown[][];
  meta: D1Meta;
}

// Everything from here on also runs in workerd, copied into its project (D1_SOURCE): no imports nor constants of the
// module, as in portable.ts.

/** The cell of a database. Portable: it only uses `ctx.storage`. */
export class ZenithD1Cell {
  #ctx: DurableObjectState;
  /** The database of `ctx`. */
  constructor(ctx: DurableObjectState, _env: CellEnv) {
    this.#ctx = ctx;
  }
  /** Runs `statements` in one transaction, once for each `id`. */
  batch(id: string | null, statements: D1Statement[]): D1Rows[] {
    const { storage } = this.#ctx;
    return this.#once(id, statements, () => {
      let at = "";
      try {
        return storage.transactionSync(() => {
          const out = statements.map((s, i) => {
            at = statements.length > 1 ? ` (statement ${i + 1})` : "";
            return this.#run(s);
          });
          // Here, so that what is too large to answer is not done either.
          if (JSON.stringify(out).length > 1048576) {
            throw new Error("the answer is larger than 1 MiB: ask for fewer rows");
          }
          return out;
        });
      } catch (e) {
        throw this.#failure("D1_ERROR", e, at);
      }
    });
  }
  /** Runs each line of `query`, once for each `id`. */
  exec(id: string | null, query: string): D1ExecResult {
    const lines = query.split("\n").map((sql, i) => ({ sql: sql.trim(), n: i + 1 }))
      .filter((l) => l.sql && !l.sql.startsWith("--"));
    // A failure is an answer too: thrown inside, it would undo the lines before.
    const answer = this.#once<D1ExecResult | { failed: string }>(id, lines, () => {
      const start = Date.now();
      for (const { sql, n } of lines) {
        try {
          this.#ctx.storage.transactionSync(() => this.#run({ sql, params: [] }));
        } catch (e) {
          const where = `D1_EXEC_ERROR: Error in line ${n}: ${sql.slice(0, 200)}`;
          const { code, message } = this.#failure(where, e, "") as Error & { code: string };
          if (code === "storage_limit") throw e;
          return { failed: message };
        }
      }
      return { count: lines.length, duration: Date.now() - start };
    });
    if ("failed" in answer) throw cellFailure("bad_request", answer.failed);
    return answer;
  }
  /** Deletes everything. */
  async erase(): Promise<void> {
    await this.#ctx.storage.deleteAll();
  }

  /**
   * A write whose answer was lost is asked again with its `id`: it gets the answer of the first time. Nothing waits
   * between the two, so the answer is kept with the write.
   */
  #once<T>(id: string | null, statements: Array<{ sql: string }>, work: () => T): T {
    const { sql } = this.#ctx.storage;
    if (
      id === null || statements.every((s) => /^\s*(select|values|pragma|explain)\b/i.test(s.sql))
    ) {
      return work();
    }
    sql.exec(
      "CREATE TABLE IF NOT EXISTS _zenith_d1 (id TEXT PRIMARY KEY, at INTEGER, answer TEXT) WITHOUT ROWID",
    );
    const [kept] = sql.exec("SELECT answer FROM _zenith_d1 WHERE id = ?", id).toArray();
    if (kept) return JSON.parse(String(kept.answer));
    return this.#ctx.storage.transactionSync(() => {
      const answer = work();
      sql.exec("DELETE FROM _zenith_d1 WHERE at < ?", Date.now() - 600_000);
      sql.exec("INSERT INTO _zenith_d1 VALUES (?, ?, ?)", id, Date.now(), JSON.stringify(answer));
      return answer;
    });
  }
  #run({ sql: query, params }: D1Statement): D1Rows {
    const { sql } = this.#ctx.storage;
    const state = () =>
      sql.exec("SELECT total_changes() AS n, last_insert_rowid() AS id").one() as Record<
        string,
        number
      >;
    const before = state();
    const size = sql.databaseSize;
    const start = performance.now();
    const cursor = sql.exec(query, ...params as []);
    const rows = Array.from(
      cursor.raw(),
      (row) =>
        row.map((v: unknown) =>
          v instanceof ArrayBuffer
            ? Array.from(new Uint8Array(v))
            : ArrayBuffer.isView(v)
            ? Array.from(v as Uint8Array)
            : v
        ),
    );
    const duration = performance.now() - start;
    const after = state();
    const changes = after.n - before.n;
    return {
      columns: cursor.columnNames,
      rows,
      meta: {
        ...{ served_by: "zenith", duration, changes, last_row_id: after.id },
        changed_db: changes > 0 || after.id !== before.id || sql.databaseSize !== size,
        size_after: sql.databaseSize,
        ...{ rows_read: cursor.rowsRead, rows_written: cursor.rowsWritten },
      },
    };
  }
  #failure(what: string, e: unknown, at: string): Error {
    const { message, code } = e as { message: string; code?: string };
    if (code === "storage_limit") return e as Error;
    // workerd ends its messages with SQLite's code.
    return cellFailure("bad_request", `${what}: ${message.replace(/: SQLITE_\w+.*$/s, "")}${at}`);
  }
}

/** The `D1Database` binding `name`. */
export function d1Database(
  name: string,
  call: (op: string, args: unknown[]) => Promise<unknown>,
): D1Database {
  const inside = new WeakMap<object, D1Statement>();
  const ask = async (op: string, sent: unknown) => {
    const size = new TextEncoder().encode(JSON.stringify(cellEncode(sent))).length;
    if (size > 1_000_000) {
      throw cellFailure("bad_request", "D1_ERROR: one call carries 1 MB at most: split it");
    }
    return await call(op, [name, sent]);
  };
  const param = (v: unknown) => {
    if (v === null || typeof v === "number" || typeof v === "string") return v;
    if (typeof v === "boolean") return v ? 1 : 0;
    if (v instanceof ArrayBuffer) return new Uint8Array(v.slice(0));
    if (ArrayBuffer.isView(v)) {
      return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
    }
    // D1 also takes the list of numbers it gives for bytes.
    if (Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 0 && n < 256)) {
      return Uint8Array.from(v);
    }
    throw cellFailure("bad_request", `D1_TYPE_ERROR: Type '${typeof v}' not supported as a value`);
  };
  const result = ({ columns, rows, meta }: D1Rows) => ({
    ...{ success: true as const, meta },
    results: rows.map((r) => Object.fromEntries(r.map((v, i) => [columns[i], v]))),
  });
  const statement = (own: D1Statement): D1PreparedStatement => {
    const query = async () => (await ask("d1.batch", [own]) as D1Rows[])[0];
    const run = async () => result(await query());
    const made = {
      bind: (...values: unknown[]) => statement({ sql: own.sql, params: values.map(param) }),
      async first(column?: string) {
        const { columns, rows } = await query();
        if (!rows.length) return null;
        if (column === undefined) return Object.fromEntries(rows[0].map((v, i) => [columns[i], v]));
        const i = columns.lastIndexOf(column);
        if (i < 0) {
          throw cellFailure("bad_request", `D1_COLUMN_NOTFOUND: Column not found (${column})`);
        }
        return rows[0][i];
      },
      ...{ run, all: run },
      async raw(options?: { columnNames?: boolean }) {
        const { columns, rows } = await query();
        return options?.columnNames ? [columns, ...rows] : rows;
      },
    } as unknown as D1PreparedStatement;
    inside.set(made, own);
    return made;
  };
  const missing = (what: string) => () => {
    throw cellFailure("unsupported", `D1: there is no ${what} in Zenith`);
  };
  return Object.assign({
    prepare(query: string) {
      if (typeof query !== "string") throw new TypeError("prepare(): a text");
      return statement({ sql: query, params: [] });
    },
    async batch(statements: D1PreparedStatement[]) {
      const list = Array.from(statements, (s) => inside.get(s));
      if (list.includes(undefined)) {
        throw cellFailure("bad_request", "D1_ERROR: batch() takes statements of this database");
      }
      if (!list.length) return [];
      return (await ask("d1.batch", list) as D1Rows[]).map(result);
    },
    async exec(query: string) {
      if (typeof query !== "string") throw new TypeError("exec(): a text");
      return await ask("d1.exec", query);
    },
  }, { withSession: missing("withSession()"), dump: missing("dump()") }) as unknown as D1Database;
}

/** The code of the databases as JavaScript, for the workerd project. */
export const D1_SOURCE: string = [ZenithD1Cell, d1Database].map(String).join("\n");
