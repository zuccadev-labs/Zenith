/**
 * Vectors in SurrealDB 3, over the client of the external stores (traits/stores/surrealdb.ts): one table,
 * exact search with SurrealDB's own `vector::` functions, so the vectors never leave the database. The filter goes as
 * parameters; field names are checked before they are written into a query (filter.ts).
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { SurrealStore, type SurrealStoreConfig } from "../../traits/stores/surrealdb.ts";
import { higherIsCloser, vectorConditions } from "./filter.ts";
import type { VectorDBAdapter } from "./qdrant.adapter.ts";

/** Settings of {@link createSurrealVectorAdapter}. */
export interface SurrealVectorConfig extends SurrealStoreConfig {
  /** The database of the namespace the vectors live in (default `vectors`); created when missing. */
  database?: string;
}

const TABLE = "zenith_vector";
const SCORE = {
  Cosine: "vector::similarity::cosine(vector, $vector)",
  Dot: "vector::dot(vector, $vector)",
  Euclid: "vector::distance::euclidean(vector, $vector)",
} as const;
const COMPARE = { gte: ">=", gt: ">", lte: "<=", lt: "<" } as const;

/** Vectors in SurrealDB. `fetchFn` is for tests. */
export function createSurrealVectorAdapter(
  config: SurrealVectorConfig,
  fetchFn: typeof fetch = fetch,
): VectorDBAdapter {
  const store = new SurrealStore(config, fetchFn);
  const db = config.database ?? "vectors";
  let ready: Promise<void> | null = null;
  const prepare = () =>
    ready ??= (async () => {
      await store.one(`DEFINE DATABASE IF NOT EXISTS \`${db}\``);
      await store.one(
        `DEFINE TABLE IF NOT EXISTS ${TABLE} SCHEMALESS;
         DEFINE INDEX IF NOT EXISTS ${TABLE}_collection ON ${TABLE} FIELDS collection;`,
        {},
        { db },
      );
    })().catch((e) => {
      ready = null; // tried again by the next call
      throw e;
    });
  const run = async <T>(sql: string, vars: Record<string, unknown> = {}): Promise<T> => {
    try {
      await prepare();
      return await store.one<T>(sql, vars, { db });
    } catch (e) {
      console.error(`[vectordb] ${(e as Error).message}`);
      throw new ZenithError(ZenithErrorCode.CONNECTION_FAILED, "SurrealDB failed.", 502);
    }
  };

  const whereOf = (collection: string, filter?: Record<string, unknown>) => {
    const vars: Record<string, unknown> = { collection };
    const parts = ["collection = $collection"];
    vectorConditions(filter).forEach((c, i) => {
      const field = `payload.${c.field.split(".").map((p) => `\`${p}\``).join(".")}`;
      if ("any" in c) {
        vars[`f${i}`] = c.any;
        parts.push(`array::flatten([${field}]) CONTAINSANY $f${i}`);
        return;
      }
      parts.push(`type::is_number(${field})`);
      for (const [op, bound] of Object.entries(c.range)) {
        vars[`f${i}${op}`] = bound;
        parts.push(`${field} ${COMPARE[op as keyof typeof COMPARE]} $f${i}${op}`);
      }
    });
    return { where: parts.join(" AND "), vars };
  };

  return {
    ensureCollection: async () => await prepare(),

    async upsert(collection, points) {
      if (!points.length) return;
      await run(
        `FOR $p IN $points {
           UPSERT type::record('${TABLE}', [$collection, $p.id])
             CONTENT { collection: $collection, pid: $p.id, vector: $p.vector, payload: $p.payload };
         };`,
        { collection, points: points.map((p) => ({ ...p, payload: p.payload ?? {} })) },
      );
    },

    async search(collection, vector, options = {}) {
      const distance = options.distance ?? "Cosine";
      const { where, vars } = whereOf(collection, options.filter);
      const closer = higherIsCloser(distance);
      const threshold = options.scoreThreshold === undefined
        ? ""
        : ` WHERE score ${closer ? ">=" : "<="} $threshold`;
      return await run(
        `SELECT * FROM (
           SELECT pid AS id, ${SCORE[distance]} AS score
             ${options.withPayload === false ? "" : ", payload"}
             ${options.withVector ? ", vector" : ""}
           FROM ${TABLE} WHERE ${where} AND array::len(vector) = $size
         )${threshold} ORDER BY score ${closer ? "DESC" : "ASC"} LIMIT $limit;`,
        {
          ...vars,
          vector,
          size: vector.length,
          limit: options.topK ?? 10,
          ...(threshold ? { threshold: options.scoreThreshold } : {}),
        },
      );
    },

    async delete(collection, ids) {
      await run(`DELETE ${TABLE} WHERE collection = $collection AND pid IN $ids;`, {
        collection,
        ids,
      });
    },

    async get(collection, id) {
      const rows = await run<Array<{ vector: number[]; payload: Record<string, unknown> }>>(
        `SELECT vector, payload FROM type::record('${TABLE}', [$collection, $id]);`,
        { collection, id },
      );
      return rows[0] ? { id, vector: rows[0].vector, payload: rows[0].payload } : null;
    },

    async deleteByFilter(collection, filter) {
      const { where, vars } = whereOf(collection, filter);
      await run(`DELETE ${TABLE} WHERE ${where};`, vars);
    },

    async count(collection, filter) {
      const { where, vars } = whereOf(collection, filter);
      const rows = await run<Array<{ n: number }>>(
        `SELECT count() AS n FROM ${TABLE} WHERE ${where} GROUP ALL;`,
        vars,
      );
      return rows[0]?.n ?? 0;
    },

    listCollections: () =>
      run<string[]>(`RETURN array::distinct(SELECT VALUE collection FROM ${TABLE});`),

    async dropCollection(collection) {
      await run(`DELETE ${TABLE} WHERE collection = $collection;`, { collection });
    },
  };
}
