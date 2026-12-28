/**
 * @module @zenith/traits/cells/r2-store
 *
 * The buckets of the cells (r2.ts) in Zenith: contents in the `storage` piece (the directory or the S3 bucket of
 * `files`), and what is known of each object in the class `_CellObject`.
 *
 * - **Keys never reach the storage.** A content is written once, under a random name, and the object points to it, so
 *   `..`, slashes or an encoded separator in a key are only text. App, customer and bucket go in `space`, as JSON:
 *   no name can make two spaces the same.
 * - **One write wins, whole.** The content is stored first and then the object changes in one conditional write by its
 *   `version`, whichever replica does it: a reader sees the old object or the new one, and `onlyIf` holds at that
 *   moment.
 * - **Parts are not copied.** Each part of a multipart upload is a content, and the object lists them.
 */
import { createHash, type Hash } from "node:crypto";
import { sha256Hex } from "../../core/crypto.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { ZenithErrors } from "../../core/errors.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import { type ContentStore, ContentStoreError } from "../storage/content-store.ts";
import { parseRange } from "../storage/serve-file.ts";
import type { R2HTTPMetadata, R2UploadedPart, R2Wire, R2WireConditional } from "./r2.ts";
import { CellError } from "./types.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

/** The objects of the cells' buckets. */
export const OBJECT_CLASS = "_CellObject";
/** The uploads in parts that are not completed, and their parts. */
export const OBJECT_UPLOAD_CLASS = "_CellObjectUpload";
/** Largest content of one call by default: 100 MiB. */
export const DEFAULT_MAX_OBJECT_BYTES = 100 * 1024 * 1024;
const MAX_KEY = 1024;
const MAX_CUSTOM_METADATA = 8192;
const MIN_PART = 5 * 1024 * 1024;
const MAX_PARTS = 10_000;
const UPLOAD_MS = 7 * 24 * 3600_000;
/** How many times a write starts again because another one got there first. */
const TRIES = 50;

/** Where the buckets of an app are. */
export interface R2StoreDeps {
  /** The app's database. */
  db: () => Any;
  /** The contents of the `storage` piece. */
  contents: () =>
    | { current(): ContentStore; of(file: { store?: string }): ContentStore }
    | undefined;
  /** Largest content of one call. */
  maxBytes: () => number;
}

/** Whose bucket it is, and what of it the class may reach. */
export interface R2Space {
  appId: string;
  /** The customer whose work is running. */
  tenant?: string;
  bucket: string;
  /** What every key starts with, when the grant names it. */
  prefix: string;
}

interface Row {
  objectId: string;
  space: string;
  key: string;
  version: string;
  size: number;
  etag: string;
  uploaded: number;
  /** Texts (JSON), so that no name of a field is an operator or a path for the database. */
  checksums: string;
  httpMetadata: string;
  customMetadata: string;
  /** Where its contents are, and their names; all of `partSize` bytes but the last. */
  store: string;
  contents: string[];
  partSize: number;
  uploadId: string | null;
  tenantId: string | null;
}

const bad = (message: string) => new CellError("bad_request", message);
const bytesOf = (text: string) => new TextEncoder().encode(text).length;

function checkKey(space: R2Space, key: unknown): string {
  if (typeof key !== "string" || !key || !key.isWellFormed() || bytesOf(key) > MAX_KEY) {
    throw bad(`an R2 key is a text of 1 to ${MAX_KEY} bytes`);
  }
  if (!key.startsWith(space.prefix)) {
    throw ZenithErrors.forbidden(`the grant is for r2:${space.bucket}/${space.prefix}`);
  }
  return key;
}

const HTTP_FIELDS = [
  ...["contentType", "contentLanguage", "contentDisposition", "contentEncoding", "cacheControl"],
];
/** The metadata of an object, checked, as texts. */
function metadataOf(o: Any): { httpMetadata: string; customMetadata: string } {
  const plain = (v: unknown, what: string): Array<[string, unknown]> => {
    if (v === undefined || v === null) return [];
    if (typeof v !== "object" || Array.isArray(v)) throw bad(`${what}: an object`);
    return Object.entries(v).filter(([, x]) => x !== undefined);
  };
  const http = plain(o?.httpMetadata, "httpMetadata").map(([k, v]) => {
    if (k === "cacheExpiry" && v instanceof Date && !Number.isNaN(v.getTime())) {
      return [k, v.getTime()];
    }
    // deno-lint-ignore no-control-regex
    if (!HTTP_FIELDS.includes(k) || typeof v !== "string" || /[\x00-\x1f\x7f]/.test(v)) {
      throw bad(`httpMetadata.${k}: not a header R2 keeps, or not its value`);
    }
    return [k, v];
  });
  const custom = plain(o?.customMetadata, "customMetadata");
  if (custom.some(([, v]) => typeof v !== "string")) throw bad("customMetadata: only texts");
  const size = [...http, ...custom].flat().reduce((n: number, x) => n + bytesOf(String(x)), 0);
  if (size > MAX_CUSTOM_METADATA) {
    throw bad(`the metadata of an object is ${MAX_CUSTOM_METADATA} bytes at most`);
  }
  return {
    httpMetadata: JSON.stringify(Object.fromEntries(http)),
    customMetadata: JSON.stringify(Object.fromEntries(custom)),
  };
}

function wire(row: Row, include = ["httpMetadata", "customMetadata"]): R2Wire {
  const http = JSON.parse(row.httpMetadata);
  if (http.cacheExpiry !== undefined) http.cacheExpiry = new Date(http.cacheExpiry);
  return {
    key: row.key,
    version: row.version,
    size: row.size,
    etag: row.etag,
    uploaded: new Date(row.uploaded),
    checksums: JSON.parse(row.checksums),
    ...(include.includes("httpMetadata") ? { httpMetadata: http as R2HTTPMetadata } : {}),
    ...(include.includes("customMetadata")
      ? { customMetadata: JSON.parse(row.customMetadata) }
      : {}),
  };
}

/** Whether `c` holds for `row` (RFC 9110, 13.2.2: with an etag, the date does not count). */
export function conditionHolds(
  c: R2WireConditional | undefined,
  row: { etag: string; uploaded: number } | null,
): boolean {
  if (!c) return true;
  if (!row) return c.etagMatches === undefined && c.uploadedAfter === undefined;
  const has = (list: string[]) => list.includes("*") || list.includes(row.etag);
  const round = (at: number) => c.seconds ? Math.floor(at / 1000) : at;
  const at = round(row.uploaded);
  const matches = c.etagMatches === undefined || has(c.etagMatches);
  const differs = c.etagDoesNotMatch === undefined || !has(c.etagDoesNotMatch);
  const limit = c.uploadedBefore?.getTime();
  const before = limit === undefined || c.etagMatches !== undefined ||
    (c.seconds ? at <= round(limit) : at < limit);
  const after = c.uploadedAfter === undefined || c.etagDoesNotMatch !== undefined ||
    at > round(c.uploadedAfter.getTime());
  return matches && differs && before && after;
}

/** The part of `size` bytes that `range` asks for. */
export function rangeOf(range: Any, size: number): { offset: number; length: number } {
  const all = { offset: 0, length: size };
  const none = () => bad("get(): The requested range is not satisfiable (10039)");
  if (range === undefined || range === null) return all;
  if ("header" in range) {
    const r = parseRange(range.header, size);
    if (r === "bad") throw none();
    return r ? { offset: r.start, length: r.end - r.start + 1 } : all;
  }
  const { offset, length, suffix, ...other } = range;
  const given = [offset, length, suffix].filter((n) => n !== undefined);
  if (
    Object.keys(other).length || !given.length || given.some((n) => !Number.isSafeInteger(n)) ||
    (suffix !== undefined && given.length > 1)
  ) throw bad("range: { offset, length }, whole numbers, or { suffix }");
  if (given.some((n) => n < 0)) throw none();
  if (suffix !== undefined) {
    if (!suffix || !size) throw none();
    return { offset: Math.max(0, size - suffix), length: Math.min(suffix, size) };
  }
  const start = offset ?? 0;
  if (start >= size || length === 0) throw none();
  return { offset: start, length: Math.min(length ?? size, size - start) };
}

/** The first text after every one that starts with `prefix`, in the order of their bytes; null when there is none. */
export function afterPrefix(prefix: string): string | null {
  const points = Array.from(prefix, (c) => c.codePointAt(0)!);
  while (points.length) {
    const last = points.pop()!;
    if (last === 0x10FFFF) continue;
    return String.fromCodePoint(...points, last === 0xD7FF ? 0xE000 : last + 1);
  }
  return null;
}

/** The stored parts that `complete()` names, in order. */
function chosenParts(given: unknown, stored: Any[]): Any[] {
  if (!Array.isArray(given) || !given.length) throw bad("complete(): the parts of the upload");
  const wanted = (given as R2UploadedPart[]).toSorted((a, b) => a.partNumber - b.partNumber);
  const byNumber = new Map(stored.map((p) => [p.n, p]));
  const parts = wanted.map((w, i) => {
    const p = byNumber.get(w.partNumber);
    if (!p || p.etag !== w.etag || wanted[i - 1]?.partNumber === w.partNumber) {
      throw bad(`complete(): part ${w.partNumber} is not one that was uploaded (10025)`);
    }
    return p;
  });
  const { size } = parts[0];
  if (parts.length > 1 && size < MIN_PART) {
    throw bad("complete(): all parts but the last have 5 MiB at least (10011)");
  }
  if (parts.slice(0, -1).some((p) => p.size !== size) || parts.at(-1).size > size) {
    throw bad("complete(): all parts but the last, which may be smaller, have one size (10048)");
  }
  return parts;
}

type From = { op: "$gt" | "$gte"; key: string };
const cursorOf = (from: From) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify([from.op, from.key]))));
function readCursor(text: unknown): From {
  try {
    const bytes = Uint8Array.from(atob(String(text)), (c) => c.charCodeAt(0));
    const [op, key] = JSON.parse(new TextDecoder().decode(bytes));
    if ((op === "$gt" || op === "$gte") && typeof key === "string") return { op, key };
  } catch { /* below */ }
  throw bad("list(): the cursor is not one of an earlier page");
}

/** Whether the database can delete a record only if nobody replaced it (MongoDB; not ScyllaDB nor SurrealDB). */
const canKeep = (db: Any): boolean => !!db?.supports("updateIf") && db.supports("deleteIf");

/** The buckets of the cells of an app. */
export class R2Store {
  readonly #d: R2StoreDeps;
  readonly #indexed = new WeakSet<object>();
  /** Buckets over `deps`. */
  constructor(deps: R2StoreDeps) {
    this.#d = deps;
  }

  /** Runs `op` of `space`. `body` is what the call brings; the answer may bring another. */
  async run(
    op: string,
    space: R2Space,
    args: Any[],
    body: ReadableStream<Uint8Array> | null,
  ): Promise<{ value: unknown; body?: ReadableStream<Uint8Array> }> {
    if (space.tenant !== undefined && !TENANT_ID_PATTERN.test(space.tenant)) {
      throw bad("not the id of a customer");
    }
    if (!this.#d.contents()) {
      throw new CellError("unsupported", "an R2 bucket needs the storage piece");
    }
    this.#index();
    const [first, second, third] = args;
    const key = () => checkKey(space, first);
    switch (op) {
      case "head": {
        const row = await this.#read(space, key());
        return { value: row && wire(row) };
      }
      case "get":
        return await this.#get(space, key(), second ?? {});
      case "put":
        return { value: await this.#put(space, key(), second ?? {}, body) };
      case "delete": {
        if (!Array.isArray(first) || first.length > 1000) throw bad("delete(): 1000 keys at most");
        for (const k of first.map((k) => checkKey(space, k))) await this.#delete(space, k);
        return { value: undefined };
      }
      case "list":
        return { value: await this.#list(space, first ?? {}) };
      case "create":
        return { value: await this.#create(space, key(), second) };
      case "part":
        return { value: await this.#part(space, key(), second, third, body) };
      case "abort":
        return { value: await this.#abort(space, key(), second) };
      case "complete":
        return { value: await this.#complete(space, key(), second, third) };
    }
    throw bad(`no operation "r2.${op}"`);
  }

  /** Deletes the objects of a customer, contents first, and answers how many there were. */
  async eraseTenant(tenantId: string): Promise<number> {
    const db = this.#d.db();
    // Such a database never had an object, and its customers can be deleted.
    if (!canKeep(db)) return 0;
    let n = 0;
    for (const cls of [OBJECT_CLASS, OBJECT_UPLOAD_CLASS]) {
      for (;;) {
        const rows: Any[] = await db.find(cls, { tenantId }, { limit: 200 });
        if (!rows.length) break;
        for (const row of rows) {
          // One that fails stops it with its record kept, so that asking again finds the content.
          for (const name of row.contents ?? []) {
            const contents = this.#d.contents();
            if (!contents) {
              throw new CellError("unsupported", "deleting R2 objects needs the storage piece on");
            }
            await contents.of({ store: row.store }).remove(name);
          }
          await db.delete(cls, { objectId: row.objectId });
          if (cls === OBJECT_CLASS) n++;
        }
      }
    }
    return n;
  }

  // ─── Objects ────────────────────────────────────────────────────────────────

  #db(): Any {
    const db = this.#d.db();
    if (!canKeep(db)) {
      throw new CellError(
        "unsupported",
        "R2 buckets need MongoDB: this database has no conditional deletes",
      );
    }
    return db;
  }
  #index(): void {
    const db = this.#db();
    if (this.#indexed.has(db)) return;
    this.#indexed.add(db);
    void ensureIndexes(db, "cells", [
      [OBJECT_CLASS, { space: 1, key: 1 }],
      [OBJECT_CLASS, { tenantId: 1 }],
      [OBJECT_UPLOAD_CLASS, { upload: 1 }],
      [OBJECT_UPLOAD_CLASS, { expiresAt: 1 }],
      [OBJECT_UPLOAD_CLASS, { tenantId: 1 }],
    ]);
  }
  #space = (s: R2Space) => JSON.stringify([s.appId, s.tenant ?? null, s.bucket]);
  #id = async (s: R2Space, key: string) =>
    (await sha256Hex(`${this.#space(s)}\0${key}`)).slice(0, 32);
  #read = async (s: R2Space, key: string): Promise<Row | null> =>
    await this.#db().read(OBJECT_CLASS, await this.#id(s, key));

  /** What the storage did; its reason goes to the log, not to the cell. */
  async #stored<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (!(e instanceof ContentStoreError)) throw e;
      console.error(`[cells] ${e.message}`);
      throw new CellError("remote", "the file storage is not available");
    }
  }
  /** Deletes contents nothing points to any more. One that fails stays: it takes room and nothing reads it. */
  async #remove(store: string, contents: string[]): Promise<void> {
    const from = this.#d.contents()!.of({ store });
    for (const name of contents) {
      await from.remove(name).catch((e) =>
        console.warn(`[cells] the content of a deleted object stays: ${(e as Error).message}`)
      );
    }
  }

  /** Stores `body` under a new name. */
  async #write(
    store: ContentStore,
    body: ReadableStream<Uint8Array> | null,
    algorithm?: string,
  ): Promise<{ name: string; size: number; md5: string; sum?: string }> {
    const max = this.#d.maxBytes();
    const md5 = createHash("md5");
    const other: Hash | undefined = algorithm && algorithm !== "md5"
      ? createHash(algorithm)
      : undefined;
    let size = 0;
    const counted = (body ?? new Blob([]).stream()).pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, c) {
          size += chunk.byteLength;
          if (size > max) {
            throw new CellError(
              "storage_limit",
              `a content is ${max} bytes at most (cells.maxObjectBytes): upload it in parts`,
            );
          }
          md5.update(chunk);
          other?.update(chunk);
          c.enqueue(chunk);
        },
      }),
    );
    const name = crypto.randomUUID();
    await this.#stored(() => store.put(name, counted, "application/octet-stream", max));
    return { name, size, md5: md5.digest("hex"), ...(other ? { sum: other.digest("hex") } : {}) };
  }

  async #get(space: R2Space, key: string, o: Any) {
    for (let i = 0; i < 5; i++) {
      const row = await this.#read(space, key);
      if (!row) return { value: null };
      if (!conditionHolds(o.onlyIf, row)) return { value: wire(row) };
      const range = rangeOf(o.range, row.size);
      const body = await this.#stored(() => this.#content(row, range));
      // Missing: another write replaced the object since it was read.
      if (body) return { value: { ...wire(row), range }, body };
    }
    throw new CellError("remote", "the content of the object is missing from the file storage");
  }

  /** `length` bytes of the object from `offset`, or null when the first content is gone. */
  async #content(
    row: Row,
    { offset, length }: { offset: number; length: number },
  ): Promise<ReadableStream<Uint8Array> | null> {
    const store = this.#d.contents()!.of(row);
    let at = offset;
    const end = offset + length;
    const next = async () => {
      const i = Math.floor(at / (row.partSize || 1));
      const from = at - i * row.partSize;
      const n = Math.min(row.partSize - from, end - at);
      at += n;
      return await store.read(row.contents[i], from, n);
    };
    if (!length) {
      return await store.size(row.contents[0]) === null ? null : new Blob([]).stream();
    }
    const first = await next();
    if (!first || row.contents.length === 1) return first;
    let reader = first.getReader();
    return new ReadableStream<Uint8Array>({
      async pull(c) {
        for (;;) {
          const { done, value } = await reader.read();
          if (!done) return c.enqueue(value);
          if (at >= end) return c.close();
          const more = await next();
          if (!more) throw new Error("a part of the object is gone");
          reader = more.getReader();
        }
      },
      cancel: (why) => reader.cancel(why),
    }, { highWaterMark: 0 });
  }

  async #put(space: R2Space, key: string, o: Any, body: ReadableStream<Uint8Array> | null) {
    const metadata = metadataOf(o);
    const [algorithm, wanted] = Object.entries(o.checksum ?? {})[0] ?? [];
    if (algorithm && !["md5", "sha1", "sha256", "sha384", "sha512"].includes(algorithm)) {
      throw bad(`put(): no checksum "${algorithm}"`);
    }
    // Before the content arrives; it is checked again when the object changes.
    if (o.onlyIf && !conditionHolds(o.onlyIf, await this.#read(space, key))) {
      await body?.cancel().catch(() => {});
      return null;
    }
    const store = this.#d.contents()!.current();
    const { name, size, md5, sum } = await this.#write(store, body, algorithm);
    if (algorithm && (sum ?? md5) !== wanted) {
      await this.#remove(store.kind, [name]);
      throw bad(`put(): the ${algorithm} is not the content's (10037)`);
    }
    const row = await this.#place(space, key, {
      ...metadata,
      size,
      etag: md5,
      checksums: JSON.stringify({ md5, ...(sum ? { [algorithm]: sum } : {}) }),
      ...{ store: store.kind, contents: [name], partSize: size, uploadId: null },
    }, o.onlyIf);
    return row && wire(row);
  }

  /**
   * Makes `content` the object `key` and deletes the contents of the one before. If it does not get to, its own are
   * deleted; null when `onlyIf` does not hold.
   */
  async #place(
    space: R2Space,
    key: string,
    content: Pick<
      Row,
      | ("size" | "etag" | "checksums" | "httpMetadata" | "customMetadata")
      | ("store" | "contents" | "partSize" | "uploadId")
    >,
    onlyIf?: R2WireConditional,
  ): Promise<Row | null> {
    const db = this.#db();
    const objectId = await this.#id(space, key);
    const row: Row = {
      ...content,
      objectId,
      space: this.#space(space),
      key,
      version: crypto.randomUUID().replaceAll("-", ""),
      uploaded: Date.now(),
      tenantId: space.tenant ?? null,
    };
    const { objectId: _, ...fields } = row;
    let done = false;
    let old: Row | null = null;
    try {
      for (let i = 0; !done; i++) {
        if (i === TRIES) throw new CellError("capacity", "too many writes of one key at once");
        old = await db.read(OBJECT_CLASS, objectId);
        // Completed already: the answer of the first time was lost.
        if (old && content.uploadId && old.uploadId === content.uploadId) return old;
        if (!conditionHolds(onlyIf, old)) break;
        if (old) {
          done = !!await db.updateIf(OBJECT_CLASS, objectId, { version: old.version }, fields);
        } else {
          done = await db.create(OBJECT_CLASS, row).then(() => true, async (e: unknown) => {
            if (await db.read(OBJECT_CLASS, objectId)) return false; // somebody created it first
            throw e;
          });
        }
      }
    } catch (e) {
      // The write may have reached the database: its contents only go when the object is known not to have them.
      const now = await db.read(OBJECT_CLASS, objectId).catch(() => undefined);
      if (now === undefined) throw e;
      if (now?.version !== row.version) {
        if (!content.uploadId) await this.#remove(content.store, content.contents);
        throw e;
      }
      done = true;
    }
    if (done) {
      if (old) await this.#remove(old.store, old.contents);
      return row;
    }
    await this.#remove(content.store, content.contents);
    return null;
  }

  async #delete(space: R2Space, key: string): Promise<void> {
    const db = this.#db();
    for (let i = 0; i < TRIES; i++) {
      const row = await this.#read(space, key);
      if (!row) return;
      if (!await db.deleteIf(OBJECT_CLASS, row.objectId, { version: row.version })) continue;
      return await this.#remove(row.store, row.contents);
    }
    throw new CellError("capacity", "too many writes of one key at once");
  }

  async #list(space: R2Space, o: Any) {
    const { limit = 1000, prefix = "", delimiter = "", include = [] } = o;
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw bad("list(): limit, 1 to 1000");
    }
    for (const text of [prefix, delimiter, o.startAfter ?? ""]) {
      if (typeof text !== "string" || !text.isWellFormed()) throw bad("list(): a text");
    }
    if (
      !Array.isArray(include) ||
      include.some((i) => i !== "httpMetadata" && i !== "customMetadata")
    ) throw bad("list(): include, httpMetadata and customMetadata");
    if (!prefix.startsWith(space.prefix)) {
      throw ZenithErrors.forbidden(`the grant is for r2:${space.bucket}/${space.prefix}`);
    }
    let from: From | null = o.cursor !== undefined
      ? readCursor(o.cursor)
      : o.startAfter
      ? { op: "$gt", key: o.startAfter }
      : null;
    const end = afterPrefix(prefix);
    const objects: R2Wire[] = [];
    const groups: string[] = [];
    const answer = (truncated: boolean) => ({
      ...{ objects, delimitedPrefixes: groups, truncated },
      ...(truncated ? { cursor: cursorOf(from!) } : {}),
    });
    // A page may bring less than `limit`, as R2's: ten reads are enough for one, however large its groups are.
    for (let reads = 0; reads < 10; reads++) {
      const where: Any[] = [{ space: this.#space(space) }];
      if (prefix) where.push({ key: { $gte: prefix } });
      if (end !== null) where.push({ key: { $lt: end } });
      if (from) where.push({ key: { [from.op]: from.key } });
      // shortcut: a row brings the names of all its parts, project them out if huge multipart objects slow lists
      const rows: Row[] = await this.#db().find(OBJECT_CLASS, { $and: where }, {
        limit: limit + 1,
        order: "key",
      });
      for (const row of rows) {
        if (from?.op === "$gte" && groups.length && row.key.startsWith(groups.at(-1)!)) continue;
        if (objects.length + groups.length === limit) return answer(true);
        const cut = delimiter ? row.key.indexOf(delimiter, prefix.length) : -1;
        if (cut < 0) {
          objects.push(wire(row, include));
          from = { op: "$gt", key: row.key };
          continue;
        }
        const group = row.key.slice(0, cut + delimiter.length);
        groups.push(group);
        const next = afterPrefix(group);
        if (next === null) return answer(false);
        from = { op: "$gte", key: next };
      }
      if (rows.length <= limit) return answer(false);
    }
    return answer(true);
  }

  // ─── Uploads in parts ───────────────────────────────────────────────────────

  async #create(space: R2Space, key: string, o: Any): Promise<string> {
    const db = this.#db();
    const metadata = metadataOf(o);
    await this.#sweep();
    const objectId = crypto.randomUUID();
    await db.create(OBJECT_UPLOAD_CLASS, {
      ...metadata,
      objectId,
      space: this.#space(space),
      key,
      store: this.#d.contents()!.current().kind,
      state: "open",
      expiresAt: Date.now() + UPLOAD_MS,
      tenantId: space.tenant ?? null,
    });
    return objectId;
  }

  async #upload(space: R2Space, key: string, id: unknown): Promise<Any | null> {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) return null;
    const up = await this.#db().read(OBJECT_UPLOAD_CLASS, id);
    const own = up && up.space === this.#space(space) && up.key === key;
    return own && up.expiresAt > Date.now() ? up : null;
  }
  #noUpload = () =>
    new CellError("not_found", "The specified multipart upload does not exist (10024)");

  async #part(
    space: R2Space,
    key: string,
    id: string,
    n: unknown,
    body: ReadableStream<Uint8Array> | null,
  ): Promise<R2UploadedPart> {
    if (!Number.isInteger(n) || Number(n) < 1 || Number(n) > MAX_PARTS) {
      throw bad(`uploadPart(): a number from 1 to ${MAX_PARTS}`);
    }
    const db = this.#db();
    const up = await this.#upload(space, key, id);
    if (up?.state !== "open") throw this.#noUpload();
    const store = this.#d.contents()!.of(up);
    const { name, size, md5 } = await this.#write(store, body);
    const objectId = `${id}.${n}`;
    const part = {
      ...{ upload: id, n, size, etag: md5, content: name, contents: [name] },
      ...{ store: up.store, tenantId: up.tenantId },
    };
    for (let i = 0; i < TRIES; i++) {
      const old = await db.read(OBJECT_UPLOAD_CLASS, objectId);
      const done = old
        ? await db.updateIf(OBJECT_UPLOAD_CLASS, objectId, { content: old.content }, part)
        : await db.create(OBJECT_UPLOAD_CLASS, { objectId, ...part }).then(() => true, () => false);
      if (!done) continue;
      // `complete()` reads the parts once the upload is not open: open now, it will read this one and not the old one.
      const now = await this.#upload(space, key, id);
      if (now?.state === "open") {
        if (old) await this.#remove(old.store, old.contents);
        return { partNumber: Number(n), etag: md5 };
      }
      if (!now) {
        // Completed or dropped: nobody else deletes this part, unless the object has it.
        const row = await this.#read(space, key);
        await db.delete(OBJECT_UPLOAD_CLASS, { objectId });
        if (!row?.contents.includes(name)) await this.#remove(up.store, [name]);
      }
      throw this.#noUpload();
    }
    await this.#remove(up.store, [name]);
    throw new CellError("capacity", "too many uploads of one part at once");
  }

  #parts = async (id: string): Promise<Any[]> => {
    const all: Any[] = [];
    for (;;) {
      const rows: Any[] = await this.#db().find(OBJECT_UPLOAD_CLASS, {
        upload: id,
        n: { $gt: all.at(-1)?.n ?? 0 },
      }, { limit: 1000, order: "n" });
      all.push(...rows);
      if (rows.length < 1000) return all;
    }
  };
  /** Deletes the records of an upload, and the contents that are not in `kept`. */
  async #drop(up: Any, kept: string[] = []): Promise<void> {
    const db = this.#db();
    const used = new Set(kept);
    for (const p of await this.#parts(up.objectId)) {
      await this.#remove(p.store, p.contents.filter((c: string) => !used.has(c)));
      await db.delete(OBJECT_UPLOAD_CLASS, { objectId: p.objectId });
    }
    await db.delete(OBJECT_UPLOAD_CLASS, { objectId: up.objectId });
  }
  async #abort(space: R2Space, key: string, id: string): Promise<void> {
    const up = await this.#upload(space, key, id);
    if (!up) return; // dropped already
    // From here on no part arrives and nobody completes it.
    const own = await this.#db().updateIf(OBJECT_UPLOAD_CLASS, id, { state: "open" }, {
      state: "aborted",
    });
    if (!own && up.state !== "aborted") throw bad("abort(): the upload is being completed");
    await this.#drop(up);
  }

  async #complete(space: R2Space, key: string, id: string, given: unknown): Promise<R2Wire> {
    const db = this.#db();
    const up = await this.#upload(space, key, id);
    if (!up || up.state === "aborted") {
      const row = await this.#read(space, key);
      if (row && typeof id === "string" && row.uploadId === id) return wire(row);
      throw this.#noUpload();
    }
    // First of all, so that no part changes from here on (#part).
    const claimed = await db.updateIf(OBJECT_UPLOAD_CLASS, id, { state: "open" }, {
      state: "completing",
    });
    if (!claimed && (await this.#upload(space, key, id))?.state !== "completing") {
      throw this.#noUpload();
    }
    let parts: Any[];
    try {
      parts = chosenParts(given, await this.#parts(id));
    } catch (e) {
      await db.updateIf(OBJECT_UPLOAD_CLASS, id, { state: "completing" }, { state: "open" });
      throw e;
    }
    const sums = createHash("md5");
    for (const p of parts) sums.update(p.etag, "hex");
    const contents: string[] = parts.map((p) => p.content);
    const row = await this.#place(space, key, {
      ...{ httpMetadata: up.httpMetadata, customMetadata: up.customMetadata, checksums: "{}" },
      ...{
        size: parts.reduce((n, p) => n + p.size, 0),
        etag: `${sums.digest("hex")}-${parts.length}`,
      },
      ...{ store: up.store, contents, partSize: parts[0].size, uploadId: id },
    });
    await this.#drop(up, row!.contents);
    return wire(row!);
  }

  /** Drops uploads that expired. Each new one does a few, so there is no timer. */
  async #sweep(): Promise<void> {
    const db = this.#db();
    const old: Any[] = await db.find(OBJECT_UPLOAD_CLASS, { expiresAt: { $lte: Date.now() } }, {
      limit: 20,
    });
    for (const up of old) {
      // Its server may have stopped after making the object and before dropping the records.
      const [row]: Row[] = await db.find(OBJECT_CLASS, { space: up.space, key: up.key }, {
        limit: 1,
      });
      await this.#drop(up, row?.uploadId === up.objectId ? row.contents : []);
    }
  }
}
