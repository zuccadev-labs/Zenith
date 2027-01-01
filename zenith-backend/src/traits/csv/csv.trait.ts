// deno-lint-ignore-file no-unused-vars
/**
 * CSV Import/Export Trait — Importación y exportación masiva de datos CRM/ERP.
 *
 * Import (master key only): multipart/form-data con archivo CSV → parseo robusto →
 *         validación por clase → inserción por lotes (configurable).
 * Export (open to users): what the caller could read through `GET /classes/:className`, and nothing else. The rows
 * come from the CRUD (`crud.listClass`) as the caller, page by page, so the class must be in the schema and pass
 * its CLP `find`, the read ACL is in the database query, triggers and API key scopes apply, and server classes
 * and the traits' closed collections are refused for users. The columns come from an allowlist (the class's
 * export fields and its schema fields), never `ACL`; the export stops at MAX_EXPORT_ROWS; and the CSV is written
 * as the pages arrive. A cell that starts with `=`, `+`, `-`, `@`, tab or CR gets a leading `'`, so a spreadsheet
 * does not run it as a formula.
 *
 * Import stays master: it writes rows straight with `db.create`, in bulk, without the CRUD's per-object checks
 * (CLP create, default ACL, schema validation of typed values, beforeSave). A user who needs to load records
 * uses `/batch`, which goes through the CRUD.
 */
import {
  content,
  describeAnswers,
  describeBodies,
  fileForm,
  listOf,
  object,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { applyFields, type CloudSchemaField } from "../../core/cloud-schema.ts";
import { aclFor } from "../rest/owned-records-migration.ts";
import { closedAt } from "../crm/deal-closing.ts";
import { parseCsvObjects } from "./csv-parse.ts";
import { dataTransferRoutes } from "./data-transfer.ts";
import { clientClassName, fieldList, MAX_LIMIT } from "../rest/crud.guard.ts";
import {
  applyFilter,
  errRes,
  jsonRes,
  now,
  parseFilterParam,
  pathParams,
} from "../../core/trait-utils.ts";

/** The classes a CSV file loads: records of the CRM and the ERP. Any other class: `/zen/import/:className` or `/batch`. */
const IMPORTABLE = ["Contact", "Lead", "Deal", "Account", "Product", "Employee", "Invoice"];

/** Most records an import inserts at once. */
const MAX_BATCH = 1000;
/** Most rows one export writes. */
export const MAX_EXPORT_ROWS = 10_000;
/** Fields every export may carry. */
const SERVER_COLUMNS = ["objectId", "createdAt", "updatedAt"];

/** A cell of an imported file as a value of its field's type; throws what is wrong with it. */
function cellValue(text: string, field: CloudSchemaField): unknown {
  switch (field.type) {
    case "Number": {
      const n = Number(text);
      if (!Number.isFinite(n)) throw new Error("is not a number");
      return n;
    }
    case "Boolean":
      if (text !== "true" && text !== "false") throw new Error("must be true or false");
      return text === "true";
    case "Date": {
      const at = new Date(text);
      if (Number.isNaN(at.getTime())) throw new Error("is not a date (2027-01-31)");
      return at.toISOString();
    }
    case "Pointer":
      return { __type: "Pointer", className: field.targetClass, objectId: text };
    case "Array":
    case "Object": {
      let v: unknown;
      try {
        v = JSON.parse(text);
      } catch { /* below */ }
      if (field.type === "Array" ? Array.isArray(v) : v && typeof v === "object") return v;
      throw new Error("is not JSON of its type");
    }
    case "String":
      return text;
    default:
      throw new Error("cannot be imported from a CSV");
  }
}

/** A CSV cell: quoted when needed, and with a leading `'` when a spreadsheet would read it as a formula. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined
    ? ""
    : typeof v === "object"
    ? ((v as any).__type === "Date" && typeof (v as any).iso === "string"
      ? (v as any).iso
      : (v as any).__type === "Pointer"
      ? String((v as any).objectId ?? "")
      : JSON.stringify(v))
    : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * CSV trait: bulk import (multipart upload, validated per class, inserted in batches; master key) and
 * export (what the caller reads through /classes, streamed as CSV), under `/zen/csv/*`.
 *
 * @barrits-trait ZenithCSV
 * @barrits-summary ZenithCSV
 * @barrits-provides csv_routes, csvManager
 * @barrits-consumes crud, db
 * @barrits-tags uses:schema
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const CSVTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithCSV",
  provides: ["csv_routes", "csvManager"],
  consumes: ["crud", "db"],
  tags: ["uses:schema"],
  state: [],
  runtimes: ["deno"],
  summary:
    "CSV Import (master key: multipart, batch insert, validation) and Export (through the CRUD as the caller: CLP, read ACL, field allowlist, row cap, streamed).",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const crud = deps.traits["crud"];
    const schema = deps.traits["schema"];

    /** The columns `className` may export: its export fields and its schema fields (never `ACL`). */
    const allowedColumns = async (className: string): Promise<string[]> => {
      const def = await schema?.resolve?.(className).catch(() => null);
      const names = Object.keys(def?.fields ?? {}).filter((k) => k !== "ACL");
      return [...new Set([...SERVER_COLUMNS, ...names])];
    };

    /** The fields of `className` a file may bring, by name. */
    const importFields = async (className: string): Promise<Map<string, CloudSchemaField>> => {
      const def = await schema?.resolve?.(className);
      return new Map(
        Object.entries<CloudSchemaField>(def?.fields ?? {})
          .filter(([name]) => name !== "ACL" && !SERVER_COLUMNS.includes(name)),
      );
    };
    const isRequired = (f: CloudSchemaField) => !!f.required && f.defaultValue === undefined;

    const api = {
      async importCSV(
        className: string,
        csvText: string,
        options: { batchSize?: number; dryRun?: boolean } = {},
      ) {
        if (!IMPORTABLE.includes(className)) {
          throw ZenithErrors.validationFailed(
            `The class '${className}' cannot be imported.`,
          );
        }
        const batchSize = options.batchSize ?? 50;
        if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH) {
          throw ZenithErrors.validationFailed(`batchSize must be from 1 to ${MAX_BATCH}.`);
        }
        const rows = parseCsvObjects(csvText);
        if (!rows.length) throw ZenithErrors.validationFailed("The CSV has no rows.");

        const fields = await importFields(className);
        // A file this server exported brings them; the server sets its own.
        const columns = Object.keys(rows[0]).filter((c) => !SERVER_COLUMNS.includes(c));
        const unknown = columns.filter((c) => !fields.has(c));
        if (unknown.length) {
          throw ZenithErrors.validationFailed(
            `${className} does not have these fields: ${unknown.join(", ")}.`,
          );
        }
        const required = [...fields].filter(([, f]) => isRequired(f)).map(([name]) => name);
        const errors: Array<{ row: number; field: string; message: string }> = [];
        const valid: Record<string, any>[] = [];

        for (let i = 0; i < rows.length; i++) {
          const record: Record<string, any> = {};
          const before = errors.length;
          const wrong = (field: string, message: string) =>
            errors.push({ row: i + 2, field, message });
          for (const field of required) {
            if (!rows[i][field]) wrong(field, `The field '${field}' is required.`);
          }
          for (const name of columns) {
            const text = rows[i][name];
            if (!text) continue;
            try {
              record[name] = cellValue(text, fields.get(name)!);
            } catch (e) {
              wrong(name, `'${text.slice(0, 100)}' ${(e as Error).message}.`);
            }
          }
          if (errors.length > before) continue;
          if (className === "Deal" && (record.stage === "won" || record.stage === "lost")) {
            // It closed some day before this import: the file's `closeDate`, unless it is still to come.
            const today = now();
            const { closeDate } = record;
            Object.assign(record, closedAt(record, closeDate < today ? closeDate : today));
          }
          // As the piece's own routes: the owner has the record; the customer of an invoice reads it.
          const ACL = aclFor([record.owner?.objectId], [record.customer?.objectId]);
          valid.push(applyFields(className, Object.fromEntries(fields), {
            ...record,
            ...(ACL ? { ACL } : {}),
          }));
        }

        if (options.dryRun) {
          return { dryRun: true, totalRows: rows.length, valid: valid.length, errors };
        }

        // Inserción por lotes
        let inserted = 0;
        for (let i = 0; i < valid.length; i += batchSize) {
          const batch = valid.slice(i, i + batchSize);
          await Promise.all(
            batch.map((row) =>
              db.create(className, { ...row, createdAt: now(), updatedAt: now() })
            ),
          );
          inserted += batch.length;
        }

        return { totalRows: rows.length, inserted, skipped: rows.length - valid.length, errors };
      },

      /**
       * The records of `className` that `ctx` reads through the CRUD (the master key when omitted), as a CSV
       * download written page by page. `fields` must be in the class's allowlist; `where` is a Parse query (checked
       * by the CRUD) and `filter` a FilterGroup applied to the rows read. At most MAX_EXPORT_ROWS rows.
       */
      async exportCSV(
        className: string,
        filter?: string,
        fields?: string[],
        ctx: any = { master: true },
        where?: Record<string, unknown>,
      ): Promise<Response> {
        clientClassName(className);
        const allowed = await allowedColumns(className);
        const columns = fields?.length ? fields : allowed;
        const outside = columns.filter((f) => !allowed.includes(f));
        if (outside.length) {
          throw ZenithErrors.validationFailed(
            `Fields not exportable from ${className}: ${outside.join(", ")}.`,
          );
        }
        const filterGroup = parseFilterParam(filter ?? undefined);
        const keys = columns.filter((c) => !SERVER_COLUMNS.includes(c)).join(",");
        const page = (skip: number) =>
          crud.listClass(className, {
            where: where ?? {},
            limit: MAX_LIMIT,
            skip,
            order: "createdAt",
            ...(keys ? { keys } : {}),
          }, ctx);

        // The first page is read before answering, so a refused class or query is an error, not a broken file.
        const first: Record<string, any>[] = (await page(0)).results;
        const enc = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          async start(controller) {
            try {
              controller.enqueue(enc.encode(columns.join(",") + "\n"));
              let written = 0;
              let rows = first;
              for (let skip = 0;; skip += MAX_LIMIT) {
                const out = (filterGroup ? rows.filter((r) => applyFilter(r, filterGroup)) : rows)
                  .slice(0, MAX_EXPORT_ROWS - written);
                if (out.length) {
                  controller.enqueue(
                    enc.encode(
                      out.map((r) => columns.map((c) => csvCell(r[c])).join(",")).join("\n") +
                        "\n",
                    ),
                  );
                }
                written += out.length;
                if (rows.length < MAX_LIMIT || written >= MAX_EXPORT_ROWS) break;
                rows = (await page(skip + MAX_LIMIT)).results;
              }
              controller.close();
            } catch (e) {
              console.error("[ZenithCSV] export failed mid-stream:", e);
              controller.error(e);
            }
          },
        });
        const filename = `${className.toLowerCase()}_export_${
          new Date().toISOString().slice(0, 10)
        }.csv`;

        return new Response(body, {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="${filename}"`,
            "Zen-Max-Records": String(MAX_EXPORT_ROWS),
          },
        });
      },

      /** The classes a file may be imported into, with their fields (any readable class exports). */
      async schema() {
        return {
          classes: await Promise.all(IMPORTABLE.map(async (name) => {
            const fields = await importFields(name);
            return {
              name,
              fields: [...fields.keys()],
              required: [...fields].filter(([, f]) => isRequired(f)).map(([field]) => field),
            };
          })),
        };
      },
    };

    const csv_routes = [
      {
        method: "POST" as const,
        path: "/zen/csv/import/:className",
        // A CSV file is bigger than a JSON request: up to 10 MiB, like a file upload.
        maxBodyBytes: 10 * 1024 * 1024,
        _openapi: {
          summary: "Importa registros desde un CSV",
          description: "Por multipart/form-data.",
          tags: ["CSV"],
          parameters: [
            {
              name: "className",
              in: "path",
              required: true,
              schema: { type: "string", enum: IMPORTABLE },
            },
            {
              name: "dryRun",
              in: "query",
              schema: { type: "boolean" },
              description: "Validar sin insertar",
            },
            {
              name: "batchSize",
              in: "query",
              schema: { type: "integer", minimum: 1, maximum: MAX_BATCH },
              description: "Registros por lote, de 1 a 1000 (default 50)",
            },
          ],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/csv/import/:className", req.url)!;
            const url = new URL(req.url);
            const dryRun = url.searchParams.get("dryRun") === "true";
            const batchSize = Number(url.searchParams.get("batchSize") ?? "50");

            const contentType = req.headers.get("content-type") ?? "";

            let csvText = "";
            if (contentType.includes("multipart/form-data")) {
              const form = await req.formData();
              const file = form.get("file") as File | null;
              if (!file) throw ZenithErrors.validationFailed("Campo 'file' requerido en el form.");
              csvText = await file.text();
            } else {
              csvText = await req.text();
            }

            return jsonRes(await api.importCSV(p.className, csvText, { dryRun, batchSize }), 200);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        // What the caller reads through /classes, and nothing else; API keys per class (data:read).
        access: "user" as const,
        scope: "per-operation" as const,
        method: "GET" as const,
        path: "/zen/csv/export/:className",
        // The rows come redacted from the CRUD.
        readOnly: "as-is" as const,
        _openapi: {
          summary: "Exporta a CSV",
          description: "Descarga los registros que quien llama puede leer.",
          tags: ["CSV"],
          parameters: [
            {
              name: "className",
              in: "path",
              required: true,
              schema: { type: "string" },
            },
            {
              name: "where",
              in: "query",
              schema: { type: "string" },
              description: "Parse query (JSON), checked like /classes",
            },
            {
              name: "filter",
              in: "query",
              schema: { type: "string" },
              description: "FilterGroup JSON",
            },
            {
              name: "fields",
              in: "query",
              schema: { type: "string" },
              description: "Columnas a incluir (comma-separated)",
            },
          ],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/csv/export/:className", req.url)!;
            const url = new URL(req.url);
            const filter = url.searchParams.get("filter") ?? undefined;
            const fields = fieldList(url.searchParams.get("fields") ?? undefined);
            const rawWhere = url.searchParams.get("where");
            let where: Record<string, unknown> | undefined;
            if (rawWhere) {
              try {
                where = JSON.parse(rawWhere);
              } catch (_e) {
                throw ZenithErrors.invalidQuery("where is not valid JSON.");
              }
            }
            return await api.exportCSV(p.className, filter, fields, ctx, where);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        // The names of the business fields, and nothing of their records.
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/csv/schema",
        readOnly: true,
        _openapi: { summary: "Clases y campos que admite el CSV", tags: ["CSV"] },
        handler: async (_req: Request, _ctx: any) => jsonRes(await api.schema()),
      },
    ];

    describeBodies(csv_routes, {
      "POST /zen/csv/import/:className": {
        required: true,
        content: { ...fileForm().content, "text/csv": { schema: { type: "string" } } },
      },
    });

    const problems = listOf(
      object({ row: "integer! La línea del archivo", field: "string!", message: "string!" }),
    );
    describeAnswers(csv_routes, {
      "POST /zen/csv/import/:className": {
        oneOf: [
          object({
            totalRows: "integer!",
            inserted: "integer!",
            skipped: "integer!",
            errors: problems,
          }, {
            required: ["errors"],
          }),
          object({
            dryRun: "boolean! Con dryRun=true: no se guarda nada",
            totalRows: "integer!",
            valid: "integer!",
            errors: problems,
          }, { required: ["errors"] }),
        ],
      },
      "GET /zen/csv/export/:className": content("text/csv"),
      "GET /zen/csv/schema": object({
        classes: listOf(object({ name: "string!", fields: "string[]!", required: "string[]!" })),
      }, { required: ["classes"] }),
    });

    return {
      csv_routes: [...csv_routes, ...dataTransferRoutes(crud, schema)],
      csvManager: api,
    };
  },
});
