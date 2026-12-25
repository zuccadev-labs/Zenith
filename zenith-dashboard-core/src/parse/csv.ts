/** Class data to and from CSV and JSON files. */
import type { Field, ParseObject } from "./types";
import { type Pointer, SERVER_FIELDS } from "./types";
import { fromText, InvalidValue, toText, typeOf } from "./values";

/** Spreadsheets run a cell that starts like a formula: a quote in front keeps it as text. */
const FORMULA = /^(\s*[=+\-@]|[\t\r\n])/;
/** By its own name only: a column may be called `constructor`. */
const own = <T>(of: Readonly<Record<string, T>>, name: string): T | undefined => (Object.hasOwn(of, name) ? of[name] : undefined);
const cell = (value: unknown): string => {
  const raw = toText(value);
  // By what ends up in the cell, whatever its type: a file is its name and a pointer its id. A number is no formula.
  const text = typeof value !== "number" && FORMULA.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export const toCsv = (rows: readonly ParseObject[], columns: readonly string[]): string =>
  csvOf([columns, ...rows.map((r) => columns.map((c) => own(r, c)))]);

/** A table as CSV, its header first. */
export const csvOf = (table: readonly (readonly unknown[])[]): string => table.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";

/** RFC 4180, with `,` or `;` between cells (the one Excel writes in Spanish). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const first = src.slice(0, src.search(/[\r\n]|$/));
  const comma = first.split(";").length > first.split(",").length ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  const endCell = () => {
    row.push(value);
    value = "";
  };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c !== '"') value += c;
      else if (src[i + 1] === '"') value += src[++i];
      else quoted = false;
    } else if (c === '"' && value === "") quoted = true;
    else if (c === comma) endCell();
    else if (c === "\n") endRow();
    else if (c !== "\r") value += c;
  }
  if (value || row.length) endRow();
  return rows;
}

export interface ImportRow {
  /** The row's own id, to update that object instead of creating one. */
  objectId?: string;
  /** The dates the file gives it, kept only by an engine that imports. */
  dates?: { createdAt?: unknown; updatedAt?: unknown };
  data: Record<string, unknown>;
}
export interface ImportProblem {
  row: number;
  field: string;
  reason: string;
}
export interface ImportPlan {
  rows: ImportRow[];
  problems: ImportProblem[];
  /** Columns of the file the class does not have. */
  unknown: string[];
  /** The fields that would hold them, by what they have in the file. One whose name or values fit no field is not here. */
  creatable: Record<string, Field>;
}

const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
/** The type of a cell of a CSV, that only has text. */
function typeOfText(value: string): Field["type"] {
  const text = value.trim();
  // A long run of digits, or one that starts with 0, is a code: a number would change it.
  if (/^-?(0|[1-9]\d{0,14})(\.\d{1,15})?$/.test(text)) return "Number";
  if (/^(true|false)$/i.test(text)) return "Boolean";
  return ISO.test(text) && !Number.isNaN(Date.parse(text)) ? "Date" : "String";
}

/** A field for the values of a column, or undefined when no field takes them all. */
export function fieldFor(name: string, values: readonly unknown[], text: boolean): Field | undefined {
  const some = values.filter((v) => v !== null && v !== undefined && v !== "");
  if (!FIELD_NAME.test(name) || !some.length) return undefined;
  const types = new Set(some.map((v) => (text ? typeOfText(String(v)) : typeOf(v)!)));
  if (types.size > 1) return text ? { type: "String" } : undefined;
  const type = [...types][0]!;
  if (type !== "Pointer") return ["Relation", "ACL"].includes(type) ? undefined : { type };
  const targets = new Set(some.map((v) => (v as Pointer).className));
  return targets.size === 1 ? { type, targetClass: [...targets][0]! } : undefined;
}

const DATES = ["createdAt", "updatedAt"];

const plan = (
  records: readonly Record<string, unknown>[],
  names: readonly string[],
  fields: Record<string, Field>,
  read: (field: Field, value: unknown) => unknown,
  text = false,
): ImportPlan => {
  const known = names.filter((n) => own(fields, n) && !SERVER_FIELDS.has(n) && fields[n]!.type !== "Relation");
  const problems: ImportProblem[] = [];
  const rows = records.map((record, i) => {
    const data: Record<string, unknown> = {};
    for (const name of known) {
      try {
        const value = read(fields[name]!, own(record, name));
        if (value !== null && value !== undefined) data[name] = value;
      } catch (e) {
        problems.push({ row: i + 1, field: name, reason: e instanceof InvalidValue ? e.reason : "json" });
      }
    }
    const id = record.objectId;
    const dates = Object.fromEntries(DATES.flatMap((n) => record[n] ? [[n, record[n]]] : []));
    return {
      data,
      ...(typeof id === "string" && id ? { objectId: id } : {}),
      ...(Object.keys(dates).length ? { dates } : {}),
    };
  });
  const unknown = names.filter((n) => !own(fields, n));
  const creatable = Object.fromEntries(unknown.flatMap((n) => {
    const field = fieldFor(n, records.map((r) => own(r, n)), text);
    return field ? [[n, field]] : [];
  }));
  return { rows, problems, unknown, creatable };
};

/** Reads a CSV (header first) against the class's fields: what would be written, and what does not fit. */
export function planCsv(text: string, fields: Record<string, Field>): ImportPlan {
  const [header = [], ...lines] = parseCsv(text);
  const names = header.map((h) => h.trim());
  const records = lines.map((line) => Object.fromEntries(names.map((n, i) => [n, line[i] ?? ""])));
  return plan(records, names, fields, (field, value) => {
    const cellText = String(value ?? "");
    if (field.type === "String" && !cellText) return null;
    const unquoted = cellText[0] === "'" && FORMULA.test(cellText.slice(1))
      ? cellText.slice(1)
      : cellText;
    return fromText(field.type, unquoted, field.targetClass);
  }, true);
}

/** Reads a JSON file: a list of objects, or `{results: [...]}` as Parse exports it. */
export function planJson(text: string, fields: Record<string, Field>): ImportPlan {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new InvalidValue("json");
  }
  const list = Array.isArray(value) ? value : (value as { results?: unknown } | null)?.results;
  if (!Array.isArray(list) || list.some((r) => !r || typeof r !== "object" || Array.isArray(r))) {
    throw new InvalidValue("array");
  }
  const names = [...new Set((list as Record<string, unknown>[]).flatMap(Object.keys))];
  return plan(list as Record<string, unknown>[], names, fields, (_field, v) => v);
}
