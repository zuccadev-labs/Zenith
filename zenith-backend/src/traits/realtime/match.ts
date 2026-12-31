/**
 * @module @zenith/traits/realtime/match
 *
 * Whether one object matches a Parse `where`, in memory. LiveQuery asks it for every write: the object before and
 * after the change decide between create, enter, update, leave and delete. Pure functions.
 *
 * It understands what `clientWhere` (rest/crud.guard.ts) lets a client send, except `$text`, which
 * {@link liveQueryWhere} refuses: equality (a scalar also matches an array that contains it, a Pointer matches by
 * class and id, a Date by instant), `$eq $ne $lt $lte $gt $gte $in $nin $all $containedBy $exists`, the geo operators,
 * `$regex` as literal text (with `$options: "i"`), dotted paths and `$or $and $nor`.
 */
import {
  containedByOf,
  geoCondition,
  GeoQueryError,
  inRing,
  intersectsOf,
  isAllRegex,
  isGeoOperator,
  isGeoPoint,
  isPolygon,
  isRelativeTime,
  relativeTimeOf,
} from "../../adapters/database/parse-values.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";

type Doc = Record<string, unknown>;

/** Longest `$regex` a subscription may carry. */
const MAX_REGEX_SOURCE = 256;

/** Longest string a `$regex` is matched against: it runs in the server process, once per event and subscriber. */
const MAX_REGEX_INPUT = 1_000;

/** A `$regex` LiveQuery accepts: literal text, optionally anchored at the start and at the end. */
export interface LiteralPattern {
  readonly text: string;
  readonly start: boolean;
  readonly end: boolean;
}

const META = new Set([..."\\^$.|?*+()[]{}"]);

/**
 * The literal text of a client `$regex`, or null if it is anything else. LiveQuery evaluates `$regex` in the server
 * process for every write, and V8's engine backtracks: a source that looks harmless can still take exponential or
 * high polynomial time (`a*a*a*a*b` against a run of `a`). Rather than guess which patterns are safe, only the ones
 * the Parse SDKs build for `startsWith`, `endsWith` and `contains` are accepted, and they are matched without a
 * regular expression engine, in linear time:
 *
 * - an optional `^` at the start and `$` at the end;
 * - in between, characters that are not metacharacters, metacharacters escaped with a backslash, and `\Q…\E`
 *   blocks (how the SDKs quote text, with `\E` itself written as `\E\\E\Q`).
 *
 * Anything else (character classes, quantifiers, alternation, groups, `\d` and other escapes of letters) is null.
 */
export function literalRegex(src: string): LiteralPattern | null {
  if (src.length > MAX_REGEX_SOURCE) return null;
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

/**
 * Whether a client `$regex` is accepted by LiveQuery: see {@link literalRegex}. Kept for callers of the old name.
 */
export function safeRegexSource(src: string): boolean {
  return literalRegex(src) !== null;
}

/** `$options` LiveQuery accepts with a `$regex`: none, or `i`. */
const safeOptions = (o: unknown): boolean =>
  o === undefined || o === "" || (typeof o === "string" && /^i?$/.test(o));

/** Whether `value` matches a literal pattern, in linear time. */
function matchesLiteral(value: string, p: LiteralPattern, insensitive: boolean): boolean {
  const v = insensitive ? value.toLowerCase() : value;
  const t = insensitive ? p.text.toLowerCase() : p.text;
  if (p.start && p.end) return v === t;
  if (p.start) return v.startsWith(t);
  if (p.end) return v.endsWith(t);
  return v.includes(t);
}

/** Throws if `where` uses an operator LiveQuery cannot evaluate in memory (`$text`: 102), or one with a bad value. */
export function liveQueryWhere(where: Doc): Doc {
  const walk = (v: unknown, depth: number): void => {
    if (depth > 16 || !v || typeof v !== "object") return;
    try {
      geoCondition(v);
    } catch (e) {
      if (!(e instanceof GeoQueryError)) throw e;
      throw new ZenithError(ZenithErrorCode.INVALID_QUERY, e.message);
    }
    for (const [k, x] of Object.entries(v as Doc)) {
      if (k === "$containedBy") containedByOf(x);
      if (k === "$geoIntersects") intersectsOf(x);
      if (k === "$text") {
        throw new ZenithError(
          ZenithErrorCode.INVALID_QUERY,
          `LiveQuery does not support ${k}.`,
        );
      }
      if (k === "$regex" && (typeof x !== "string" || !safeRegexSource(x))) {
        throw new ZenithError(
          ZenithErrorCode.INVALID_QUERY,
          `LiveQuery $regex must be literal text of at most ${MAX_REGEX_SOURCE} characters, optionally anchored with ^ and $ (startsWith, endsWith, contains).`,
        );
      }
      if (k === "$options" && !safeOptions(x)) {
        throw new ZenithError(ZenithErrorCode.INVALID_QUERY, `LiveQuery $options may only be "i".`);
      }
      walk(x, depth + 1);
    }
  };
  walk(where, 0);
  return where;
}

function pathValue(obj: Doc, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    // Read only, never written; own properties only, so `__proto__` or `constructor` in a path reach nothing.
    if (!Object.hasOwn(cur, part)) return undefined;
    // nosemgrep: javascript.lang.security.audit.prototype-pollution.prototype-pollution-loop.prototype-pollution-loop
    cur = (cur as Doc)[part];
  }
  return cur;
}

/** A comparable form: Dates become milliseconds, Pointers `Class$id`, other values stay. */
function norm(v: unknown): unknown {
  if (v instanceof Date) return v.getTime();
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Doc;
    if (o.__type === "Date" && typeof o.iso === "string") return Date.parse(o.iso);
    if ((o.__type === "Pointer" || o.__type === "Object") && typeof o.objectId === "string") {
      return `${o.className}$${o.objectId}`;
    }
    if (typeof o.className === "string" && typeof o.objectId === "string" && !o.__type) {
      return `${o.className}$${o.objectId}`;
    }
  }
  return v;
}

function equal(a: unknown, b: unknown): boolean {
  const x = norm(a), y = norm(b);
  if (x === y) return true;
  if (x === null || x === undefined || y === null || y === undefined) {
    return (x ?? null) === (y ?? null);
  }
  if (typeof x === "object" || typeof y === "object") {
    return JSON.stringify(x) === JSON.stringify(y);
  }
  // A stored ISO string against a Date in the query.
  if (typeof x === "string" && typeof y === "number") return Date.parse(x) === y;
  if (typeof x === "number" && typeof y === "string") return x === Date.parse(y);
  return false;
}

/** The field equals `v`, or is an array with an element equal to `v` (MongoDB semantics). */
function holds(field: unknown, v: unknown): boolean {
  if (Array.isArray(field) && !Array.isArray(v)) return field.some((e) => equal(e, v));
  return equal(field, v);
}

function compare(a: unknown, b: unknown): number | null {
  let x = norm(a), y = norm(b);
  if (typeof x === "string" && typeof y === "number") x = Date.parse(x);
  if (typeof x === "number" && typeof y === "string") y = Date.parse(y);
  if (typeof x === "number" && typeof y === "number" && !Number.isNaN(x) && !Number.isNaN(y)) {
    return x - y;
  }
  if (typeof x === "string" && typeof y === "string") return x < y ? -1 : x > y ? 1 : 0;
  return null;
}

function condition(field: unknown, cond: unknown): boolean {
  const isOps = cond && typeof cond === "object" && !Array.isArray(cond) &&
    Object.keys(cond as Doc).some((k) => k.startsWith("$"));
  if (!isOps) return holds(field, cond);
  const c = cond as Doc;
  const near = geoCondition(c);
  if (near && !(isGeoPoint(field) && near.test([field.longitude, field.latitude]))) return false;
  for (const [op, v] of Object.entries(c)) {
    if (isGeoOperator(op)) {
      if (!near) return false; // a distance without its $nearSphere
      continue;
    }
    switch (op) {
      case "$containedBy":
        // As the database: it also holds for a field that is missing or is not an array.
        if (
          Array.isArray(field) && !field.every((e) => containedByOf(v).some((x) => equal(e, x)))
        ) {
          return false;
        }
        break;
      case "$geoIntersects":
        if (
          !isPolygon(field) ||
          !inRing(intersectsOf(v), field.coordinates.map(([lat, lng]) => [lng, lat]))
        ) return false;
        break;
      case "$eq":
        if (!holds(field, v)) return false;
        break;
      case "$ne":
        if (holds(field, v)) return false;
        break;
      case "$lt":
      case "$lte":
      case "$gt":
      case "$gte": {
        const values = Array.isArray(field) ? field : [field];
        const limit = isRelativeTime(v) ? relativeTimeOf(v).getTime() : v;
        const ok = values.some((e) => {
          const d = compare(e, limit);
          if (d === null) return false;
          return op === "$lt" ? d < 0 : op === "$lte" ? d <= 0 : op === "$gt" ? d > 0 : d >= 0;
        });
        if (!ok) return false;
        break;
      }
      case "$in":
        if (!Array.isArray(v) || !v.some((x) => holds(field, x))) return false;
        break;
      case "$nin":
        if (Array.isArray(v) && v.some((x) => holds(field, x))) return false;
        break;
      case "$all":
        if (!Array.isArray(field) || !Array.isArray(v)) return false;
        if (isAllRegex(v)) {
          if (!v.every((x) => condition(field, x))) return false;
          break;
        }
        if (!v.every((x) => field.some((e) => equal(e, x)))) return false;
        break;
      case "$exists":
        if ((field !== undefined) !== (v === true)) return false;
        break;
      case "$regex": {
        if (typeof v !== "string" || !safeOptions(c.$options)) return false;
        const pattern = literalRegex(v);
        if (!pattern) return false;
        const insensitive = c.$options === "i";
        const values = Array.isArray(field) ? field : [field];
        if (
          !values.some((e) =>
            typeof e === "string" && e.length <= MAX_REGEX_INPUT &&
            matchesLiteral(e, pattern, insensitive)
          )
        ) return false;
        break;
      }
      case "$options":
        break;
      default:
        // An operator this matcher does not know never matches: better no event than a wrong one.
        return false;
    }
  }
  return true;
}

/** Whether `obj` matches `where`. An empty `where` matches everything. */
export function matchesWhere(obj: Doc, where: Doc | undefined, depth = 0): boolean {
  if (!where) return true;
  if (depth > 16) return false;
  for (const [k, v] of Object.entries(where)) {
    if (k === "$or") {
      if (!Array.isArray(v) || !v.some((w) => matchesWhere(obj, w as Doc, depth + 1))) return false;
    } else if (k === "$and") {
      if (!Array.isArray(v) || !v.every((w) => matchesWhere(obj, w as Doc, depth + 1))) {
        return false;
      }
    } else if (k === "$nor") {
      if (!Array.isArray(v) || v.some((w) => matchesWhere(obj, w as Doc, depth + 1))) return false;
    } else if (k.startsWith("$")) {
      return false;
    } else if (!condition(pathValue(obj, k), v)) {
      return false;
    }
  }
  return true;
}
