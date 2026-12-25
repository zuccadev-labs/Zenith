/**
 * The folder `zen backup` writes and `zen restore` reads:
 *
 *   manifest.json           what there is: classes, parts, counts, SHA-256 of each part, what stayed out
 *   schemas.json.gz         the stored schemas: fields, CLP and indexes
 *   config.json.gz          the app's parameters
 *   data/<class>-<part>.ndjson.gz   the rows, as the server stores them, one JSON per line
 *   files.ndjson.gz         one line per file: its objectId, where it is, its size and SHA-256
 *   files/<n>               the contents
 *
 * A file is written under another name and renamed when it is whole, and the manifest is written after it: what the
 * manifest names is good, so a backup that was cut goes on from there. With a key, everything but the manifest is
 * encrypted (AES-256-GCM, by blocks) and the manifest carries an HMAC.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { join } from "@std/path";
import { TextLineStream } from "@std/streams/text-line-stream";
import { MIN_BACKUP_KEY, openBlocks, sealBlocks } from "@zuccadev-labs/zenith/backup";
import { credentialHeader, secretArg, type ZenCLIConfig } from "./_utils.ts";

// deno-lint-ignore no-explicit-any
export type Doc = Record<string, any>;
export type Bytes = AsyncIterable<Uint8Array>;

/** The layout this CLI writes, and the only one it reads. */
export const FORMAT = 1;
const MANIFEST = "manifest.json";

/** A file of the backup: its SHA-256 is that of the bytes on disk. */
export interface Part {
  path: string;
  /** Rows, schemas, parameters or files in it. */
  count: number;
  bytes: number;
  sha256: string;
}

export interface ClassBackup {
  className: string;
  rows: number;
  parts: Part[];
  /** Where the next part starts; null when the class is whole. */
  next: string | null;
}

export interface Manifest {
  format: "zenith-backup";
  version: number;
  /** Ties every encrypted file to this backup. */
  id: string;
  appId: string;
  /** Version of the server it was taken from. */
  zenith: string;
  startedAt: string;
  /** When it was finished; without it, the backup is not whole. */
  finishedAt?: string;
  encrypted: boolean;
  schemas?: Part;
  config?: Part;
  classes: ClassBackup[];
  files?: Part & { contentBytes: number; missing: string[] };
  /** Fields the app keeps encrypted, which are in the backup in the clear. */
  sensitive: string[];
  excluded: Array<{ className: string; rows: number; reason: string }>;
  /** HMAC-SHA256 of the rest, with the key of the backup. */
  mac?: string;
}

/** One line of files.ndjson.gz. */
export interface FileEntry {
  objectId: string;
  path: string;
  bytes: number;
  /** Of the content, not of the encrypted file. */
  sha256: string;
}

// ── The server ───────────────────────────────────────────────────────────────

/** The server answered, and the answer is no: asking again would not change it. */
export class Refused extends Error {
  constructor(readonly status: number, readonly code: number | undefined, message: string) {
    super(message);
  }
}

const TRANSIENT = new Set([429, 502, 503, 504]);
const DELAYS = [1000, 3000, 8000];

/** Runs `work` again when the network or the server fail for a moment. Everything here can be repeated. */
export async function retry<T>(work: () => Promise<T>, delays = DELAYS): Promise<T> {
  for (let i = 0;; i++) {
    try {
      return await work();
    } catch (e) {
      const final = e instanceof Refused && !TRANSIENT.has(e.status);
      if (final || i >= delays.length) throw e;
      console.warn(`  ⚠️  ${(e as Error).message} Se reintenta.`);
      await new Promise((r) => setTimeout(r, delays[i]));
    }
  }
}

/** A request with the credential of the command; an answer that is not 2xx throws {@link Refused}. */
export async function request(
  cfg: ZenCLIConfig,
  method: string,
  path: string,
  body?: BodyInit,
  type = "application/json",
): Promise<Response> {
  const res = await fetch(`${cfg.serverURL}${path}`, {
    method,
    headers: {
      "x-parse-application-id": cfg.appId,
      ...credentialHeader(cfg),
      ...(body === undefined ? {} : { "content-type": type }),
    },
    body,
    // The key goes to the server that was asked for and to no other.
    redirect: "error",
  });
  if (res.ok) return res;
  const data = await res.json().catch(() => null);
  throw new Refused(
    res.status,
    data?.code,
    `HTTP ${res.status} en ${method} ${path.split("?")[0]}: ${data?.error ?? res.statusText}`,
  );
}

export const requestJson = async (...args: Parameters<typeof request>): Promise<Doc> =>
  await (await request(...args)).json();

/** What the server says there is to copy. */
export async function inventoryOf(cfg: ZenCLIConfig): Promise<Doc> {
  try {
    return await retry(() => requestJson(cfg, "GET", "/zen/backup"));
  } catch (e) {
    if (!(e instanceof Refused) || e.status !== 404) throw e;
    throw new Error(
      `${cfg.serverURL} no tiene la pieza \`backup\`: actualiza Zenith, o quita features.backup: false.`,
    );
  }
}

// ── The folder ───────────────────────────────────────────────────────────────

/** The key of the backup: `--key`, or ZENITH_BACKUP_KEY. */
export async function backupKey(flag: string | undefined): Promise<string | undefined> {
  const key = await secretArg("key", flag) || Deno.env.get("ZENITH_BACKUP_KEY") || undefined;
  if (key && key.length < MIN_BACKUP_KEY) {
    throw new Error(
      `La clave de la copia necesita ${MIN_BACKUP_KEY} caracteres o más, al azar: openssl rand -base64 32`,
    );
  }
  return key;
}

export async function* bytesOf(text: string): AsyncGenerator<Uint8Array> {
  yield new TextEncoder().encode(text);
}

const gzip = (source: Bytes): Bytes =>
  ReadableStream.from(source as AsyncIterable<Uint8Array<ArrayBuffer>>)
    .pipeThrough(new CompressionStream("gzip"));

/** The lines of a stream of text. */
export const linesOf = (source: Bytes): AsyncIterable<string> =>
  ReadableStream.from(source as AsyncIterable<Uint8Array<ArrayBuffer>>)
    .pipeThrough(new TextDecoderStream()).pipeThrough(new TextLineStream());

/** SHA-256 and size of what goes through `source`, once it has all gone. */
export function summed(source: Bytes) {
  const hash = createHash("sha256");
  let bytes = 0;
  return {
    stream: (async function* () {
      for await (const chunk of source) {
        hash.update(chunk);
        bytes += chunk.byteLength;
        yield chunk;
      }
    })(),
    result: () => ({ bytes, sha256: hash.digest("hex") }),
  };
}

/** A backup on disk. */
export class Archive {
  constructor(
    readonly dir: string,
    readonly key: string | undefined,
    readonly manifest: Manifest,
  ) {}

  /** The manifest of `dir`, or null if there is none. Its HMAC is checked. */
  static async open(dir: string, key: string | undefined): Promise<Archive | null> {
    let text: string;
    try {
      text = await Deno.readTextFile(join(dir, MANIFEST));
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return null;
      throw e;
    }
    let manifest: Manifest;
    try {
      manifest = JSON.parse(text);
    } catch {
      throw new Error(`${join(dir, MANIFEST)} no es JSON.`);
    }
    if (manifest?.format !== "zenith-backup" || !Array.isArray(manifest.classes)) {
      throw new Error(`${join(dir, MANIFEST)} no es el de una copia de Zenith.`);
    }
    if (manifest.version !== FORMAT) {
      throw new Error(
        `La copia es del formato ${manifest.version} y este zen lee el ${FORMAT}: usa otra versión de zen.`,
      );
    }
    if (manifest.encrypted && !key) {
      throw new Error("La copia está cifrada: pon su clave en ZENITH_BACKUP_KEY, o --key -.");
    }
    if (!manifest.encrypted && key) {
      throw new Error("La copia no está cifrada y hay una clave (ZENITH_BACKUP_KEY o --key).");
    }
    const archive = new Archive(dir, key, manifest);
    if (key) {
      const [mine, theirs] = [archive.#mac(), manifest.mac ?? ""].map((s) =>
        new TextEncoder().encode(s)
      );
      if (mine.length !== theirs.length || !timingSafeEqual(mine, theirs)) {
        throw new Error("La clave no es la de esta copia, o alguien cambió su manifiesto.");
      }
    }
    return archive;
  }

  #mac(): string {
    const { mac: _mac, ...rest } = this.manifest;
    return createHmac("sha256", this.key!).update(JSON.stringify(rest)).digest("hex");
  }

  async save(): Promise<void> {
    if (this.key) this.manifest.mac = this.#mac();
    await this.#file(MANIFEST, bytesOf(JSON.stringify(this.manifest, null, 2) + "\n"));
  }

  /** A path of the manifest inside the folder: it may come from somebody else, and names nothing outside. */
  #path(name: string): string {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)?$/.test(name)) {
      throw new Error(`El manifiesto nombra un archivo que no puede ser: ${JSON.stringify(name)}.`);
    }
    return join(this.dir, name);
  }

  /** Writes `source` whole or not at all. */
  async #file(name: string, source: Bytes): Promise<void> {
    const path = this.#path(name);
    const file = await Deno.open(`${path}.tmp`, {
      write: true,
      create: true,
      truncate: true,
      mode: 0o600,
    });
    try {
      for await (const chunk of source) {
        for (let at = 0; at < chunk.byteLength;) at += await file.write(chunk.subarray(at));
      }
      await file.sync();
    } finally {
      file.close();
    }
    await Deno.rename(`${path}.tmp`, path);
  }

  /** Writes a part (gzip, and encrypted with a key). `count` is read when it has all been written. */
  async write(name: string, source: Bytes, count: () => number): Promise<Part> {
    const packed = gzip(source);
    const out = summed(this.key ? sealBlocks(this.key, packed, this.#context(name)) : packed);
    await this.#file(name, out.stream);
    return { path: name, count: count(), ...out.result() };
  }

  /** Writes the content of a file, as it is (or encrypted). Its size and SHA-256 are those of the content. */
  async writeContent(name: string, source: Bytes): Promise<{ bytes: number; sha256: string }> {
    const content = summed(source);
    await this.#file(
      name,
      this.key ? sealBlocks(this.key, content.stream, this.#context(name)) : content.stream,
    );
    return content.result();
  }

  #context(name: string): string {
    return `${this.manifest.id}/${name}`;
  }

  async *#raw(name: string): AsyncGenerator<Uint8Array> {
    let file: Deno.FsFile;
    try {
      file = await Deno.open(this.#path(name));
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) throw new Error(`Falta ${name} en la copia.`);
      throw e;
    }
    yield* file.readable;
  }

  /** The content of a file of the backup, decrypted. */
  content(name: string): Bytes {
    return this.key ? openBlocks(this.key, this.#raw(name), this.#context(name)) : this.#raw(name);
  }

  /** The lines of a part. */
  lines(part: Part): AsyncIterable<string> {
    return linesOf(
      ReadableStream.from(this.content(part.path) as AsyncIterable<Uint8Array<ArrayBuffer>>)
        .pipeThrough(new DecompressionStream("gzip")),
    );
  }

  async json(part: Part): Promise<Doc> {
    let text = "";
    for await (const line of this.lines(part)) text += line;
    return JSON.parse(text);
  }

  /** Throws unless `part` is on disk as it was written. */
  async check(part: Part): Promise<void> {
    const file = summed(this.#raw(part.path));
    for await (const _ of file.stream) { /* only its sum */ }
    const { sha256 } = file.result();
    if (sha256 !== part.sha256) {
      throw new Error(`${part.path} está dañado: su SHA-256 no es el del manifiesto.`);
    }
  }

  /** The files copied so far, while the backup is being made. */
  async *journal(): AsyncGenerator<FileEntry> {
    let text: string;
    try {
      text = await Deno.readTextFile(join(this.dir, JOURNAL));
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return;
      throw e;
    }
    // What follows the last line break is a line that was being written when it was cut.
    for (const line of text.split("\n").slice(0, -1)) yield JSON.parse(line);
  }

  /** The journal, with `entries` in it, to add the next ones. */
  async openJournal(entries: FileEntry[]): Promise<Deno.FsFile> {
    const file = await Deno.open(join(this.dir, JOURNAL), {
      write: true,
      create: true,
      truncate: true,
      mode: 0o600,
    });
    await file.write(
      new TextEncoder().encode(entries.map((e) => JSON.stringify(e) + "\n").join("")),
    );
    return file;
  }

  /** The backup is whole: the list of files is a part of it and the journal goes. */
  async closeJournal(): Promise<Part> {
    let count = 0;
    const entries = this.journal();
    const lines = async function* () {
      for await (const entry of entries) {
        count++;
        yield* bytesOf(JSON.stringify(entry) + "\n");
      }
    };
    return await this.write("files.ndjson.gz", lines(), () => count);
  }

  async dropJournal(): Promise<void> {
    await Deno.remove(join(this.dir, JOURNAL)).catch((e) => {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    });
  }
}

const JOURNAL = "files.partial.ndjson";

export const size = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 ** 2
    ? `${(bytes / 1024).toFixed(1)} KiB`
    : bytes < 1024 ** 3
    ? `${(bytes / 1024 ** 2).toFixed(1)} MiB`
    : `${(bytes / 1024 ** 3).toFixed(2)} GiB`;

/** Runs `work` over `items`, `n` at a time. The first error stops it. */
export async function pool<T>(
  items: AsyncIterable<T>,
  n: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  const it = items[Symbol.asyncIterator]();
  // An async generator serves one `next` after another, so the workers can share it.
  let failed = false;
  const worker = async () => {
    while (!failed) {
      const { done, value } = await it.next();
      if (done) return;
      try {
        await work(value);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: n }, worker));
  await it.return?.();
  const bad = results.find((r) => r.status === "rejected");
  if (bad) throw (bad as PromiseRejectedResult).reason;
}
