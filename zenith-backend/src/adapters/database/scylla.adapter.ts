/**
 * ScyllaDB / Cassandra adapter for Zenith — Wide-column database integration.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type { DatabaseAdapter, ZenithObject, ZenithQuery } from "../../core/types.ts";
import type { Client } from "cassandra-driver";

/** The subset of the cassandra-driver Client the adapter uses (a fake one in the tests). */
export type CqlClient = Pick<Client, "execute">;

/** CQL identifiers are not parameters: only plain names reach a statement. */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;

function ident(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`ScyllaDB: "${name}" is not a valid CQL identifier.`);
  return name;
}

/** Zenith's `objectId` is the table's `id` primary key column. */
const column = (key: string) => (key === "objectId" ? "id" : ident(key));

const OPERATORS: Record<string, string> = {
  $eq: "=",
  $ne: "!=",
  $lt: "<",
  $lte: "<=",
  $gt: ">",
  $gte: ">=",
  $in: "IN",
};

const isOperatorObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) &&
  Object.keys(v).length > 0 && Object.keys(v).every((k) => k.startsWith("$"));

/**
 * Parse/Mongo conditions as CQL: `{a: 1, b: {$lt: 5}, c: null}` → `a = ? AND b < ? AND c = null`.
 * `null` and `$exists` compare with the literal `null`, as CQL wants. `allowNe` is for `IF` clauses:
 * `WHERE` has no `!=`.
 */
function cqlConditions(
  where: Record<string, unknown>,
  allowNe: boolean,
): { clause: string[]; params: unknown[] } {
  const clause: string[] = [];
  const params: unknown[] = [];
  for (const [key, value] of Object.entries(where)) {
    const col = column(key);
    if (isOperatorObject(value)) {
      for (const [op, operand] of Object.entries(value)) {
        if (op === "$exists") {
          if (!allowNe && operand) throw new Error("ScyllaDB: $exists: true needs an IF clause.");
          clause.push(`${col} ${operand ? "!=" : "="} null`);
          continue;
        }
        const cql = OPERATORS[op];
        if (!cql || (cql === "!=" && !allowNe)) {
          throw new Error(`ScyllaDB: the ${op} operator is not supported here.`);
        }
        if (operand === null || operand === undefined) {
          clause.push(`${col} ${cql === "!=" ? "!=" : "="} null`);
        } else {
          clause.push(`${col} ${cql} ?`);
          params.push(operand);
        }
      }
    } else if (value === null || value === undefined) {
      clause.push(`${col} = null`);
    } else {
      clause.push(`${col} = ?`);
      params.push(value);
    }
  }
  return { clause, params };
}

/** The same conditions, checked on a row the database returned (the current values of a failed IF). */
function rowMatches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  const cmp = (a: unknown, op: string, b: unknown): boolean => {
    const x = a ?? null;
    const y = b ?? null;
    switch (op) {
      case "$eq":
        return x === y;
      case "$ne":
        return x !== y;
      case "$in":
        return Array.isArray(b) && b.includes(x);
      case "$exists":
        return (x !== null) === !!b;
    }
    if (x === null || y === null) return false;
    const [p, q] = [x as number, y as number];
    return op === "$lt" ? p < q : op === "$lte" ? p <= q : op === "$gt" ? p > q : p >= q;
  };
  return Object.entries(where).every(([key, value]) => {
    const current = row[column(key)];
    return isOperatorObject(value)
      ? Object.entries(value).every(([op, operand]) => cmp(current, op, operand))
      : cmp(current, "$eq", value);
  });
}

/** A row as a Zenith object: the `id` column back to `objectId`, as a string. */
function toObject(row: Record<string, unknown>): ZenithObject {
  const { id, ...rest } = row;
  return (id === undefined ? rest : { ...rest, objectId: String(id) }) as ZenithObject;
}

const appliedOf = (rows: Record<string, unknown>[]) => rows[0]?.["[applied]"] === true;

/** Attempts of a compare-and-set that lost to a concurrent write while its conditions still held. */
const CAS_ATTEMPTS = 5;

/**
 * Creates a pure ScyllaDB / Cassandra adapter implementing the standard DatabaseAdapter interface.
 * Tables have an `id` primary key (Zenith's `objectId`); class and field names must be plain CQL
 * identifiers. Statements are prepared, with values always as parameters.
 *
 * @param client - Connected Cassandra Client instance
 * @returns DatabaseAdapter — standard CRUD interface consumed by the Zenith pipeline
 */
export function createScyllaAdapter(client: CqlClient): DatabaseAdapter {
  const run = async (cql: string, params: unknown[]) =>
    (await client.execute(cql, params as never[], { prepare: true })).rows as unknown as Record<
      string,
      unknown
    >[];

  const select = async (collection: string, query: ZenithQuery, limit?: number) => {
    const { clause, params } = cqlConditions(query.where ?? {}, false);
    const onlyKey = clause.length === 1 && Object.keys(query.where ?? {})[0] === "objectId";
    const n = limit ?? query.limit;
    const cql = `SELECT * FROM ${ident(collection)}${
      clause.length ? ` WHERE ${clause.join(" AND ")}` : ""
    }${n ? ` LIMIT ${Math.max(1, Math.floor(n))}` : ""}${
      clause.length && !onlyKey ? " ALLOW FILTERING" : ""
    }`;
    return (await run(cql, params)).map(toObject);
  };

  return {
    connect: async () => {/* Manejado por el inyector padre */},
    disconnect: async () => {/* Manejado por el inyector padre */},

    find: (collection: string, query: ZenithQuery): Promise<ZenithObject[]> =>
      select(collection, query),

    findOne: async (collection: string, query: ZenithQuery): Promise<ZenithObject | null> =>
      (await select(collection, query, 1))[0] ?? null,

    insert: async (collection: string, data: ZenithObject): Promise<ZenithObject> => {
      // The id is chosen here (not uuid() in CQL) so the caller gets its objectId back.
      const objectId = typeof data.objectId === "string" && data.objectId
        ? data.objectId
        : crypto.randomUUID();
      const keys = Object.keys(data).filter((k) => k !== "objectId" && data[k] !== undefined);
      const cols = ["id", ...keys.map(ident)];
      await run(
        `INSERT INTO ${ident(collection)} (${cols.join(", ")}) VALUES (${
          cols.map(() => "?").join(", ")
        })`,
        [objectId, ...keys.map((k) => data[k])],
      );
      return { ...data, objectId };
    },

    update: async (
      collection: string,
      objectId: string,
      data: Partial<ZenithObject>,
    ): Promise<ZenithObject> => {
      const keys = Object.keys(data).filter((k) => k !== "objectId");
      const setClause = keys.map((k) => `${ident(k)} = ?`).join(", ");
      await run(
        `UPDATE ${ident(collection)} SET ${setClause} WHERE id = ?`,
        [...keys.map((k) => data[k]), objectId],
      );
      return { objectId, ...data } as ZenithObject;
    },

    /**
     * Compare-and-set with a lightweight transaction: `UPDATE … WHERE id = ? IF <conditions>`, applied
     * only if the database reports `[applied] = true`. Returns the object with `data`, or `null` when
     * the conditions did not hold (or the row does not exist).
     *
     * CQL cannot add to a regular column, so an `Increment` reads the value and adds a guard
     * `IF col = <read value>`. If only that guard failed (another write changed it while the
     * caller's conditions still hold, judged on the current values the database returns), it reads
     * again and retries, up to 5 times.
     */
    updateIf: async (
      collection: string,
      objectId: string,
      conditions: Record<string, unknown>,
      data: Partial<ZenithObject>,
    ): Promise<ZenithObject | null> => {
      const table = ident(collection);
      const { objectId: condId, ...where } = conditions;
      if (condId !== undefined && condId !== objectId) return null;
      const keys = Object.keys(data).filter((k) => k !== "objectId");
      const increments = keys.filter((k) => (data[k] as { __op?: string })?.__op === "Increment");
      for (const k of keys) {
        const op = (data[k] as { __op?: string })?.__op;
        if (op && op !== "Increment" && op !== "Delete") {
          throw new Error(`ScyllaDB: updateIf does not support the ${op} operation.`);
        }
      }
      const user = cqlConditions(where, true);

      for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
        let current: Record<string, unknown> | undefined;
        if (increments.length) {
          const rows = await run(
            `SELECT ${increments.map(ident).join(", ")} FROM ${table} WHERE id = ?`,
            [objectId],
          );
          if (!rows.length) return null;
          current = rows[0];
        }
        const set: string[] = [];
        const setParams: unknown[] = [];
        const result: Record<string, unknown> = {};
        for (const k of keys) {
          const v = data[k] as { __op?: string; amount?: number } | undefined;
          if (v?.__op === "Delete") {
            set.push(`${ident(k)} = null`);
            result[k] = undefined;
          } else if (v?.__op === "Increment") {
            const next = Number(current![k] ?? 0) + Number(v.amount ?? 0);
            set.push(`${ident(k)} = ?`);
            setParams.push(next);
            result[k] = next;
          } else {
            set.push(`${ident(k)} = ?`);
            setParams.push(v);
            result[k] = v;
          }
        }
        const guard = cqlConditions(
          Object.fromEntries(increments.map((k) => [k, current![k] ?? null])),
          true,
        );
        const clause = [...user.clause, ...guard.clause];
        const rows = await run(
          `UPDATE ${table} SET ${set.join(", ")} WHERE id = ?${
            clause.length ? ` IF ${clause.join(" AND ")}` : " IF EXISTS"
          }`,
          [...setParams, objectId, ...user.params, ...guard.params],
        );
        if (appliedOf(rows)) return { objectId, ...result } as ZenithObject;
        // Not applied: the caller's conditions failed (or no row), unless only our guard did.
        if (!increments.length || !rows[0] || !rowMatches(rows[0], where)) return null;
      }
      throw new Error(
        `ScyllaDB: updateIf on ${collection}/${objectId} lost ${CAS_ATTEMPTS} times to concurrent writes.`,
      );
    },

    delete: async (collection: string, objectId: string): Promise<void> => {
      await run(`DELETE FROM ${ident(collection)} WHERE id = ?`, [objectId]);
    },

    ping: async (): Promise<void> => {
      await run("SELECT release_version FROM system.local", []);
    },
  };
}

/**
 * TRAIT BARRITS: Inyector del plugin de ScyllaDB
 *
 * @barrits-trait ZenithDatabaseScylla
 * @barrits-summary ZenithDatabaseScylla
 * @barrits-provides database-crud, injectScyllaPlugin
 * @barrits-consumes
 * @barrits-state scylla_plugin
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const DatabaseScyllaTrait = createTraitDescriptor({
  name: "ZenithDatabaseScylla",
  provides: ["database-crud", "injectScyllaPlugin"],
  consumes: [],
  state: ["scylla_plugin"],
  runtimes: ["deno"],
  create: (_deps: Record<string, any>) => {
    let dbAdapter: DatabaseAdapter | null = null;

    const traitApi = {
      injectScyllaPlugin: (plugin: DatabaseAdapter) => {
        dbAdapter = plugin;
        console.log("[ScyllaTrait] ScyllaDB Plugin Injected");
      },
      // Exponemos la interfaz estándar bajo la llave "database-crud"
      "database-crud": {
        find: (col: string, q: ZenithQuery) => dbAdapter!.find(col, q),
        findOne: (col: string, q: ZenithQuery) => dbAdapter!.findOne(col, q),
        insert: (col: string, data: ZenithObject) => dbAdapter!.insert(col, data),
        update: (col: string, id: string, data: Partial<ZenithObject>) =>
          dbAdapter!.update(col, id, data),
        // Compare-and-set over a lightweight transaction (the sessions' lease, stock reservation).
        updateIf: (
          col: string,
          id: string,
          conditions: Record<string, unknown>,
          data: Partial<ZenithObject>,
        ) => dbAdapter!.updateIf!(col, id, conditions, data),
        delete: (col: string, id: string) => dbAdapter!.delete(col, id),
        ping: () => dbAdapter!.ping!(),
      },
    };
    return traitApi;
  },
});
