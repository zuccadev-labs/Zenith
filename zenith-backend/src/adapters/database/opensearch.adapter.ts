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

    deleteDocument: async (index: string, id: string): Promise<void> => {
      await client.delete({
        index: index.toLowerCase(),
        id,
        refresh: true,
      });
    },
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
    return {
      injectOpenSearchPlugin: (plugin: SearchAdapter) => {
        adapter = plugin;
        console.log("[OpenSearchTrait] OpenSearch/ElasticSearch Plugin Injected");
      },
      // Exponemos la interfaz al resto de Zenith
      "search-engine": {
        indexDocument: (idx: string, id: string, doc: any) => adapter!.indexDocument(idx, id, doc),
        search: (idx: string, q: any, opt: any) => adapter!.search(idx, q, opt),
        vectorSearch: (idx: string, field: string, vec: number[], limit: number, caller?: Caller) =>
          adapter!.vectorSearch(idx, field, vec, limit, caller),
        ensureAclMapping: (idx: string) => adapter!.ensureAclMapping?.(idx),
        deleteDocument: (idx: string, id: string) => adapter!.deleteDocument(idx, id),
      },
    };
  },
});
