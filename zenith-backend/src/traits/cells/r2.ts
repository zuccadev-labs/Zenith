/**
 * @module @zenith/traits/cells/r2
 *
 * `env.<NAME>` of an `r2:<NAME>` grant: Cloudflare's `R2Bucket` over the `storage` piece. This is the side of the
 * cell, the same on both runtimes; what it asks for is done in Zenith (r2-store.ts), which decides if the class may.
 *
 * Contents travel as bytes, not in base64: a call with a content is one line of JSON and then the content
 * ({@linkcode cellFrame}), both ways, so neither side holds a whole object in memory.
 *
 * Differences from Cloudflare: `put()` and `uploadPart()` also take a stream whose length is not known, and there is
 * neither `ssecKey` nor a storage class other than `Standard` (they throw).
 */
import { cellDecode, cellEncode, cellFailure } from "./portable.ts";

/** The HTTP headers kept with an object. */
export interface R2HTTPMetadata {
  /** `Content-Type`. */
  contentType?: string;
  /** `Content-Language`. */
  contentLanguage?: string;
  /** `Content-Disposition`. */
  contentDisposition?: string;
  /** `Content-Encoding`. */
  contentEncoding?: string;
  /** `Cache-Control`. */
  cacheControl?: string;
  /** `Expires`. */
  cacheExpiry?: Date;
}

/** Part of an object: from `offset`, `length` bytes, or the last `suffix` bytes. */
export type R2Range =
  | { offset: number; length?: number }
  | { offset?: number; length: number }
  | { suffix: number };

/** When an operation is done. With an etag, the date of the same sense does not count (RFC 9110, 13.2.2). */
export interface R2Conditional {
  /** Only if the object has this etag (`*`: any). */
  etagMatches?: string;
  /** Only if the object does not have this etag (`*`: only if there is none). */
  etagDoesNotMatch?: string;
  /** Only if it was uploaded before. */
  uploadedBefore?: Date;
  /** Only if it was uploaded after. */
  uploadedAfter?: Date;
}

/** Options of `get()`. */
export interface R2GetOptions {
  /** Without it the object comes without `body`. A `Headers` is read as an HTTP request's. */
  onlyIf?: R2Conditional | Headers;
  /** Part of the content, or the `Headers` of a request with `Range`. */
  range?: R2Range | Headers;
}

/** What an object keeps besides its content. */
export interface R2MultipartOptions {
  /** Its HTTP headers, or a `Headers` to take them from. */
  httpMetadata?: R2HTTPMetadata | Headers;
  /** The app's own texts, 8192 bytes at most between all. */
  customMetadata?: Record<string, string>;
  /** Only `Standard`. */
  storageClass?: "Standard";
}

/** Options of `put()`. */
export interface R2PutOptions extends R2MultipartOptions {
  /** Without it nothing is stored and `put()` answers `null`. */
  onlyIf?: R2Conditional | Headers;
  /** The MD5 the content must have. One checksum at most. */
  md5?: ArrayBuffer | ArrayBufferView | string;
  /** The SHA-1 the content must have. */
  sha1?: ArrayBuffer | ArrayBufferView | string;
  /** The SHA-256 the content must have. */
  sha256?: ArrayBuffer | ArrayBufferView | string;
  /** The SHA-384 the content must have. */
  sha384?: ArrayBuffer | ArrayBufferView | string;
  /** The SHA-512 the content must have. */
  sha512?: ArrayBuffer | ArrayBufferView | string;
}

/** Options of `list()`. */
export interface R2ListOptions {
  /** At most this many entries (default and maximum 1000). */
  limit?: number;
  /** Only the keys that start with it. */
  prefix?: string;
  /** The `cursor` of the page before. */
  cursor?: string;
  /** Groups in `delimitedPrefixes` the keys that have it after `prefix`. */
  delimiter?: string;
  /** Only the keys after this one. */
  startAfter?: string;
  /** What each object also brings. */
  include?: Array<"httpMetadata" | "customMetadata">;
}

/** The checksums of an object. */
export interface R2Checksums {
  /** MD5: always, except in a multipart object. */
  md5?: ArrayBuffer;
  /** SHA-1, if `put()` was given it. */
  sha1?: ArrayBuffer;
  /** SHA-256, if `put()` was given it. */
  sha256?: ArrayBuffer;
  /** SHA-384, if `put()` was given it. */
  sha384?: ArrayBuffer;
  /** SHA-512, if `put()` was given it. */
  sha512?: ArrayBuffer;
  /** All of them, in hexadecimal. */
  toJSON(): Record<string, string>;
}

/** An object, without its content. */
export interface R2Object {
  /** Its key. */
  readonly key: string;
  /** A random text, another each time the key is written. */
  readonly version: string;
  /** Its size in bytes. */
  readonly size: number;
  /** Its etag. */
  readonly etag: string;
  /** Its etag in quotes, as the header takes it. */
  readonly httpEtag: string;
  /** Its checksums. */
  readonly checksums: R2Checksums;
  /** When it was uploaded. */
  readonly uploaded: Date;
  /** Its HTTP headers. In `list()`, only with `include`. */
  readonly httpMetadata?: R2HTTPMetadata;
  /** The app's texts. In `list()`, only with `include`. */
  readonly customMetadata?: Record<string, string>;
  /** In `get()`, the part that comes. */
  readonly range?: { offset: number; length: number };
  /** Always `Standard`. */
  readonly storageClass: "Standard";
  /** Writes its HTTP headers in `headers`. */
  writeHttpMetadata(headers: Headers): void;
}

/** An object with its content. */
export interface R2ObjectBody extends R2Object {
  /** The content. */
  readonly body: ReadableStream<Uint8Array>;
  /** Whether somebody read it. */
  readonly bodyUsed: boolean;
  /** The content as bytes. */
  arrayBuffer(): Promise<ArrayBuffer>;
  /** The content as a `Uint8Array`. */
  bytes(): Promise<Uint8Array>;
  /** The content as text. */
  text(): Promise<string>;
  /** The content as JSON. */
  json<T = unknown>(): Promise<T>;
  /** The content as a `Blob`. */
  blob(): Promise<Blob>;
}

/** A page of `list()`. */
export type R2Objects =
  & {
    /** The objects of the page, in the order of their keys. */
    objects: R2Object[];
    /** The groups of `delimiter`, each with it at its end. */
    delimitedPrefixes: string[];
  }
  & ({ truncated: true; cursor: string } | { truncated: false });

/** A part already uploaded. */
export interface R2UploadedPart {
  /** Its number, from 1 to 10 000. */
  partNumber: number;
  /** Its etag. */
  etag: string;
}

/** What `put()` and `uploadPart()` store. */
export type R2Value = ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob;

/** An object uploaded in parts. */
export interface R2MultipartUpload {
  /** The key it will have. */
  readonly key: string;
  /** Its id, for `resumeMultipartUpload()`. */
  readonly uploadId: string;
  /** Uploads a part; the same number again replaces it. All but the last have one size, 5 MiB at least. */
  uploadPart(partNumber: number, value: R2Value): Promise<R2UploadedPart>;
  /** Drops the upload and its parts. */
  abort(): Promise<void>;
  /** Makes the object with these parts. */
  complete(uploadedParts: R2UploadedPart[]): Promise<R2Object>;
}

/** `env.MY_BUCKET`: Cloudflare's `R2Bucket`. */
export interface R2Bucket {
  /** The object `key` without its content, or `null`. */
  head(key: string): Promise<R2Object | null>;
  /** The object `key`, or `null`; without `body` when `onlyIf` does not hold. */
  get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | R2Object | null>;
  /** Stores `value`; `null` when `onlyIf` does not hold. */
  put(key: string, value: R2Value | null, options?: R2PutOptions): Promise<R2Object | null>;
  /** Deletes one key, or 1000 at most. */
  delete(keys: string | string[]): Promise<void>;
  /** The objects by pages, in the order of their keys. */
  list(options?: R2ListOptions): Promise<R2Objects>;
  /** Starts an upload in parts. One that is not completed is dropped after 7 days. */
  createMultipartUpload(key: string, options?: R2MultipartOptions): Promise<R2MultipartUpload>;
  /** The upload `uploadId`, without checking that it exists. */
  resumeMultipartUpload(key: string, uploadId: string): R2MultipartUpload;
}

/** An object as Zenith answers it. */
export interface R2Wire {
  key: string;
  version: string;
  size: number;
  etag: string;
  uploaded: Date;
  /** In hexadecimal. */
  checksums: Record<string, string>;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
  range?: { offset: number; length: number };
}

/** The conditions as Zenith takes them. */
export interface R2WireConditional {
  etagMatches?: string[];
  etagDoesNotMatch?: string[];
  uploadedBefore?: Date;
  uploadedAfter?: Date;
  /** The dates come from HTTP headers, which have no milliseconds. */
  seconds?: boolean;
}

/** Runs an operation with a content, in Zenith. */
export type CellStreamCall = (
  op: string,
  args: unknown[],
  body: Blob | ReadableStream<Uint8Array> | null,
) => Promise<{ value: unknown; body: ReadableStream<Uint8Array> | null }>;

// Everything from here on also runs in workerd, copied into its project (R2_SOURCE): no imports nor constants of the
// module, as in portable.ts.

/**
 * `head` as a line of JSON, and then `body` in pieces, each after its length (4 bytes), up to one of length 0. The end
 * is written because workerd closes a request well when its source breaks: without it, half a content looks whole.
 */
export function cellFrame(
  head: unknown,
  body: Blob | ReadableStream<Uint8Array> | null,
): ReadableStream<Uint8Array> {
  const reader = (body instanceof ReadableStream ? body : body?.stream())?.getReader();
  const line = new TextEncoder().encode(`${JSON.stringify(cellEncode(head))}\n`);
  let sent = false;
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      if (!sent) {
        sent = true;
        return c.enqueue(line);
      }
      for (;;) {
        const { done, value } = await reader?.read() ?? { done: true };
        if (!done && !ArrayBuffer.isView(value)) {
          throw new TypeError("a stream of bytes (Uint8Array)");
        }
        const length = done ? 0 : value!.byteLength;
        if (!done && !length) continue;
        const size = new Uint8Array(4);
        new DataView(size.buffer).setUint32(0, length);
        c.enqueue(size);
        return done ? c.close() : c.enqueue(value);
      }
    },
    cancel: (why) => reader?.cancel(why),
  }, { highWaterMark: 0 });
}

/** What {@linkcode cellFrame} joined. The line is 64 KiB at most; a content without its end throws. */
export async function cellUnframe(
  stream: ReadableStream<Uint8Array> | null,
): Promise<{ head: unknown; body: ReadableStream<Uint8Array> }> {
  const reader = (stream ?? new Blob([]).stream()).getReader();
  let seen = new Uint8Array(0);
  // One more read after what is seen.
  const more = async () => {
    const { done, value } = await reader.read();
    if (done) throw cellFailure("remote", "the content was cut before its end");
    const joined = new Uint8Array(seen.length + value.length);
    joined.set(seen);
    joined.set(value, seen.length);
    seen = joined;
  };
  while (!seen.includes(10)) {
    if (seen.length > 65536) {
      reader.cancel().catch(() => {});
      throw cellFailure("bad_request", "a line of JSON, of 64 KiB at most, and then the content");
    }
    await more();
  }
  const end = seen.indexOf(10);
  let head: unknown;
  try {
    head = cellDecode(JSON.parse(new TextDecoder().decode(seen.subarray(0, end))));
  } catch {
    reader.cancel().catch(() => {});
    throw cellFailure("bad_request", "the first line is not JSON");
  }
  seen = seen.subarray(end + 1);
  let left = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      if (!left) {
        while (seen.length < 4) await more();
        left = new DataView(seen.buffer, seen.byteOffset).getUint32(0);
        seen = seen.subarray(4);
        if (!left) {
          reader.cancel().catch(() => {});
          return c.close();
        }
      }
      if (!seen.length) await more();
      const piece = seen.subarray(0, left);
      left -= piece.length;
      seen = seen.subarray(piece.length);
      c.enqueue(piece);
    },
    cancel: (why) => reader.cancel(why),
  }, { highWaterMark: 0 });
  return { head, body };
}

/** The options of `method`; one that is not in `names` is refused, never ignored. */
function r2Options(given: unknown, method: string, names: string[]): Record<string, unknown> {
  if (given === undefined || given === null) return {};
  if (typeof given !== "object") throw cellFailure("bad_request", `${method}: options, an object`);
  const o = given as Record<string, unknown>;
  for (const name of Object.keys(o)) {
    if (o[name] === undefined || names.includes(name)) continue;
    if (name === "storageClass" && o[name] === "Standard") continue;
    const known = name === "storageClass" || name === "ssecKey";
    throw cellFailure(
      known ? "unsupported" : "bad_request",
      `${method}: ${known ? `there is no ${name}` : `unknown option "${name}"`}`,
    );
  }
  return o;
}

/** The HTTP headers of an object, from its options or from a `Headers`. */
function r2HttpMetadata(given: unknown): R2HTTPMetadata | undefined {
  if (!(given instanceof Headers)) return given as R2HTTPMetadata | undefined;
  const expires = given.get("expires");
  const all = {
    contentType: given.get("content-type"),
    contentLanguage: given.get("content-language"),
    contentDisposition: given.get("content-disposition"),
    contentEncoding: given.get("content-encoding"),
    cacheControl: given.get("cache-control"),
    cacheExpiry: expires === null || Number.isNaN(Date.parse(expires)) ? null : new Date(expires),
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null));
}

/** The conditions of an operation, from its options or from the headers of a request. */
function r2Conditional(given: unknown): R2WireConditional | undefined {
  if (given === undefined || given === null) return undefined;
  if (!(given instanceof Headers)) {
    const o = r2Options(given, "onlyIf", [
      ...["etagMatches", "etagDoesNotMatch", "uploadedBefore", "uploadedAfter"],
    ]) as R2Conditional;
    const etag = (v: unknown) => {
      if (v === undefined) return undefined;
      if (typeof v !== "string" || v.includes('"')) {
        throw cellFailure("bad_request", "onlyIf: an etag without quotes (etag, not httpEtag)");
      }
      return [v];
    };
    return {
      etagMatches: etag(o.etagMatches),
      etagDoesNotMatch: etag(o.etagDoesNotMatch),
      uploadedBefore: o.uploadedBefore,
      uploadedAfter: o.uploadedAfter,
    };
  }
  // A weak etag never matches in If-Match, and does in If-None-Match (RFC 9110, 13.1).
  const etags = (name: string, weak: boolean) => {
    const text = given.get(name);
    if (text === null) return undefined;
    if (text.trim() === "*") return ["*"];
    return Array.from(text.matchAll(/(W\/)?"([^"]*)"/g))
      .filter((m) => weak || !m[1]).map((m) => m[2]);
  };
  const date = (name: string) => {
    const at = Date.parse(given.get(name) ?? "");
    return Number.isNaN(at) ? undefined : new Date(at);
  };
  return {
    etagMatches: etags("if-match", false),
    etagDoesNotMatch: etags("if-none-match", true),
    uploadedBefore: date("if-unmodified-since"),
    uploadedAfter: date("if-modified-since"),
    seconds: true,
  };
}

/** The one checksum of `options`, in hexadecimal. */
function r2Checksum(o: Record<string, unknown>): Record<string, string> | undefined {
  const given = ["md5", "sha1", "sha256", "sha384", "sha512"].filter((n) => o[n] !== undefined);
  if (!given.length) return undefined;
  if (given.length > 1) throw cellFailure("bad_request", "put(): one checksum at most");
  const v = o[given[0]];
  if (typeof v === "string") return { [given[0]]: v.toLowerCase() };
  const bytes = v instanceof ArrayBuffer
    ? new Uint8Array(v)
    : ArrayBuffer.isView(v)
    ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
    : undefined;
  if (!bytes) throw cellFailure("bad_request", `${given[0]}: bytes, or their hexadecimal`);
  return { [given[0]]: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") };
}

/** A content as it is sent: bytes are copied now, so changing them later changes nothing. */
function r2Content(value: unknown): Blob | ReadableStream<Uint8Array> {
  if (value === null) return new Blob([]);
  if (value instanceof ReadableStream || value instanceof Blob) return value;
  if (typeof value === "string" || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    return new Blob([value as BlobPart]);
  }
  throw new TypeError("R2 takes a stream, an ArrayBuffer, a view, a string, a Blob or null");
}

/** The object the cell gets. */
function r2Object(o: R2Wire): R2Object {
  const sums = Object.fromEntries(
    Object.entries(o.checksums).map(([k, hex]) => [
      k,
      Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16)).buffer,
    ]),
  );
  return {
    key: o.key,
    version: o.version,
    size: o.size,
    etag: o.etag,
    httpEtag: `"${o.etag}"`,
    uploaded: o.uploaded,
    checksums: { ...sums, toJSON: () => ({ ...o.checksums }) },
    ...(o.httpMetadata ? { httpMetadata: o.httpMetadata } : {}),
    ...(o.customMetadata ? { customMetadata: o.customMetadata } : {}),
    ...(o.range ? { range: o.range } : {}),
    storageClass: "Standard",
    writeHttpMetadata(headers) {
      const m = o.httpMetadata ?? {};
      const set = (name: string, v: string | undefined) => v !== undefined && headers.set(name, v);
      set("content-type", m.contentType);
      set("content-language", m.contentLanguage);
      set("content-disposition", m.contentDisposition);
      set("content-encoding", m.contentEncoding);
      set("cache-control", m.cacheControl);
      set("expires", m.cacheExpiry?.toUTCString());
    },
  };
}

/** The `R2Bucket` binding `name`. */
export function r2Bucket(
  name: string,
  call: (op: string, args: unknown[]) => Promise<unknown>,
  stream: CellStreamCall,
): R2Bucket {
  const metadata = (o: Record<string, unknown>) => ({
    httpMetadata: r2HttpMetadata(o.httpMetadata),
    customMetadata: o.customMetadata,
  });
  const upload = (key: string, uploadId: string): R2MultipartUpload => ({
    key,
    uploadId,
    async uploadPart(partNumber, value, ...more: unknown[]) {
      r2Options(more[0], "uploadPart()", []);
      const args = [name, key, uploadId, partNumber];
      return (await stream("r2.part", args, r2Content(value))).value as R2UploadedPart;
    },
    async abort() {
      await call("r2.abort", [name, key, uploadId]);
    },
    async complete(parts) {
      const sent = Array.from(parts, (p) => ({ partNumber: p?.partNumber, etag: p?.etag }));
      return r2Object(await call("r2.complete", [name, key, uploadId, sent]) as R2Wire);
    },
  });
  return {
    async head(key) {
      const o = await call("r2.head", [name, key]) as R2Wire | null;
      return o && r2Object(o);
    },
    async get(key, options) {
      const o = r2Options(options, "get()", ["onlyIf", "range"]) as R2GetOptions;
      const range = o.range instanceof Headers ? { header: o.range.get("range") } : o.range;
      const args = [name, key, { onlyIf: r2Conditional(o.onlyIf), range }];
      const { value, body } = await stream("r2.get", args, null);
      if (!value) return null;
      const object = r2Object(value as R2Wire);
      if (!object.range) {
        await body?.cancel();
        return object;
      }
      const content = new Response(body as ReadableStream<Uint8Array<ArrayBuffer>>);
      return Object.defineProperties(object, {
        body: { enumerable: true, value: content.body },
        bodyUsed: { enumerable: true, get: () => content.bodyUsed },
        arrayBuffer: { value: () => content.arrayBuffer() },
        bytes: { value: async () => new Uint8Array(await content.arrayBuffer()) },
        text: { value: () => content.text() },
        json: { value: () => content.json() },
        blob: {
          value: async () =>
            new Blob([await content.arrayBuffer()], { type: object.httpMetadata?.contentType }),
        },
      }) as R2ObjectBody;
    },
    async put(key, value, options) {
      const o = r2Options(options, "put()", [
        ...["onlyIf", "httpMetadata", "customMetadata", "md5", "sha1", "sha256", "sha384"],
        "sha512",
      ]);
      const wanted = {
        ...metadata(o),
        onlyIf: r2Conditional(o.onlyIf),
        checksum: r2Checksum(o),
      };
      const made = await stream("r2.put", [name, key, wanted], r2Content(value));
      await made.body?.cancel();
      return made.value ? r2Object(made.value as R2Wire) : null;
    },
    async delete(keys) {
      await call("r2.delete", [name, Array.isArray(keys) ? keys : [keys]]);
    },
    async list(options) {
      const o = r2Options(options, "list()", [
        ...["limit", "prefix", "cursor", "delimiter", "startAfter", "include"],
      ]);
      const page = await call("r2.list", [name, o]) as Omit<R2Objects, "objects"> & {
        objects: R2Wire[];
      };
      return { ...page, objects: page.objects.map(r2Object) } as R2Objects;
    },
    async createMultipartUpload(key, options) {
      const o = r2Options(options, "createMultipartUpload()", ["httpMetadata", "customMetadata"]);
      return upload(key, await call("r2.create", [name, key, metadata(o)]) as string);
    },
    resumeMultipartUpload: (key, uploadId) => upload(key, uploadId),
  };
}

/** The code of the buckets as JavaScript, for the workerd project. */
export const R2_SOURCE: string = [
  ...[cellFrame, cellUnframe, r2Options, r2HttpMetadata, r2Conditional, r2Checksum, r2Content],
  ...[r2Object, r2Bucket],
].map(String).join("\n");
