/**
 * Vectors for semantic search and RAG: named collections in the project's database (exact search), Qdrant or
 * SurrealDB, and a pluggable embedder (any server with the OpenAI embeddings API, Ollama).
 *
 * Every point belongs to a customer or to none, and may carry an ACL. The server sees them all; anyone else only the
 * points of its own customer whose ACL lets it read, and a point without an ACL is the server's alone. The store
 * applies both, together with the caller's filter, before it picks the closest.
 */
import { describeAnswers, empty, object, oneOf, results } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { errRes, jsonObject, jsonRes } from "../../core/trait-utils.ts";
import { type Caller, callerPrincipals, normalizeAcl } from "../rest/crud.guard.ts";
import { uuidOf } from "../../adapters/vectordb/filter.ts";
import {
  createMongoVectorAdapter,
  VECTOR_POINT_CLASS,
} from "../../adapters/vectordb/mongo.adapter.ts";
import {
  createQdrantAdapter,
  type VectorDBAdapter,
  type VectorSearchResult,
} from "../../adapters/vectordb/qdrant.adapter.ts";
import { createSurrealVectorAdapter } from "../../adapters/vectordb/surreal.adapter.ts";

/** An embedder: maps a text to its embedding vector. */
export type EmbedFn = (text: string) => Promise<number[]>;

/** Signature of {@link createOllamaEmbedProvider}. */
export type createOllamaEmbedProvider = (
  config: { endpoint?: string; model?: string },
) => (text: string) => Promise<number[]>;
/** Signature of {@link createOpenAIEmbedProvider}. */
export type createOpenAIEmbedProvider = (
  config: { apiKey: string; model?: string },
) => (text: string) => Promise<number[]>;

/**
 * Embedder backed by an Ollama server (`POST {endpoint}/api/embed`).
 *
 * @param config `endpoint` (default `http://localhost:11434`) and `model` (default `nomic-embed-text`).
 * @returns A function that embeds one text per request.
 */
export const createOllamaEmbedProvider: createOllamaEmbedProvider = (config = {}): EmbedFn => {
  const url = `${(config.endpoint || "http://localhost:11434").replace(/\/+$/, "")}/api/embed`;
  const model = config.model || "nomic-embed-text";
  return async (text: string) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, input: text }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`embeddings: ${url} answered HTTP ${res.status}`);
    }
    const vector = (await res.json() as { embeddings?: number[][] })?.embeddings?.[0];
    if (!Array.isArray(vector)) throw new Error("embeddings: the reply has no vector");
    return vector;
  };
};

/** Options of {@link createOpenAICompatibleEmbedProvider}. */
export interface OpenAICompatibleEmbedConfig {
  /** Base URL of the server: `https://api.openai.com`, or a self-hosted TEI or vLLM (`http://tei:80`). */
  baseURL: string;
  /** The embedding model name the server serves (`text-embedding-3-small`…). */
  model: string;
  /** Bearer token, if the server asks for one. Never logged. */
  apiKey?: string;
  /** Output dimensions, for models that can shorten their vectors. */
  dimensions?: number;
  /** Per-request timeout, ms (30 s by default). */
  timeoutMs?: number;
}

/**
 * Embedder for any server with the OpenAI embeddings API (`POST {baseURL}/v1/embeddings`): OpenAI, Hugging Face
 * Text Embeddings Inference (`BAAI/bge-m3`…), vLLM. A non-2xx answer or a reply without a vector throws, naming the
 * status but never the key.
 */
export function createOpenAICompatibleEmbedProvider(config: OpenAICompatibleEmbedConfig): EmbedFn {
  if (!/^https?:\/\//.test(config.baseURL ?? "")) {
    throw new Error("embeddings: baseURL must be http(s)://");
  }
  if (!config.model) throw new Error("embeddings: model is required");
  const url = `${config.baseURL.replace(/\/+$/, "").replace(/\/v1$/, "")}/v1/embeddings`;
  return async (text: string) => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        input: text,
        model: config.model,
        ...(config.dimensions ? { dimensions: config.dimensions } : {}),
      }),
      signal: AbortSignal.timeout(config.timeoutMs ?? 30_000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`embeddings: ${url} answered HTTP ${res.status}`);
    }
    const data = await res.json() as { data?: Array<{ embedding?: number[] }> };
    const vector = data?.data?.[0]?.embedding;
    if (!Array.isArray(vector)) throw new Error("embeddings: the reply has no vector");
    return vector;
  };
}

/**
 * Embedder backed by the OpenAI embeddings API: {@link createOpenAICompatibleEmbedProvider} with OpenAI's URL.
 *
 * @param config `apiKey` (sent as a bearer token) and `model` (default `text-embedding-3-small`).
 */
export const createOpenAIEmbedProvider: createOpenAIEmbedProvider = (config): EmbedFn =>
  createOpenAICompatibleEmbedProvider({
    baseURL: "https://api.openai.com",
    apiKey: config.apiKey,
    model: config.model || "text-embedding-3-small",
  });

/**
 * The embedder of the configuration (`vectordb.embedder` in zen.config.ts, or ZENITH_EMBEDDINGS_URL,
 * ZENITH_EMBEDDINGS_MODEL and ZENITH_EMBEDDINGS_API_KEY), or null when none is set.
 */
export function embedderFromConfig(
  cfg: Partial<OpenAICompatibleEmbedConfig> | undefined,
  env: (k: string) => string | undefined = (k) => Deno.env.get(k),
): EmbedFn | null {
  const baseURL = cfg?.baseURL ?? env("ZENITH_EMBEDDINGS_URL");
  if (!baseURL) return null;
  const model = cfg?.model ?? env("ZENITH_EMBEDDINGS_MODEL");
  if (!model) {
    throw new Error(
      "embeddings: set the model (vectordb.embedder.model or ZENITH_EMBEDDINGS_MODEL)",
    );
  }
  const dims = cfg?.dimensions ?? Number(env("ZENITH_EMBEDDINGS_DIMENSIONS") ?? NaN);
  return createOpenAICompatibleEmbedProvider({
    baseURL,
    model,
    apiKey: cfg?.apiKey ?? env("ZENITH_EMBEDDINGS_API_KEY"),
    ...(Number.isInteger(dims) && dims > 0 ? { dimensions: dims } : {}),
    ...(cfg?.timeoutMs ? { timeoutMs: cfg.timeoutMs } : {}),
  });
}

/** The `vectordb` section of `zen.config.ts`. Credentials come from the environment, never from here. */
export interface VectorDBConfig {
  /** The embedder: any server with the OpenAI embeddings API. */
  readonly embedder?: {
    readonly baseURL?: string;
    readonly model?: string;
    readonly dimensions?: number;
  };
  /**
   * Where the vectors live. `mongodb` (default): the project's own database, exact search. `qdrant`: with
   * ZENITH_VECTORDB_API_KEY when it asks for a key. `surrealdb`: with ZENITH_VECTORDB_USER and ZENITH_VECTORDB_PASS.
   */
  readonly store?:
    | { readonly kind: "mongodb" }
    | { readonly kind: "qdrant"; readonly url: string }
    | {
      readonly kind: "surrealdb";
      readonly url: string;
      readonly namespace: string;
      /** Default `vectors`. */
      readonly database?: string;
    };
  /** Vectors one exact search in MongoDB reads at most (default 20,000). Over it, the search is refused. */
  readonly maxScan?: number;
}

/** The external store of the configuration, or null for the project's own database. */
export function vectorStoreFromConfig(
  cfg: VectorDBConfig | undefined,
  env: (k: string) => string | undefined = (k) => Deno.env.get(k),
): VectorDBAdapter | null {
  const store = cfg?.store;
  switch (store?.kind) {
    case undefined:
    case "mongodb":
      return null;
    case "qdrant":
      return createQdrantAdapter({ url: store.url, apiKey: env("ZENITH_VECTORDB_API_KEY") });
    case "surrealdb": {
      const user = env("ZENITH_VECTORDB_USER");
      const pass = env("ZENITH_VECTORDB_PASS");
      if (!user || !pass) {
        throw new Error("vectordb.store: set ZENITH_VECTORDB_USER and ZENITH_VECTORDB_PASS.");
      }
      return createSurrealVectorAdapter({ ...store, user, pass });
    }
    default:
      throw new Error(
        `vectordb.store: unknown kind ${JSON.stringify((store as { kind?: unknown }).kind)}.`,
      );
  }
}

/** Distances a collection can have. */
export type VectorDistance = "cosine" | "euclidean" | "dot";

/** A collection, as it was created. */
export interface VectorCollection {
  name: string;
  dimension: number;
  distance: VectorDistance;
}

/** Whose a point is. */
export interface VectorOwnership {
  /** The customer it belongs to; without it, none. */
  tenantId?: string | null;
  /** Who may find it, as in any object. Without it, only the server. */
  acl?: unknown;
}

/** Options of {@link VectorDBApi.search}. */
export interface VectorQueryOptions {
  /** How many to return (1 to 1000, default 5). */
  topK?: number;
  /** Conditions on `metadata`: `key: value`, `key: [a, b]` or `key: { $gte, $gt, $lte, $lt }`. */
  filter?: Record<string, unknown>;
  /** Only this customer's points; `null`, those of none. For the server: a caller only sees its own. */
  tenantId?: string | null;
  /** Who asks. Without it, the server. */
  caller?: Caller;
  /** Drops results worse than this score. */
  scoreThreshold?: number;
  /** Whether to return the vectors too. */
  withVector?: boolean;
}

/** One result: with cosine and dot a higher score is closer; with euclidean the score is the distance. */
export interface VectorHit {
  id: string;
  score: number;
  metadata: Record<string, unknown>;
  vector?: number[];
}

/** The `vectordb` capability, for Cloud Code (`Zen.VectorDB`) and the other pieces. */
export interface VectorDBApi {
  /** Whether an embedder is configured. */
  hasEmbedder(): boolean;
  setEmbedder(embedder: EmbedFn | null): void;
  /** Uses another store; collections keep their registry in the project's database. */
  setAdapter(adapter: VectorDBAdapter | null): void;
  /** The vector of a text, with the configured embedder. */
  embed(text: string): Promise<number[]>;
  /** Creates a collection; again with the same dimension and distance, it changes nothing. */
  createCollection(
    name: string,
    dimension: number,
    options?: { distance?: VectorDistance },
  ): Promise<VectorCollection>;
  listCollections(): Promise<VectorCollection[]>;
  /** Deletes a collection with its vectors. */
  dropCollection(name: string): Promise<void>;
  /** Stores a vector, or a text to embed (kept in `metadata.text`), replacing the one with that id. */
  upsert(
    collection: string,
    id: string,
    vector: number[] | string,
    metadata?: Record<string, unknown>,
    ownership?: VectorOwnership,
  ): Promise<{ upserted: true; id: string }>;
  /** The closest points to a vector, or to a text to embed. */
  search(
    collection: string,
    query: number[] | string,
    options?: VectorQueryOptions,
  ): Promise<VectorHit[]>;
  /** Deletes a point of a customer (or of none). */
  delete(collection: string, id: string, options?: { tenantId?: string | null }): Promise<void>;
  /** Deletes every point of a customer; how many there were. */
  eraseTenant(tenantId: string): Promise<number>;
}

const COLLECTION_CLASS = "_VectorCollection";
const COLLECTION_NAME = /^[A-Za-z][\w-]{0,62}$/;
const METADATA_KEY = /^[A-Za-z_][\w-]*$/;
const MAX_DIMENSION = 65_536;
const DISTANCES = { cosine: "Cosine", euclidean: "Euclid", dot: "Dot" } as const;

/** What a point carries in its store, next to the vector. */
interface PointPayload {
  id: string;
  /** The customer, or "" for none. */
  tenant: string;
  /** The ACL entries that read it. */
  readers: string[];
  metadata: Record<string, unknown>;
}

const bad = (msg: string) => ZenithErrors.validationFailed(msg);
const tenantKey = (tenantId: string | null | undefined): string => {
  if (tenantId === undefined || tenantId === null) return "";
  if (typeof tenantId !== "string") throw bad("tenantId: a string.");
  return tenantId;
};

/** `metadata` as the stores and the filters take it: a JSON object with plain keys. */
function metadataOf(metadata: unknown): Record<string, unknown> {
  if (metadata === undefined || metadata === null) return {};
  const check = (v: unknown): void => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.forEach(check);
    for (const [k, x] of Object.entries(v)) {
      if (!METADATA_KEY.test(k)) throw bad(`metadata: ${JSON.stringify(k)} is not a field name.`);
      check(x);
    }
  };
  if (typeof metadata !== "object" || Array.isArray(metadata)) throw bad("metadata: an object.");
  check(metadata);
  return metadata as Record<string, unknown>;
}

/**
 * @barrits-trait ZenithVectorDB
 * @barrits-summary ZenithVectorDB
 * @barrits-provides vectordb-routes, vectordb, vectorStore
 * @barrits-consumes db
 * @barrits-state embedder, vectorAdapter
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const VectorDBTrait = createTraitDescriptor({
  name: "ZenithVectorDB",
  provides: ["vectordb-routes", "vectordb", "vectorStore"],
  consumes: ["db"],
  state: ["embedder", "vectorAdapter"],
  runtimes: ["deno"],
  summary:
    "Vectors for semantic search and RAG: exact search in the project's MongoDB, Qdrant or SurrealDB, by customer and ACL, with a pluggable embedder.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    let embedder: EmbedFn | null = null;
    const own = (maxScan?: number) => createMongoVectorAdapter(db, { maxScan });
    let adapter: VectorDBAdapter = own();
    /** Goes before the names in an external store, which other projects may share. */
    let prefix = "";

    const collectionOf = async (name: string): Promise<VectorCollection> => {
      const row = typeof name === "string" && COLLECTION_NAME.test(name)
        ? await db.findOne(COLLECTION_CLASS, { name })
        : null;
      if (!row) throw ZenithErrors.notFound("Vector collection", String(name));
      return { name: row.name, dimension: row.dimension, distance: row.distance };
    };
    const vectorOf = async (value: unknown, c: VectorCollection): Promise<number[]> => {
      const vector = typeof value === "string" ? await api.embed(value) : value;
      if (!Array.isArray(vector) || !vector.every((x) => Number.isFinite(x))) {
        throw bad("A vector is a list of numbers; or send a text to embed.");
      }
      if (vector.length !== c.dimension) {
        throw bad(
          `${c.name} takes vectors of ${c.dimension} numbers and this one has ${vector.length}.`,
        );
      }
      return vector;
    };
    const idOf = (id: unknown): string => {
      if (typeof id !== "string" || !id || id.length > 256) throw bad("id: 1 to 256 characters.");
      return id;
    };

    const api: VectorDBApi & { configure: unknown; startBackground(): Promise<void> } = {
      startBackground: () =>
        ensureIndexes(db, "vectordb", [
          [COLLECTION_CLASS, { name: 1 }],
          [VECTOR_POINT_CLASS, { collection: 1, "payload.tenant": 1 }],
          // The pages of a search over a whole collection.
          [VECTOR_POINT_CLASS, { collection: 1, _id: 1 }],
        ]),
      configure: (config: VectorDBConfig | undefined, app: { appId: string }) => {
        const external = vectorStoreFromConfig(config);
        const maxScan = config?.maxScan;
        if (maxScan !== undefined && !(Number.isInteger(maxScan) && maxScan > 0)) {
          throw new Error("vectordb.maxScan: a positive integer.");
        }
        adapter = external ?? own(maxScan);
        prefix = external ? `zenith_${app.appId.replace(/[^\w-]/g, "_")}_` : "";
        const configured = embedderFromConfig(config?.embedder);
        if (configured) embedder = configured;
      },
      hasEmbedder: () => embedder !== null,
      setEmbedder: (fn) => {
        embedder = fn;
      },
      setAdapter: (a) => {
        adapter = a ?? own();
        prefix = "";
      },

      embed: async (text) => {
        if (typeof text !== "string" || !text.trim()) throw bad("embed: a text.");
        if (!embedder) {
          throw new ZenithError(
            ZenithErrorCode.MISSING_PROVIDER,
            "No embedder is configured (vectordb.embedder in zen.config.ts, or ZENITH_EMBEDDINGS_URL).",
            501,
          );
        }
        try {
          return await embedder(text);
        } catch (e) {
          if (e instanceof ZenithError) throw e;
          console.error(`[vectordb] ${(e as Error).message}`);
          throw new ZenithError(
            ZenithErrorCode.CONNECTION_FAILED,
            "The embeddings server failed.",
            502,
          );
        }
      },

      createCollection: async (name, dimension, options = {}) => {
        const distance = options.distance ?? "cosine";
        if (typeof name !== "string" || !COLLECTION_NAME.test(name)) {
          throw bad("name: a letter, then letters, digits, _ and - (63 at most).");
        }
        if (!Number.isInteger(dimension) || dimension < 1 || dimension > MAX_DIMENSION) {
          throw bad(`dimension: 1 to ${MAX_DIMENSION}.`);
        }
        if (!Object.hasOwn(DISTANCES, distance)) {
          throw bad(`distance: ${Object.keys(DISTANCES).join(", ")}.`);
        }
        let existing = await db.findOne(COLLECTION_CLASS, { name });
        if (!existing) {
          await adapter.ensureCollection(prefix + name, dimension, DISTANCES[distance], [
            "tenant",
            "readers",
          ]);
          try {
            // The id comes from the name: two servers creating it at once leave one.
            await db.create(COLLECTION_CLASS, {
              objectId: await uuidOf(name),
              name,
              dimension,
              distance,
            });
          } catch (e) {
            existing = await db.findOne(COLLECTION_CLASS, { name });
            if (!existing) throw e;
          }
        }
        if (existing && (existing.dimension !== dimension || existing.distance !== distance)) {
          throw new ZenithError(
            ZenithErrorCode.DUPLICATE_VALUE,
            `${name} exists with dimension ${existing.dimension} and distance ${existing.distance}.`,
          );
        }
        return { name, dimension, distance };
      },

      listCollections: async () => {
        const rows: VectorCollection[] = await db.find(COLLECTION_CLASS, {}, { order: "name" });
        return rows.map(({ name, dimension, distance }) => ({ name, dimension, distance }));
      },

      dropCollection: async (name) => {
        await collectionOf(name);
        await adapter.dropCollection(prefix + name);
        await db.delete(COLLECTION_CLASS, { name });
      },

      upsert: async (collection, id, value, metadata, ownership = {}) => {
        const c = await collectionOf(collection);
        idOf(id);
        const tenant = tenantKey(ownership.tenantId);
        const acl = ownership.acl === undefined || ownership.acl === null
          ? {}
          : normalizeAcl(ownership.acl);
        const payload: PointPayload = {
          id,
          tenant,
          readers: Object.keys(acl).filter((who) => acl[who].r),
          metadata: {
            ...(typeof value === "string" ? { text: value } : {}),
            ...metadataOf(metadata),
          },
        };
        const vector = await vectorOf(value, c);
        await adapter.upsert(prefix + collection, [
          { id: await uuidOf(tenant, id), vector, payload },
        ]);
        return { upserted: true, id };
      },

      search: async (collection, query, options = {}) => {
        const c = await collectionOf(collection);
        const topK = options.topK ?? 5;
        if (!Number.isInteger(topK) || topK < 1 || topK > 1000) throw bad("topK: 1 to 1000.");
        const filter: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(options.filter ?? {})) filter[`metadata.${k}`] = v;
        const caller = options.caller;
        if (caller && !caller.master) {
          filter.tenant = tenantKey(caller.requestTenant ?? caller.tenantId);
          filter.readers = callerPrincipals(caller);
        } else {
          const tenantId = options.tenantId === undefined
            ? caller?.requestTenant
            : options.tenantId;
          if (tenantId !== undefined) filter.tenant = tenantKey(tenantId);
        }
        const hits = await adapter.search(prefix + collection, await vectorOf(query, c), {
          topK,
          filter,
          distance: DISTANCES[c.distance],
          withPayload: true,
          ...(options.withVector ? { withVector: true } : {}),
          ...(options.scoreThreshold === undefined
            ? {}
            : { scoreThreshold: options.scoreThreshold }),
        });
        return hits.map((h: VectorSearchResult) => {
          const p = h.payload as PointPayload;
          return {
            id: p.id,
            score: h.score,
            metadata: p.metadata ?? {},
            ...(options.withVector ? { vector: h.vector } : {}),
          };
        });
      },

      delete: async (collection, id, options = {}) => {
        await collectionOf(collection);
        await adapter.delete(prefix + collection, [
          await uuidOf(tenantKey(options.tenantId), idOf(id)),
        ]);
      },

      eraseTenant: async (tenantId) => {
        if (typeof tenantId !== "string" || !tenantId) throw bad("tenantId is required.");
        if (!adapter.deleteByFilter || !adapter.count) {
          throw new Error(
            "vectordb: this store cannot delete a customer's vectors (deleteByFilter).",
          );
        }
        let erased = 0;
        for (const { name } of await api.listCollections()) {
          erased += await adapter.count(prefix + name, { tenant: tenantId });
          await adapter.deleteByFilter(prefix + name, { tenant: tenantId });
        }
        return erased;
      },
    };

    /** The customer of a server request: the one it names, or the request's own. */
    const tenantOf = (given: unknown, ctx: any): string | null | undefined =>
      given === undefined ? ctx?.tenantId ?? undefined : given as string | null;
    const run =
      (fn: (req: Request, ctx: any) => Promise<Response>) => async (req: Request, ctx: any) => {
        try {
          return await fn(req, ctx);
        } catch (e) {
          return errRes(e);
        }
      };
    const nameParam = { name: "name", in: "path", required: true, schema: { type: "string" } };
    const body = (properties: Record<string, unknown>, required: string[]) => ({
      required: true,
      content: { "application/json": { schema: { type: "object", properties, required } } },
    });
    const VECTOR = { type: "array", items: { type: "number" } };
    const TENANT = { type: "string", nullable: true, description: "Cliente dueño del vector" };

    const vectordb_routes = [
      {
        method: "GET" as const,
        path: "/vectordb/collections",
        readOnly: true,
        access: "master" as const,
        _openapi: { summary: "Lista las colecciones de vectores" },
        handler: run(async () => jsonRes({ results: await api.listCollections() })),
      },
      {
        method: "POST" as const,
        path: "/vectordb/collections",
        access: "master" as const,
        _openapi: {
          summary: "Crea una colección de vectores",
          requestBody: body({
            name: { type: "string" },
            dimension: { type: "integer" },
            distance: { type: "string", enum: Object.keys(DISTANCES), default: "cosine" },
          }, ["name", "dimension"]),
        },
        handler: run(async (req) => {
          const b = await jsonObject(req);
          const distance = b.distance;
          return jsonRes(await api.createCollection(b.name, b.dimension, { distance }), 201);
        }),
      },
      {
        method: "DELETE" as const,
        path: "/vectordb/collections/:name",
        access: "master" as const,
        _openapi: {
          summary: "Borra una colección con sus vectores",
          parameters: [nameParam],
        },
        handler: run(async (_req, ctx) => {
          await api.dropCollection(ctx.params.name);
          return jsonRes({});
        }),
      },
      {
        method: "POST" as const,
        path: "/vectordb/collections/:name/upsert",
        access: "master" as const,
        _openapi: {
          summary: "Inserta o actualiza un vector en una colección",
          parameters: [nameParam],
          requestBody: body({
            id: { type: "string" },
            vector: VECTOR,
            text: { type: "string", description: "En lugar de vector: el texto que se convierte" },
            metadata: { type: "object" },
            ACL: {
              type: "object",
              description: "Quién puede encontrarlo; sin ACL, solo el servidor",
            },
            tenantId: TENANT,
          }, ["id"]),
        },
        handler: run(async (req, ctx) => {
          const b = await jsonObject(req);
          return jsonRes(
            await api.upsert(ctx.params.name, b.id, b.vector ?? b.text, b.metadata, {
              acl: b.ACL,
              tenantId: tenantOf(b.tenantId, ctx),
            }),
          );
        }),
      },
      {
        method: "DELETE" as const,
        path: "/vectordb/collections/:name/points/:id",
        access: "master" as const,
        _openapi: {
          summary: "Borra un vector de una colección",
          parameters: [
            nameParam,
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "tenantId", in: "query", schema: { type: "string" } },
          ],
        },
        handler: run(async (req, ctx) => {
          const given = new URL(req.url).searchParams.get("tenantId") ?? undefined;
          await api.delete(ctx.params.name, ctx.params.id, { tenantId: tenantOf(given, ctx) });
          return jsonRes({});
        }),
      },
      {
        method: "POST" as const,
        path: "/vectordb/collections/:name/search",
        // Its filter could ask about any value kept with a vector.
        readOnly: false,
        access: "master" as const,
        _openapi: {
          summary: "Busca en una colección por texto o vector",
          parameters: [nameParam],
          requestBody: body({
            query: { oneOf: [{ type: "string" }, VECTOR], description: "Un texto o un vector" },
            topK: { type: "integer", default: 5, maximum: 1000 },
            filter: { type: "object", description: "Condiciones sobre metadata" },
            tenantId: TENANT,
          }, ["query"]),
        },
        handler: run(async (req, ctx) => {
          const b = await jsonObject(req);
          const results = await api.search(ctx.params.name, b.query, {
            topK: b.topK,
            filter: b.filter,
            tenantId: tenantOf(b.tenantId, ctx),
          });
          return jsonRes({ results });
        }),
      },
    ];

    const collection = object({
      name: "string!",
      dimension: "integer!",
      distance: oneOf(Object.keys(DISTANCES)),
    }, { required: ["distance"] });
    describeAnswers(vectordb_routes, {
      "GET /vectordb/collections": results(collection),
      "POST /vectordb/collections": { 201: collection },
      "DELETE /vectordb/collections/:name": empty,
      "POST /vectordb/collections/:name/upsert": object({ upserted: "boolean!", id: "string!" }),
      "DELETE /vectordb/collections/:name/points/:id": empty,
      "POST /vectordb/collections/:name/search": results(object({
        id: "string!",
        score: "number! Con euclidean es la distancia: menos es más cerca",
        metadata: "object!",
      })),
    });

    return {
      "vectordb-routes": vectordb_routes,
      "vectordb": api,
      "vectorStore": api,
    };
  },
});
