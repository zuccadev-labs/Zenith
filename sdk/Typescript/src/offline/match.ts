/**
 * A query over objects in memory, with the server's meaning: a scalar matches an array that holds it, a Pointer matches
 * by class and id, a date by its instant.
 */
import { ZenithError, ZenithErrorCode } from "../core/ZenithError.js";

type Doc = Record<string, any>;

/** The rows of another class, for `$inQuery` and `$notInQuery`. */
export type RowsOf = (className: string) => Doc[];

const isObject = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

const valueAt = (o: Doc, path: string): any =>
  path.split(".").reduce<any>((x, k) => (x === null || x === undefined ? undefined : x[k]), o);

/** Pointers and dates in one comparable form. */
function plain(v: any): any {
  if (v instanceof Date) return v.toISOString();
  if (!isObject(v)) return v;
  if (v.__type === "Date") return v.iso;
  if (typeof v.className === "string" && (v.objectId || v._localId)) return `${v.className}$${v.objectId ?? v._localId}`;
  return v;
}

function equal(a: any, b: any): boolean {
  const x = plain(a) ?? null;
  const y = plain(b) ?? null;
  if (x === y) return true;
  if (!x || !y || typeof x !== "object" || typeof y !== "object") return false;
  const keys = Object.keys(x);
  return Array.isArray(x) === Array.isArray(y) && keys.length === Object.keys(y).length &&
    keys.every((k) => equal(x[k], y[k]));
}

const holds = (field: any, v: any): boolean =>
  Array.isArray(field) && !Array.isArray(v) ? field.some((e) => equal(e, v)) : equal(field, v);

/** Negative, zero or positive; null when the two do not compare. */
function compare(a: any, b: any): number | null {
  const x = plain(a);
  const y = plain(b);
  if (typeof x !== typeof y || !["number", "string", "boolean"].includes(typeof x)) return null;
  return x < y ? -1 : x > y ? 1 : 0;
}

const unknown = (op: string) =>
  new ZenithError(ZenithErrorCode.INVALID_QUERY, `The local store cannot evaluate ${op}: ask the server.`);

const META = new Set([..."\\^$.|?*+()[]{}"]);

/**
 * The literal text of a `$regex`, or null if it is anything else: what LiveQuery accepts on the server
 * (`literalRegex` in its realtime piece). A pattern may come from a link or a search box, and JavaScript's engine can
 * take for ever on some; so only what `startsWith`, `endsWith` and `contains` build is matched here, without that
 * engine: text, escaped or in `\Q…\E`, with `^` and `$` at its ends.
 */
function literalRegex(src: string): { text: string; start: boolean; end: boolean } | null {
  if (src.length > 256) return null;
  let i = 0;
  let endAt = src.length;
  const start = src.startsWith("^");
  if (start) i = 1;
  let text = "";
  let end = false;
  while (i < endAt) {
    const c = src[i];
    if (c === "\\") {
      const n = src[i + 1];
      if (n === undefined) return null;
      if (n === "Q") {
        const close = src.indexOf("\\E", i + 2);
        const stop = close < 0 ? src.length : close;
        text += src.slice(i + 2, stop);
        i = close < 0 ? src.length : close + 2;
        continue;
      }
      if (n === "E") {
        i += 2; // a \E with no \Q open closes nothing (the SDKs write \E\\E\Q for a literal \E)
        continue;
      }
      if (/[A-Za-z0-9]/.test(n)) return null; // \d, \w, \b, \1…: classes, anchors and backreferences
      text += n;
      i += 2;
      continue;
    }
    if (c === "$" && i === endAt - 1) {
      end = true;
      endAt = i;
      break;
    }
    if (META.has(c)) return null;
    text += c;
    i++;
  }
  return { text, start, end };
}

function regex(source: any, options: any): (value: any) => boolean {
  const p = typeof source === "string" ? literalRegex(source) : null;
  if (!p) throw unknown("a $regex that is not literal text");
  if (!["", "i"].includes(options ?? "")) throw unknown(`$options "${options}"`);
  const fold = (s: string) => (options ? s.toLowerCase() : s);
  const text = fold(p.text);
  return (value) => {
    if (typeof value !== "string") return false;
    const v = fold(value);
    if (p.start && p.end) return v === text;
    return p.start ? v.startsWith(text) : p.end ? v.endsWith(text) : v.includes(text);
  };
}

function condition(field: any, cond: any, rowsOf: RowsOf): boolean {
  if (!isObject(cond) || !Object.keys(cond).some((k) => k.startsWith("$"))) return holds(field, cond);
  const some = (ok: (d: number) => boolean, v: any) =>
    (Array.isArray(field) ? field : [field]).some((e) => {
      const d = compare(e, v);
      return d !== null && ok(d);
    });
  const inQuery = (v: Doc) => {
    if (["limit", "skip", "order"].some((k) => k in v)) throw unknown("a subquery with limit, skip or order");
    return rowsOf(v.className).filter((r) => matches(r, v.where, rowsOf))
      .some((r) => holds(field, { className: v.className, objectId: r.objectId, _localId: r._localId }));
  };
  return Object.entries(cond).every(([op, v]) => {
    switch (op) {
      case "$eq": return holds(field, v);
      case "$ne": return !holds(field, v);
      case "$lt": return some((d) => d < 0, v);
      case "$lte": return some((d) => d <= 0, v);
      case "$gt": return some((d) => d > 0, v);
      case "$gte": return some((d) => d >= 0, v);
      case "$in": return v.some((x: any) => holds(field, x));
      case "$nin": return !v.some((x: any) => holds(field, x));
      case "$all": return Array.isArray(field) &&
        v.every((x: any) => isObject(x) && "$regex" in x ? field.some(regex(x.$regex, undefined)) : holds(field, x));
      case "$exists": return (field !== undefined) === v;
      case "$regex": return (Array.isArray(field) ? field : [field]).some(regex(v, cond.$options));
      case "$options": return true;
      case "$inQuery": return inQuery(v);
      case "$notInQuery": return !inQuery(v);
      default: throw unknown(op);
    }
  });
}

/** Whether `row` meets `where`. An operator that only the server knows throws 102. */
export function matches(row: Doc, where: Doc | undefined, rowsOf: RowsOf): boolean {
  return Object.entries(where ?? {}).every(([k, v]) => {
    if (k === "$or") return v.some((w: Doc) => matches(row, w, rowsOf));
    if (k === "$and") return v.every((w: Doc) => matches(row, w, rowsOf));
    if (k === "$nor") return !v.some((w: Doc) => matches(row, w, rowsOf));
    if (k.startsWith("$")) throw unknown(k);
    return condition(valueAt(row, k), v, rowsOf);
  });
}

/** Sorts by `-price,name`; an object without the field goes first, as in the server. */
export function sortBy(rows: Doc[], order: string | undefined): Doc[] {
  if (!order) return rows;
  const keys = order.split(",").map((k) => (k.startsWith("-") ? [k.slice(1), -1] as const : [k, 1] as const));
  return [...rows].sort((a, b) => {
    for (const [k, way] of keys) {
      const [x, y] = [valueAt(a, k) ?? null, valueAt(b, k) ?? null];
      const d = x === null || y === null ? Number(x !== null) - Number(y !== null) : compare(x, y) ?? 0;
      if (d) return d * way;
    }
    return 0;
  });
}

/** `row` with the fields of a save applied, operations included. Relations are the server's: left as they were. */
export function applyFields(row: Doc, fields: Doc): Doc {
  const out = { ...row };
  for (const [k, v] of Object.entries(fields)) {
    const list = Array.isArray(out[k]) ? out[k] : [];
    switch (isObject(v) ? v.__op : undefined) {
      case undefined: out[k] = v; break;
      case "Delete": delete out[k]; break;
      case "Increment": out[k] = (typeof out[k] === "number" ? out[k] : 0) + v.amount; break;
      case "Add": out[k] = [...list, ...v.objects]; break;
      case "AddUnique": out[k] = [...list, ...v.objects.filter((x: any) => !list.some((y: any) => equal(x, y)))]; break;
      case "Remove": out[k] = list.filter((x: any) => !v.objects.some((y: any) => equal(x, y))); break;
    }
  }
  return out;
}
