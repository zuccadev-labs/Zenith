/**
 * What `POST /files/:filename` accepts: who may upload, how much and of which types. Pure functions, no I/O
 * besides reading the request body, so the trait and the tests share them.
 *
 * @module
 */
import type { S3FilesConfig } from "../../adapters/storage/s3-content.ts";
import type { TenantStorageConfig } from "./tenant-connections.ts";

/** File upload limits of an app (`files` in its configuration). */
export interface FileUploadConfig {
  /** Largest upload, in bytes. Default 10 MiB. */
  readonly maxBytes?: number;
  /**
   * Content types accepted (`type/subtype`, lowercase, without parameters). Default
   * {@link DEFAULT_ALLOWED_TYPES}. A type that a browser renders as a page or runs as code (`text/html`,
   * `image/svg+xml`, `application/javascript`…) is only accepted if it is listed here explicitly.
   */
  readonly allowedTypes?: readonly string[];
  /** Whether a request without a user, API key or master key may upload. Default `false`. */
  readonly allowAnonymous?: boolean;
  /**
   * Whether a new upload is public (`{"*": {r: true}}` besides its owner), as files are in Parse Server: whoever
   * reads an object that points to it gets its URL. Default `false`: only the uploader (and whoever its ACL is later
   * shared with, `PUT /zen/files/:name/acl`) gets a URL for it.
   */
  readonly publicRead?: boolean;
  /**
   * Keeps the contents in a bucket of an S3 server (AWS S3, Cloudflare R2, MinIO, RustFS…) instead of the directory
   * `ZENITH_FILES_DIR`. `ZENITH_FILES_S3_BUCKET` and its companions do the same from the environment. Files uploaded
   * before are still read from the directory.
   */
  readonly s3?: S3FilesConfig;
  /**
   * Lets each customer of the `multiTenant` piece bring its own bucket, where its files go from then on. Needs syncbin's
   * engine-storage and `ZENITH_CHANNEL_SECRETS_KEY`. Off by default.
   */
  readonly tenantStorage?: true | TenantStorageConfig;
  /** Resumable uploads (tus 1.0.0) at `/zen/uploads`; `false` turns them off. */
  readonly resumable?: false | ResumableConfig;
}

/** Limits of resumable uploads (`files.resumable`). */
export interface ResumableConfig {
  /** Largest file, in bytes. Default `files.maxBytes`. */
  readonly maxBytes?: number;
  /** Uploads each user, API key or anonymous address may have unfinished at a time. Default 20. */
  readonly maxUnfinished?: number;
  /** Hours without progress until an unfinished upload is deleted. Default 24. */
  readonly expiresHours?: number;
}

/** The limits once defaults are applied. */
export interface FileUploadPolicy {
  readonly maxBytes: number;
  readonly allowedTypes: ReadonlySet<string>;
  readonly allowAnonymous: boolean;
  readonly publicRead: boolean;
  /** Null when they are off. */
  readonly resumable: { maxBytes: number; maxUnfinished: number; expiresMs: number } | null;
}

export const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Images, PDF, plain text and common audio and video: nothing a browser runs as a page or a script. */
export const DEFAULT_ALLOWED_TYPES: readonly string[] = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "application/pdf",
  "text/plain",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/webm",
  "audio/mp4",
  "video/mp4",
  "video/webm",
  "video/ogg",
];

/** Applies the defaults and validates the configuration (an invalid value fails at boot, not per request). */
export function uploadPolicy(config: FileUploadConfig = {}): FileUploadPolicy {
  const positive = (name: string, value: number, unit = ""): number => {
    if (Number.isSafeInteger(value) && value >= 1) return value;
    throw new Error(`files.${name}: a positive integer${unit}, got ${JSON.stringify(value)}.`);
  };
  const maxBytes = positive(
    "maxBytes",
    config.maxBytes ?? DEFAULT_MAX_UPLOAD_BYTES,
    " of bytes",
  );
  const r = config.resumable === false ? null : config.resumable ?? {};
  const types = (config.allowedTypes ?? DEFAULT_ALLOWED_TYPES).map((t) => {
    const norm = normalizeType(t);
    if (!norm) throw new Error(`files.allowedTypes: ${JSON.stringify(t)} is not a type/subtype.`);
    return norm;
  });
  return {
    maxBytes,
    allowedTypes: new Set(types),
    allowAnonymous: config.allowAnonymous === true,
    publicRead: config.publicRead === true,
    resumable: r && {
      maxBytes: positive("resumable.maxBytes", r.maxBytes ?? maxBytes, " of bytes"),
      maxUnfinished: positive("resumable.maxUnfinished", r.maxUnfinished ?? 20),
      expiresMs: positive("resumable.expiresHours", r.expiresHours ?? 24) * 3_600_000,
    },
  };
}

/** `Image/PNG; charset=x` → `image/png`; null if it is not `type/subtype`. */
export function normalizeType(raw: string | null | undefined): string | null {
  const t = (raw ?? "").split(";")[0].trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(t) ? t : null;
}

const BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  pdf: "application/pdf",
  txt: "text/plain",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  json: "application/json",
  csv: "text/csv",
  html: "text/html",
  htm: "text/html",
  svg: "image/svg+xml",
  js: "application/javascript",
  zip: "application/zip",
};

/** The type a name's extension suggests, or null. */
export function typeFromName(name: string): string | null {
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return BY_EXTENSION[ext] ?? null;
}

/**
 * The type a client declares: its Content-Type, or the extension when it sends none or the generic
 * `application/octet-stream` (a Blob without type). Null if neither says anything.
 */
export function declaredType(contentType: string | null, name: string): string | null {
  const header = normalizeType(contentType);
  if (header && header !== "application/octet-stream") return header;
  return typeFromName(name) ?? header;
}

const starts = (b: Uint8Array, sig: number[], at = 0) =>
  b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const ascii = (b: Uint8Array, at: number, s: string) =>
  starts(b, [...s].map((c) => c.charCodeAt(0)), at);

/** What the first bytes say the content is, for the formats with a signature; null if none matches. */
export function sniffType(b: Uint8Array): string | null {
  if (starts(b, [0xFF, 0xD8, 0xFF])) return "image/jpeg";
  if (starts(b, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) return "image/png";
  if (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a")) return "image/gif";
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return "image/webp";
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE")) return "audio/wav";
  if (ascii(b, 4, "ftyp")) {
    const brand = String.fromCharCode(...b.subarray(8, 12));
    if (brand === "avif" || brand === "avis") return "image/avif";
    if (brand.startsWith("M4A")) return "audio/mp4";
    return "video/mp4";
  }
  if (ascii(b, 0, "%PDF-")) return "application/pdf";
  if (ascii(b, 0, "OggS")) return "application/ogg";
  if (starts(b, [0x1A, 0x45, 0xDF, 0xA3])) return "video/webm";
  if (
    ascii(b, 0, "ID3") || starts(b, [0xFF, 0xFB]) || starts(b, [0xFF, 0xF3]) ||
    starts(b, [0xFF, 0xF2])
  ) {
    return "audio/mpeg";
  }
  if (starts(b, [0x50, 0x4B, 0x03, 0x04])) return "application/zip";
  if (looksLikeMarkup(b)) return "text/html";
  return null;
}

/** Whether the text starts like HTML, SVG or XML: what a browser could render as a page. */
function looksLikeMarkup(b: Uint8Array): boolean {
  let text = new TextDecoder("utf-8", { fatal: false }).decode(b.subarray(0, 512));
  text = text.replace(/^﻿/, "").trimStart().toLowerCase();
  return /^<(!doctype|html|head|body|script|svg|\?xml|iframe|object|embed|meta|style|a\s|img\s|div|!--)/
    .test(text);
}

const MARKUP_TYPES = ["image/svg+xml", "application/xml", "text/xml", "application/xhtml+xml"];

/** Types whose sniffed signature counts as the same family (the container says less than the header). */
function compatible(declared: string, sniffed: string): boolean {
  if (declared === sniffed) return true;
  if (sniffed === "application/ogg") return declared.endsWith("/ogg");
  if (sniffed === "video/webm") return declared === "audio/webm";
  if (sniffed === "video/mp4") return declared === "audio/mp4";
  if (sniffed === "audio/mp4") return declared === "video/mp4";
  // Markup under a type that says so, which only passes if the app lists it.
  if (sniffed === "text/html") return MARKUP_TYPES.includes(declared);
  return false;
}

/**
 * Null if `bytes` may be stored as `type` under `policy`, otherwise why not. The content has to match the
 * declared type when its format has a signature, and markup is never accepted under a type that is not markup:
 * an "image/png" that is really HTML would be a stored XSS once served.
 */
export function contentRefusal(
  type: string | null,
  bytes: Uint8Array,
  policy: FileUploadPolicy,
): string | null {
  if (!type) return "The file type is missing: send a Content-Type or a name with an extension.";
  if (!policy.allowedTypes.has(type)) return `Files of type ${type} are not accepted.`;
  const sniffed = sniffType(bytes);
  const hasSignature = [...KNOWN_SIGNATURE_TYPES].some((t) => compatible(type, t));
  if (sniffed && !compatible(type, sniffed)) {
    return `The content is ${sniffed}, not the declared ${type}.`;
  }
  if (!sniffed && hasSignature && bytes.length > 0) {
    return `The content does not look like ${type}.`;
  }
  return null;
}

const KNOWN_SIGNATURE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
  "audio/wav",
  "audio/mp4",
  "video/mp4",
  "application/pdf",
  "application/ogg",
  "video/webm",
  "audio/mpeg",
  "application/zip",
]);

/**
 * The stored name, like Parse: `<random hex>_<name>` with the name reduced to letters, digits, `.`, `_` and
 * `-` (no paths), at most 128 characters. Null if nothing usable is left.
 */
export function storedFileName(
  raw: string,
  random: string = crypto.randomUUID().replaceAll("-", ""),
): string | null {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const clean = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[._]+/, "").slice(0, 128);
  if (!clean || !/[A-Za-z0-9]/.test(clean)) return null;
  return `${random}_${clean}`;
}

/** Thrown by {@link readLimited} when the body passes the limit. */
export class TooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`The file is larger than ${limit} bytes.`);
  }
}

/** Bytes the content sniff looks at. */
const SNIFF_BYTES = 512;

/**
 * An upload as it arrives: its first bytes, to check what it is, and the whole of it as a stream that fails with
 * {@link TooLargeError} at `limit`. Nothing else is read until someone pulls the stream. It never throws: a body that
 * fails gives, in the stream, what arrived and then its error.
 */
export async function openUpload(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<{ head: Uint8Array; body: ReadableStream<Uint8Array> }> {
  const reader = (body ?? new Blob([]).stream()).getReader();
  let total = 0;
  const next = async (): Promise<Uint8Array | null> => {
    const { done, value } = await reader.read();
    if (done) return null;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new TooLargeError(limit);
    }
    return value;
  };
  const first: Uint8Array[] = [];
  let failed: { error: unknown } | undefined;
  try {
    while (total < SNIFF_BYTES) {
      const chunk = await next();
      if (!chunk) break;
      first.push(chunk);
    }
  } catch (error) {
    failed = { error };
  }
  const head = new Uint8Array(await new Blob(first as BlobPart[]).arrayBuffer());
  let sent = head.byteLength === 0;
  return {
    head,
    body: new ReadableStream<Uint8Array>({
      async pull(c) {
        if (sent && failed) throw failed.error;
        const chunk = sent ? await next() : head;
        sent = true;
        if (chunk) c.enqueue(chunk);
        else c.close();
      },
      cancel: (why) => reader.cancel(why),
    }, { highWaterMark: 0 }),
  };
}

/** What a file may carry of its uploader's: 8 KB of JSON, 50 metadata and 50 tags. */
const FILE_DATA = { bytes: 8192, entries: 50 };

/**
 * The metadata and tags of a `Parse.File` (`addMetadata`, `addTag`), from the `Zen-File-Data` header:
 * `{"metadata": {…}, "tags": {…}}` with texts, numbers or booleans. Null when it is not that. Kept apart from what Zenith
 * records of the file (its owner), so nobody can write it from here.
 */
export function fileDataOf(
  header: string | null,
): { custom?: Record<string, unknown>; tags?: Record<string, unknown> } | null {
  if (!header) return {};
  if (header.length > FILE_DATA.bytes) return null;
  let data: unknown;
  try {
    data = JSON.parse(header);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const out: { custom?: Record<string, unknown>; tags?: Record<string, unknown> } = {};
  for (const [from, to] of [["metadata", "custom"], ["tags", "tags"]] as const) {
    const part = (data as Record<string, unknown>)[from];
    if (part === undefined || part === null) continue;
    if (typeof part !== "object" || Array.isArray(part)) return null;
    const entries = Object.entries(part);
    const plain = entries.every(([k, v]) =>
      /^[A-Za-z0-9_-]{1,128}$/.test(k) && k !== "__proto__" &&
      ["string", "number", "boolean"].includes(typeof v)
    );
    if (!plain || entries.length > FILE_DATA.entries) return null;
    if (entries.length) out[to] = Object.fromEntries(entries);
  }
  return out;
}

/**
 * Reads a body up to `limit` bytes, counting what arrives (Content-Length is only a hint: it can lie or be
 * absent with chunked transfer). Past the limit it cancels the stream and throws {@link TooLargeError}, so an
 * oversized upload never sits whole in memory.
 */
export async function readLimited(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new TooLargeError(limit);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
