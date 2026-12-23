import { RESTController } from "../rest/RESTController.js";

/** A filter of `ZenithSearch.search`: conditions joined with `and` or `or`, nested as needed. */
export interface ZenithSearchFilter {
  and?: Array<ZenithSearchFilter | ZenithSearchCondition>;
  or?: Array<ZenithSearchFilter | ZenithSearchCondition>;
}
export interface ZenithSearchCondition {
  field: string;
  op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "notIn" | "like" | "ilike" | "is" | "isNot" | "startsWith" | "endsWith";
  value: unknown;
}

/** A hit: the record, its class (`_type`) and its relevance (`_score`). */
export type ZenithSearchHit = Record<string, unknown> & { objectId: string; _type: string; _score: number };

/** Full-text search over what the caller may read through `/classes` (`/zen/search`). */
export class ZenithSearch {
  /**
   * Searches `q` (up to 128 characters; empty lists everything readable). `types` limits the classes (the CRM ones
   * by default), `limit` goes up to 100. `mode: "semantic"` is master-only; anyone else gets text search.
   */
  public static async search(
    q: string,
    opts: { types?: string[]; limit?: number; filter?: ZenithSearchFilter; mode?: "text" | "semantic" } = {},
  ): Promise<{ results: ZenithSearchHit[]; total: number }> {
    return await RESTController.send("GET", "/zen/search", {
      query: { q, types: opts.types?.join(","), limit: opts.limit, filter: opts.filter, mode: opts.mode },
    });
  }

  /** Up to 5 suggestions for a search box; fewer than 2 characters gives none. */
  public static async suggest(q: string): Promise<{ label: string; type: string; objectId: string }[]> {
    const res = await RESTController.send("GET", "/zen/search/suggest", { query: { q } });
    return Array.isArray(res?.suggestions) ? res.suggestions : [];
  }
}
