/** The filters of the data browser and the `where` they become. The `{field, constraint, compareTo}` shape and the
 * constraint names are parse-dashboard's, so its `classPreference` filters and its links keep working. */
import type { Field, FieldType, ParseObject } from "./types";
import { typeOf } from "./values";

export interface Filter {
  /** Another class, with a pointer to the open one or the target of one: the filter is about its objects. */
  class?: string;
  field: string;
  constraint: Constraint;
  compareTo?: unknown;
  /** Flags of `matches`, such as `i`. */
  modifiers?: string;
}

export const CONSTRAINTS = [
  "eq",
  "neq",
  "lt",
  "lte",
  "gt",
  "gte",
  "before",
  "onOrBefore",
  "after",
  "onOrAfter",
  "starts",
  "ends",
  "stringContainsString",
  "stringDoesNotContainString",
  "matches",
  "containedIn",
  "containsString",
  "containsNumber",
  "doesNotContainString",
  "doesNotContainNumber",
  "containsAny",
  "doesNotContainAny",
  "keyExists",
  "keyDne",
  "keyEq",
  "keyNeq",
  "keyGt",
  "keyGte",
  "keyLt",
  "keyLte",
  "near",
  "exists",
  "dne",
  "unique",
] as const;
export type Constraint = (typeof CONSTRAINTS)[number];

const PRESENCE: Constraint[] = ["exists", "dne"];
/** `unique` lists the different values of the field instead of the rows. */
const COMMON: Constraint[] = [...PRESENCE, "unique"];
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
    ...COMMON,
  ],
  Number: ["eq", "neq", "lt", "lte", "gt", "gte", "containedIn", ...COMMON],
  Boolean: ["eq", "neq", ...COMMON],
  Date: ["before", "onOrBefore", "after", "onOrAfter", ...COMMON],
  Pointer: ["eq", "neq", "starts", "containedIn", ...COMMON],
  Relation: ["eq"],
  Array: ["containsString", "doesNotContainString", "containsNumber", "doesNotContainNumber", "containsAny", "doesNotContainAny", ...PRESENCE],
  Object: ["keyExists", "keyDne", "keyEq", "keyNeq", "keyGt", "keyGte", "keyLt", "keyLte", ...COMMON],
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
    case "unique":
      return "none";
    case "before":
    case "onOrBefore":
    case "after":
    case "onOrAfter":
      return "date";
    case "containedIn":
    case "containsAny":
    case "doesNotContainAny":
      return "list";
    case "starts":
      return "text";
    case "containsNumber":
    case "doesNotContainNumber":
      return "number";
    case "keyExists":
    case "keyDne":
      return "key";
    case "keyEq":
    case "keyNeq":
    case "keyGt":
    case "keyGte":
    case "keyLt":
    case "keyLte":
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
/** What someone types against a value nested in an Object: 5 is a number and true a boolean, as in JSON; "5" is text. */
const guess = (text: string): unknown => {
  if (!/^(true|false|-?\d+(\.\d+)?|".*")$/.test(text)) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/** Parse Dashboard's date that moves with the clock, in seconds from now. */
export interface RelativeDate {
  __type: "RelativeDate";
  value: number;
}
export const isRelative = (v: unknown): v is RelativeDate =>
  (v as RelativeDate | null)?.__type === "RelativeDate" && typeof (v as RelativeDate).value === "number";

const ORDER = {
  lt: "$lt",
  lte: "$lte",
  gt: "$gt",
  gte: "$gte",
  before: "$lt",
  onOrBefore: "$lte",
  after: "$gt",
  onOrAfter: "$gte",
  neq: "$ne",
  doesNotContainString: "$ne",
  doesNotContainNumber: "$ne",
} as const;
const KEY_ORDER = { keyNeq: "$ne", keyGt: "$gt", keyGte: "$gte", keyLt: "$lt", keyLte: "$lte" } as const;

function condition(f: Filter, field: Field): Record<string, unknown> {
  const { field: name, constraint, compareTo } = f;
  const value = (v: unknown): unknown => {
    if ((field.type === "Pointer" || field.type === "Relation") && typeof v === "string") {
      return { __type: "Pointer", className: field.targetClass, objectId: v };
    }
    if (field.type !== "Date") return v;
    if (isRelative(v)) return { __type: "Date", iso: new Date(Date.now() + v.value * 1000).toISOString() };
    return typeof v === "string" ? { __type: "Date", iso: new Date(v).toISOString() } : v;
  };
  const list = (): unknown[] => {
    if (Array.isArray(compareTo)) return compareTo.map(value);
    const texts = String(compareTo).split(/[\n,]/).map((v) => v.trim()).filter(Boolean);
    return field.type === "String" ? texts : field.type === "Pointer" ? texts.map(value) : texts.map(guess);
  };
  const operand = compareTo as KeyOperand;
  switch (constraint) {
    case "eq":
    case "containsString":
    case "containsNumber":
      return { [name]: value(compareTo) };
    case "starts": {
      const start = { $regex: `^${quote(String(compareTo))}` };
      return field.type === "Pointer"
        ? { [name]: { $inQuery: { className: field.targetClass, where: { objectId: start } } } }
        : { [name]: start };
    }
    case "ends":
      return { [name]: { $regex: `${quote(String(compareTo))}$` } };
    case "stringContainsString":
      return { [name]: { $regex: quote(String(compareTo)), $options: "i" } };
    case "stringDoesNotContainString":
      return { $nor: [{ [name]: { $regex: quote(String(compareTo)), $options: "i" } }] };
    case "matches":
      return { [name]: { $regex: String(compareTo), ...(f.modifiers ? { $options: f.modifiers } : {}) } };
    case "containedIn":
    case "containsAny":
      return { [name]: { $in: list() } };
    case "doesNotContainAny":
      return { [name]: { $nin: list() } };
    case "keyExists":
      return { [`${name}.${operand.key}`]: { $exists: true } };
    case "keyDne":
      return { [`${name}.${operand.key}`]: { $exists: false } };
    case "keyEq":
      return { [`${name}.${operand.key}`]: guess(operand.value!) };
    case "keyNeq":
    case "keyGt":
    case "keyGte":
    case "keyLt":
    case "keyLte":
      return { [`${name}.${operand.key}`]: { [KEY_ORDER[constraint]]: guess(operand.value!) } };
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
    case "unique":
      return {};
    default:
      return { [name]: { [ORDER[constraint]]: value(compareTo) } };
  }
}

type Where = Record<string, unknown>;
type FieldsOf = (className: string) => Record<string, Field> | undefined;

const pointerTo = (fields: Record<string, Field> | undefined, target: string): string | undefined =>
  Object.keys(fields ?? {}).find((n) => fields![n]!.type === "Pointer" && fields![n]!.targetClass === target);

/** The classes a filter of `className` can go through: the ones it points to and the ones that point to it. */
export const relatedClasses = (className: string, all: readonly string[], fieldsOf: FieldsOf): string[] =>
  all.filter((other) =>
    other !== className && (pointerTo(fieldsOf(className), other) || pointerTo(fieldsOf(other), className))
  );

/** The objects of `className` related to the ones of `other` that match: by its pointer to them, or by theirs to it. */
function through(className: string, other: string, where: Where, fieldsOf: FieldsOf): Where | undefined {
  const own = pointerTo(fieldsOf(className), other);
  if (own) return { [own]: { $inQuery: { className: other, where } } };
  const back = pointerTo(fieldsOf(other), className);
  return back ? { objectId: { $select: { query: { className: other, where }, key: `${back}.objectId` } } } : undefined;
}

/** All the conditions in one object, or in `$and` when two are about the same field. */
function every(parts: Where[]): Where {
  const keys = parts.flatMap(Object.keys);
  return new Set(keys).size === keys.length ? Object.assign({}, ...parts) : { $and: parts };
}

/**
 * The `where` of some filters, all of them or any; the ones without a field of their class or a value are skipped.
 * With `all`, the conditions on another class are about the same object of it, as in Parse Dashboard.
 */
export function toWhere(
  filters: readonly Filter[],
  className: string,
  fieldsOf: FieldsOf,
  match: "all" | "any" = "all",
): Where {
  const parts: Where[] = [];
  const others = new Map<string, Where[]>();
  for (const f of filters) {
    const of = f.class && f.class !== className ? f.class : undefined;
    const field = fieldsOf(of ?? className)?.[f.field];
    if (!field || f.constraint === "unique" || !isComplete(f, field.type)) continue;
    const one = condition(f, field);
    if (!of) parts.push(one);
    else if (match === "any") parts.push(...[through(className, of, one, fieldsOf)].filter((x) => x !== undefined));
    else others.set(of, [...others.get(of) ?? [], one]);
  }
  for (const [other, conditions] of others) {
    const link = through(className, other, every(conditions), fieldsOf);
    if (link) parts.push(link);
  }
  if (!parts.length) return {};
  if (parts.length === 1) return parts[0]!;
  return match === "any" ? { $or: parts } : every(parts);
}

/** The field whose different values the filters ask for, instead of the rows. */
export const uniqueField = (filters: readonly Filter[], className: string): string | undefined =>
  filters.find((f) => f.constraint === "unique" && (!f.class || f.class === className))?.field;

/** Parse Dashboard writes some operands in another way: dates and pointers as Parse does, keys as JSON. */
function operands({ constraint, compareTo: v }: Filter): unknown[] {
  if (constraint === "keyExists" || constraint === "keyDne") return [typeof v === "string" ? { key: v } : v];
  if (constraint.startsWith("key")) {
    let object = v;
    try {
      if (typeof v === "string") object = JSON.parse(v);
    } catch {
      return [];
    }
    if (!object || typeof object !== "object") return [];
    const { key, value } = object as KeyOperand;
    const ours = typeof key === "string" && Object.keys(object).every((k) => k === "key" || k === "value");
    if (ours) return [{ key, ...(value === undefined ? {} : { value }) }];
    return Object.entries(object).map(([key, value]) => ({
      key,
      value: typeof value === "string" && guess(value) === value ? value : JSON.stringify(value),
    }));
  }
  const kind = (v as { __type?: string } | null)?.__type;
  if (kind === "Date") return [(v as { iso: string }).iso];
  if (kind === "Pointer") return [(v as { objectId: string }).objectId];
  return [v];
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
  ).flatMap((f) =>
    operands(f).map((compareTo): Filter => ({
      ...(typeof f.class === "string" ? { class: f.class } : {}),
      field: f.field,
      constraint: f.constraint,
      compareTo,
      ...(typeof f.modifiers === "string" && /^[imxs]+$/.test(f.modifiers) ? { modifiers: f.modifiers } : {}),
    }))
  );
}

/** The filter "same value as this cell", or null when the type has no equality. */
export function filterFromCell(name: string, field: Field, row: ParseObject): Filter | null {
  const value = row[name];
  if (typeOf(value) === null) return { field: name, constraint: "dne" };
  if (field.type === "Pointer") return { field: name, constraint: "eq", compareTo: (value as { objectId: string }).objectId };
  if (field.type === "Date") return null;
  return constraintsFor(field.type).includes("eq") ? { field: name, constraint: "eq", compareTo: value } : null;
}
