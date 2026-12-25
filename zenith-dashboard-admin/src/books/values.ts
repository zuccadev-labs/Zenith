/** A record's values as people read them, as a form holds them and as Zenith takes them. */
import { dateOf, type When } from "../format";
import { asksFor, type Book, type Field } from "./definitions";
import { idOf, type Row } from "./state";
import type { BookText } from "./texts";

export type FormLine = { key: number; productId: string | null; name: string; description: string; qty: number | null; price: number | null; tax: number | null };
export type FormValue = string | number | null | FormLine[];
export type Form = Record<string, FormValue>;

const two = (n: number) => String(n).padStart(2, "0");
/** The day of a date where the person is, as a date field takes it. */
export const dayInput = (when: When): string => {
  const d = dateOf(when);
  return d ? `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` : "";
};
export const momentInput = (when: When): string => {
  const d = dateOf(when);
  return d ? `${dayInput(when)}T${two(d.getHours())}:${two(d.getMinutes())}` : "";
};
/** A day has no hour: at noon in London it is the same day almost everywhere. */
export const dayToIso = (day: string): string => `${day}T12:00:00.000Z`;

let lines = 0;
export const emptyLine = (): FormLine => ({ key: ++lines, productId: null, name: "", description: "", qty: 1, price: null, tax: 0 });
const linesOf = (value: unknown): FormLine[] =>
  ((value as Record<string, unknown>[] | undefined) ?? []).map((r) => ({
    ...emptyLine(),
    productId: idOf(r.product),
    name: String(r.name ?? ""),
    description: String(r.description ?? ""),
    qty: Number(r.qty ?? 0),
    price: Number(r.price ?? 0),
    tax: Number(r.tax ?? 0),
  }));

export function formOf(book: Book, row?: Partial<Row>): Form {
  const form: Form = {};
  for (const f of book.fields) {
    if (!asksFor(book, f, !row?.objectId)) continue;
    const value = row?.[f.name];
    switch (f.kind) {
      case "money":
      case "number":
        form[f.name] = typeof value === "number" ? value : null;
        break;
      case "day":
        form[f.name] = dayInput(value as When);
        break;
      case "moment":
        form[f.name] = momentInput(value as When);
        break;
      case "link":
      case "owner":
        form[f.name] = idOf(value);
        break;
      case "tags":
        form[f.name] = Array.isArray(value) ? value.join(", ") : "";
        break;
      case "items":
      case "lines":
        form[f.name] = value ? linesOf(value) : [emptyLine()];
        break;
      default:
        form[f.name] = String(value ?? (row?.objectId ? "" : f.start ?? ""));
    }
  }
  return form;
}

const EMAIL = /^\S+@\S+\.\S+$/;
const applies = (f: Field, form: Form) => !f.when || form[f.when[0]] === f.when[1];
const complete = (f: Field, r: FormLine) =>
  !!(r.qty && r.qty > 0) && (f.kind === "items" ? !!r.productId : !!r.description.trim() && r.price !== null);

/** What is wrong with a form, by field, in words. */
export function problemsOf(book: Book, form: Form, creating: boolean, t: BookText): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const f of book.fields) {
    if (!asksFor(book, f, creating) || !applies(f, form)) continue;
    const value = form[f.name];
    if (Array.isArray(value)) {
      if (!value.length) problems[f.name] = t("onePart");
      else if (!value.every((r) => complete(f, r))) problems[f.name] = t("badLines");
      continue;
    }
    const empty = value === null || value === undefined || String(value).trim() === "";
    if (empty) {
      if (f.required) problems[f.name] = t("requiredField");
    } else if (f.kind === "email" && !EMAIL.test(String(value).trim())) problems[f.name] = t("badEmail");
    else if (f.kind === "url" && !/^https?:\/\/\S+$/.test(String(value).trim())) problems[f.name] = t("badUrl");
  }
  return problems;
}

const written = (f: Field, value: FormValue): unknown => {
  if (Array.isArray(value)) {
    return value.map((r) =>
      f.kind === "items"
        ? { productId: r.productId, qty: r.qty, ...(r.price === null ? {} : { price: r.price }), tax: r.tax ?? 0 }
        : { description: r.description.trim(), qty: r.qty, price: r.price, tax: r.tax ?? 0 }
    );
  }
  if (f.kind === "tags") return [...new Set(String(value ?? "").split(",").map((x) => x.trim()).filter(Boolean))];
  const text = typeof value === "string" ? value.trim() : value;
  if (text === "" || text === null) return f.neverNull ? "" : null;
  if (f.kind === "day") return dayToIso(String(text));
  if (f.kind === "moment") return new Date(String(text)).toISOString();
  return text;
};

/** What to send: all that was filled in when creating, only what changed when editing. */
export function bodyOf(book: Book, form: Form, before?: Form): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const f of book.fields) {
    if (!(f.name in form)) continue;
    const value = written(f, applies(f, form) ? form[f.name]! : null);
    const was = before ? written(f, before[f.name]!) : undefined;
    if (before ? JSON.stringify(value) === JSON.stringify(was) : value === null || value === "" || (f.kind === "tags" && !(value as unknown[]).length)) {
      continue;
    }
    // A record always has someone who manages it.
    if (f.kind === "owner" && !value) continue;
    body[f.kind === "link" || f.kind === "owner" ? `${f.name}Id` : f.name] = value;
  }
  return body;
}

export const sumOf = (rows: readonly FormLine[]): { subtotal: number; tax: number; total: number } => {
  const subtotal = rows.reduce((n, r) => n + (r.qty ?? 0) * (r.price ?? 0), 0);
  const tax = rows.reduce((n, r) => n + (r.qty ?? 0) * (r.price ?? 0) * ((r.tax ?? 0) / 100), 0);
  return { subtotal, tax, total: subtotal + tax };
};
