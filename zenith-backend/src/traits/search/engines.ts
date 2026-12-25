/** The two engines a class can be indexed in: OpenSearch, for words, and `vectordb`, for meaning. */
import type { SearchAdapter } from "../../core/types.ts";
import type { VectorDBApi } from "../vectordb/vectordb.trait.ts";
import { type Caller, callerPrincipals } from "../rest/crud.guard.ts";
import { readPrincipals } from "../../adapters/database/opensearch.adapter.ts";
import type { IndexDoc, IndexEngine } from "./search-index.ts";

/** An object an index proposes, best first. */
export interface Candidate {
  id: string;
  score: number;
}

/** Characters embedded per object: past them, a text does not fit in the usual models. */
const MAX_TEXT = 8000;

/** The words of a class, in the OpenSearch index `<prefix>-<class>`. */
export function openSearchEngine(engine: SearchAdapter, prefix: string) {
  const indexOf = (cls: string) => `${prefix}-${cls}`.toLowerCase();
  const api: IndexEngine & {
    find(
      cls: string,
      q: string,
      fields: string[],
      limit: number,
      who: Caller,
    ): Promise<Candidate[]>;
  } = {
    prepare: (cls, fields) => engine.prepareIndex!(indexOf(cls), fields),
    put: async (cls, docs) => {
      const failed = await engine.bulkIndex!(
        indexOf(cls),
        docs.map((d) => ({
          id: d.id,
          document: {
            ...d.fields,
            objectId: d.id,
            ACL: d.acl,
            ...(d.tenant ? { tenantId: d.tenant } : {}),
          },
        })),
      );
      if (failed.length === docs.length) throw new Error(`OpenSearch: ${failed[0].error}`);
      return failed;
    },
    remove: async (cls, ids) => {
      for (const id of ids) await engine.deleteDocument(indexOf(cls), id);
    },
    drop: (cls) => engine.deleteIndex!(indexOf(cls)),
    find: async (cls, query, fields, limit, who) => {
      const tenant = who.master ? undefined : who.requestTenant ?? who.tenantId;
      const hits = await engine.search(indexOf(cls), {
        bool: {
          // Every word, with a typo in each; or the beginning of what is being written.
          should: [
            { multi_match: { query, fields, operator: "and", fuzziness: "AUTO" } },
            { multi_match: { query, fields, type: "phrase_prefix", boost: 2 } },
          ],
          minimum_should_match: 1,
          ...(tenant
            ? {
              filter: [{
                bool: {
                  should: [
                    { term: { tenantId: tenant } },
                    { bool: { must_not: { exists: { field: "tenantId" } } } },
                  ],
                  minimum_should_match: 1,
                },
              }],
            }
            : {}),
        },
      }, { limit, caller: who });
      return hits.map((h) => ({ id: h.objectId, score: h._score }));
    },
  };
  return api;
}

/** The meaning of a class, in the `vectordb` collection `search-<Class>`: one vector per object. */
export function semanticEngine(vectordb: VectorDBApi) {
  const nameOf = (cls: string) => `search-${cls}`;
  const exists = async (cls: string) =>
    (await vectordb.listCollections()).some((c) => c.name === nameOf(cls));
  const store = async (cls: string, doc: IndexDoc) => {
    const text = Object.entries(doc.fields).map(([k, v]) => `${k}: ${v}`).join("\n");
    if (!text) {
      if (await exists(cls)) await vectordb.delete(nameOf(cls), doc.id);
      return;
    }
    const vector = await vectordb.embed(text.slice(0, MAX_TEXT));
    if (!ready.has(cls)) {
      // The size of the vectors is the model's, known with the first one.
      if (!await exists(cls)) await vectordb.createCollection(nameOf(cls), vector.length);
      ready.add(cls);
    }
    await vectordb.upsert(nameOf(cls), doc.id, vector, {
      readers: readPrincipals(doc.acl),
      tenant: doc.tenant ?? "",
    });
  };
  const ready = new Set<string>();

  const api: IndexEngine & {
    find(cls: string, vector: number[], limit: number, who: Caller): Promise<Candidate[]>;
  } = {
    prepare: () => Promise.resolve(),
    put: async (cls, docs) => {
      const failed: Array<{ id: string; error: string }> = [];
      const [first, ...rest] = docs;
      const one = (doc: IndexDoc) =>
        store(cls, doc).catch((e) => void failed.push({ id: doc.id, error: (e as Error).message }));
      await one(first); // alone: it makes the collection
      for (let i = 0; i < rest.length; i += 4) await Promise.all(rest.slice(i, i + 4).map(one));
      if (failed.length === docs.length) throw new Error(failed[0].error);
      return failed;
    },
    remove: async (cls, ids) => {
      if (!await exists(cls)) return;
      for (const id of ids) await vectordb.delete(nameOf(cls), id);
    },
    drop: async (cls) => {
      ready.delete(cls);
      if (await exists(cls)) await vectordb.dropCollection(nameOf(cls));
    },
    find: async (cls, vector, limit, who) => {
      if (!await exists(cls)) return []; // nothing indexed yet
      const tenant = who.requestTenant ?? who.tenantId;
      const hits = await vectordb.search(nameOf(cls), vector, {
        topK: limit,
        filter: who.master ? undefined : {
          readers: callerPrincipals(who),
          ...(tenant ? { tenant: [tenant, ""] } : {}),
        },
      });
      return hits.map(({ id, score }) => ({ id, score }));
    },
  };
  return api;
}
