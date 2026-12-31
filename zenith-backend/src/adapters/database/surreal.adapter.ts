/**
 * SurrealDB adapter for Zenith — Multi-model (document + graph + SQL) database integration.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type { DatabaseAdapter, ZenithObject, ZenithQuery } from "../../core/types.ts";
import { ZenithErrors } from "../../core/errors.ts";

/** What a statement waits for its answer. */
const TIMEOUT_MS = 30_000;

/**
 * @module @zenith/adapters/database/surreal
 *
 * Adaptador SurrealDB para Zenith — Multi-Model: Document + Graph + SQL en uno.
 * SurrealDB expone una API HTTP/WS con SurrealQL. Este adaptador habla HTTP REST
 * usando fetch nativo de Deno para máxima compatibilidad sin dependencias nativas.
 *
 * Conexión: http://<host>:8000
 * Auth: Basic (user/pass) → Devuelve JWT de sesión
 *
 * Endpoints usados:
 *   POST /sql           → Ejecutar SurrealQL
 *   POST /key/:table    → Insert
 *   GET  /key/:table/:id → Get
 *   PUT  /key/:table/:id → Update completo
 *   PATCH /key/:table/:id → Partial update
 *   DELETE /key/:table/:id → Delete
 */

/** Connection settings of a SurrealDB server reached over its HTTP API. */
export interface SurrealConfig {
  /** Base URL of the server, e.g. `http://localhost:8000`. */
  url: string;
  /** User for HTTP basic auth, e.g. `root`. */
  user: string;
  /** Password for HTTP basic auth. */
  pass: string;
  /** Namespace (identifier: letters, digits, `_`), e.g. `zenith`. Created on first use if missing. */
  namespace: string;
  /** Database (identifier: letters, digits, `_`), e.g. `main`. Created on first use if missing. */
  database: string;
}

/**
 * Plain HTTP client for SurrealDB, with no external SDK.
 * Uses native fetch, so it also runs on Deno edge runtimes.
 */
export class SurrealClient {
  private baseHeaders: Record<string, string>;
  private ensured: Promise<void> | null = null;

  /**
   * Prepares the auth and namespace headers for `config`.
   *
   * @throws Error if `namespace` or `database` is not a plain identifier (they are interpolated
   *   into DEFINE statements).
   */
  constructor(private config: SurrealConfig) {
    // They go into DEFINE statements: identifiers only, never data.
    for (
      const [k, v] of [["namespace", config.namespace], ["database", config.database]] as const
    ) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(String(v))) {
        throw new Error(
          `[SurrealDB] Invalid ${k} name: ${JSON.stringify(v)}`,
        );
      }
    }
    const credentials = btoa(`${config.user}:${config.pass}`);
    this.baseHeaders = {
      "Authorization": `Basic ${credentials}`,
      "NS": config.namespace,
      "DB": config.database,
      // SurrealDB 2.x solo reconoce estos nombres
      "surreal-ns": config.namespace,
      "surreal-db": config.database,
      "Accept": "application/json",
      "Content-Type": "application/json",
    };
  }

  /**
   * Sends raw SurrealQL to `POST /sql` and returns one result entry per statement. `$name`
   * placeholders are replaced by the JSON encoding of `vars[name]` (null when missing).
   *
   * @throws Error when the server answers with a non-2xx status.
   */
  async sql(query: string, vars?: Record<string, unknown>): Promise<any[]> {
    const body = vars
      ? query.replace(/\$(\w+)/g, (_, k) => JSON.stringify(vars[k] ?? null))
      : query;

    const res = await fetch(`${this.config.url}/sql`, {
      method: "POST",
      headers: { ...this.baseHeaders, "Content-Type": "text/plain" },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`[SurrealDB] SQL error ${res.status}: ${err}`);
    }

    const results: any[] = await res.json();
    // SurrealDB returns one result entry per statement
    return results;
  }

  /**
   * SurrealDB 3+ no longer creates the namespace and database on first use (2.x did): the adapter
   * failed with "The namespace 'zenith' does not exist". Created once, idempotently, when missing; an
   * account that may not define them gets the original error.
   */
  private ensureNamespaceAndDatabase(): Promise<void> {
    this.ensured ??= (async () => {
      const { namespace: ns, database: db } = this.config;
      const res = await fetch(`${this.config.url}/sql`, {
        method: "POST",
        headers: {
          Authorization: this.baseHeaders.Authorization,
          Accept: "application/json",
          "Content-Type": "text/plain",
        },
        body:
          `DEFINE NAMESPACE IF NOT EXISTS ${ns}; USE NS ${ns}; DEFINE DATABASE IF NOT EXISTS ${db};`,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(
          `[SurrealDB] Could not define namespace/database: ${res.status} ${await res.text()}`,
        );
      }
    })().catch((e) => {
      this.ensured = null;
      throw e;
    });
    return this.ensured;
  }

  /**
   * Runs a SurrealQL query and returns the rows of its first statement. Creates the namespace and
   * database once if they do not exist yet, and treats a table that does not exist as empty.
   *
   * @throws Error when the first statement fails for any other reason.
   */
  async query<T = any>(surrealQL: string, vars?: Record<string, unknown>): Promise<T[]> {
    let results = await this.sql(surrealQL, vars);
    const missing = (r: any) =>
      r && r.status !== "OK" &&
      /(namespace|database) '[^']*' does not exist/i.test(String(r.detail ?? r.result ?? ""));
    if (missing(results[0])) {
      await this.ensureNamespaceAndDatabase();
      results = await this.sql(surrealQL, vars);
    }
    const first = results[0];
    // SurrealDB 3+ fails on a table nobody has written to yet (2.x returned nothing). For Zenith, as
    // for Parse, a class without objects is empty: reads, updates and deletes on it match nothing.
    if (
      first && first.status !== "OK" &&
      /The table '[^']*' does not exist/.test(String(first.detail ?? first.result ?? ""))
    ) {
      return [] as T[];
    }
    if (!first || first.status !== "OK") {
      throw new Error(
        `[SurrealDB] Query failed: ${first?.detail ?? first?.result ?? "unknown error"}`,
      );
    }
    return (first.result ?? []) as T[];
  }

  /** Whether the server answers `GET /health` with a 2xx status (false on network errors). */
  async ping(): Promise<boolean> {
    try {
      const res = await fetch(`${this.config.url}/health`, { signal: AbortSignal.timeout(5_000) });
      return res.ok;
    } catch {
      return false;
    }
  }
}

/**
 * Normaliza un documento SurrealDB al formato estándar Zenith.
 * SurrealDB usa "id" con formato "table:ulid" (ej. "GameScore:01h7x2...")
 * Lo convertimos a "objectId" (solo el ID parte) para compatibilidad Parse/Zenith.
 */
const deserialize = (doc: any): any => {
  if (!doc) return null;
  const out = { ...doc };
  if (out.id) {
    // "GameScore:01h7x2kz..." → "01h7x2kz..."
    const parts = String(out.id).split(":");
    out.objectId = parts.slice(1).join(":") || String(out.id);
  }
  return out;
};

/**
 * A `$regex` pattern as a SurrealQL regex literal (`/…/`). The pattern comes from clients, so it must never close the
 * literal and add SurrealQL of its own: a bare `/` is escaped, an escape pair (`\x`) is kept as it is, and a trailing
 * lone backslash or a control character is refused.
 */
export function surrealRegexLiteral(pattern: unknown): string {
  // deno-lint-ignore no-control-regex
  if (typeof pattern !== "string" || /[\x00-\x1f\x7f]/.test(pattern)) {
    throw new Error("[SurrealDB] $regex must be a string without control characters.");
  }
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") {
      if (i + 1 >= pattern.length) {
        throw new Error("[SurrealDB] $regex cannot end with a backslash.");
      }
      out += c + pattern[++i];
    } else out += c === "/" ? "\\/" : c;
  }
  return `/${out}/`;
}

const OPERATORS = new Set([
  ...["$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$in", "$nin", "$exists", "$regex", "$options"],
]);

/**
 * Convierte los operadores de query Zenith/Parse a SurrealQL WHERE clause.
 * Soporta: $eq, $gt, $gte, $lt, $lte, $ne, $in, $nin, $exists, $regex, $or, $and. Cualquier otro, un 102.
 */
const buildWhereClause = (
  where: Record<string, any>,
  tableAlias = "",
  collection?: string,
): string => {
  const prefix = tableAlias ? `${tableAlias}.` : "";
  const clauses: string[] = [];

  for (const [key, val] of Object.entries(where)) {
    if (key === "$or") {
      const orClauses = (val as any[]).map((cond) =>
        `(${buildWhereClause(cond, tableAlias, collection)})`
      );
      clauses.push(`(${orClauses.join(" OR ")})`);
      continue;
    }
    if (key === "$and") {
      const andClauses = (val as any[]).map((cond) =>
        `(${buildWhereClause(cond, tableAlias, collection)})`
      );
      clauses.push(`(${andClauses.join(" AND ")})`);
      continue;
    }

    // El id es un record, no un string: compararlo con texto nunca coincide
    if (key === "objectId" && collection && typeof val === "string") {
      clauses.push(`id = type::record(${JSON.stringify(collection)}, ${JSON.stringify(val)})`);
      continue;
    }

    const field = key === "objectId" ? "id" : `${prefix}${key}`;

    const ops = val && typeof val === "object" && !Array.isArray(val)
      ? Object.keys(val).filter((k) => k.startsWith("$"))
      : [];
    // An operator left out of the query would answer objects that do not match.
    const unknown = key.startsWith("$") ? key : ops.find((op) => !OPERATORS.has(op));
    if (unknown) {
      throw ZenithErrors.invalidQuery(`SurrealDB: the ${unknown} operator is not supported here.`);
    }

    if (ops.length) {
      if (val.$eq !== undefined) clauses.push(`${field} = ${JSON.stringify(val.$eq)}`);
      if (val.$gt !== undefined) clauses.push(`${field} > ${JSON.stringify(val.$gt)}`);
      if (val.$gte !== undefined) clauses.push(`${field} >= ${JSON.stringify(val.$gte)}`);
      if (val.$lt !== undefined) clauses.push(`${field} < ${JSON.stringify(val.$lt)}`);
      if (val.$lte !== undefined) clauses.push(`${field} <= ${JSON.stringify(val.$lte)}`);
      if (val.$ne !== undefined) clauses.push(`${field} != ${JSON.stringify(val.$ne)}`);
      if (val.$in !== undefined) clauses.push(`${field} INSIDE ${JSON.stringify(val.$in)}`);
      if (val.$nin !== undefined) clauses.push(`${field} NOT INSIDE ${JSON.stringify(val.$nin)}`);
      if (val.$exists === true) clauses.push(`type::is::none(${field}) = false`);
      if (val.$exists === false) clauses.push(`type::is::none(${field}) = true`);
      if (val.$regex !== undefined) {
        clauses.push(`string::matches(${field}, ${surrealRegexLiteral(val.$regex)})`);
      }
    } else {
      clauses.push(`${field} = ${JSON.stringify(val)}`);
    }
  }

  return clauses.length > 0 ? clauses.join(" AND ") : "true";
};

const MAX_CONFLICT_RETRIES = 30;

/** SurrealDB aborta las escrituras concurrentes sobre un registro y pide reintentarlas. */
async function retryOnConflict<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0;; attempt++) {
    try {
      return await operation();
    } catch (err) {
      if (
        attempt >= MAX_CONFLICT_RETRIES ||
        !String((err as Error).message).includes("can be retried")
      ) throw err;
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 10 * (attempt + 1)));
    }
  }
}

/**
 * Creates a standard Zenith DatabaseAdapter over SurrealDB via its HTTP REST API.
 * Translates Parse-compatible queries into SurrealQL, supporting filtering operators
 * ($gt, $gte, $lt, $lte, $ne, $in, $nin, $exists, $regex, $or, $and),
 * ordering, pagination, and atomic operations (Increment, AddUnique, Remove, Delete).
 *
 * @param client - Connected SurrealClient instance
 * @returns DatabaseAdapter — standard CRUD interface consumed by the Zenith pipeline
 */
export function createSurrealAdapter(client: SurrealClient): DatabaseAdapter {
  return {
    connect: async () => {
      const ok = await client.ping();
      if (!ok) {
        throw new Error("[SurrealDB] Cannot connect to SurrealDB. Check URL and credentials.");
      }
      console.log("[SurrealDB] ✅ Connected and healthy.");
    },

    disconnect: async () => {
      console.log("[SurrealDB] Disconnected (stateless HTTP — no action needed).");
    },

    find: async (collection: string, query: ZenithQuery): Promise<ZenithObject[]> => {
      let surrealQL = `SELECT * FROM ${collection}`;

      if (query.where && Object.keys(query.where).length > 0) {
        surrealQL += ` WHERE ${buildWhereClause(query.where, "", collection)}`;
      }

      if (query.order) {
        const fields = query.order.split(",").map((f) => f.trim());
        const orderParts = fields.map((f) =>
          f.startsWith("-") ? `${f.substring(1)} DESC` : `${f} ASC`
        );
        surrealQL += ` ORDER BY ${orderParts.join(", ")}`;
      }

      if (query.limit) surrealQL += ` LIMIT ${query.limit}`;
      if (query.skip) surrealQL += ` START ${query.skip}`;

      const docs = await client.query(surrealQL);
      return docs.map(deserialize) as ZenithObject[];
    },

    findOne: async (collection: string, query: ZenithQuery): Promise<ZenithObject | null> => {
      let surrealQL = `SELECT * FROM ${collection}`;
      if (query.where && Object.keys(query.where).length > 0) {
        surrealQL += ` WHERE ${buildWhereClause(query.where, "", collection)}`;
      }
      surrealQL += " LIMIT 1";

      const docs = await client.query(surrealQL);
      return docs.length > 0 ? deserialize(docs[0]) : null;
    },

    insert: async (collection: string, data: ZenithObject): Promise<ZenithObject> => {
      const payload: Record<string, unknown> = { ...data };
      delete payload.objectId; // SurrealDB genera su propio ID
      payload.createdAt = payload.createdAt ?? new Date().toISOString();
      payload.updatedAt = new Date().toISOString();

      const docs = await client.query(
        `CREATE ${collection} CONTENT ${JSON.stringify(payload)}`,
      );
      return deserialize(docs[0]);
    },

    update: async (
      collection: string,
      objectId: string,
      data: Partial<ZenithObject>,
    ): Promise<ZenithObject> => {
      const payload: Record<string, unknown> = { ...data };
      delete payload.objectId;
      payload.updatedAt = new Date().toISOString();

      // Soporte para operadores Zenith (__op: Increment, AddUnique, Remove, Delete)
      const $set: Record<string, any> = {};
      const mergeOps: string[] = [];

      for (const [key, val] of Object.entries(payload)) {
        if (val && typeof val === "object" && (val as any).__op) {
          const op = (val as any).__op;
          if (op === "Increment") mergeOps.push(`${key} += ${(val as any).amount}`);
          else if (op === "AddUnique") {
            mergeOps.push(
              `${key} += [${(val as any).objects.map((v: any) => JSON.stringify(v)).join(",")}]`,
            );
          } else if (op === "Remove") {
            mergeOps.push(
              `${key} -= [${(val as any).objects.map((v: any) => JSON.stringify(v)).join(",")}]`,
            );
          } else if (op === "Delete") mergeOps.push(`${key} = NONE`);
        } else {
          $set[key] = val;
        }
      }

      // Ejecutar MERGE para campos simples
      const recordId = `${collection}:${objectId}`;
      const surrealQL = `UPDATE ${recordId} MERGE ${JSON.stringify($set)}`;

      let docs = await retryOnConflict(() => client.query(surrealQL));
      // Los operadores no caben en MERGE: se aplican con SET
      if (mergeOps.length > 0) {
        docs = await retryOnConflict(() =>
          client.query(`UPDATE ${recordId} SET ${mergeOps.join(", ")}`)
        );
      }
      return deserialize(docs[0]);
    },

    updateIf: async (
      collection: string,
      objectId: string,
      conditions: Record<string, unknown>,
      data: Partial<ZenithObject>,
    ): Promise<ZenithObject | null> => {
      const field = (name: string) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`Invalid field name: ${name}`);
        return name;
      };
      const assignments = Object.entries({ ...data, updatedAt: new Date().toISOString() }).map(
        ([key, val]: [string, any]) => {
          if (val?.__op === "Increment") return `${field(key)} += ${Number(val.amount)}`;
          if (val?.__op) throw new Error(`updateIf does not support ${val.__op}`);
          return `${field(key)} = ${JSON.stringify(val)}`;
        },
      );
      const checks = Object.entries(conditions).map(([key, val]: [string, any]) =>
        val && typeof val === "object" && "$gte" in val
          ? `${field(key)} >= ${JSON.stringify(val.$gte)}`
          : `${field(key)} = ${JSON.stringify(val)}`
      );
      const record = `type::record(${JSON.stringify(field(collection))}, ${
        JSON.stringify(objectId)
      })`;
      const docs = await retryOnConflict(() =>
        client.query(
          `UPDATE ${record} SET ${assignments.join(", ")} WHERE ${
            checks.join(" AND ")
          } RETURN AFTER`,
        )
      );
      const doc = Array.isArray(docs[0]) ? docs[0][0] : docs[0];
      return doc ? deserialize(doc) : null;
    },

    delete: async (collection: string, objectId: string): Promise<void> => {
      await client.query(`DELETE ${collection}:${objectId}`);
    },
  };
}

/**
 * TRAIT BARRITS: Inyector del adaptador SurrealDB en el ecosistema Zenith.
 *
 * @barrits-trait ZenithDatabaseSurreal
 * @barrits-summary ZenithDatabaseSurreal
 * @barrits-provides database-crud, surreal-client
 * @barrits-consumes
 * @barrits-state surrealAdapter, surrealClient
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const DatabaseSurrealTrait = createTraitDescriptor({
  name: "ZenithDatabaseSurreal",
  provides: ["database-crud", "surreal-client"],
  consumes: [],
  state: ["surrealAdapter", "surrealClient"],
  runtimes: ["deno"],
  create: (_deps: Record<string, unknown>) => {
    let adapter: DatabaseAdapter | null = null;
    let client: SurrealClient | null = null;

    return {
      /**
       * Inicializa la conexión a SurrealDB con los datos de configuración.
       * Llamar desde mod.ts antes de levantar el servidor HTTP.
       */
      initSurreal: async (config: SurrealConfig) => {
        client = new SurrealClient(config);
        adapter = createSurrealAdapter(client);
        await adapter.connect(config.url);
        console.log(
          `[SurrealTrait] ✅ SurrealDB connected (${config.url}) ns=${config.namespace} db=${config.database}`,
        );
      },

      /** Expone el cliente SurrealDB crudo para queries avanzados con SurrealQL */
      "surreal-client": {
        query: (surrealQL: string, vars?: Record<string, unknown>) => {
          if (!client) throw new Error("[SurrealTrait] Not initialized. Call initSurreal() first.");
          return client.query(surrealQL, vars);
        },
        sql: (surrealQL: string) => {
          if (!client) throw new Error("[SurrealTrait] Not initialized.");
          return client.sql(surrealQL);
        },
      },

      // Interface estándar Zenith DatabaseAdapter
      "database-crud": {
        find: (col: string, q: ZenithQuery) => adapter!.find(col, q),
        findOne: (col: string, q: ZenithQuery) => adapter!.findOne(col, q),
        insert: (col: string, data: ZenithObject) => adapter!.insert(col, data),
        update: (col: string, id: string, data: Partial<ZenithObject>) =>
          adapter!.update(col, id, data),
        delete: (col: string, id: string) => adapter!.delete(col, id),
      },
    };
  },
});
