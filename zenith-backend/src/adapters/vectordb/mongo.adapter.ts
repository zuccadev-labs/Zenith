/**
 * The vectordb piece's default store: vectors in the project's own database (`_VectorPoint`), searched exactly.
 *
 * Every search reads the points that pass the filter, a page at a time, and keeps the best. That needs no index, no
 * other service and never misses a neighbour, but its cost grows with the points: over `maxScan` the search is
 * refused, naming the limit, instead of returning the best of a part. Larger collections go to Qdrant or SurrealDB.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { higherIsCloser, uuidOf, vectorConditions } from "./filter.ts";
import type { VectorDBAdapter, VectorPoint, VectorSearchResult } from "./qdrant.adapter.ts";

/** The class the points are stored in: closed through `/classes`. */
export const VECTOR_POINT_CLASS = "_VectorPoint";

/** Points one exact search reads at most, unless `vectordb.maxScan` says otherwise. */
export const DEFAULT_MAX_SCAN = 20_000;

/** Points read per page: 1,024 dimensions are about 9 MB. */
const PAGE = 500;

/** Similarity of two vectors of the same length: cosine and dot, higher is closer; Euclid, the distance. */
export function vectorScore(a: number[], b: number[], distance = "Cosine"): number {
  let dot = 0, na = 0, nb = 0, sq = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
    sq += (a[i] - b[i]) ** 2;
  }
  if (distance === "Dot") return dot;
  if (distance === "Euclid") return Math.sqrt(sq);
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

const isDuplicate = (e: unknown) =>
  (e as { code?: number })?.code === 11000 ||
  /\bE11000\b/.test(String((e as Error)?.message ?? ""));

/**
 * The store over `db` (the engine's database capability).
 *
 * @param db The `db` capability of the composition.
 * @param options `maxScan`: points one search reads at most (default {@link DEFAULT_MAX_SCAN}).
 */
export function createMongoVectorAdapter(
  // deno-lint-ignore no-explicit-any
  db: any,
  options: { maxScan?: number } = {},
): VectorDBAdapter {
  const maxScan = options.maxScan ?? DEFAULT_MAX_SCAN;
  const whereOf = (collection: string, filter?: Record<string, unknown>) => {
    const where: Record<string, unknown> = { collection };
    for (const c of vectorConditions(filter)) {
      where[`payload.${c.field}`] = "any" in c
        ? { $in: c.any }
        : Object.fromEntries(Object.entries(c.range).map(([op, v]) => [`$${op}`, v]));
    }
    return where;
  };
  /** Deletes what matches, a page at a time: a customer's vectors do not fit in memory at once. */
  const deleteWhere = async (where: Record<string, unknown>) => {
    let deleted = 0;
    for (;;) {
      const rows: Array<{ objectId: string }> = await db.find(VECTOR_POINT_CLASS, where, {
        limit: PAGE,
      });
      if (!rows.length) return deleted;
      await Promise.all(rows.map((r) => db.delete(VECTOR_POINT_CLASS, r.objectId)));
      deleted += rows.length;
    }
  };

  return {
    ensureCollection: async () => {/* The piece registers it; the points need nothing else. */},

    async upsert(collection, points) {
      for (const { id, vector, payload = {} } of points) {
        // The id comes from the collection and the point: two servers storing it at once leave one.
        const objectId = await uuidOf(collection, id);
        const data = { collection, pid: id, vector, payload };
        if (await db.updateIf(VECTOR_POINT_CLASS, objectId, { collection }, data)) continue;
        try {
          await db.create(VECTOR_POINT_CLASS, { objectId, ...data });
        } catch (e) {
          // Another replica stored it meanwhile: this write is the later one.
          if (!isDuplicate(e)) throw e;
          if (!await db.updateIf(VECTOR_POINT_CLASS, objectId, { collection }, data)) throw e;
        }
      }
    },

    async search(collection, vector, options = {}) {
      const where = whereOf(collection, options.filter);
      const total = await db.count(VECTOR_POINT_CLASS, where);
      if (total > maxScan) {
        throw new ZenithError(
          ZenithErrorCode.INVALID_QUERY,
          `vectordb: ${total} vectors to compare and an exact search takes ${maxScan} at most. ` +
            "Narrow the filter, raise vectordb.maxScan or use Qdrant or SurrealDB (vectordb.store).",
        );
      }
      const topK = options.topK ?? 10;
      const sign = higherIsCloser(options.distance) ? 1 : -1;
      let best: Array<VectorSearchResult> = [];
      let after = "";
      for (;;) {
        const rows: Array<{ objectId: string; pid: string } & Omit<VectorPoint, "id">> = await db
          .find(
            VECTOR_POINT_CLASS,
            after ? { ...where, objectId: { $gt: after } } : where,
            { order: "objectId", limit: PAGE },
          );
        for (const r of rows) {
          if (r.vector?.length !== vector.length) continue;
          const score = vectorScore(vector, r.vector, options.distance);
          if (
            options.scoreThreshold !== undefined &&
            (score - options.scoreThreshold) * sign < 0
          ) continue;
          best.push({
            id: r.pid,
            score,
            ...(options.withPayload === false ? {} : { payload: r.payload }),
            ...(options.withVector ? { vector: r.vector } : {}),
          });
        }
        best = best.sort((a, b) => (b.score - a.score) * sign).slice(0, topK);
        if (rows.length < PAGE) return best;
        after = rows[rows.length - 1].objectId;
      }
    },

    async delete(collection, ids) {
      for (const id of ids) await db.delete(VECTOR_POINT_CLASS, await uuidOf(collection, id));
    },

    async get(collection, id) {
      const r = await db.read(VECTOR_POINT_CLASS, await uuidOf(collection, id));
      return r ? { id, vector: r.vector, payload: r.payload } : null;
    },

    deleteByFilter: async (collection, filter) => {
      await deleteWhere(whereOf(collection, filter));
    },

    count: (collection, filter) => db.count(VECTOR_POINT_CLASS, whereOf(collection, filter)),

    async listCollections() {
      const names: unknown[] = await db.distinct(VECTOR_POINT_CLASS, "collection");
      return names.map(String);
    },

    dropCollection: async (collection) => {
      await deleteWhere({ collection });
    },
  };
}
