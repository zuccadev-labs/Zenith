import { toCsv } from "@core/parse/csv";
import type { ParseObject, Schema } from "@core/parse/types";

export function download(name: string, parts: BlobPart[], type: string): void {
  const url = URL.createObjectURL(new Blob(parts, { type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function exportSchema({ className, fields, classLevelPermissions, indexes }: Schema): void {
  const schema = { className, fields, classLevelPermissions, indexes };
  download(`${className}.schema.json`, [JSON.stringify(schema, null, 2)], "application/json");
}

export type Format = "csv" | "json";

/** Writes what arrives, page by page, into one file. */
export async function collect(
  pages: AsyncIterable<ParseObject[]>,
  format: Format,
  columns: readonly string[],
  progress: (rows: number) => void,
): Promise<{ parts: string[]; rows: number }> {
  let rows = 0;
  // The mark tells spreadsheets that the file is UTF-8.
  const parts: string[] = [format === "csv" ? "\uFEFF" : "[\n"];
  for await (const page of pages) {
    if (format === "csv") {
      const text = toCsv(page, columns);
      parts.push(rows ? text.slice(text.indexOf("\r\n") + 2) : text);
    } else {
      const picked = page.map((r) => JSON.stringify(Object.fromEntries(columns.flatMap((c) => c in r ? [[c, r[c]]] : []))));
      parts.push((rows ? ",\n" : "") + picked.join(",\n"));
    }
    rows += page.length;
    progress(rows);
  }
  if (format === "json") parts.push("\n]\n");
  else if (!rows) parts.push(toCsv([], columns));
  return { parts, rows };
}
