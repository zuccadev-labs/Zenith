/** Lists to and from CSV files. The columns carry the names of the screen, in either language. */
import { ApiError } from "@core/api/client";
import { csvOf, parseCsv } from "@core/parse/csv";
import { dateOf, type When } from "../format";
import { asksFor, type Book, type Field, routeOf } from "./definitions";
import { alsoOf, nameOf, type Page, type Row, type View, whereOf } from "./state";
import { type BookText, bookTexts, fieldLabel, valueLabel } from "./texts";
import { bodyOf, dayInput, type Form } from "./values";

type Asker = Parameters<typeof whereOf>[2];
const ROWS = 1000;
export const MAX_IMPORT = 2000;

const cellOf = (f: Field, row: Row, page: Page, t: BookText): unknown => {
  const value = row[f.name];
  if (value === null || value === undefined) return "";
  if (f.kind === "link" || f.kind === "owner") return nameOf(value, page.names);
  if (f.kind === "choice") return valueLabel(t, value);
  if (f.kind === "day") return dayInput(value as When);
  if (f.kind === "moment") return dateOf(value as When)?.toISOString() ?? "";
  return Array.isArray(value) ? value.join(", ") : value;
};

/** The fields a file has: all but the lines of an order, that are a table of their own. */
const columnsOf = (book: Book) => book.fields.filter((f) => f.kind !== "items" && f.kind !== "lines");

/** Everything the view shows, on every page, as a file. Returns how many rows it has. */
export async function downloadCsv(book: Book, view: View, ask: Asker, t: BookText, name: string): Promise<number> {
  const where = await whereOf(book, view, ask);
  const fields = columnsOf(book);
  const table: unknown[][] = [fields.map((f) => fieldLabel(t, book.id, f.name))];
  // By id: what is added meanwhile neither repeats nor hides a row.
  for (let last = "";;) {
    const page = await ask.zenith.call<Page>(routeOf(book), {
      query: { where: JSON.stringify(last ? { $and: [where, { objectId: { $gt: last } }] } : where), ...alsoOf(view), order: "objectId", limit: ROWS },
    });
    for (const row of page.results) table.push(fields.map((f) => cellOf(f, row, page, t)));
    if (page.results.length < ROWS) break;
    last = page.results.at(-1)!.objectId;
  }
  // Excel reads a file as UTF-8 only with this mark.
  const url = URL.createObjectURL(new Blob(["\uFEFF", csvOf(table)], { type: "text/csv" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${name.toLowerCase().replace(/\s+/g, "-")}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return table.length - 1;
}

export interface Plan {
  rows: { row: number; body: Record<string, unknown> }[];
  problems: { row: number; column: string; reason: string }[];
  ignored: string[];
  missing?: string;
  total: number;
}

const plain = (s: string) => s.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
/** The fields a file may bring: a link to another record cannot be told from its name alone. */
export const importable = (book: Book): Field[] =>
  book.fields.filter((f) => asksFor(book, f, true) && !["link", "owner", "items", "lines"].includes(f.kind));

/** What a file would create, row by row, and what does not fit. */
export function planImport(book: Book, text: string, t: BookText): Plan {
  const [header = [], ...lines] = parseCsv(text);
  const packs = (["en", "es"] as const).map((l) => bookTexts.translate(l));
  const fields = header.map((h) =>
    importable(book).find((f) => plain(h) === plain(f.name) || packs.some((p) => plain(fieldLabel(p, book.id, f.name)) === plain(h)))
  );
  const plan: Plan = { rows: [], problems: [], ignored: header.filter((h, i) => !fields[i] && h.trim()), total: lines.length };
  const needed = importable(book).find((f) => f.required && f.start === undefined && !fields.includes(f));
  if (needed) return { ...plan, missing: fieldLabel(t, book.id, needed.name) };
  lines.forEach((cells, i) => {
    const form: Form = {};
    const problems: Plan["problems"] = [];
    const bad = (f: Field, reason: string) => problems.push({ row: i + 2, column: fieldLabel(t, book.id, f.name), reason });
    for (const f of importable(book)) {
      const at = fields.indexOf(f);
      // The quote in front of what a spreadsheet would take for a formula is ours.
      const cell = (at < 0 ? "" : cells[at] ?? "").trim().replace(/^'(?=[=+\-@\t\r\n])/, "");
      if (!cell) {
        if (f.required && f.start === undefined) bad(f, t("isMissing"));
        else if (f.start !== undefined) form[f.name] = f.start;
        continue;
      }
      if (f.kind === "money" || f.kind === "number") {
        const n = Number(/^-?\d+,\d+$/.test(cell) ? cell.replace(",", ".") : cell);
        if (Number.isFinite(n) && n >= 0) form[f.name] = n;
        else bad(f, t("notNumber"));
      } else if (f.kind === "day") {
        if (/^\d{4}-\d{2}-\d{2}$/.test(cell) && !Number.isNaN(Date.parse(cell))) form[f.name] = cell;
        else bad(f, t("notDate"));
      } else if (f.kind === "choice") {
        const found = f.choices!.find((v) => plain(v) === plain(cell) || packs.some((p) => plain(valueLabel(p, v)) === plain(cell)));
        if (found) form[f.name] = found;
        else bad(f, t("notChoice", { choices: f.choices!.map((v) => valueLabel(t, v)).join(", ") }));
      } else if (f.max && cell.length > f.max) bad(f, t("tooLong"));
      else if (f.kind === "email" && !/^\S+@\S+\.\S+$/.test(cell)) bad(f, t("badEmail"));
      else form[f.name] = cell;
    }
    if (problems.length) plan.problems.push(...problems);
    else plan.rows.push({ row: i + 2, body: bodyOf(book, form) });
  });
  return plan;
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
  });

/** Creates the rows one after another, so that Zenith checks each; what it refuses is told and the rest goes on. */
export async function runImport(
  book: Book,
  plan: Plan,
  ask: Asker,
  signal: AbortSignal,
  progress: (done: number) => void,
  tell: (e: unknown) => string,
): Promise<{ done: number; failed: { row: number; reason: string }[] }> {
  let done = 0;
  const failed: { row: number; reason: string }[] = [];
  for (const [i, { row, body }] of plan.rows.entries()) {
    for (;;) {
      if (signal.aborted) return { done, failed };
      try {
        await ask.zenith.call(routeOf(book), { method: "POST", body });
        done++;
        break;
      } catch (e) {
        if (e instanceof ApiError && e.status === 429) {
          // Too fast for this server: wait and send the same row again.
          await wait(Math.min(Number(e.detail.retryAfter) || 5, 60) * 1000, signal);
          continue;
        }
        // Without a server, or without a session, the next ones would fail the same.
        if (e instanceof ApiError && (e.status === 0 || e.status === 401 || e.status === 403 || e.status >= 500)) throw e;
        failed.push({ row, reason: tell(e) });
        break;
      }
    }
    progress(i + 1);
  }
  return { done, failed };
}
