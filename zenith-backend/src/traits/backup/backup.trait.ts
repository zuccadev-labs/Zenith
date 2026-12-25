/**
 * An app out and into another one, whole, for `zen backup` and `zen restore`. Master access only, and never read-only:
 * a backup carries what read-only access does not see.
 *
 * - `GET /zen/backup`: what there is to copy, with counts, the stored schemas and what stays out (contents.ts).
 * - `GET /zen/backup/rows/:className`: rows of a class or of a Relation (`_Join:<key>:<class>`), as they are stored,
 *   in NDJSON. A part at a time, each with a last line that says where the next one starts: a cut costs one part.
 * - `GET /zen/backup/files/:objectId`: the content of a `_File`, read from wherever it is.
 * - `POST /zen/restore/rows/:className`: writes rows as they came, with their ids and dates: no triggers, defaults or
 *   validation, which a row already passed once. What is there and equal is left alone, so repeating it is safe.
 * - `PUT /zen/restore/files/:objectId`: a content and its record, checked against the sum it came with.
 *
 * Schemas and parameters come in by `/schemas` and `/config`, with their usual checks.
 */
import { createHash } from "node:crypto";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { ZENITH_VERSION } from "../../version.ts";
import { invalidateRoleCaches } from "../../security/roles.ts";
import { idPages } from "../rest/id-pages.ts";
import { createJoinIndexes } from "../rest/join-indexes.ts";
import { type ContentStore, ContentStoreError } from "../storage/content-store.ts";
import {
  canonical,
  decodeValue,
  type Doc,
  encodeValue,
  leftOut,
  OWN_PART,
  relationOf,
} from "./contents.ts";

/** The layout of a backup this server writes and reads. */
export const BACKUP_FORMAT = 1;
/** Rows of one `POST /zen/restore/rows`. */
export const MAX_RESTORE_ROWS = 1000;
/** A part of a class ends at the first of these. */
const PART_ROWS = 20_000;
const PART_BYTES = 16 * 1024 * 1024;
/** Rows read, and written, at once. */
const PAGE = 500;
const CONCURRENCY = 20;
/** The record of a file, sent before its content. */
const MAX_RECORD_BYTES = 1024 * 1024;

const FILE = "_File";
const ROLE = "_Role";
/** Where a content is: another server's business. */
const PLACE = ["storageKey", "store"];

type Mode = "insert" | "overwrite" | "check";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const badRow = (msg: string) => new ZenithError(ZenithErrorCode.INVALID_JSON, msg, 400);
const isObject = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

/** An encoded row without what each server decides for itself. */
const comparable = (className: string, row: Doc): string =>
  canonical(
    className === FILE
      ? Object.fromEntries(Object.entries(row).filter(([k]) => !PLACE.includes(k)))
      : row,
  );

/** The first line of `body` and the rest of it. */
async function firstLine(
  body: ReadableStream<Uint8Array>,
): Promise<{ line: string; rest: AsyncGenerator<Uint8Array> }> {
  const reader = body.getReader();
  const head: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw badRow("The first line of the body must be the record of the file.");
    const at = value.indexOf(10);
    head.push(at < 0 ? value : value.subarray(0, at));
    size += head.at(-1)!.byteLength;
    if (size > MAX_RECORD_BYTES) {
      await reader.cancel().catch(() => {});
      throw badRow("The record of the file is too large.");
    }
    if (at < 0) continue;
    return {
      line: await new Blob(head as BlobPart[]).text(),
      rest: (async function* () {
        try {
          if (at + 1 < value.byteLength) yield value.subarray(at + 1);
          for (;;) {
            const next = await reader.read();
            if (next.done) return;
            yield next.value;
          }
        } finally {
          reader.cancel().catch(() => {});
        }
      })(),
    };
  }
}

/** The SHA-256 and size of what goes through. */
async function sumOf(
  chunks: AsyncIterable<Uint8Array>,
): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const c of chunks) {
    hash.update(c);
    bytes += c.byteLength;
  }
  return { sha256: hash.digest("hex"), bytes };
}

/**
 * @barrits-trait ZenithBackup
 * @barrits-summary ZenithBackup
 * @barrits-provides backup-routes, backup
 * @barrits-consumes db, fileStore, schema
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const BackupTrait = createTraitDescriptor({
  name: "ZenithBackup",
  provides: ["backup-routes", "backup"],
  consumes: ["db", "fileStore", "schema"],
  state: [],
  runtimes: ["deno"],
  summary: "A whole app out and into another: schemas, rows, relations and files, for zen backup.",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const files = deps.traits["fileStore"];
    const schema = deps.traits["schema"];

    const answered = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (e) {
        if (!(e instanceof ContentStoreError)) throw e;
        console.error(`[backup] ${e.message}`);
        throw new ZenithError(
          ZenithErrorCode.FILE_SAVE_ERROR,
          "The file storage is not available. Try again later.",
          503,
        );
      }
    };

    /** The class or relation a route names, if a backup holds it. */
    // deno-lint-ignore no-explicit-any
    const classOf = (ctx: any): string => {
      let name = "";
      try {
        name = decodeURIComponent(String(ctx?.params?.className ?? ""));
      } catch { /* refused below */ }
      const why = leftOut(name);
      if (why) {
        throw new ZenithError(
          ZenithErrorCode.OPERATION_FORBIDDEN,
          `${JSON.stringify(name)} is not part of a backup: ${why}.`,
          403,
        );
      }
      return name;
    };

    /** The base roles (rbac piece) without members or ACL: as the server made them. */
    const untouchedRoles = async (name?: string): Promise<Doc[]> => {
      const out: Doc[] = [];
      const roles: Doc[] = await db.find(ROLE, { base: true, ...(name ? { name } : {}) }, {});
      for (const r of roles) {
        const member = Object.keys(r.ACL ?? {}).length || r.users || r.roles ||
          await db.findOne(`_Join:users:${ROLE}`, { owningId: r.objectId }) ||
          await db.findOne(`_Join:roles:${ROLE}`, { owningId: r.objectId });
        if (!member) out.push(r);
      }
      return out;
    };

    const api = {
      /** What a backup of the app holds now, and what it leaves out. */
      inventory: async () => {
        const schemas: Doc[] = [];
        for await (const page of idPages(db, "_SCHEMA", {}, PAGE)) schemas.push(...page);
        const names = new Set<string>([
          ...await db.listClasses(),
          ...schemas.map((s) => String(s.className)),
        ]);
        const classes: Doc[] = [];
        const excluded: Doc[] = [];
        for (const name of [...names].sort()) {
          const reason = leftOut(name);
          if (reason === OWN_PART) continue;
          const rows = await db.count(name, {});
          if (reason) {
            if (rows) excluded.push({ className: name, rows, reason });
          } else {
            const relation = relationOf(name);
            const seeded = name === ROLE && rows ? (await untouchedRoles()).length : 0;
            classes.push({
              className: name,
              ...(relation ? { relation } : {}),
              rows,
              // Base roles the server makes at boot and nobody uses yet: an app with only them is empty.
              ...(seeded ? { seeded } : {}),
            });
          }
        }
        // Also those of the classes defined in code. They come out of the database in the clear.
        const sensitive = (await schema.loadSchemas() as Doc[]).flatMap((s) =>
          Object.entries<Doc>(s.fields ?? {}).filter(([, f]) => f?.sensitive === true)
            .map(([f]) => `${s.className}.${f}`)
        ).sort();
        return {
          format: BACKUP_FORMAT,
          zenith: ZENITH_VERSION,
          classes,
          schemas: schemas.filter((s) => !leftOut(String(s.className))).map((s) => ({
            className: s.className,
            fields: encodeValue(s.fields ?? {}),
            classLevelPermissions: s.clp ?? {},
            indexes: s.indexes ?? {},
          })),
          sensitive,
          excluded,
        };
      },

      /** Writes (or, with `check`, only compares) encoded rows. Every row gets one outcome. */
      restoreRows: async (className: string, rows: Doc[], mode: Mode) => {
        const ids = rows.map((r) => r.objectId);
        if (ids.some((id) => typeof id !== "string" || !id)) {
          throw badRow("Every row needs its objectId.");
        }
        const stored = async (some: string[]) =>
          new Map<string, Doc>(
            (await db.find(className, { objectId: { $in: some } }, { limit: some.length }) as Doc[])
              .map((r) => [String(r.objectId), encodeValue(r) as Doc]),
          );
        if (mode !== "check" && relationOf(className)) await createJoinIndexes(db, className);
        const before = await stored(ids);
        const out = {
          created: 0,
          same: 0,
          replaced: 0,
          /** `check`: rows that are not there. */
          missing: [] as string[],
          /** There with another content, and left as they are. */
          different: [] as string[],
          failed: [] as Array<{ objectId: string; error: string }>,
        };
        const equal = (a: Doc | undefined, b: Doc) =>
          !!a && comparable(className, a) === comparable(className, b);

        const one = async (row: Doc): Promise<void> => {
          const id: string = row.objectId;
          let now = before.get(id);
          if (!now && mode === "check") return void out.missing.push(id);
          if (!now) {
            // The content of a file goes with its record.
            if (className === FILE) {
              throw badRow("Files are restored one by one, with their content.");
            }
            if (className === ROLE && await db.findOne(ROLE, { name: row.name })) {
              // Two roles of one name would be one too many: the backup's takes the place of the server's.
              const [mine] = await untouchedRoles(row.name);
              if (!mine) return void out.different.push(id);
              await db.delete(ROLE, { objectId: mine.objectId });
            }
            try {
              await db.insert(className, decodeValue(row) as Doc);
              return void out.created++;
            } catch (e) {
              now = (await stored([id])).get(id);
              if (!now) throw e;
            }
          }
          if (equal(now, row)) return void out.same++;
          if (mode !== "overwrite" || className === FILE) return void out.different.push(id);
          const { objectId: _id, createdAt, updatedAt, ...fields } = decodeValue(row) as Doc;
          const gone = Object.keys(now).filter((k) => !Object.hasOwn(row, k));
          await db.update(className, id, {
            ...fields,
            ...Object.fromEntries(gone.map((k) => [k, { __op: "Delete" }])),
          });
          if (db.supports("setDates")) {
            await db.setDates(className, id, {
              ...(createdAt ? { createdAt } : {}),
              ...(updatedAt ? { updatedAt } : {}),
            });
          }
          out.replaced++;
        };
        for (let i = 0; i < rows.length; i += CONCURRENCY) {
          await Promise.all(
            rows.slice(i, i + CONCURRENCY).map((row) =>
              one(row).catch((e) => {
                if (e instanceof ZenithError) throw e;
                // The database's message may carry values: the log keeps it, the answer does not.
                console.error(`[backup] ${className}/${row.objectId} not restored:`, e);
                const unique = (e as { code?: number }).code === 11000;
                out.failed.push({
                  objectId: row.objectId,
                  error: unique
                    ? "Another object has the same value in a unique index."
                    : "The row could not be stored.",
                });
              })
            ),
          );
        }
        if (relationOf(className)?.className === ROLE || className === ROLE) invalidateRoleCaches();
        return out;
      },

      /** Stores a content and its `_File`; what is there and equal stays. No triggers run. */
      restoreFile: async (
        objectId: string,
        head: Doc,
        content: AsyncGenerator<Uint8Array>,
      ): Promise<"created" | "same" | "different"> => {
        const { file: record, sha256, bytes } = head;
        if (
          !isObject(record) || record.objectId !== objectId || !/^[0-9a-f]{64}$/.test(sha256) ||
          !Number.isSafeInteger(bytes) || bytes < 0
        ) throw badRow("The first line must be {file, sha256, bytes} for this objectId.");
        const old: Doc | null = await db.read(FILE, objectId);
        if (old) {
          const store: ContentStore = files.contents().of(old);
          const key = String(old.storageKey ?? old.objectId);
          const size = await store.size(key);
          const body = size === null ? null : await store.read(key, 0, size);
          // Read whole, so the client that is sending it gets an answer and not a cut.
          await sumOf(content);
          return body && (await sumOf(body)).sha256 === sha256 &&
              comparable(FILE, encodeValue(old) as Doc) === comparable(FILE, record)
            ? "same"
            : "different";
        }
        const store: ContentStore = files.contents().current();
        // A key of its own: two apps may keep their files in one place.
        const storageKey = crypto.randomUUID();
        const hash = createHash("sha256");
        let read = 0;
        const checked = async function* () {
          for await (const c of content) {
            read += c.byteLength;
            if (read > bytes) throw badRow("The content is longer than it says.");
            hash.update(c);
            yield c;
          }
          if (read !== bytes || hash.digest("hex") !== sha256) {
            throw badRow("The content does not match its SHA-256.");
          }
        };
        await store.put(
          storageKey,
          ReadableStream.from(checked()) as ReadableStream<Uint8Array>,
          String(record.contentType ?? "application/octet-stream"),
          bytes,
        );
        try {
          const { storageKey: _key, store: _store, ...rest } = decodeValue(record) as Doc;
          await db.insert(FILE, {
            ...rest,
            storageKey,
            ...(store.kind === "s3" ? { store: "s3" } : {}),
          });
        } catch (e) {
          await store.remove(storageKey).catch(() => {});
          throw e;
        }
        return "created";
      },
    };

    const rowsRoute = (req: Request, className: string): Response => {
      const after = new URL(req.url).searchParams.get("after") ?? "";
      const pages = idPages(db, className, {}, PAGE, after);
      const enc = new TextEncoder();
      let rows = 0, bytes = 0, last = after;
      const body = new ReadableStream<Uint8Array>({
        // One page per pull: a slow reader makes the backup wait instead of filling the memory.
        async pull(controller) {
          try {
            const page = rows >= PART_ROWS || bytes >= PART_BYTES ? null : await pages.next();
            if (!page || page.done) {
              const end = { rows, next: page ? null : last };
              controller.enqueue(enc.encode(JSON.stringify({ $end: end }) + "\n"));
              controller.close();
              await pages.return(undefined);
              return;
            }
            const chunk = enc.encode(
              page.value.map((r) => JSON.stringify(encodeValue(r)) + "\n").join(""),
            );
            rows += page.value.length;
            bytes += chunk.byteLength;
            last = String(page.value.at(-1)!.objectId);
            controller.enqueue(chunk);
          } catch (e) {
            console.error(`[backup] ${className} failed midway:`, e);
            controller.error(e);
          }
        },
        async cancel() {
          await pages.return(undefined);
        },
      });
      return new Response(body, { headers: { "content-type": "application/x-ndjson" } });
    };

    const classParam = {
      name: "className",
      in: "path",
      required: true,
      schema: { type: "string" },
      description: "Una clase, o `_Join:<campo>:<clase>` para una relación",
    };
    const idParam = { name: "objectId", in: "path", required: true, schema: { type: "string" } };
    const count = { type: "integer" };
    const idList = { type: "array", items: { type: "string" } };
    const answer = (description: string, content: Doc) => ({ "200": { description, content } });
    const jsonOf = (schema: Doc) => ({ "application/json": { schema } });

    const routes = [
      {
        method: "GET" as const,
        path: "/zen/backup",
        // Names, default values and CLPs of every class, whole.
        readOnly: false,
        _openapi: {
          summary: "Lo que entra en una copia de la app y lo que no",
          description:
            "Clases y relaciones con su número de filas, los esquemas guardados, los campos sensibles (que salen descifrados) y, en `excluded`, lo que se queda fuera con su motivo.",
          tags: ["Backup"],
          responses: answer(
            "El inventario",
            jsonOf({
              type: "object",
              properties: {
                format: count,
                zenith: { type: "string" },
                classes: { type: "array", items: { type: "object" } },
                schemas: { type: "array", items: { type: "object" } },
                sensitive: idList,
                excluded: { type: "array", items: { type: "object" } },
              },
            }),
          ),
        },
        handler: async () => json(await api.inventory()),
      },
      {
        method: "GET" as const,
        path: "/zen/backup/rows/:className",
        readOnly: false,
        _openapi: {
          summary: "Filas de una clase o relación, tal como están guardadas",
          description:
            'NDJSON por partes. La última línea es `{"$end": {rows, next}}`: con `next`, la parte siguiente se pide con `?after=<next>`. Sin esa línea, la respuesta se cortó.',
          tags: ["Backup"],
          parameters: [classParam, {
            name: "after",
            in: "query",
            schema: { type: "string" },
            description: "Empieza después de este objectId",
          }],
          responses: answer("Las filas", {
            "application/x-ndjson": { schema: { type: "string" } },
          }),
        },
        // deno-lint-ignore no-explicit-any
        handler: (req: Request, ctx: any) => rowsRoute(req, classOf(ctx)),
      },
      {
        method: "GET" as const,
        path: "/zen/backup/files/:objectId",
        readOnly: false,
        _openapi: {
          summary: "El contenido de un archivo, por el objectId de su _File",
          tags: ["Backup"],
          parameters: [idParam],
          responses: answer("El contenido", {
            "application/octet-stream": { schema: { type: "string", format: "binary" } },
          }),
        },
        // deno-lint-ignore no-explicit-any
        handler: (_req: Request, ctx: any) =>
          answered(async () => {
            const file = await db.read(FILE, decodeURIComponent(String(ctx?.params?.objectId)));
            const store: ContentStore | null = file && files.contents().of(file);
            const key = String(file?.storageKey ?? file?.objectId);
            const size = store && await store.size(key);
            const body = store && size !== null ? await store.read(key, 0, size) : null;
            if (!body) {
              throw new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "File not found.", 404);
            }
            return new Response(body, {
              headers: {
                "content-type": "application/octet-stream",
                "content-length": String(size),
                "cache-control": "private, no-store",
              },
            });
          }),
      },
      {
        method: "POST" as const,
        path: "/zen/restore/rows/:className",
        maxBodyBytes: 64 * 1024 * 1024,
        _openapi: {
          summary: "Guarda filas de una copia, con sus ids y sus fechas",
          description:
            "Hasta 1000 filas en NDJSON, como las da `/zen/backup/rows`. No corren triggers ni validaciones. Una fila que ya está y es igual se deja; una distinta solo cambia con `mode=overwrite`; `mode=check` compara sin escribir.",
          tags: ["Backup"],
          parameters: [classParam, {
            name: "mode",
            in: "query",
            schema: { type: "string", enum: ["insert", "overwrite", "check"] },
          }],
          requestBody: {
            required: true,
            content: { "application/x-ndjson": { schema: { type: "string" } } },
          },
          responses: answer(
            "Qué pasó con las filas",
            jsonOf({
              type: "object",
              properties: {
                created: count,
                same: count,
                replaced: count,
                missing: idList,
                different: idList,
                failed: { type: "array", items: { type: "object" } },
              },
            }),
          ),
        },
        // deno-lint-ignore no-explicit-any
        handler: async (req: Request, ctx: any) => {
          const className = classOf(ctx);
          const mode = new URL(req.url).searchParams.get("mode") ?? "insert";
          if (mode !== "insert" && mode !== "overwrite" && mode !== "check") {
            throw ZenithErrors.validationFailed("mode must be insert, overwrite or check.");
          }
          const lines = (await req.text()).split("\n").filter((l) => l.trim());
          if (lines.length > MAX_RESTORE_ROWS) {
            throw ZenithErrors.validationFailed(`At most ${MAX_RESTORE_ROWS} rows per request.`);
          }
          const rows = lines.map((l) => {
            let row: unknown;
            try {
              row = JSON.parse(l);
            } catch { /* refused below */ }
            if (!isObject(row)) throw badRow("Each line must be a JSON object.");
            return row;
          });
          return json(await api.restoreRows(className, rows, mode));
        },
      },
      {
        method: "PUT" as const,
        path: "/zen/restore/files/:objectId",
        maxBodyBytes: "own" as const,
        _openapi: {
          summary: "Guarda un archivo de una copia: su registro y su contenido",
          description:
            "La primera línea del cuerpo es `{file, sha256, bytes}` en JSON (`file`, la fila de `_File`); detrás va el contenido. Responde 400 si no coincide con su SHA-256.",
          tags: ["Backup"],
          parameters: [idParam],
          requestBody: {
            required: true,
            content: {
              "application/octet-stream": { schema: { type: "string", format: "binary" } },
            },
          },
          responses: answer(
            "`created`, `same` (ya estaba) o `different` (hay otro con ese id, y se deja)",
            jsonOf({
              type: "object",
              properties: {
                result: { type: "string", enum: ["created", "same", "different"] },
              },
            }),
          ),
        },
        // deno-lint-ignore no-explicit-any
        handler: (req: Request, ctx: any) =>
          answered(async () => {
            if (!req.body) throw badRow("The body must be the record of the file and its content.");
            const { line, rest } = await firstLine(req.body);
            let head: unknown;
            try {
              head = JSON.parse(line);
            } catch { /* refused below */ }
            if (!isObject(head)) throw badRow("The first line of the body must be JSON.");
            const id = decodeURIComponent(String(ctx?.params?.objectId));
            return json({ result: await api.restoreFile(id, head, rest) });
          }),
      },
    ];

    return { "backup-routes": routes, "backup": api };
  },
});
