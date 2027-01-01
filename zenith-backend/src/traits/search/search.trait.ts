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
 * `mode=semantic` searches by meaning the classes of `search.semantic`, and the classes of `search.opensearch` find their
 * words in OpenSearch instead of the database. Those indexes (search-index.ts) only propose objects: they are read
 * through the CRUD like the rest, so the same rules hold.
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import {
  applyFilter,
  errRes,
  jsonObject,
  jsonRes,
  parseFilterParam,
  sortResults,
} from "../../core/trait-utils.ts";

import type { SearchAdapter } from "../../core/types.ts";
import {
  describeAnswers,
  describeBodies,
  listOf,
  object,
  results,
  stored,
} from "../../core/openapi-body.ts";
import { callerOf } from "../rest/crud.trait.ts";
import { classProtectedFields } from "../rest/protected-fields.ts";
import type { VectorDBApi } from "../vectordb/vectordb.trait.ts";
import { openSearchEngine, semanticEngine } from "./engines.ts";
import { searchIndexer, type SearchIndexerOptions } from "./search-index.ts";

/** Configuration of the search piece (`search` in zen.config.ts). */
export interface SearchConfig {
  /** Classes also searched by meaning (`mode=semantic`): the vectordb piece, with an embedder. */
  readonly semantic?: {
    readonly classes: readonly string[];
    /** Searches by meaning of each user or API key per minute, 20 by default: each one pays for an embedding. */
    readonly perUserPerMinute?: number;
  };
  /** Classes whose words are searched in OpenSearch, with typos and beginnings of words. */
  readonly opensearch?: {
    /** `https://search.example.com:9200`; `ZENITH_OPENSEARCH_USERNAME` and `_PASSWORD` in the environment. */
    readonly url: string;
    readonly classes: readonly string[];
    /** Start of the indexes' names (`zenith-<appId>` by default). */
    readonly indexPrefix?: string;
    /** Wait for each answer (30 seconds by default). */
    readonly timeoutMs?: number;
  };
}

/** Searches by meaning per caller and minute, unless `search.semantic.perUserPerMinute` says another number. */
const DEFAULT_PER_MINUTE = 20;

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

/** Longest question of a search by meaning. */
const MAX_QUESTION = 2000;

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
 * @barrits-tags uses:schema, uses:vectordb, uses:search-engine, uses:ratelimit, uses:events
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const SearchTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithSearch",
  provides: ["search_routes", "search"],
  consumes: ["crud", "db"],
  tags: ["uses:schema", "uses:vectordb", "uses:search-engine", "uses:ratelimit", "uses:events"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Full-text search across classes through the CRUD (schema, CLP, read ACL, triggers), ranked by score; optionally by meaning (vectordb) and with OpenSearch.",

  create: (deps: Record<string, any>) => {
    const crud = deps.traits["crud"];
    const schema = deps.traits["schema"];
    const vectordb = deps.traits["vectordb"] as VectorDBApi | undefined;
    const MASTER = { master: true };
    let semantic:
      | { classes: readonly string[]; perMinute: number; engine: ReturnType<typeof semanticEngine> }
      | null = null;
    let words: { classes: readonly string[]; engine: ReturnType<typeof openSearchEngine> } | null =
      null;
    let indexer: ReturnType<typeof searchIndexer> | null = null;

    /**
     * The fields to search in `className`: the configured ones (SEARCH_INDEX) plus its String fields in the
     * schema, so a project's own class with the same name as a configured one is searched on its own fields. Without
     * the encrypted ones, which no text matches, nor the ones protected from `ctx`, which its query could not name.
     */
    const fieldsOf = async (className: string, ctx: any): Promise<string[]> => {
      const def = await schema?.resolve?.(className).catch(() => null);
      const hidden = new Set(classProtectedFields(def?.clp, callerOf(ctx ?? MASTER)));
      const fromSchema = Object.entries(def?.fields ?? {})
        .filter(([k, f]: [string, any]) => f?.type === "String" && k !== "objectId")
        .map(([k]) => k)
        .slice(0, MAX_SCHEMA_FIELDS);
      return [...new Set([...(SEARCH_INDEX[className] ?? []), ...fromSchema])]
        .filter((f) => !hidden.has(f) && def?.fields?.[f]?.sensitive !== true);
    };

    /** The fields of {@link fieldsOf} that may leave the database: none protected from anybody. */
    const indexedFieldsOf = async (className: string): Promise<string[]> => {
      const def = await schema?.resolve?.(className);
      const hidden = new Set(
        Object.values(def?.clp?.protectedFields ?? {}).flat() as string[],
      );
      return (await fieldsOf(className, MASTER)).filter((f) => !hidden.has(f));
    };

    /** The objects an index proposed, read as `ctx` and best first, with a score out of `top`. */
    const readCandidates = async (
      className: string,
      candidates: Array<{ id: string; score: number }>,
      ctx: any,
      scoreOf: (score: number) => number,
    ) => {
      if (!candidates.length) return [];
      const scores = new Map(candidates.map((c) => [c.id, c.score]));
      const rows = await readAs(className, { objectId: { $in: [...scores.keys()] } }, ctx);
      return rows.map((r) => ({
        ...r,
        _type: className,
        _score: scoreOf(scores.get(r.objectId)!),
      }));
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
          if (term && words?.classes.includes(className)) {
            const fields = await indexedFieldsOf(className);
            if (!fields.length) return;
            const found = await words.engine.find(
              className,
              term,
              fields,
              PER_CLASS,
              callerOf(ctx),
            );
            const top = Math.max(...found.map((c) => c.score));
            // Out of 100, as the scores below: those of OpenSearch have no fixed scale.
            const rows = await readCandidates(className, found, ctx, (s) => 100 * s / top);
            hits.push(...rows.filter((r) => !filterGroup || applyFilter(r, filterGroup)));
            return;
          }
          const fields = await fieldsOf(className, ctx);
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

      /** The classes searched by meaning (`search.semantic`). */
      semanticClasses: (): readonly string[] => semantic?.classes ?? [],

      /** The objects closest in meaning to `q`, as `ctx` reads them, in the classes of `search.semantic`. */
      async semanticSearch(
        q: string,
        types?: string[],
        limit = 10,
        ctx: any = MASTER,
        filter?: string,
      ): Promise<{ results: any[]; total: number }> {
        if (!semantic || !vectordb) {
          throw new ZenithError(
            ZenithErrorCode.MISSING_PROVIDER,
            "Search by meaning is not configured (search.semantic in zen.config.ts).",
            501,
          );
        }
        const { classes, engine } = semantic;
        const targets = checkTypes(types) ?? classes;
        const other = targets.find((t) => !classes.includes(t));
        if (other) {
          throw ZenithErrors.validationFailed(
            `${other} is not searched by meaning; these are: ${classes.join(", ")}.`,
          );
        }
        const text = String(q ?? "").trim();
        if (!text || text.length > MAX_QUESTION) {
          throw ZenithErrors.validationFailed(`q: a text of at most ${MAX_QUESTION} characters.`);
        }
        const max = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 10;
        const filterGroup = parseFilterParam(filter);
        const who = callerOf(ctx);
        if (!who.master) {
          const caller = who.user
            ? `user:${who.user.objectId}`
            : ctx?.apiKey?.id
            ? `key:${ctx.apiKey.id}`
            : "nobody";
          const limited = await deps.traits["ratelimit"]?.limit(
            `semantic:${caller}`,
            semantic.perMinute,
            60_000,
          );
          if (limited && !limited.allowed) throw ZenithErrors.rateLimited();
        }
        const vector = await vectordb.embed(text);
        const found = await Promise.all(targets.map(async (className) =>
          // More than asked: some may be gone, or closed to the caller since they were indexed.
          await readCandidates(
            className,
            await engine.find(className, vector, filterGroup ? 500 : max * 3, who),
            ctx,
            (s) => s,
          )
        ));
        const hits = found.flat().filter((r) => !filterGroup || applyFilter(r, filterGroup));
        const results = sortResults(hits, "-_score").slice(0, max);
        return { results, total: results.length };
      },

      /** Sets where the classes are indexed; called at boot. */
      configure(config: SearchConfig | undefined, app: { appId: string }) {
        const checked = (option: string, classes: unknown): string[] => {
          const ok = Array.isArray(classes) && classes.length &&
            classes.every((c) => typeof c === "string" && CLASS_NAME.test(c)) &&
            new Set(classes.map((c) => c.toLowerCase())).size === classes.length;
          if (!ok) throw new Error(`${option}.classes: a list of class names, each one once.`);
          return classes as string[];
        };
        const engines: SearchIndexerOptions["engines"] = {};
        if (config?.semantic) {
          const classes = checked("search.semantic", config.semantic.classes);
          if (!vectordb) {
            throw new Error("search.semantic needs the vectordb piece (features.vectordb).");
          }
          const perMinute = config.semantic.perUserPerMinute ?? DEFAULT_PER_MINUTE;
          if (!Number.isInteger(perMinute) || perMinute < 1) {
            throw new Error("search.semantic.perUserPerMinute: a positive integer.");
          }
          semantic = { classes, perMinute, engine: semanticEngine(vectordb) };
          engines.semantic = semantic;
        }
        if (config?.opensearch) {
          const classes = checked("search.opensearch", config.opensearch.classes);
          const adapter = deps.traits["search-engine"] as SearchAdapter | undefined;
          if (!adapter) {
            throw new Error(
              "search.opensearch needs the search.opensearch piece (features.ecommerce).",
            );
          }
          const prefix = config.opensearch.indexPrefix ??
            `zenith-${app.appId.replace(/[^A-Za-z0-9_-]/g, "-")}`;
          words = { classes, engine: openSearchEngine(adapter, prefix) };
          engines.opensearch = words;
        }
        const db = deps.traits["db"];
        indexer = searchIndexer({ db, engines, fieldsOf: indexedFieldsOf });
        for (const cls of new Set([...semantic?.classes ?? [], ...words?.classes ?? []])) {
          deps.traits["events"]?.on?.(`${cls}.deleted`, (o: { objectId?: string }) =>
            o?.objectId &&
            indexer!.removed(cls, o.objectId).catch((e) =>
              // The daily pass takes it out.
              console.warn(`[search] ${cls} ${o.objectId} still indexed: ${(e as Error).message}`)
            ));
        }
      },
      startBackground: () => indexer?.start(),
      stopBackground: () => indexer?.stop(),
      /** The state of each index. */
      indexes: async () => await indexer?.status() ?? [],
      /** Indexes a class (all without one) again from nothing. */
      rebuild: async (className?: string) => await indexer?.rebuild(className) ?? [],
      /** Takes deleted objects out of the indexes now, not in the daily pass. */
      sweepSoon: async () => await indexer?.sweepSoon(),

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
              description:
                "text|semantic (default: text; semantic, by meaning, on the classes of search.semantic)",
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
              ? await api.semanticSearch(q, types, limit, ctx, filter)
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
      {
        access: "master" as const,
        method: "GET" as const,
        path: "/zen/search/indexes",
        readOnly: true,
        _openapi: { summary: "Estado de los índices de búsqueda", tags: ["Search"] },
        handler: async () => {
          try {
            return jsonRes({ results: await api.indexes() });
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "master" as const,
        method: "POST" as const,
        path: "/zen/search/indexes/rebuild",
        _openapi: {
          summary: "Rehace los índices de búsqueda",
          description: "`className` limita a una clase. Hasta que termina, faltan resultados.",
          tags: ["Search"],
        },
        handler: async (req: Request) => {
          try {
            const { className } = await jsonObject(req);
            const rebuilding = await api.rebuild(className);
            if (!rebuilding.length) throw ZenithErrors.notFound("SearchIndex", className);
            return jsonRes({ rebuilding }, 202);
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    describeBodies(search_routes, {
      "POST /zen/search/indexes/rebuild": object({ className: "string Sin ella, todas" }),
    });

    describeAnswers(search_routes, {
      "GET /zen/search": results(
        stored({}, { _type: "string! Su clase", _score: "number!" }),
        { total: "integer!" },
      ),
      "GET /zen/search/suggest": object({
        suggestions: listOf(object({ label: "string!", type: "string!", objectId: "string!" })),
      }, { required: ["suggestions"] }),
      "GET /zen/search/indexes": results(object({
        name: "string!",
        className: "string!",
        objects: "integer!",
        upToDateAt: "date?!",
        rebuilding: "boolean!",
      })),
      "POST /zen/search/indexes/rebuild": { 202: object({ rebuilding: "string[]!" }) },
    });

    return { search_routes, search: api };
  },
});
