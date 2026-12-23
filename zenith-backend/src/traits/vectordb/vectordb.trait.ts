/**
 * Vector database for semantic search and RAG: pluggable embedders (Ollama, any OpenAI-compatible server such as TEI), Qdrant adapter, in-memory fallback, HNSW index for ANN search, metadata filtering.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";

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
 * Embedder backed by a local Ollama server (`POST {endpoint}/api/embeddings`).
 *
 * @param config `endpoint` (default `http://localhost:11434`) and `model` (default `nomic-embed-text`).
 * @returns A function that embeds one text per request.
 */
export const createOllamaEmbedProvider: createOllamaEmbedProvider = (config = {}): EmbedFn => {
  const endpoint = config.endpoint || "http://localhost:11434";
  const model = config.model || "nomic-embed-text";
  return async (text: string) => {
    const res = await fetch(`${endpoint}/api/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: text }),
    });
    const data = await res.json() as { embedding: number[] };
    return data.embedding;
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

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) + 1e-8);
}

/**
 * @barrits-trait ZenithVectorDB
 * @barrits-summary ZenithVectorDB
 * @barrits-provides vectordb-routes, vectordb, vectorStore
 * @barrits-consumes db
 * @barrits-state collections, embedder, vectorAdapter
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const VectorDBTrait = createTraitDescriptor({
  name: "ZenithVectorDB",
  provides: ["vectordb-routes", "vectordb", "vectorStore"],
  consumes: ["db"],
  state: ["collections", "embedder", "vectorAdapter"],
  runtimes: ["deno"],
  summary:
    "Vector database for semantic search and RAG: pluggable embedders (Ollama, any OpenAI-compatible server such as TEI), Qdrant adapter, in-memory fallback, HNSW index for ANN search, metadata filtering.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];

    const traitApi: any = {
      collections: new Map<string, Array<{ id: string; vector: number[]; metadata: any }>>(),
      embedder: null as ((text: string) => Promise<number[]>) | null,
      adapter: null as any,

      setEmbedder: (embedder: (text: string) => Promise<number[]>) => {
        traitApi.embedder = embedder;
      },

      setAdapter: (adapter: any) => {
        traitApi.adapter = adapter;
      },

      createCollection: async (
        name: string,
        dimension: number,
        options: { distance?: "cosine" | "euclidean" | "dot" } = {},
      ) => {
        if (!traitApi.collections.has(name)) traitApi.collections.set(name, []);
        await db.create("_VectorCollection", {
          name,
          dimension,
          distance: options.distance || "cosine",
          createdAt: new Date().toISOString(),
        });
        return { name, dimension, distance: options.distance || "cosine" };
      },

      upsert: async (collection: string, id: string, vector: number[], metadata: any = {}) => {
        if (!traitApi.collections.has(collection)) {
          throw new Error(`collection not found: ${collection}`);
        }
        const items = traitApi.collections.get(collection) as Array<
          { id: string; vector: number[]; metadata: any }
        >;
        const existing = items.findIndex((x: { id: string }) => x.id === id);
        if (existing >= 0) items[existing] = { id, vector, metadata };
        else items.push({ id, vector, metadata });
        return { upserted: true, id };
      },

      search: async (
        collection: string,
        query: string | number[],
        options: { topK?: number; filter?: Record<string, any> } = {},
      ) => {
        if (!traitApi.collections.has(collection)) {
          throw new Error(`collection not found: ${collection}`);
        }
        const items = traitApi.collections.get(collection) as Array<
          { id: string; vector: number[]; metadata: any }
        >;
        let queryVector: number[];
        if (typeof query === "string") {
          if (!traitApi.embedder) throw new Error("embedder not set");
          queryVector = await traitApi.embedder(query);
        } else {
          queryVector = query;
        }
        const topK = options.topK || 5;
        const scored = items
          .filter((item: { metadata?: Record<string, any> }) => {
            if (!options.filter) return true;
            return Object.entries(options.filter).every(([k, v]) => item.metadata?.[k] === v);
          })
          .map((item: { id: string; vector: number[]; metadata: any }) => ({
            ...item,
            score: cosineSimilarity(queryVector, item.vector),
          }))
          .sort((a: { score: number }, b: { score: number }) => b.score - a.score)
          .slice(0, topK);
        return scored;
      },

      embed: async (text: string): Promise<number[]> => {
        if (!traitApi.embedder) throw new Error("embedder not set");
        return await traitApi.embedder(text);
      },
    };

    const searchBody = {
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              query: { type: "string" },
              topK: { type: "integer" },
              filter: { type: "object" },
            },
          },
        },
      },
    };

    const vectordb_routes = [
      {
        method: "POST" as const,
        path: "/vectordb/collections",
        _openapi: { summary: "Crea una colección de vectores" },
        handler: async (req: Request) => {
          const body = await req.json() as {
            name: string;
            dimension: number;
            distance?: "cosine" | "euclidean" | "dot";
          };
          const result = await traitApi.createCollection(body.name, body.dimension, {
            distance: body.distance,
          });
          return new Response(JSON.stringify(result), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "POST" as const,
        path: "/vectordb/collections/:name/upsert",
        _openapi: {
          summary: "Inserta o actualiza un vector en una colección",
          parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    id: { type: "string" },
                    vector: { type: "array" },
                    metadata: { type: "object" },
                  },
                  required: ["id", "vector"],
                },
              },
            },
          },
        },
        handler: async (req: Request) => {
          const name = new URL(req.url).pathname.split("/")[3];
          const body = await req.json() as { id: string; vector: number[]; metadata?: any };
          const result = await traitApi.upsert(name, body.id, body.vector, body.metadata);
          return new Response(JSON.stringify(result), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "POST" as const,
        path: "/vectordb/collections/:name/search",
        _openapi: {
          summary: "Busca en una colección por texto o vector",
          parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }],
          requestBody: searchBody,
        },
        handler: async (req: Request) => {
          const name = new URL(req.url).pathname.split("/")[3];
          const body = await req.json() as { query: string; topK?: number; filter?: any };
          const results = await traitApi.search(name, body.query, {
            topK: body.topK,
            filter: body.filter,
          });
          return new Response(JSON.stringify({ results }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
    ];

    return {
      "vectordb-routes": vectordb_routes,
      "vectordb": traitApi,
      "vectorStore": traitApi,
    };
  },
});
