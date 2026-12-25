/**
 * CSV as RFC 4180 has it: cells between quotes may hold commas, quotes (doubled) and line breaks. Pure functions.
 */
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";

type Doc = Record<string, unknown>;

/** The rows of a CSV text, each an array of cells; blank lines are left out. An unclosed quote is a 142. */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  const src = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const endCell = () => {
    // Spaces around a cell are the writer's; inside quotes they are data.
    row.push(wasQuoted ? cell : cell.trim());
    cell = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && cell.trim() === "" && !wasQuoted) {
      cell = "";
      quoted = wasQuoted = true;
    } else if (ch === ",") endCell();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow();
    } else if (!wasQuoted || ch.trim() !== "") cell += ch;
  }
  if (quoted) throw ZenithErrors.validationFailed("The CSV ends inside a quoted cell.");
  if (cell !== "" || wasQuoted || row.length) endRow();
  return rows;
}

/** The rows of a CSV with a header line, as objects of strings. */
export function parseCsvObjects(text: string): Record<string, string>[] {
  const [headers, ...rows] = parseCsvRows(text);
  if (!headers) return [];
  const names = headers.map((h) => h.trim());
  return rows.map((r) => Object.fromEntries(names.map((h, i) => [h, r[i] ?? ""])));
}

const wrong = (name: string, type: string, v: string) =>
  new ZenithError(
    ZenithErrorCode.INCORRECT_TYPE,
    `${name}: ${JSON.stringify(v.slice(0, 80))} is not a ${type}.`,
    400,
  );

/** What the export writes before a cell a spreadsheet would run as a formula (csvCell in csv.trait.ts). */
const GUARDED = /^'[=+\-@\t\r]/;

/**
 * A row of strings as an object of the class, by the types its schema declares: numbers, booleans, dates and pointers
 * (a bare objectId points to the field's class); the rest of the types are JSON. A field the schema does not
 * declare stays a string, and an empty cell is a field that is not there. A value that is not of its type is a 111.
 */
export function csvRowToObject(
  row: Record<string, string>,
  fields: Record<string, { type?: string; targetClass?: string }>,
): Doc {
  const out: Doc = {};
  for (const [name, raw] of Object.entries(row)) {
    if (!name || raw === "") continue;
    const text = GUARDED.test(raw) ? raw.slice(1) : raw;
    const def = Object.hasOwn(fields, name) ? fields[name] : undefined;
    const json = () => {
      try {
        return JSON.parse(text);
      } catch {
        throw wrong(name, `JSON ${def?.type ?? "value"}`, text);
      }
    };
    if (name === "ACL") {
      out[name] = json();
      continue;
    }
    switch (def?.type) {
      case "Number": {
        const n = Number(text);
        if (text.trim() === "" || !Number.isFinite(n)) throw wrong(name, "Number", text);
        out[name] = n;
        break;
      }
      case "Boolean": {
        const v = text.trim().toLowerCase();
        if (!["true", "false", "1", "0"].includes(v)) throw wrong(name, "Boolean", text);
        out[name] = v === "true" || v === "1";
        break;
      }
      case "Date": {
        if (name === "createdAt" || name === "updatedAt") {
          out[name] = text;
          break;
        }
        const d = new Date(text);
        if (Number.isNaN(d.getTime())) throw wrong(name, "Date", text);
        out[name] = { __type: "Date", iso: d.toISOString() };
        break;
      }
      case "Pointer":
        out[name] = text.startsWith("{")
          ? json()
          : { __type: "Pointer", className: def.targetClass, objectId: text };
        break;
      case "String":
      case undefined:
        out[name] = text;
        break;
      default:
        out[name] = json();
    }
  }
  return out;
}
