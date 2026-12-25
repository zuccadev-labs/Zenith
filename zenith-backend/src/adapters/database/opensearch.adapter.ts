/**
 * OpenSearch / Elasticsearch adapter for Zenith — Full-text and vector search.
 *
 * Read ACLs travel with each document: `indexDocument` stores, next to the document, `_readers`, the principals
 * its Parse ACL lets read it (`*`, user ids, `role:<name>`; `*` when it has no ACL, as in Parse). A search that
 * passes `caller` gets only the documents one of the caller's principals may read, filtered by OpenSearch before
 * paging; the master key (or no `caller`, for the server's own code) sees everything. `_readers` must be a
 * `keyword` field: `ensureAclMapping(index)` declares it. The class-level permission (CLP) is not in the index:
 * whoever searches an index on behalf of a user checks the CLP `find` of its class first.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import type { SearchAdapter } from "../../core/types.ts";
import { type Caller, callerPrincipals } from "../../traits/rest/crud.guard.ts";

/** The field that carries the read principals of each indexed document. */
export const READERS_FIELD = "_readers";

/** The principals a Parse ACL lets read: `["*"]` without an ACL (public, as in Parse). */
export function readPrincipals(acl: unknown): string[] {
  if (acl === undefined || acl === null) return ["*"];
  if (typeof acl !== "object" || Array.isArray(acl)) return [];
  return Object.entries(acl as Record<string, any>)
    .filter(([, perm]) => perm?.r === true || perm?.read === true)
    .map(([who]) => who);
}

/** `query` restricted to what `caller` may read (unchanged for the master key or without a caller). */
export function withReaders(query: Record<string, any>, caller?: Caller): Record<string, any> {
  if (!caller || caller.master) return query;
  return {
    bool: {
      must: [query],
      filter: [{ terms: { [READERS_FIELD]: callerPrincipals(caller) } }],
    },
  };
}

const strip = (source: Record<string, any>) => {
  const { [READERS_FIELD]: _r, ...rest } = source ?? {};
  return rest;
};

/** An OpenSearch server ({@link createOpenSearchClient}). */
export interface OpenSearchConnection {
  /** `https://search.example.com:9200`. */
  url: string;
  username?: string;
  password?: string;
  /** Wait for each answer (30 seconds by default). */
  timeoutMs?: number;
}

/** What {@link createOpenSearchClient} gives: the calls {@link createOpenSearchAdapter} makes. */
export interface OpenSearchClient {
  index(
    r: { index: string; id: string; body: unknown; refresh?: boolean },
  ): Promise<{ body: any }>;
  search(r: { index: string; body: unknown }): Promise<{ body: any }>;
  delete(r: { index: string; id: string; refresh?: boolean }): Promise<{ body: any }>;
  bulk(r: { index: string; body: unknown[] }): Promise<{ body: any }>;
  indices: {
    create(r: { index: string; body: unknown }): Promise<{ body: any }>;
    putMapping(r: { index: string; body: unknown }): Promise<{ body: any }>;
    delete(r: { index: string }): Promise<{ body: any }>;
  };
}

/**
 * The calls of an OpenSearch (or Elasticsearch) client that {@link createOpenSearchAdapter} makes, over HTTP. A refused
 * call throws with its `statusCode`; the message never carries the credentials.
 */
export function createOpenSearchClient(connection: OpenSearchConnection): OpenSearchClient {
  const { url, username, password, timeoutMs = 30_000 } = connection;
  const base = new URL(url);
  if (base.username || base.password) {
    throw new Error("OpenSearch: the user and the password go in the environment, not in the URL.");
  }
  const headers: Record<string, string> = {};
  if (username) {
    const bytes = new TextEncoder().encode(`${username}:${password ?? ""}`);
    headers.authorization = `Basic ${btoa(String.fromCharCode(...bytes))}`;
  }
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base.href.replace(/\/$/, "") + path, {
      method,
      headers: {
        ...headers,
        ...(body === undefined ? {} : {
          "content-type": typeof body === "string" ? "application/x-ndjson" : "application/json",
        }),
      },
      body: body === undefined || typeof body === "string" ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    const text = await res.text();
    if (!res.ok) {
      throw Object.assign(
        new Error(`OpenSearch: ${method} ${path} answered ${res.status}: ${text.slice(0, 300)}`),
        { statusCode: res.status },
      );
    }
    return { body: text ? JSON.parse(text) : {} };
  };
  const e = encodeURIComponent;
  return {
    index: (r: { index: string; id: string; body: unknown; refresh?: boolean }) =>
      call("PUT", `/${e(r.index)}/_doc/${e(r.id)}${r.refresh ? "?refresh=true" : ""}`, r.body),
    search: (r: { index: string; body: unknown }) => call("POST", `/${e(r.index)}/_search`, r.body),
    delete: (r: { index: string; id: string; refresh?: boolean }) =>
      call("DELETE", `/${e(r.index)}/_doc/${e(r.id)}${r.refresh ? "?refresh=true" : ""}`),
    bulk: (r: { index: string; body: unknown[] }) =>
      call("POST", `/${e(r.index)}/_bulk`, r.body.map((l) => JSON.stringify(l) + "\n").join("")),
    indices: {
      create: (r: { index: string; body: unknown }) => call("PUT", `/${e(r.index)}`, r.body),
      putMapping: (r: { index: string; body: unknown }) =>
        call("PUT", `/${e(r.index)}/_mapping`, r.body),
      delete: (r: { index: string }) => call("DELETE", `/${e(r.index)}`),
    },
  };
}

/** Runs `call`; a 404 is an answer (what is to be deleted is not there). */
const unlessMissing = async (call: Promise<unknown>): Promise<void> => {
  try {
    await call;
  } catch (e) {
    if ((e as { statusCode?: number }).statusCode !== 404) throw e;
  }
};

/**
 * Creates a pure OpenSearch / Elasticsearch adapter implementing the SearchAdapter interface.
 * Supports document indexing, full-text search, k-NN vector search (semantic), and document deletion.
 * Compatible with AWS OpenSearch and Elasticsearch >= 7.x.
 *
 * @param client - OpenSearch/Elasticsearch client instance (from @opensearch-project/opensearch or @elastic/elasticsearch)
 * @returns SearchAdapter — search and indexing interface consumed by the Zenith pipeline
 */
export function createOpenSearchAdapter(client: any): SearchAdapter {
  return {
    connect: async () => {/* Manejado por el SDK del cliente */},
    disconnect: async () => {/* Manejado por el SDK del cliente */},

    /** Indexes `document` with its read principals (`_readers`, from its `ACL`). */
    indexDocument: async (index: string, id: string, document: any): Promise<void> => {
      await client.index({
        index: index.toLowerCase(),
        id,
        body: { ...document, [READERS_FIELD]: readPrincipals(document?.ACL) },
        refresh: true,
      });
    },

    /** With `options.caller`, only the documents the caller may read (see the module comment). */
    search: async (
      index: string,
      query: Record<string, any>,
      options?: { limit?: number; skip?: number; caller?: Caller },
    ): Promise<any[]> => {
      const response = await client.search({
        index: index.toLowerCase(),
        body: {
          query: withReaders(query, options?.caller),
          size: options?.limit || 100,
          from: options?.skip || 0,
        },
      });
      return response.body.hits.hits.map((hit: any) => ({
        ...strip(hit._source),
        _score: hit._score,
      }));
    },

    /**
     * Búsqueda Semántica/Vectorial (k-NN)
     * Utiliza la funcionalidad k-NN nativa de OpenSearch para IA.
     */
    vectorSearch: async (
      index: string,
      vectorField: string,
      vector: number[],
      limit = 10,
      caller?: Caller,
    ): Promise<any[]> => {
      const restricted = !!caller && !caller.master;
      const response = await client.search({
        index: index.toLowerCase(),
        body: {
          size: limit,
          query: {
            knn: {
              [vectorField]: {
                vector,
                k: limit,
              },
            },
          },
          // After the k nearest: a user may get fewer than `limit` hits, never someone else's.
          ...(restricted
            ? { post_filter: { terms: { [READERS_FIELD]: callerPrincipals(caller!) } } }
            : {}),
        },
      });
      return response.body.hits.hits.map((hit: any) => ({
        ...strip(hit._source),
        _score: hit._score,
      }));
    },

    /** Declares `_readers` as a `keyword` field of `index`, so the ACL filter matches exact principals. */
    ensureAclMapping: async (index: string): Promise<void> => {
      await client.indices.putMapping({
        index: index.toLowerCase(),
        body: { properties: { [READERS_FIELD]: { type: "keyword" } } },
      });
    },

    prepareIndex: async (index: string, textFields: string[]): Promise<void> => {
      const properties = {
        [READERS_FIELD]: { type: "keyword" },
        objectId: { type: "keyword" },
        tenantId: { type: "keyword" },
        ...Object.fromEntries(textFields.map((f) => [f, { type: "text" }])),
      };
      const name = index.toLowerCase();
      try {
        // `dynamic: false`: only the declared fields are searched; the ACL and the rest are only kept.
        await client.indices.create({
          index: name,
          body: { mappings: { dynamic: false, properties } },
        });
      } catch (e) {
        if ((e as { statusCode?: number }).statusCode !== 400) throw e; // it exists
        await client.indices.putMapping({ index: name, body: { properties } });
      }
    },

    bulkIndex: async (index, documents) => {
      const { body } = await client.bulk({
        index: index.toLowerCase(),
        body: documents.flatMap(({ id, document }) => [
          { index: { _id: id } },
          { ...document, [READERS_FIELD]: readPrincipals(document.ACL) },
        ]),
      });
      return (body.items as Array<{ index: { _id: string; error?: { reason?: string } } }>)
        .filter((i) => i.index.error)
        .map((i) => ({ id: i.index._id, error: String(i.index.error?.reason) }));
    },

    deleteDocument: (index: string, id: string): Promise<void> =>
      unlessMissing(client.delete({ index: index.toLowerCase(), id, refresh: true })),

    deleteIndex: (index: string): Promise<void> =>
      unlessMissing(client.indices.delete({ index: index.toLowerCase() })),
  };
}

/**
 * TRAIT BARRITS: Inyector del motor de Búsqueda OpenSearch
 *
 * @barrits-trait ZenithOpenSearch
 * @barrits-summary ZenithOpenSearch
 * @barrits-provides search-engine, injectOpenSearchPlugin
 * @barrits-consumes
 * @barrits-state opensearch_plugin
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const OpenSearchTrait = createTraitDescriptor({
  name: "ZenithOpenSearch",
  provides: ["search-engine", "injectOpenSearchPlugin"],
  consumes: [],
  state: ["opensearch_plugin"],
  runtimes: ["deno"],
  create: (_deps: Record<string, unknown>) => {
    let adapter: SearchAdapter | null = null;
    /** The adapter's `method`, or a clear error without a server configured. */
    const engine = <K extends keyof SearchAdapter>(method: K): NonNullable<SearchAdapter[K]> => {
      const fn = adapter?.[method];
      if (fn) return fn as NonNullable<SearchAdapter[K]>;
      throw new ZenithError(
        ZenithErrorCode.MISSING_PROVIDER,
        "OpenSearch is not configured (search.opensearch in zen.config.ts).",
        501,
      );
    };
    return {
      injectOpenSearchPlugin: (plugin: SearchAdapter) => {
        adapter = plugin;
        console.log("[OpenSearchTrait] OpenSearch/ElasticSearch Plugin Injected");
      },
      // Exponemos la interfaz al resto de Zenith
      "search-engine": {
        indexDocument: async (idx: string, id: string, doc: any) =>
          await engine("indexDocument")(idx, id, doc),
        search: async (idx: string, q: any, opt: any) => await engine("search")(idx, q, opt),
        vectorSearch: async (
          idx: string,
          field: string,
          vec: number[],
          limit: number,
          caller?: Caller,
        ) => await engine("vectorSearch")(idx, field, vec, limit, caller),
        ensureAclMapping: async (idx: string) => await engine("ensureAclMapping")(idx),
        prepareIndex: async (idx: string, fields: string[]) =>
          await engine("prepareIndex")(idx, fields),
        bulkIndex: async (
          idx: string,
          documents: Array<{ id: string; document: Record<string, unknown> }>,
        ) => await engine("bulkIndex")(idx, documents),
        deleteDocument: async (idx: string, id: string) => await engine("deleteDocument")(idx, id),
        deleteIndex: async (idx: string) => await engine("deleteIndex")(idx),
      },
    };
  },
});
