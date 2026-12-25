/**
 * The payload filter of a vector search (`VectorSearchOptions.filter`), read once for every engine: `key: value` is
 * equality, `key: [a, b]` any of them, `key: { $gte, $gt, $lte, $lt }` a range; all must hold, and a payload field
 * that is an array matches by any of its elements. Anything else is refused: a condition dropped in silence would
 * return points the caller asked to leave out.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";

/** A value a filter compares with. */
export type FilterScalar = string | number | boolean;

/** The bounds of a range condition. */
export type FilterRange = Partial<Record<"gte" | "gt" | "lte" | "lt", number>>;

/** One condition of a filter. */
export type VectorCondition =
  | { field: string; any: FilterScalar[] }
  | { field: string; range: FilterRange };

const FIELD = /^[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)*$/;
const RANGE_OPS = { $gte: "gte", $gt: "gt", $lte: "lte", $lt: "lt" } as const;

const refuse = (msg: string) => new ZenithError(ZenithErrorCode.INVALID_QUERY, `filter: ${msg}`);
const isScalar = (v: unknown): v is FilterScalar =>
  typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));

/** The conditions of `filter`; throws 102 on a field name, value or operator no engine can run. */
export function vectorConditions(filter: Record<string, unknown> | undefined): VectorCondition[] {
  return Object.entries(filter ?? {}).map(([field, value]) => {
    if (!FIELD.test(field)) throw refuse(`${JSON.stringify(field)} is not a field name.`);
    if (isScalar(value)) return { field, any: [value] };
    if (Array.isArray(value)) {
      if (!value.every(isScalar)) {
        throw refuse(`${field}: a list takes strings, numbers, booleans.`);
      }
      return { field, any: value };
    }
    const ops = value && typeof value === "object" ? Object.entries(value) : [];
    if (!ops.length) throw refuse(`${field}: a value, a list or a range.`);
    const range: FilterRange = {};
    for (const [op, bound] of ops) {
      if (!Object.hasOwn(RANGE_OPS, op) || typeof bound !== "number" || !Number.isFinite(bound)) {
        throw refuse(`${field}: ranges take $gte, $gt, $lte and $lt with numbers.`);
      }
      range[RANGE_OPS[op as keyof typeof RANGE_OPS]] = bound;
    }
    return { field, range };
  });
}

/** Whether a higher score is closer: not with Euclid, whose score is the distance. */
export const higherIsCloser = (distance: string | undefined): boolean => distance !== "Euclid";

/**
 * A UUID derived from `parts` (SHA-256, version 8): the same parts give the same id on every server, so a repeated
 * write replaces the point instead of adding another.
 */
export async function uuidOf(...parts: string[]): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(parts));
  const b = new Uint8Array(await crypto.subtle.digest("SHA-256", data)).slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
}
