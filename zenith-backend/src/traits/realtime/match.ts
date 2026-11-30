/**
 * @module @zenith/traits/realtime/match
 *
 * Whether one object matches a Parse `where`, in memory. LiveQuery asks it for every write: the object before and
 * after the change decide between create, enter, update, leave and delete. Pure functions.
 *
 * It understands what `clientWhere` (rest/crud.guard.ts) lets a client send, except the geo operators, which
 * {@link liveQueryWhere} refuses: equality (a scalar also matches an array that contains it, a Pointer matches by
 * class and id, a Date by instant), `$eq $ne $lt $lte $gt $gte $in $nin $all $exists $regex $options`, dotted paths
 * and `$or $and $nor`.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";

type Doc = Record<string, unknown>;

const GEO = new Set([
  "$nearSphere",
  "$maxDistanceInMiles",
  "$maxDistanceInKilometers",
  "$maxDistanceInRadians",
  "$within",
]);

/** Longest `$regex` a subscription may carry. */
const MAX_REGEX_SOURCE = 256;

/**
 * Whether a client `$regex` is safe to run in the server process. V8's engine backtracks, so a pattern with a
 * quantified group that itself holds a quantifier (`(a+)+`, `(a|aa)*`) or a backreference can take exponential
 * time on a short string. Those are refused at subscribe time, together with anything longer than
 * {@link MAX_REGEX_SOURCE}; what remains runs in linear or low polynomial time on inputs of at most
 * {@link MAX_REGEX_INPUT} characters.
 */
export function safeRegexSource(src: string): boolean {
  if (src.length > MAX_REGEX_SOURCE) return false;
  if (/\\[1-9]|\\k</.test(src)) return false;
  // A group closed by ")" and followed by a quantifier, whose body holds a quantifier or an alternation.
  const stack: { quantified: boolean; alternation: boolean }[] = [];
  let quantifiedInside = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "[") {
      const end = src.indexOf("]", i + 1);
      if (end < 0) return false;
      i = end;
      continue;
    }
    if (c === "(") {
      stack.push({ quantified: quantifiedInside, alternation: false });
      quantifiedInside = false;
      continue;
    }
    if (c === "|" && stack.length > 0) stack[stack.length - 1].alternation = true;
    if (c === ")") {
      const group = stack.pop();
      if (!group) return false;
      const next = src[i + 1];
      const groupQuantified = next === "*" || next === "+" || next === "?" || next === "{";
      if (groupQuantified && (quantifiedInside || group.alternation)) return false;
      quantifiedInside = group.quantified || quantifiedInside || groupQuantified;
      continue;
    }
    if (c === "*" || c === "+" || c === "{") quantifiedInside = true;
  }
  return stack.length === 0;
}

/** Longest string a `$regex` is run against: the expression runs in the server process, once per event. */
const MAX_REGEX_INPUT = 10_000;

/** Throws 102 if `where` uses an operator LiveQuery cannot evaluate in memory (the geo ones). */
export function liveQueryWhere(where: Doc): Doc {
  const walk = (v: unknown, depth: number): void => {
    if (depth > 16 || !v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v as Doc)) {
      if (GEO.has(k)) {
        throw new ZenithError(
          ZenithErrorCode.INVALID_QUERY,
          `LiveQuery does not support ${k}.`,
        );
      }
      if (k === "$regex" && (typeof x !== "string" || !safeRegexSource(x))) {
        throw new ZenithError(
          ZenithErrorCode.INVALID_QUERY,
          `LiveQuery $regex must be at most ${MAX_REGEX_SOURCE} characters, without backreferences or nested quantifiers.`,
        );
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

function regexOf(pattern: string, options: unknown): RegExp | null {
  let flags = "";
  let src = pattern;
  for (const f of typeof options === "string" ? options : "") {
    if (f === "i" || f === "m" || f === "s") flags += f;
    if (f === "x") src = src.replace(/\\\s|\s+/g, (m) => (m.startsWith("\\") ? m : ""));
  }
  if (!safeRegexSource(src)) return null;
  try {
    // The source passed safeRegexSource: no backreferences, no nested quantifiers, at most 256 characters.
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
    return new RegExp(src, flags);
  } catch {
    return null;
  }
}

function condition(field: unknown, cond: unknown): boolean {
  const isOps = cond && typeof cond === "object" && !Array.isArray(cond) &&
    Object.keys(cond as Doc).some((k) => k.startsWith("$"));
  if (!isOps) return holds(field, cond);
  const c = cond as Doc;
  for (const [op, v] of Object.entries(c)) {
    switch (op) {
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
        const ok = values.some((e) => {
          const d = compare(e, v);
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
        if (!v.every((x) => field.some((e) => equal(e, x)))) return false;
        break;
      case "$exists":
        if ((field !== undefined) !== (v === true)) return false;
        break;
      case "$regex": {
        if (typeof v !== "string") return false;
        const re = regexOf(v, c.$options);
        if (!re) return false;
        const values = Array.isArray(field) ? field : [field];
        if (
          !values.some((e) => typeof e === "string" && e.length <= MAX_REGEX_INPUT && re.test(e))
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
