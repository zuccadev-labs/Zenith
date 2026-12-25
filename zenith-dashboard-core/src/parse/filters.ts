/** The filters of the data browser and the `where` they become. The `{field, constraint, compareTo}` shape and the
 * constraint names are parse-dashboard's, so its `classPreference` filters and its links keep working. */
import type { Field, FieldType, ParseObject } from "./types";
import { typeOf } from "./values";

export interface Filter {
  field: string;
  constraint: Constraint;
  compareTo?: unknown;
}

export const CONSTRAINTS = [
  "eq",
  "neq",
  "lt",
  "lte",
  "gt",
  "gte",
  "before",
  "after",
  "starts",
  "ends",
  "stringContainsString",
  "stringDoesNotContainString",
  "matches",
  "containedIn",
  "containsString",
  "containsNumber",
  "doesNotContainString",
  "keyExists",
  "keyDne",
  "keyEq",
  "keyNeq",
  "keyGt",
  "keyLt",
  "near",
  "exists",
  "dne",
] as const;
export type Constraint = (typeof CONSTRAINTS)[number];

const PRESENCE: Constraint[] = ["exists", "dne"];
const BY_TYPE: Record<FieldType, Constraint[]> = {
  String: [
    "eq",
    "neq",
    "stringContainsString",
    "stringDoesNotContainString",
    "starts",
    "ends",
    "matches",
    "containedIn",
    ...PRESENCE,
  ],
  Number: ["eq", "neq", "lt", "lte", "gt", "gte", ...PRESENCE],
  Boolean: ["eq", ...PRESENCE],
  Date: ["before", "after", ...PRESENCE],
  Pointer: ["eq", "neq", ...PRESENCE],
  Relation: ["eq"],
  Array: ["containsString", "doesNotContainString", "containsNumber", ...PRESENCE],
  Object: ["keyExists", "keyDne", "keyEq", "keyNeq", "keyGt", "keyLt", ...PRESENCE],
  GeoPoint: ["near", ...PRESENCE],
  Polygon: PRESENCE,
  File: PRESENCE,
  Bytes: PRESENCE,
  // Zenith does not filter by ACL.
  ACL: [],
};

export const constraintsFor = (type: FieldType): Constraint[] => BY_TYPE[type] ?? [];

/** What the value field of a filter asks for; `none` for a constraint that is complete on its own. */
export type OperandKind = "none" | "text" | "number" | "boolean" | "date" | "id" | "list" | "key" | "keyValue" | "near";
export function operandOf(constraint: Constraint, type: FieldType): OperandKind {
  switch (constraint) {
    case "exists":
    case "dne":
      return "none";
    case "before":
    case "after":
      return "date";
    case "containedIn":
      return "list";
    case "containsNumber":
      return "number";
    case "keyExists":
    case "keyDne":
      return "key";
    case "keyEq":
    case "keyNeq":
    case "keyGt":
    case "keyLt":
      return "keyValue";
    case "near":
      return "near";
  }
  if (type === "Number") return "number";
  if (type === "Boolean") return "boolean";
  if (type === "Pointer" || type === "Relation") return "id";
  return "text";
}

/** Operand of the constraints over a key of an Object field: a dotted path and a value. */
export interface KeyOperand {
  key: string;
  value?: string;
}
export interface NearOperand {
  latitude: number;
  longitude: number;
  kilometers: number;
}

/** Whether a filter has all it needs to run: an unfinished one is left out of the query. */
export function isComplete(f: Filter, type: FieldType): boolean {
  const v = f.compareTo as never;
  switch (operandOf(f.constraint, type)) {
    case "none":
      return true;
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "boolean":
      return typeof v === "boolean";
    case "key":
      return !!(v as KeyOperand | undefined)?.key;
    case "keyValue":
      return !!(v as KeyOperand | undefined)?.key && (v as KeyOperand).value !== undefined;
    case "near": {
      const n = v as NearOperand | undefined;
      return !!n && [n.latitude, n.longitude, n.kilometers].every(Number.isFinite) && n.kilometers > 0;
    }
    default:
      return typeof v === "string" ? v !== "" : v !== undefined && v !== null;
  }
}

const quote = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
/** What someone types against a value nested in an Object: 5 is a number and true a boolean, as in JSON. */
const guess = (text: string): unknown =>
  /^(true|false|-?\d+(\.\d+)?)$/.test(text) ? JSON.parse(text) : text;

function condition(f: Filter, field: Field): Record<string, unknown> {
  const { field: name, constraint, compareTo } = f;
  const pointing = (v: unknown) =>
    typeof v === "string" && (field.type === "Pointer" || field.type === "Relation")
      ? { __type: "Pointer", className: field.targetClass, objectId: v }
      : v;
  const date = (v: unknown) => typeof v === "string" ? { __type: "Date", iso: new Date(v).toISOString() } : v;
  const operand = compareTo as KeyOperand;
  switch (constraint) {
    case "eq":
      return { [name]: pointing(compareTo) };
    case "neq":
      return { [name]: { $ne: pointing(compareTo) } };
    case "lt":
    case "lte":
    case "gt":
    case "gte":
      return { [name]: { [`$${constraint}`]: compareTo } };
    case "before":
      return { [name]: { $lt: date(compareTo) } };
    case "after":
      return { [name]: { $gt: date(compareTo) } };
    case "starts":
      return { [name]: { $regex: `^${quote(String(compareTo))}` } };
    case "ends":
      return { [name]: { $regex: `${quote(String(compareTo))}$` } };
    case "stringContainsString":
      return { [name]: { $regex: quote(String(compareTo)), $options: "i" } };
    case "stringDoesNotContainString":
      return { $nor: [{ [name]: { $regex: quote(String(compareTo)), $options: "i" } }] };
    case "matches":
      return { [name]: { $regex: String(compareTo) } };
    case "containedIn": {
      const list = Array.isArray(compareTo) ? compareTo : String(compareTo).split(/[\n,]/);
      return { [name]: { $in: list.map((v) => String(v).trim()).filter(Boolean) } };
    }
    case "containsString":
    case "containsNumber":
      return { [name]: compareTo };
    case "doesNotContainString":
      return { [name]: { $ne: compareTo } };
    case "keyExists":
      return { [`${name}.${operand.key}`]: { $exists: true } };
    case "keyDne":
      return { [`${name}.${operand.key}`]: { $exists: false } };
    case "keyEq":
      return { [`${name}.${operand.key}`]: guess(operand.value!) };
    case "keyNeq":
      return { [`${name}.${operand.key}`]: { $ne: guess(operand.value!) } };
    case "keyGt":
      return { [`${name}.${operand.key}`]: { $gt: guess(operand.value!) } };
    case "keyLt":
      return { [`${name}.${operand.key}`]: { $lt: guess(operand.value!) } };
    case "near": {
      const n = compareTo as NearOperand;
      return {
        [name]: {
          $nearSphere: { __type: "GeoPoint", latitude: n.latitude, longitude: n.longitude },
          $maxDistanceInKilometers: n.kilometers,
        },
      };
    }
    case "exists":
      return { [name]: { $exists: true } };
    case "dne":
      return { [name]: { $exists: false } };
  }
}

/** The `where` of some filters, all of them or any; the ones without a field of the class or a value are skipped. */
export function toWhere(
  filters: readonly Filter[],
  fields: Record<string, Field>,
  match: "all" | "any" = "all",
): Record<string, unknown> {
  const parts = filters.flatMap((f) => {
    const field = fields[f.field];
    return field && isComplete(f, field.type) ? [condition(f, field)] : [];
  });
  if (!parts.length) return {};
  if (parts.length === 1) return parts[0]!;
  if (match === "any") return { $or: parts };
  const keys = parts.flatMap(Object.keys);
  return new Set(keys).size === keys.length ? Object.assign({}, ...parts) : { $and: parts };
}

/** Filters read from a link or from the operator's configuration: anything without the right shape is dropped. */
export function readFilters(value: unknown): Filter[] {
  let list = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list.filter((f): f is Filter =>
    !!f && typeof f === "object" && typeof f.field === "string" &&
    (CONSTRAINTS as readonly unknown[]).includes(f.constraint)
  ).map(({ field, constraint, compareTo }) => ({ field, constraint, compareTo }));
}

/** The filter "same value as this cell", or null when the type has no equality. */
export function filterFromCell(name: string, field: Field, row: ParseObject): Filter | null {
  const value = row[name];
  if (typeOf(value) === null) return { field: name, constraint: "dne" };
  if (field.type === "Pointer") return { field: name, constraint: "eq", compareTo: (value as { objectId: string }).objectId };
  if (field.type === "Date") return null;
  return constraintsFor(field.type).includes("eq") ? { field: name, constraint: "eq", compareTo: value } : null;
}
