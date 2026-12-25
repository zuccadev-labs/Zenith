/**
 * Search trait: one full-text search endpoint over several classes, ranked by score, plus searchbox
 * suggestions (`/zen/search`, `/zen/search/suggest`).
 *
 * Every read goes through the CRUD (`crud.listClass`), with the caller's context, so search never shows more
 * than `GET /classes/:className` would:
 * - the class must be defined in the schema and pass its CLP `find`; classes starting with `_` and the traits'
 *   closed collections are skipped for anyone but the master key;
 * - the read ACL is part of the database query (the CRUD's `withReadAcl`), so paging and the per-class cap see
 *   only readable records;
 * - `beforeFind`/`afterFind` triggers and API key scopes (`data:read` per class) apply as in `/classes`.
 *
 * The term becomes a case-insensitive `$regex` (escaped) on the class's searchable fields, so the database does
 * the matching; the score is computed on the rows it returns. A class is searched on its configured fields
 * (SEARCH_INDEX) and on its `String` fields from the schema.
 *
 * `mode=semantic` (VectorDB) is the master key's: the vector index does not carry ACLs, so a user falls back
 * to the text search.
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrors } from "../../core/errors.ts";
import {
  applyFilter,
  errRes,
  jsonRes,
  parseFilterParam,
  sortResults,
} from "../../core/trait-utils.ts";

/** Searchable fields of the classes searched when the caller names none. */
export const SEARCH_INDEX: Record<string, string[]> = {
  Contact: ["name", "email", "phone", "company", "title", "notes"],
  Lead: ["stage", "currency"],
  Deal: ["title", "pipeline", "stage"],
  Account: ["name", "email", "industry", "website"],
  Product: ["name", "sku", "description", "category"],
  Note: ["title", "bodyText"],
  Task: ["title", "body"],
  Employee: ["name", "email", "role", "department"],
};

/** The field shown by the suggestions, per class. */
const QUICK_FIELDS: Record<string, string> = {
  Contact: "name",
  Deal: "title",
  Lead: "stage",
  Account: "name",
  Product: "name",
};

const CLASS_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** Longest search term (it becomes a `$regex`, which the CRUD caps at 256 characters). */
export const MAX_TERM = 128;
/** Classes per search. */
export const MAX_TYPES = 20;
/** Searchable fields per class when they come from the schema. */
const MAX_SCHEMA_FIELDS = 10;
/** Rows read per class: the CRUD's own maximum page. */
export const PER_CLASS = 1000;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Search trait: full-text search over several classes, ranked by score, plus searchbox suggestions
 * (`/zen/search`, `/zen/search/suggest`). Every read goes through the CRUD with the caller's CLP
 * and ACL.
 *
 * @barrits-trait ZenithSearch
 * @barrits-summary ZenithSearch
 * @barrits-provides search_routes, search
 * @barrits-consumes crud, db
 * @barrits-tags uses:schema, uses:vectordb
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const SearchTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithSearch",
  provides: ["search_routes", "search"],
  consumes: ["crud", "db"],
  tags: ["uses:schema", "uses:vectordb"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Full-text search across classes through the CRUD (schema, CLP, read ACL, triggers), ranked by score; optional semantic search via VectorDB for the master key.",

  create: (deps: Record<string, any>) => {
    const crud = deps.traits["crud"];
    const schema = deps.traits["schema"];
    const vectordb = deps.traits["vectordb"];
    const MASTER = { master: true };

    /**
     * The fields to search in `className`: the configured ones (SEARCH_INDEX) plus its String fields in the
     * schema, so a project's own class with the same name as a configured one is searched on its own fields.
     */
    const fieldsOf = async (className: string): Promise<string[]> => {
      const def = await schema?.resolve?.(className).catch(() => null);
      const fromSchema = Object.entries(def?.fields ?? {})
        .filter(([k, f]: [string, any]) => f?.type === "String" && k !== "objectId")
        .map(([k]) => k)
        .slice(0, MAX_SCHEMA_FIELDS);
      return [...new Set([...(SEARCH_INDEX[className] ?? []), ...fromSchema])];
    };

    /**
     * Rows of `className` matching `where`, read as `ctx` through the CRUD. A class the caller may not read
     * (no schema, CLP, server class) contributes nothing: an error 403 is skipped, so a search over several
     * classes does not fail because one is closed, and does not say which.
     */
    const readAs = async (
      className: string,
      where: Record<string, any>,
      ctx: any,
      limit = PER_CLASS,
    ) => {
      try {
        const { results } = await crud.listClass(className, { where, limit }, ctx ?? MASTER);
        return results as Record<string, any>[];
      } catch (e) {
        if (e instanceof ZenithError && e.httpStatus === 403) return [];
        throw e;
      }
    };

    const checkTypes = (types: unknown): string[] | undefined => {
      if (types === undefined) return undefined;
      if (
        !Array.isArray(types) || types.length > MAX_TYPES ||
        !types.every((t) => typeof t === "string" && CLASS_NAME.test(t))
      ) {
        throw ZenithErrors.validationFailed(`types must be up to ${MAX_TYPES} class names.`);
      }
      return [...new Set(types as string[])];
    };

    const api = {
      /**
       * Text search as `ctx` (the master key when omitted). `types` names the classes (default: SEARCH_INDEX);
       * `filter` is a FilterGroup applied to the rows the caller may read.
       */
      async search(
        q: string,
        types?: string[],
        limit = 20,
        filter?: string,
        ctx: any = MASTER,
      ): Promise<{ results: any[]; total: number }> {
        const term = String(q ?? "").toLowerCase().trim();
        if (term.length > MAX_TERM) {
          throw ZenithErrors.validationFailed(`q must be at most ${MAX_TERM} characters.`);
        }
        const targets = checkTypes(types) ?? Object.keys(SEARCH_INDEX);
        const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20;
        const filterGroup = parseFilterParam(filter);
        const hits: Array<{ _type: string; _score: number; [key: string]: any }> = [];

        await Promise.all(targets.map(async (className) => {
          const fields = await fieldsOf(className);
          if (term && !fields.length) return;
          const where = term
            ? {
              $or: fields.map((f) => ({
                [f]: { $regex: escapeRegex(term), $options: "i" },
              })),
            }
            : {};
          for (const record of await readAs(className, where, ctx)) {
            if (filterGroup && !applyFilter(record, filterGroup)) continue;
            if (!term) {
              hits.push({ ...record, _type: className, _score: 1 });
              continue;
            }
            let score = 0;
            for (const field of fields) {
              const val = String(record[field] ?? "").toLowerCase();
              if (val === term) score += 100;
              else if (val.startsWith(term)) score += 60;
              else if (val.includes(term)) score += 30;
            }
            if (score > 0) hits.push({ ...record, _type: className, _score: score });
          }
        }));

        return { results: sortResults(hits, "-_score").slice(0, max), total: hits.length };
      },

      /** Semantic search (VectorDB) for the master key; anyone else, or without VectorDB, gets the text search. */
      async semanticSearch(
        q: string,
        types?: string[],
        limit = 10,
        ctx: any = MASTER,
      ): Promise<any> {
        if (!vectordb || !ctx?.master) return api.search(q, types, limit, undefined, ctx);
        try {
          return await vectordb.search("crm_insights", q, {
            topK: limit,
            filter: types ? { _type: { $in: types } } : undefined,
          });
        } catch {
          return api.search(q, types, limit, undefined, ctx);
        }
      },

      /** Up to 5 completions for a searchbox: records whose quick field starts with `q`, as `ctx` reads them. */
      async suggest(
        q: string,
        ctx: any = MASTER,
      ): Promise<{ suggestions: Array<{ label: string; type: string; objectId: string }> }> {
        const term = String(q ?? "").toLowerCase().trim();
        if (term.length < 2) return { suggestions: [] };
        if (term.length > MAX_TERM) {
          throw ZenithErrors.validationFailed(`q must be at most ${MAX_TERM} characters.`);
        }
        const suggestions: Array<{ label: string; type: string; objectId: string }> = [];
        await Promise.all(
          Object.entries(QUICK_FIELDS).map(async ([cls, field]) => {
            const where = { [field]: { $regex: `^${escapeRegex(term)}`, $options: "i" } };
            for (const r of await readAs(cls, where, ctx, 5)) {
              const val = String(r[field] ?? "");
              if (val.toLowerCase().startsWith(term)) {
                suggestions.push({ label: val, type: cls, objectId: r.objectId });
              }
            }
          }),
        );
        return { suggestions: suggestions.slice(0, 5) };
      },
    };

    const search_routes = [
      {
        // Users search what they can read through /classes; API keys per class (data:read), as /classes.
        access: "user" as const,
        scope: "per-operation" as const,
        method: "GET" as const,
        path: "/zen/search",
        readOnly: false,
        _openapi: {
          summary: "Búsqueda de texto completo en varias clases",
          description: "Con lo que quien llama puede leer por /classes.",
          tags: ["Search"],
          parameters: [
            { name: "q", in: "query", description: "Search term", schema: { type: "string" } },
            {
              name: "types",
              in: "query",
              description: "Classes to search, e.g. Contact,Deal,Note",
              schema: { type: "string" },
            },
            {
              name: "limit",
              in: "query",
              description: "Maximum results (default 20, at most 100)",
              schema: { type: "integer" },
            },
            {
              name: "filter",
              in: "query",
              description: "FilterGroup JSON for advanced filters",
              schema: { type: "string" },
            },
            {
              name: "mode",
              in: "query",
              description: "text|semantic (default: text; semantic is the master key's)",
              schema: { type: "string" },
            },
          ],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const url = new URL(req.url);
            const q = url.searchParams.get("q") ?? "";
            const types = url.searchParams.get("types")?.split(",").filter(Boolean);
            const limit = parseInt(url.searchParams.get("limit") ?? "20", 10);
            const filter = url.searchParams.get("filter") ?? undefined;
            const mode = url.searchParams.get("mode") ?? "text";
            const result = mode === "semantic"
              ? await api.semanticSearch(q, types, limit, ctx)
              : await api.search(q, types, limit, filter, ctx);
            return jsonRes(result);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        scope: "per-operation" as const,
        method: "GET" as const,
        path: "/zen/search/suggest",
        readOnly: false,
        _openapi: {
          summary: "Sugerencias de búsqueda",
          description: "Autocompletado de la caja de búsqueda, con lo que quien llama puede leer.",
          tags: ["Search"],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const q = new URL(req.url).searchParams.get("q") ?? "";
            return jsonRes(await api.suggest(q, ctx));
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    return { search_routes, search: api };
  },
});
