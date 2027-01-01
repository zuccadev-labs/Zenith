/**
 * @module @zenith/cli/commands/restore
 *
 * `zen restore <folder>`: puts a backup of `zen backup` into an app. It checks the whole folder before it writes
 * anything, refuses an app that already has rows unless `--merge`, and at the end asks the server to compare every
 * row and reads every file again.
 *
 * Nothing it writes depends on a previous step having run once: a restore that was cut is run again with `--merge`,
 * and what is already there and equal is left alone.
 */
import { parseArgs } from "@std/cli/parse-args";
import {
  Archive,
  backupKey,
  bytesOf,
  type Doc,
  type FileEntry,
  inventoryOf,
  type Part,
  pool,
  Refused,
  request,
  requestJson,
  retry,
  size,
  summed,
} from "./_backup.ts";
import { loadZenConfig, type ZenCLIConfig } from "./_utils.ts";

export const HELP = `
zen restore — restaura una copia de zen backup en una app

  zen restore <carpeta>
         [--dry-run]         Comprueba la copia y la app, sin escribir nada
         [--merge]           Escribe aunque la app ya tenga datos. También sigue una restauración
                             que se cortó: lo que ya está y es igual se deja
         [--overwrite]       Con --merge: las filas, esquemas y parámetros distintos pasan a ser los
                             de la copia (sin él se quedan como están y se dicen)
         [--no-verify]       No compara todo al terminar
         [--key -]           La clave de una copia cifrada (o la de ZENITH_BACKUP_KEY)

  La app es la de ZENITH_SERVER_URL y ZENITH_APP_ID. No corre triggers.
`;

/** What one request of rows carries, at most. */
const BATCH_ROWS = 500;
const BATCH_BYTES = 8 * 1024 * 1024;
const UPLOADS = 4;

type Mode = "insert" | "overwrite" | "check";

/** Rows of a part of `parts` in batches of text. */
async function* batches(archive: Archive, parts: Part[]): AsyncGenerator<string> {
  let out: string[] = [];
  let bytes = 0;
  for (const part of parts) {
    for await (const line of archive.lines(part)) {
      if (!line) continue;
      if (out.length && (out.length >= BATCH_ROWS || bytes + line.length > BATCH_BYTES)) {
        yield out.join("\n");
        out = [];
        bytes = 0;
      }
      out.push(line);
      bytes += line.length;
    }
  }
  if (out.length) yield out.join("\n");
}

/** What went wrong, to say it all at the end. */
class Problems {
  readonly #lines: string[] = [];
  #count = 0;
  add(what: string, ids: string[]) {
    if (!ids.length) return;
    this.#count += ids.length;
    this.#lines.push(
      `${what}: ${ids.length} (${ids.slice(0, 10).join(", ")}${ids.length > 10 ? "…" : ""})`,
    );
  }
  throwIfAny() {
    if (!this.#count) return;
    throw new Error(
      `La restauración no quedó igual que la copia:\n   ${this.#lines.join("\n   ")}`,
    );
  }
}

async function sendRows(
  cfg: ZenCLIConfig,
  archive: Archive,
  className: string,
  parts: Part[],
  mode: Mode,
) {
  const total = {
    created: 0,
    same: 0,
    replaced: 0,
    missing: [] as string[],
    different: [] as string[],
    failed: [] as string[],
  };
  for await (const body of batches(archive, parts)) {
    const got = await retry(() =>
      requestJson(
        cfg,
        "POST",
        `/zen/restore/rows/${encodeURIComponent(className)}?mode=${mode}`,
        body,
        "application/x-ndjson",
      )
    );
    total.created += got.created;
    total.same += got.same;
    total.replaced += got.replaced;
    total.missing.push(...got.missing);
    total.different.push(...got.different);
    total.failed.push(...got.failed.map((f: Doc) => `${f.objectId}: ${f.error}`));
  }
  return total;
}

/** JSON with its keys in order. */
const canonical = (v: unknown): string =>
  JSON.stringify(
    v,
    (_k, x) =>
      x && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : x,
  );

/** Whether `there` has everything of `want`, equal. */
const covers = (there: Doc | undefined, want: Doc): boolean =>
  Object.entries(want).every(([k, v]) => canonical(there?.[k]) === canonical(v));

/**
 * Defines the classes of the backup. Those somebody already changed in the app (`stored`) and are not the same are left
 * as they are unless `replace`; those that only the server or its code define take what the backup says.
 */
async function restoreSchemas(
  cfg: ZenCLIConfig,
  schemas: Doc[],
  stored: Set<string>,
  replace: boolean,
) {
  const different: string[] = [];
  for (const { className, fields, classLevelPermissions, indexes } of schemas) {
    const now = await retry(async () => {
      try {
        return await requestJson(cfg, "GET", `/schemas/${encodeURIComponent(className)}`);
      } catch (e) {
        if (e instanceof Refused && e.status === 404) return undefined;
        throw e;
      }
    });
    if (
      now && covers(now.fields, fields) && covers(now.indexes, indexes) &&
      covers(now.classLevelPermissions, classLevelPermissions)
    ) continue;
    if (stored.has(className) && !replace) {
      different.push(className);
      continue;
    }
    await retry(() =>
      request(
        cfg,
        now ? "PUT" : "POST",
        `/schemas/${encodeURIComponent(className)}`,
        JSON.stringify({ fields, classLevelPermissions, indexes }),
      )
    );
  }
  return different;
}

/** Sets the parameters; those the app already has with another value are left unless `replace`. */
async function restoreConfig(cfg: ZenCLIConfig, config: Doc, now: Doc, replace: boolean) {
  const differs = (k: string) =>
    Object.hasOwn(now.params, k) &&
    (canonical(now.params[k]) !== canonical(config.params[k]) ||
      !!now.masterKeyOnly?.[k] !== !!config.masterKeyOnly?.[k]);
  const different = Object.keys(config.params).filter(differs);
  const names = Object.keys(config.params).filter((k) =>
    !Object.hasOwn(now.params, k) || (replace && differs(k))
  );
  if (names.length) {
    await retry(() =>
      request(
        cfg,
        "PUT",
        "/config",
        JSON.stringify({
          params: Object.fromEntries(names.map((k) => [k, config.params[k]])),
          masterKeyOnly: Object.fromEntries(names.map((k) => [k, !!config.masterKeyOnly?.[k]])),
        }),
      )
    );
  }
  return replace ? [] : different;
}

async function filesOf(archive: Archive): Promise<Map<string, FileEntry>> {
  const out = new Map<string, FileEntry>();
  for await (const line of archive.lines(archive.manifest.files!)) {
    if (!line) continue;
    const entry: FileEntry = JSON.parse(line);
    out.set(entry.objectId, entry);
  }
  return out;
}

/** Sends every file: its record in the first line, its content behind. */
async function restoreFiles(
  cfg: ZenCLIConfig,
  archive: Archive,
  parts: Part[],
  entries: Map<string, FileEntry>,
) {
  const total = { created: 0, same: 0, different: [] as string[] };
  const records = async function* () {
    for (const part of parts) {
      for await (const line of archive.lines(part)) if (line) yield JSON.parse(line) as Doc;
    }
  };
  await pool(records(), UPLOADS, async (file) => {
    const entry = entries.get(file.objectId);
    if (!entry) return; // Without content in the backup: it had none in the app.
    const { sha256, bytes, path } = entry;
    const { result } = await retry(() => {
      const body = async function* () {
        yield* bytesOf(JSON.stringify({ file, sha256, bytes }) + "\n");
        yield* archive.content(path);
      };
      return requestJson(
        cfg,
        "PUT",
        `/zen/restore/files/${encodeURIComponent(file.objectId)}`,
        ReadableStream.from(body()) as ReadableStream<Uint8Array<ArrayBuffer>>,
        "application/octet-stream",
      );
    });
    if (result === "different") total.different.push(file.objectId);
    else total[result as "created" | "same"]++;
  });
  return total;
}

/** Reads every part and every content of the backup, and compares them with their sums. */
async function checkArchive(archive: Archive): Promise<Map<string, FileEntry>> {
  const m = archive.manifest;
  for (const part of [m.schemas!, m.config!, m.files!, ...m.classes.flatMap((c) => c.parts)]) {
    await archive.check(part);
  }
  const entries = await filesOf(archive);
  if (entries.size !== m.files!.count) throw new Error("La lista de archivos no está entera.");
  for (const e of entries.values()) {
    const content = summed(archive.content(e.path));
    for await (const _ of content.stream) { /* only its sum */ }
    const { sha256, bytes } = content.result();
    if (sha256 !== e.sha256 || bytes !== e.bytes) {
      throw new Error(`${e.path} está dañado: no es el contenido que se copió.`);
    }
  }
  return entries;
}

export async function run(args: string[]): Promise<void> {
  const flags = parseArgs(args, {
    string: ["key"],
    boolean: ["dry-run", "merge", "overwrite", "verify", "help"],
    negatable: ["verify"],
    default: { verify: true },
    alias: { h: "help" },
    unknown: (arg, key) => {
      if (key) throw new Error(`Opción desconocida: ${arg}. Mira zen restore --help.`);
      return true;
    },
  });
  if (flags.help || !flags._.length) return console.log(HELP);
  if (flags.overwrite && !flags.merge) throw new Error("--overwrite va con --merge.");
  const dir = String(flags._[0]);
  const archive = await Archive.open(dir, await backupKey(flags.key));
  if (!archive) throw new Error(`${dir} no tiene una copia de zen backup.`);
  const m = archive.manifest;
  if (!m.finishedAt) {
    throw new Error(`La copia de ${dir} no se terminó: síguela con zen backup ${dir} --resume.`);
  }
  const cfg = await loadZenConfig();
  console.log(`Copia de ${m.appId} (Zenith ${m.zenith}) del ${m.finishedAt}`);
  const entries = await checkArchive(archive);
  console.log("  La copia está entera: todos los SHA-256 coinciden.");

  const target = await inventoryOf(cfg);
  const taken = (target.classes as Doc[]).filter((c) => c.rows > (c.seeded ?? 0));
  const now = await retry(() => requestJson(cfg, "GET", "/config"));
  const params = Object.keys(now.params ?? {}).length;
  if ((taken.length || params) && !flags.merge) {
    const what = [
      ...taken.slice(0, 8).map((c) => `${c.className} (${c.rows})`),
      ...(params ? [`${params} parámetros`] : []),
    ];
    throw new Error(
      `${cfg.appId} en ${cfg.serverURL} no está vacía: ${
        what.join(", ")
      }. Restaura en una app nueva, ` +
        `o usa --merge si sabes que quieres juntar las dos (o seguir una restauración que se cortó).`,
    );
  }
  if (flags["dry-run"]) {
    const rows = m.classes.reduce((n, c) => n + c.rows, 0);
    return console.log(
      `✅ Se puede restaurar en ${cfg.appId}: ${rows} filas, ${m.config!.count} parámetros y ` +
        `${m.files!.count} archivos (${size(m.files!.contentBytes)}). No se escribió nada.`,
    );
  }

  const problems = new Problems();
  const replace = !flags.merge || flags.overwrite;
  const schemas = await archive.json(m.schemas!) as Doc[];
  const stored = new Set((target.schemas as Doc[]).map((s) => s.className as string));
  problems.add("Esquemas distintos", await restoreSchemas(cfg, schemas, stored, replace));
  console.log(`  Esquemas: ${schemas.length}`);

  const rowsMode: Mode = flags.overwrite ? "overwrite" : "insert";
  const classes = m.classes.filter((c) => c.className !== "_File");
  for (const c of classes) {
    if (!c.rows) continue;
    const done = await sendRows(cfg, archive, c.className, c.parts, rowsMode);
    problems.add(`${c.className}, distintas en la app`, done.different);
    problems.add(`${c.className}, sin guardar`, done.failed);
    const detail = [
      ...(done.same ? [`${done.same} ya estaban`] : []),
      ...(done.replaced ? [`${done.replaced} cambiadas`] : []),
    ];
    console.log(
      `  ${c.className}: ${done.created} filas${detail.length ? ` (${detail.join(", ")})` : ""}`,
    );
  }
  const fileParts = m.classes.find((c) => c.className === "_File")?.parts ?? [];
  const files = await restoreFiles(cfg, archive, fileParts, entries);
  problems.add("Archivos distintos en la app", files.different);
  console.log(
    `  Archivos: ${files.created}${files.same ? ` (${files.same} ya estaban)` : ""}`,
  );
  problems.add(
    "Parámetros distintos",
    await restoreConfig(cfg, await archive.json(m.config!), now, replace),
  );
  console.log(`  Parámetros: ${m.config!.count}`);
  problems.throwIfAny();

  if (flags.verify) await verify(cfg, archive, entries, !flags.merge);
  if (m.files!.missing.length) {
    console.warn(
      `  ⚠️  ${
        m.files!.missing.length
      } archivos no tenían contenido en la app de origen y no se restauran.`,
    );
  }
  console.log(`✅ ${m.appId} restaurada en ${cfg.appId}.`);
}

/** Compares the app with the backup: every row, every file and, in an app that was empty, how many there are. */
async function verify(
  cfg: ZenCLIConfig,
  archive: Archive,
  entries: Map<string, FileEntry>,
  wasEmpty: boolean,
): Promise<void> {
  const m = archive.manifest;
  const problems = new Problems();
  const without = new Set(m.files!.missing);
  for (const c of m.classes) {
    const got = await sendRows(cfg, archive, c.className, c.parts, "check");
    problems.add(`${c.className}, no están`, got.missing.filter((id) => !without.has(id)));
    problems.add(`${c.className}, distintas`, got.different);
  }
  const bad: string[] = [];
  const list = async function* () {
    yield* entries.values();
  };
  await pool(list(), UPLOADS, async (e) => {
    const { sha256 } = await retry(async () => {
      const res = await request(cfg, "GET", `/zen/backup/files/${encodeURIComponent(e.objectId)}`);
      const content = summed(res.body!);
      for await (const _ of content.stream) { /* only its sum */ }
      return content.result();
    });
    if (sha256 !== e.sha256) bad.push(e.objectId);
  });
  problems.add("Archivos con otro contenido", bad);
  const now = await retry(() => requestJson(cfg, "GET", "/config"));
  const config = await archive.json(m.config!);
  problems.add(
    "Parámetros distintos",
    Object.keys(config.params).filter((k) =>
      canonical(now.params?.[k]) !== canonical(config.params[k])
    ),
  );
  if (wasEmpty) {
    const there = new Map(((await inventoryOf(cfg)).classes as Doc[]).map((c) => [c.className, c]));
    problems.add(
      "Clases con otro número de filas",
      m.classes.filter((c) => {
        const now = there.get(c.className) ?? { rows: 0 };
        const expected = c.rows - (c.className === "_File" ? without.size : 0);
        return now.rows !== expected && now.rows - (now.seeded ?? 0) !== expected;
      }).map((c) => `${c.className}: ${there.get(c.className)?.rows ?? 0} de ${c.rows}`),
    );
  }
  problems.throwIfAny();
  console.log("  Comprobado: cada fila, archivo y parámetro es igual que en la copia.");
}
