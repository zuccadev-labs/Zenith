/**
 * The vector store interface of the vectordb piece, and its Qdrant adapter over Qdrant's REST API
 * (https://api.qdrant.tech), without its SDK.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { uuidOf, vectorConditions } from "./filter.ts";

/** Connection settings of a Qdrant server. */
export interface QdrantConfig {
  /** Base URL of the Qdrant REST API, e.g. `http://localhost:56333`. */
  url: string;
  /** API key sent as the `api-key` header, when the server requires one. */
  apiKey?: string;
  /** Per-request timeout, ms (15 s by default). */
  timeoutMs?: number;
}

/** A vector stored in a collection, with its id and optional metadata payload. */
export interface VectorPoint {
  /** Point id, unique within the collection. */
  id: string;
  /** The embedding; its length must match the collection's vector size. */
  vector: number[];
  /** Metadata stored with the point; filters match against it. */
  payload?: Record<string, any>;
}

/** One hit of a similarity search. */
export interface VectorSearchResult {
  /** Id of the matching point. */
  id: string;
  /** Similarity score under the collection's distance (higher is closer for Cosine and Dot). */
  score: number;
  /** The point's payload, when requested with `withPayload`. */
  payload?: Record<string, any>;
  /** The point's vector, when requested with `withVector`. */
  vector?: number[];
}

/** Options of a similarity search. */
export interface VectorSearchOptions {
  /** Maximum number of hits returned (default 10). */
  topK?: number;
  /**
   * Payload filter: `key: value` for equality, `key: [a, b]` for any-of, and
   * `key: { $gte, $lte, $gt, $lt }` for ranges; all conditions must hold.
   */
  filter?: Record<string, any>;
  /** Whether to return each hit's payload. */
  withPayload?: boolean;
  /** Whether to return each hit's vector. */
  withVector?: boolean;
  /** Hits scoring below this value are dropped. */
  scoreThreshold?: number;
  /**
   * The collection's distance (Cosine by default), for stores that compute it per search. With Euclid the score is
   * the distance: lower is closer.
   */
  distance?: "Cosine" | "Dot" | "Euclid";
}

/**
 * Standard Zenith VectorDB interface.
 * Lets the backend change (Qdrant, pgvector, Weaviate) without touching business code.
 */
export interface VectorDBAdapter {
  /** Creates a vector collection with the given size and distance if it does not exist. */
  ensureCollection(
    name: string,
    vectorSize: number,
    distance?: "Cosine" | "Dot" | "Euclid",
    /** Payload fields that searches filter by, for stores that index them. */
    indexed?: readonly string[],
  ): Promise<void>;
  /** Inserts or replaces points by id. */
  upsert(collection: string, points: VectorPoint[]): Promise<void>;
  /** Returns the points most similar to `vector`. */
  search(
    collection: string,
    vector: number[],
    options?: VectorSearchOptions,
  ): Promise<VectorSearchResult[]>;
  /** Text search using an embedding computed beforehand (RAG helper). */
  searchByText?(
    collection: string,
    embedding: number[],
    options?: VectorSearchOptions,
  ): Promise<VectorSearchResult[]>;
  /** Deletes points by id. */
  delete(collection: string, ids: string[]): Promise<void>;
  /** Returns a point by id, or null when it does not exist. */
  get(collection: string, id: string): Promise<VectorPoint | null>;
  /** Lists the collection names. */
  listCollections(): Promise<string[]>;
  /** Deletes every point that passes `filter` (the erasure of a customer). */
  deleteByFilter?(collection: string, filter: Record<string, any>): Promise<void>;
  /** How many points pass `filter`. */
  count?(collection: string, filter?: Record<string, any>): Promise<number>;
  /** Deletes a whole collection. */
  dropCollection(collection: string): Promise<void>;
}

/** The filter in Qdrant's terms. `match` takes no fractional numbers, so an equality with one is a range. */
function qdrantFilter(filter?: Record<string, any>) {
  const must = vectorConditions(filter).map((c) => {
    if ("range" in c) return { key: c.field, range: c.range };
    const fractional = c.any.some((v) => typeof v === "number" && !Number.isInteger(v));
    // `match.any` takes strings or integers, all of one kind; anything else goes as alternatives.
    const oneKind = !fractional && new Set(c.any.map((v) => typeof v)).size <= 1 &&
      typeof c.any[0] !== "boolean";
    if (oneKind) return { key: c.field, match: { any: c.any } };
    return {
      should: c.any.map((v) =>
        typeof v === "number" && !Number.isInteger(v)
          ? { key: c.field, range: { gte: v, lte: v } }
          : { key: c.field, match: { value: v } }
      ),
    };
  });
  return must.length ? { must } : undefined;
}

/** The payload field that keeps an id Qdrant does not take as it is. */
const ID_FIELD = "_zenith_id";
const QDRANT_ID = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Qdrant ids are UUIDs or integers: any other id becomes a UUID derived from it, and is kept in the payload. */
const pointId = async (id: string) => QDRANT_ID.test(id) ? id : await uuidOf(id);

/** A Qdrant point with the id and payload it was stored with. */
function restored(r: { id: unknown; payload?: Record<string, any> | null }) {
  const { [ID_FIELD]: own, ...payload } = r.payload ?? {};
  return { id: String(own ?? r.id), payload };
}

/**
 * Creates a Qdrant adapter over its REST API. Writes wait until they are applied, so a search that follows sees
 * them. A failure throws with the status Qdrant answered, never with its body.
 *
 * @param config Server URL and optional API key.
 * @param fetchFn The `fetch` to use (for tests).
 */
export function createQdrantAdapter(
  config: QdrantConfig,
  fetchFn: typeof fetch = fetch,
): VectorDBAdapter {
  if (!/^https?:\/\//.test(config.url ?? "")) throw new Error("qdrant: url must be http(s)://");
  const base = config.url.replace(/\/+$/, "");

  /** The `result` of a call, or null when it answers 404 and `missing` allows it. */
  const req = async (
    method: string,
    path: string,
    body?: unknown,
    missing = false,
  ): Promise<any> => {
    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          ...(config.apiKey ? { "api-key": config.apiKey } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(config.timeoutMs ?? 15_000),
      });
    } catch (e) {
      console.error(`[Qdrant] ${method} ${path}: ${(e as Error).message}`);
      throw new ZenithError(ZenithErrorCode.CONNECTION_FAILED, "Qdrant does not answer.", 502);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      if (missing && res.status === 404) return null;
      console.error(`[Qdrant] ${method} ${path}: HTTP ${res.status} ${detail.slice(0, 300)}`);
      throw new ZenithError(
        ZenithErrorCode.CONNECTION_FAILED,
        `Qdrant answered HTTP ${res.status}.`,
        502,
      );
    }
    return (await res.json())?.result;
  };
  const at = (collection: string, rest = "") =>
    `/collections/${encodeURIComponent(collection)}${rest}`;

  return {
    async ensureCollection(name, vectorSize, distance = "Cosine", indexed = []) {
      if (!await req("GET", at(name), undefined, true)) {
        const created = await req("PUT", at(name), { vectors: { size: vectorSize, distance } })
          .catch(async (e) => {
            // Another replica created it meanwhile.
            if (await req("GET", at(name), undefined, true)) return true;
            throw e;
          });
        if (!created) throw new Error(`qdrant: collection ${name} was not created`);
      }
      for (const field of indexed) {
        await req("PUT", at(name, "/index?wait=true"), {
          field_name: field,
          field_schema: "keyword",
        });
      }
    },

    async upsert(collection, points) {
      if (!points.length) return;
      await req("PUT", at(collection, "/points?wait=true"), {
        points: await Promise.all(points.map(async (p) => ({
          id: await pointId(p.id),
          vector: p.vector,
          payload: { ...p.payload, ...(QDRANT_ID.test(p.id) ? {} : { [ID_FIELD]: p.id }) },
        }))),
      });
    },

    async search(collection, vector, options = {}) {
      const filter = qdrantFilter(options.filter);
      const result = await req("POST", at(collection, "/points/query"), {
        query: vector,
        limit: options.topK ?? 10,
        with_payload: options.withPayload ?? true,
        with_vector: options.withVector ?? false,
        ...(filter ? { filter } : {}),
        ...(options.scoreThreshold !== undefined
          ? { score_threshold: options.scoreThreshold }
          : {}),
      });
      return (result?.points ?? []).map((r: any) => ({
        ...restored(r),
        score: r.score,
        ...(options.withVector ? { vector: r.vector } : {}),
      }));
    },

    searchByText(collection, embedding, options = {}) {
      return this.search(collection, embedding, options);
    },

    async delete(collection, ids) {
      await req("POST", at(collection, "/points/delete?wait=true"), {
        points: await Promise.all(ids.map(pointId)),
      });
    },

    async deleteByFilter(collection, filter) {
      await req("POST", at(collection, "/points/delete?wait=true"), {
        filter: qdrantFilter(filter) ?? { must: [] },
      });
    },

    async count(collection, filter) {
      const f = qdrantFilter(filter);
      const r = await req("POST", at(collection, "/points/count"), {
        exact: true,
        ...(f ? { filter: f } : {}),
      });
      return r?.count ?? 0;
    },

    async get(collection, id) {
      const r = await req("GET", at(collection, `/points/${await pointId(id)}`), undefined, true);
      return r ? { ...restored(r), vector: r.vector ?? [] } : null;
    },

    async listCollections() {
      const result = await req("GET", "/collections");
      return (result?.collections ?? []).map((c: any) => c.name);
    },

    async dropCollection(collection) {
      await req("DELETE", at(collection));
    },
  };
}
