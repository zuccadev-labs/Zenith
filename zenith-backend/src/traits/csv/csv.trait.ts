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

/** Campos exportables por clase */
const EXPORT_FIELDS: Record<string, string[]> = {
  Contact: [
    "objectId",
    "name",
    "email",
    "phone",
    "company",
    "title",
    "stage",
    "score",
    "currency",
    "createdAt",
    "updatedAt",
  ],
  Lead: [
    "objectId",
    "contactId",
    "stage",
    "score",
    "currency",
    "probability",
    "notes",
    "createdAt",
    "updatedAt",
  ],
  Deal: [
    "objectId",
    "title",
    "amount",
    "stage",
    "pipeline",
    "currency",
    "closeDate",
    "probability",
    "createdAt",
    "updatedAt",
  ],
  Account: [
    "objectId",
    "name",
    "email",
    "phone",
    "industry",
    "website",
    "employees",
    "revenue",
    "createdAt",
    "updatedAt",
  ],
  Product: [
    "objectId",
    "name",
    "sku",
    "price",
    "currency",
    "stock",
    "category",
    "status",
    "createdAt",
    "updatedAt",
  ],
  Employee: [
    "objectId",
    "name",
    "email",
    "role",
    "department",
    "salary",
    "currency",
    "hireDate",
    "status",
    "createdAt",
    "updatedAt",
  ],
  Invoice: [
    "objectId",
    "number",
    "status",
    "currency",
    "subtotal",
    "tax",
    "discount",
    "total",
    "dueDate",
    "paidAt",
    "createdAt",
    "updatedAt",
  ],
};

/** Campos requeridos para importación */
const REQUIRED_FIELDS: Record<string, string[]> = {
  Contact: ["name"],
  Lead: ["contactId", "stage"],
  Deal: ["title", "stage"],
  Account: ["name"],
  Product: ["name", "sku", "price"],
  Employee: ["name", "email", "role"],
  Invoice: ["currency"],
};

/** Most rows one export writes. */
export const MAX_EXPORT_ROWS = 10_000;
/** Fields every export may carry. */
const SERVER_COLUMNS = ["objectId", "createdAt", "updatedAt"];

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
      return [...new Set([...(EXPORT_FIELDS[className] ?? SERVER_COLUMNS), ...names])];
    };

    const api = {
      async importCSV(
        className: string,
        csvText: string,
        options: { batchSize?: number; dryRun?: boolean } = {},
      ) {
        if (!EXPORT_FIELDS[className]) {
          throw ZenithErrors.validationFailed(
            `Clase '${className}' no soportada para importación.`,
          );
        }
        const rows = parseCsvObjects(csvText);
        if (!rows.length) throw ZenithErrors.validationFailed("El CSV no contiene datos válidos.");

        const required = REQUIRED_FIELDS[className] ?? [];
        const errors: Array<{ row: number; field: string; message: string }> = [];
        const valid: Record<string, any>[] = [];

        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          let rowValid = true;
          for (const field of required) {
            if (!row[field]) {
              errors.push({ row: i + 2, field, message: `Campo '${field}' es requerido.` });
              rowValid = false;
            }
          }
          if (rowValid) valid.push(row);
        }

        if (options.dryRun) {
          return { dryRun: true, totalRows: rows.length, valid: valid.length, errors };
        }

        // Inserción por lotes
        const batchSize = options.batchSize ?? 50;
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

      /** The classes with a fixed export list and their required import fields (any readable class exports). */
      schema() {
        return {
          classes: Object.entries(EXPORT_FIELDS).map(([name, fields]) => ({
            name,
            fields,
            required: REQUIRED_FIELDS[name] ?? [],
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
              schema: { type: "string", enum: Object.keys(EXPORT_FIELDS) },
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
              schema: { type: "integer" },
              description: "Registros por lote (default 50)",
            },
          ],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/csv/import/:className", req.url)!;
            const url = new URL(req.url);
            const dryRun = url.searchParams.get("dryRun") === "true";
            const batchSize = parseInt(url.searchParams.get("batchSize") ?? "50", 10);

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
        // Static: the fixed export lists and the import requirements.
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/csv/schema",
        readOnly: true,
        _openapi: { summary: "Clases y campos que admite el CSV", tags: ["CSV"] },
        handler: async (_req: Request, _ctx: any) => jsonRes(api.schema()),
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
