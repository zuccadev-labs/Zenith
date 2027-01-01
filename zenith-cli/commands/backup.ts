/**
 * @module @zenith/cli/commands/backup
 *
 * `zen backup [folder]`: copies a whole app into a folder (./_backup.ts), through the server's `/zen/backup` routes:
 * schemas with their CLP and indexes, the rows of every class, the Relations, the parameters and the files.
 *
 * Every part is written whole before the manifest names it, so `--resume` goes on from the last one. The app may go
 * on working meanwhile, but then the backup is not the picture of one moment: what changes while it runs may or may
 * not be in it.
 */
import { join } from "@std/path";
import { parseArgs } from "@std/cli/parse-args";
import {
  Archive,
  backupKey,
  bytesOf,
  type ClassBackup,
  type Doc,
  type FileEntry,
  FORMAT,
  inventoryOf,
  linesOf,
  pool,
  Refused,
  request,
  requestJson,
  retry,
  size,
} from "./_backup.ts";
import { loadZenConfig, type ZenCLIConfig } from "./_utils.ts";

export const HELP = `
zen backup — copia una app entera en una carpeta

  zen backup [carpeta]       Por defecto, zenith-backup-<app>-<fecha>
         [--resume]          Sigue una copia que se cortó
         [--key -]           Cifra la copia con la clave que lee de la entrada estándar
                             (o la de ZENITH_BACKUP_KEY): 32 caracteres o más, al azar
         [--allow-plain]     Copia sin cifrar aunque la app tenga campos sensibles

  Lleva los esquemas, las filas de todas las clases, las relaciones, los roles, los parámetros y
  los archivos. No lleva sesiones, claves ni secretos del servidor: al terminar dice qué se quedó
  fuera. Las cuentas (contraseñas, MFA) están en engine-auth y se copian aparte.
`;

/** Files downloaded at once. */
const DOWNLOADS = 4;

/** One part of a class: its rows go to disk as they arrive. */
async function copyPart(cfg: ZenCLIConfig, archive: Archive, cls: ClassBackup, name: string) {
  let end: { rows: number; next: string | null } | undefined;
  let rows = 0;
  const part = await retry(async () => {
    end = undefined;
    rows = 0;
    const after = cls.next ? `?after=${encodeURIComponent(cls.next)}` : "";
    const res = await request(
      cfg,
      "GET",
      `/zen/backup/rows/${encodeURIComponent(cls.className)}${after}`,
    );
    const body = async function* () {
      let out = "";
      for await (const line of linesOf(res.body!)) {
        if (!line) continue;
        if (line.startsWith('{"$end":')) {
          end = JSON.parse(line).$end;
          continue;
        }
        rows++;
        out += line + "\n";
        if (out.length > 65536) {
          yield* bytesOf(out);
          out = "";
        }
      }
      if (out) yield* bytesOf(out);
      if (end?.rows !== rows) throw new Error(`La respuesta de ${cls.className} llegó cortada.`);
    };
    return await archive.write(name, body(), () => rows);
  });
  return { part, next: end!.next };
}

/** The contents of the files, by the rows of `_File` already copied. */
async function copyFiles(cfg: ZenCLIConfig, archive: Archive): Promise<void> {
  const m = archive.manifest;
  const cls = m.classes.find((c) => c.className === "_File");
  const done = new Map<string, FileEntry>();
  for await (const entry of archive.journal()) done.set(entry.objectId, entry);
  const journal = await archive.openJournal([...done.values()]);
  const missing: string[] = [];
  let contentBytes = [...done.values()].reduce((n, e) => n + e.bytes, 0);
  let last = Math.max(0, ...[...done.values()].map((e) => Number(e.path.slice("files/".length))));
  if (done.size) console.log(`  Archivos: ${done.size} ya estaban copiados.`);
  const records = async function* () {
    for (const part of cls?.parts ?? []) {
      for await (const line of archive.lines(part)) {
        if (!line) continue;
        const { objectId } = JSON.parse(line);
        if (!done.has(objectId)) yield objectId as string;
      }
    }
  };
  try {
    await pool(records(), DOWNLOADS, async (objectId) => {
      const path = `files/${String(++last).padStart(8, "0")}`;
      try {
        const content = await retry(async () => {
          const res = await request(
            cfg,
            "GET",
            `/zen/backup/files/${encodeURIComponent(objectId)}`,
          );
          const got = await archive.writeContent(path, res.body!);
          const told = res.headers.get("content-length");
          if (told !== null && Number(told) !== got.bytes) {
            throw new Error(`El archivo ${objectId} llegó cortado.`);
          }
          return got;
        });
        const entry: FileEntry = { objectId, path, ...content };
        await journal.write(new TextEncoder().encode(JSON.stringify(entry) + "\n"));
        contentBytes += content.bytes;
      } catch (e) {
        // The record is there and the content is not: it was already so in the app.
        if (!(e instanceof Refused) || e.status !== 404) throw e;
        missing.push(objectId);
      }
    });
    await journal.sync();
  } finally {
    journal.close();
  }
  m.files = { ...await archive.closeJournal(), contentBytes, missing };
}

const dateStamp = () => new Date().toISOString().slice(0, 16).replace("T", "-").replace(":", "");

export async function run(args: string[]): Promise<void> {
  const flags = parseArgs(args, {
    string: ["key"],
    boolean: ["resume", "allow-plain", "help"],
    alias: { h: "help" },
    unknown: (arg, key) => {
      if (key) throw new Error(`Opción desconocida: ${arg}. Mira zen backup --help.`);
      return true;
    },
  });
  if (flags.help) return console.log(HELP);
  const cfg = await loadZenConfig();
  const key = await backupKey(flags.key);
  const dir = String(flags._[0] ?? `zenith-backup-${cfg.appId}-${dateStamp()}`);

  let archive = await Archive.open(dir, key);
  if (archive?.manifest.finishedAt) throw new Error(`${dir} ya tiene una copia entera.`);
  if (archive && !flags.resume) {
    throw new Error(
      `${dir} tiene una copia sin terminar: síguela con --resume, o usa otra carpeta.`,
    );
  }
  if (!archive && flags.resume) throw new Error(`${dir} no tiene una copia que seguir.`);
  if (archive && archive.manifest.appId !== cfg.appId) {
    throw new Error(`La copia de ${dir} es de ${archive.manifest.appId}, no de ${cfg.appId}.`);
  }

  const inventory = await inventoryOf(cfg);
  if (inventory.format !== FORMAT) {
    throw new Error(
      `El servidor copia en el formato ${inventory.format} y este zen en el ${FORMAT}.`,
    );
  }
  const sensitive: string[] = inventory.sensitive;
  if (sensitive.length && !key && !flags["allow-plain"]) {
    throw new Error(
      `La app guarda cifrados ${
        sensitive.join(", ")
      }, y en la copia van descifrados: cifra la copia con ` +
        `ZENITH_BACKUP_KEY (o --key -), o di --allow-plain.`,
    );
  }
  if (!archive) {
    if (!await isEmptyOrNew(dir)) throw new Error(`${dir} no está vacía.`);
    await Deno.mkdir(dir, { recursive: true, mode: 0o700 });
    archive = new Archive(dir, key, {
      format: "zenith-backup",
      version: FORMAT,
      id: crypto.randomUUID(),
      appId: cfg.appId,
      zenith: inventory.zenith,
      startedAt: new Date().toISOString(),
      encrypted: !!key,
      classes: [],
      sensitive: [],
      excluded: [],
    });
  }
  await Deno.mkdir(join(dir, "data"), { recursive: true, mode: 0o700 });
  await Deno.mkdir(join(dir, "files"), { recursive: true, mode: 0o700 });
  const m = archive.manifest;
  console.log(`Copia de ${cfg.appId} (Zenith ${inventory.zenith}) en ${dir}`);
  if (!key) {
    console.warn("  ⚠️  Sin cifrar: lleva los datos de tus usuarios. ZENITH_BACKUP_KEY la cifra.");
  }

  const one = async (name: string, value: Doc, count: number) =>
    await archive.write(name, bytesOf(JSON.stringify(value) + "\n"), () => count);
  m.schemas = await one("schemas.json.gz", inventory.schemas, inventory.schemas.length);
  const { params = {}, masterKeyOnly = {} } = await retry(() => requestJson(cfg, "GET", "/config"));
  m.config = await one("config.json.gz", { params, masterKeyOnly }, Object.keys(params).length);
  m.sensitive = sensitive;
  m.excluded = inventory.excluded;
  await archive.save();

  let index = m.classes.length;
  for (const { className } of inventory.classes as Doc[]) {
    let cls = m.classes.find((c) => c.className === className);
    if (!cls) m.classes.push(cls = { className, rows: 0, parts: [], next: "" });
    if (cls.next === null) continue;
    // Two classes may differ only in upper and lower case, which some disks do not tell apart: hence the number.
    const at = cls.parts[0]?.path.slice(5, 9) ?? String(++index).padStart(4, "0");
    const plain = className.replace(/[^A-Za-z0-9_]/g, ".");
    while (cls.next !== null) {
      const n = String(cls.parts.length + 1).padStart(5, "0");
      const { part, next } = await copyPart(
        cfg,
        archive,
        cls,
        `data/${at}-${plain}-${n}.ndjson.gz`,
      );
      if (part.count || !cls.parts.length) cls.parts.push(part);
      cls.rows += part.count;
      cls.next = next;
      await archive.save();
    }
    if (cls.rows) console.log(`  ${className}: ${cls.rows} filas`);
  }

  await copyFiles(cfg, archive);
  m.finishedAt = new Date().toISOString();
  await archive.save();
  await archive.dropJournal();

  const rows = m.classes.reduce((n, c) => n + c.rows, 0);
  console.log(
    `✅ ${m.classes.length} clases y relaciones, ${rows} filas, ${m.config.count} parámetros y ` +
      `${m.files!.count} archivos (${size(m.files!.contentBytes)})${key ? ", cifrada" : ""}.`,
  );
  if (m.files!.missing.length) {
    console.warn(
      `  ⚠️  ${m.files!.missing.length} archivos no tienen contenido en la app: ` +
        m.files!.missing.slice(0, 10).join(", "),
    );
  }
  if (m.excluded.length) {
    console.log("  Fuera de la copia:");
    for (const e of m.excluded) console.log(`    ${e.className} (${e.rows}): ${e.reason}`);
  }
}

async function isEmptyOrNew(dir: string): Promise<boolean> {
  try {
    for await (const _ of Deno.readDir(dir)) return false;
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return true;
    throw e;
  }
}
