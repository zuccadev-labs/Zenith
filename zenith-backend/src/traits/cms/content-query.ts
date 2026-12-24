/**
 * @module @zenith/traits/cms/content-query
 *
 * The `where` and `order` of the public content API, turned into a database filter. Nothing the client writes reaches
 * the database as a path or an operator: each name must be a public, filterable field of the type as it is now, and
 * it becomes `pub.index.<language>.<field>`, which holds published values only. A draft, a private field or anything
 * else an entry stores cannot be named, and a private field answers exactly as one that does not exist.
 */
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import {
  checkValue,
  type CmsField,
  type CmsType,
  ENTRY_ID,
  instantOf,
  isFilterable,
} from "./content-model.ts";

type Doc = Record<string, unknown>;

export const MAX_PAGE = 100;
export const DEFAULT_PAGE = 20;
export const MAX_SKIP = 10_000;
const MAX_WHERE_CHARS = 8_192;
const MAX_CONDITIONS = 50;
const MAX_IN = 100;
const MAX_ORDER = 3;

const RANGE = new Set(["$gt", "$gte", "$lt", "$lte"]);
const LISTS = new Set(["$in", "$nin"]);
const RANGED = new Set(["String", "Number", "Date", "DateTime"]);
const MULTI = new Set(["MultiSelect", "Array", "Relation"]);
const REFERENCES = new Set(["Pointer", "Relation"]);

const bad = (m: string) => ZenithErrors.invalidQuery(m);
const unknownField = (type: CmsType, name: string) =>
  new ZenithError(
    ZenithErrorCode.INVALID_KEY_NAME,
    `${type.name}: cannot filter or order by ${JSON.stringify(name)}.`,
    400,
  );

/** Which of `ids` may be named: references to entries the reader cannot see match nothing. */
export type VisibleIds = (targetType: string, ids: string[]) => Promise<Set<string>>;

export function parseWhere(raw: string | null): Doc {
  if (raw === null || raw === "") return {};
  if (raw.length > MAX_WHERE_CHARS) throw bad(`where: at most ${MAX_WHERE_CHARS} characters.`);
  let where: unknown;
  try {
    where = JSON.parse(raw);
  } catch (_e) {
    throw bad("where must be JSON.");
  }
  if (!where || typeof where !== "object" || Array.isArray(where)) {
    throw bad("where must be a JSON object.");
  }
  return where as Doc;
}

/** The database filter of `where`. */
export async function publicFilter(
  type: CmsType,
  locale: string,
  where: Doc,
  visible: VisibleIds,
): Promise<Doc> {
  let left = MAX_CONDITIONS;

  const scalar = (f: CmsField, v: unknown): unknown => {
    // One item of a field that holds several.
    const one: CmsField = f.type === "MultiSelect"
      ? { ...f, type: "Select" }
      : f.type === "Array"
      ? { ...f, type: "String" }
      : f.type === "Relation"
      ? { ...f, type: "Pointer" }
      : f;
    if (v === null || v === undefined) {
      throw bad(`${f.name}: compare with a value, or use $exists.`);
    }
    return checkValue(one, v);
  };

  const fieldCondition = async (f: CmsField, cond: unknown): Promise<unknown> => {
    const ops = cond && typeof cond === "object" && !Array.isArray(cond) &&
        Object.keys(cond).some((k) => k.startsWith("$"))
      ? cond as Doc
      : { $eq: cond };
    const out: Doc = {};
    for (const [op, v] of Object.entries(ops)) {
      if (op === "$exists") {
        if (typeof v !== "boolean") throw bad(`${f.name}: $exists takes true or false.`);
        // A reference to an entry the reader cannot see would answer true here.
        if (REFERENCES.has(f.type)) throw bad(`${f.name}: $exists is not for references.`);
        out.$exists = v;
      } else if (RANGE.has(op)) {
        if (!RANGED.has(f.type)) throw bad(`${f.name}: ${op} is not for ${f.type}.`);
        out[op] = scalar(f, v);
      } else if (LISTS.has(op) || op === "$eq" || op === "$ne") {
        if (LISTS.has(op) && (!Array.isArray(v) || v.length > MAX_IN)) {
          throw bad(`${f.name}: ${op} takes a list of at most ${MAX_IN}.`);
        }
        let values = (LISTS.has(op) ? v as unknown[] : [v]).map((x) => scalar(f, x));
        if (REFERENCES.has(f.type)) {
          const seen = await visible(f.targetClass!, values as string[]);
          values = values.filter((x) => seen.has(x as string));
        }
        const list = op === "$eq" || op === "$in" ? "$in" : "$nin";
        if (out[list]) throw bad(`${f.name}: give one equality or list.`);
        out[list] = values;
      } else throw bad(`Operator ${JSON.stringify(op)} is not allowed.`);
    }
    return out;
  };

  const walk = async (w: unknown, depth: number): Promise<Doc> => {
    if (!w || typeof w !== "object" || Array.isArray(w)) throw bad("where must be a JSON object.");
    if (depth > 3) throw bad("where is nested too deeply.");
    const all: Doc[] = [];
    for (const [k, v] of Object.entries(w as Doc)) {
      if (--left < 0) throw bad(`where: at most ${MAX_CONDITIONS} conditions.`);
      if (k === "$or" || k === "$and") {
        if (!Array.isArray(v) || !v.length || v.length > 10) throw bad(`${k} takes 1 to 10.`);
        const parts: Doc[] = [];
        for (const x of v) parts.push(await walk(x, depth + 1));
        all.push({ [k]: parts });
        continue;
      }
      if (k === "objectId") {
        const ids = typeof v === "string" ? [v] : (v as Doc | null)?.$in;
        if (
          !Array.isArray(ids) || ids.length > MAX_IN ||
          !ids.every((x) => typeof x === "string" && ENTRY_ID.test(x))
        ) throw bad("objectId: an id, or { $in: [ids] }.");
        all.push({ objectId: { $in: ids } });
        continue;
      }
      if (k === "publishedAt") {
        const out: Doc = {};
        for (const [op, x] of Object.entries((v ?? {}) as Doc)) {
          const at = instantOf(x);
          if (!RANGE.has(op) || !at) throw bad("publishedAt: $gt, $gte, $lt or $lte an ISO date.");
          out[op] = at;
        }
        if (!Object.keys(out).length) throw bad("publishedAt: $gt, $gte, $lt or $lte.");
        all.push({ publishedAt: out });
        continue;
      }
      const f = type.fields.find((x) => x.name === k);
      if (!f || !isFilterable(f)) throw unknownField(type, k);
      all.push({ [`pub.index.${locale}.${f.name}`]: await fieldCondition(f, v) });
    }
    return all.length === 1 ? all[0] : all.length ? { $and: all } : {};
  };
  return await walk(where, 0);
}

/** The database order of `order` (`-publishedAt,title`); newest first by default. */
export function publicOrder(type: CmsType, locale: string, order: string | null): string {
  if (!order) return "-publishedAt,objectId";
  const keys = order.split(",");
  if (keys.length > MAX_ORDER) throw bad(`order: at most ${MAX_ORDER} fields.`);
  const out = keys.map((k) => {
    const desc = k.startsWith("-") ? "-" : "";
    const name = desc ? k.slice(1) : k;
    if (name === "publishedAt") return `${desc}publishedAt`;
    const f = type.fields.find((x) => x.name === name);
    if (!f || !isFilterable(f)) throw unknownField(type, name);
    // An order by reference would tell apart the ids of entries nobody can see.
    if (MULTI.has(f.type) || REFERENCES.has(f.type)) throw bad(`order: not by ${f.type}.`);
    return `${desc}pub.index.${locale}.${f.name}`;
  });
  return [...out, "objectId"].join(",");
}

export function pageOf(q: URLSearchParams): { limit: number; skip: number } {
  const num = (name: string, fallback: number, min: number, max: number) => {
    const raw = q.get(name);
    if (raw === null || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw bad(`${name}: ${min} to ${max}.`);
    return n;
  };
  return { limit: num("limit", DEFAULT_PAGE, 1, MAX_PAGE), skip: num("skip", 0, 0, MAX_SKIP) };
}
