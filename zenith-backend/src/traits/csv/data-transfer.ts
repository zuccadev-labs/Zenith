/**
 * A class in and out, whole, for whoever administers the server: `POST /zen/import/:className` and
 * `GET /zen/export/:className`, both with master access.
 *
 * The import keeps `objectId`, `createdAt` and `updatedAt`, as Parse's does, so pointers between classes stay good. It
 * takes up to {@link MAX_IMPORT_ROWS} rows a request, as JSON, NDJSON or CSV, and answers one result per row in the
 * order they came: a bad row does not stop the others. The export streams NDJSON, CSV or Parse's
 * `{"results": […]}`, one page in memory at a time (`crud.exportPages`), and the import reads all three back.
 */
import {
  describeAnswers,
  describeBodies,
  free,
  listOf,
  object,
  results,
} from "../../core/openapi-body.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { jsonRes, pathParams } from "../../core/trait-utils.ts";
import { csvRowToObject, parseCsvObjects } from "./csv-parse.ts";
import { csvCell } from "./csv.trait.ts";
import { fieldList } from "../rest/crud.guard.ts";
import type { ImportOptions } from "../rest/crud.trait.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
type Doc = Record<string, Any>;

/** Rows of one import request; a bigger file goes in several. */
export const MAX_IMPORT_ROWS = 1000;
/** Rows written at once. */
const CONCURRENCY = 10;

const FORMATS = {
  ndjson: { type: "application/x-ndjson", extension: "ndjson" },
  csv: { type: "text/csv; charset=utf-8", extension: "csv" },
  json: { type: "application/json", extension: "json" },
} as const;

/** The rows of an import body, by its `Content-Type`. An NDJSON or CSV row that cannot be read is its own error. */
export function importRows(contentType: string, text: string, fields: Doc): Array<Doc | Error> {
  const attempt = (fn: () => Doc): Doc | Error => {
    try {
      return fn();
    } catch (e) {
      return e as Error;
    }
  };
  const invalid = (msg: string) => new ZenithError(ZenithErrorCode.INVALID_JSON, msg, 400);
  if (/^text\/csv\b/i.test(contentType)) {
    return parseCsvObjects(text).map((r) => attempt(() => csvRowToObject(r, fields)));
  }
  if (/ndjson|jsonl/i.test(contentType)) {
    return text.split("\n").filter((l) => l.trim()).map((l) =>
      attempt(() => {
        try {
          return JSON.parse(l);
        } catch {
          throw invalid("The line is not valid JSON.");
        }
      })
    );
  }
  let body: Any;
  try {
    body = JSON.parse(text);
  } catch {
    throw invalid("The body must be JSON, NDJSON (application/x-ndjson) or CSV (text/csv).");
  }
  const rows = Array.isArray(body) ? body : body?.results;
  if (!Array.isArray(rows)) throw invalid('The body must be an array or {"results": [...]}.');
  return rows;
}

const flag = (url: URL, name: string): boolean => {
  const v = url.searchParams.get(name);
  if (v === null || v === "false" || v === "0") return false;
  if (v === "" || v === "true" || v === "1") return true;
  throw ZenithErrors.validationFailed(`${name} must be true or false.`);
};

/** The two routes, over the CRUD's `importable`, `importObject` and `exportPages`. */
export function dataTransferRoutes(crud: Any, schema: Any) {
  const fieldsOf = async (className: string): Promise<Doc> =>
    (await schema?.resolve?.(className))?.fields ?? {};

  const importRoute = async (req: Request, ctx: Any) => {
    const url = new URL(req.url);
    const { className } = pathParams("/zen/import/:className", req.url)!;
    await crud.importable(className, ctx);
    const mode = url.searchParams.get("mode") ?? "insert";
    if (mode !== "insert" && mode !== "overwrite") {
      throw ZenithErrors.validationFailed("mode must be insert or overwrite.");
    }
    const options: ImportOptions = {
      overwrite: mode === "overwrite",
      triggers: flag(url, "triggers"),
      dryRun: flag(url, "dryRun"),
    };
    const rows = importRows(
      req.headers.get("content-type") ?? "",
      await req.text(),
      await fieldsOf(className),
    );
    if (rows.length > MAX_IMPORT_ROWS) {
      throw ZenithErrors.validationFailed(
        `An import takes at most ${MAX_IMPORT_ROWS} rows per request; send the file in parts.`,
      );
    }
    const totals = { created: 0, updated: 0, failed: 0 };
    const results: Doc[] = new Array(rows.length);
    const one = async (i: number) => {
      const row = rows[i];
      try {
        if (row instanceof Error) throw row;
        const done = await crud.importObject(className, row, ctx, options);
        totals[done.created ? "created" : "updated"]++;
        results[i] = { success: done };
      } catch (e) {
        totals.failed++;
        // The database's own message may carry values and names of indexes: the log keeps it, the answer does not.
        if (!(e instanceof ZenithError)) console.error(`[import] ${className}, row ${i}:`, e);
        results[i] = {
          error: e instanceof ZenithError ? { code: e.code, error: e.message } : {
            code: ZenithErrorCode.INTERNAL_SERVER_ERROR,
            error: "The row could not be stored.",
          },
        };
      }
    };
    for (let i = 0; i < rows.length; i += CONCURRENCY) {
      // Rows with the same objectId go one after another, in the order they came.
      const turn = new Map<unknown, Promise<void>>();
      await Promise.all(
        rows.slice(i, i + CONCURRENCY).map((row, k) => {
          const id = (row as Doc | null)?.objectId;
          if (!id) return one(i + k);
          const mine = (turn.get(id) ?? Promise.resolve()).then(() => one(i + k));
          turn.set(id, mine);
          return mine;
        }),
      );
    }
    return jsonRes({ className, dryRun: options.dryRun, total: rows.length, ...totals, results });
  };

  const exportRoute = async (req: Request, ctx: Any) => {
    const url = new URL(req.url);
    const { className } = pathParams("/zen/export/:className", req.url)!;
    const name = url.searchParams.get("format") ?? "ndjson";
    if (!Object.hasOwn(FORMATS, name)) {
      throw ZenithErrors.validationFailed("format must be ndjson, csv or json.");
    }
    const format = name as keyof typeof FORMATS;
    let where: unknown;
    try {
      where = JSON.parse(url.searchParams.get("where") || "{}");
    } catch {
      throw ZenithErrors.invalidQuery("where is not valid JSON.");
    }
    const keys = fieldList(url.searchParams.get("keys") ?? undefined);
    const pages: AsyncGenerator<Doc[]> = crud.exportPages(
      className,
      { where, keys: keys.join(",") },
      ctx,
    );
    // The first page is read before answering, so a refused class or query is an error, not a broken file.
    let page = await pages.next();
    const columns = format !== "csv"
      ? []
      : keys.length
      ? [...new Set(["objectId", "createdAt", "updatedAt", ...keys])]
      : [
        ...new Set(["objectId", ...Object.keys(await fieldsOf(className)), "createdAt"]),
      ].filter((c) => c !== "ACL" && c !== "updatedAt").concat("updatedAt", "ACL");
    const enc = new TextEncoder();
    let count = 0;
    const lines = (rows: Doc[]): string => {
      if (format === "csv") {
        return rows.map((r) => columns.map((c) => csvCell(r[c])).join(",") + "\n").join("");
      }
      if (format === "ndjson") return rows.map((r) => JSON.stringify(r) + "\n").join("");
      return rows.map((r) => (count++ ? "," : "") + "\n" + JSON.stringify(r)).join("");
    };
    const head = format === "csv"
      ? columns.join(",") + "\n"
      : format === "json"
      ? '{"results":['
      : "";
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (head) controller.enqueue(enc.encode(head));
      },
      // One page per pull: a slow reader makes the export wait instead of filling the memory.
      async pull(controller) {
        try {
          if (page.done) {
            if (format === "json") controller.enqueue(enc.encode("\n]}\n"));
            controller.close();
            return;
          }
          controller.enqueue(enc.encode(lines(page.value)));
          page = await pages.next();
        } catch (e) {
          // The connection is cut, so whoever downloads knows the file is not whole.
          console.error(`[export] ${className} failed midway:`, e);
          controller.error(e);
        }
      },
      async cancel() {
        await pages.return(undefined);
      },
    });
    return new Response(body, {
      headers: {
        "content-type": FORMATS[format].type,
        "content-disposition": `attachment; filename="${className}.${FORMATS[format].extension}"`,
      },
    });
  };

  const param = (name: string, description: string, schema: Doc = { type: "string" }) => ({
    name,
    in: "query",
    schema,
    description,
  });
  const classParam = {
    name: "className",
    in: "path",
    required: true,
    schema: { type: "string" },
  };
  const routes = [
    {
      method: "POST" as const,
      path: "/zen/import/:className",
      access: "master" as const,
      maxBodyBytes: 10 * 1024 * 1024,
      _openapi: {
        summary: "Importa objetos conservando su objectId y sus fechas",
        description:
          "Hasta 1000 filas en JSON, NDJSON o CSV. Responde un resultado por fila, en el mismo orden.",
        tags: ["CSV"],
        parameters: [
          classParam,
          param("mode", "Qué hacer con un objectId que ya existe: error o cambiarlo", {
            type: "string",
            enum: ["insert", "overwrite"],
          }),
          param("triggers", "Correr triggers, eventos y LiveQuery (no por defecto)", {
            type: "boolean",
          }),
          param("dryRun", "Comprobar sin guardar", { type: "boolean" }),
        ],
      },
      handler: importRoute,
    },
    {
      method: "GET" as const,
      path: "/zen/export/:className",
      access: "master" as const,
      // The rows already come redacted from the CRUD; the router would have to hold the whole file to do it.
      readOnly: "as-is" as const,
      _openapi: {
        summary: "Exporta una clase entera",
        description: "En streaming, sin límite de filas: NDJSON, CSV o JSON.",
        tags: ["CSV"],
        parameters: [
          classParam,
          param("format", "ndjson por defecto", { type: "string", enum: Object.keys(FORMATS) }),
          param("where", "Consulta de Parse, en JSON"),
          param("keys", "Campos, separados por comas"),
        ],
      },
      handler: exportRoute,
    },
  ];

  describeBodies(routes, {
    "POST /zen/import/:className": {
      required: true,
      content: {
        "application/json": { schema: listOf(free("Un objeto, con su objectId y sus fechas")) },
        "application/x-ndjson": { schema: { type: "string" } },
        "text/csv": { schema: { type: "string" } },
      },
    },
  });

  const row = {
    oneOf: [
      object({ success: object({ objectId: "string", created: "boolean!" }) }, {
        required: ["success"],
      }),
      object({ error: object({ code: "integer!", error: "string!" }) }, { required: ["error"] }),
    ],
  };
  const file = { type: "string" } as const;
  describeAnswers(routes, {
    "POST /zen/import/:className": object({
      className: "string!",
      dryRun: "boolean!",
      total: "integer!",
      created: "integer!",
      updated: "integer!",
      failed: "integer!",
      results: listOf(row, "Uno por objeto, en su orden"),
    }),
    "GET /zen/export/:className": {
      content: {
        "application/json": { schema: results(free("Un objeto")) },
        "application/x-ndjson": { schema: file },
        "text/csv": { schema: file },
      },
    },
  });
  return routes;
}
