/**
 * The HTTP answer for a stored file: validators (ETag, Last-Modified), conditional requests and one byte range,
 * as RFC 9110 describes them. The caller decides `Cache-Control`; this module never makes a response cacheable.
 *
 * @module
 */

/** What a shared cache must never keep: private files, signed URLs, errors and anything per user. */
export const PRIVATE_NO_STORE = "private, no-store";

export interface ServedFile {
  /** Where the content is. */
  readonly path: string;
  /** Identifies the content: two contents never share it. */
  readonly contentId: string;
  readonly contentType?: string;
  /** When the content was stored (ISO). */
  readonly storedAt?: string;
}

/** The byte range of a `Range` header: null for "send it all" and "bad" for one that cannot be satisfied. */
export function parseRange(
  header: string | null,
  size: number,
): { start: number; end: number } | null | "bad" {
  // Only one range: a server may ignore the rest (RFC 9110 § 14.2), and multipart answers are not worth their risk.
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec((header ?? "").trim());
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) {
    const last = Number(m[2]);
    if (last === 0 || size === 0) return "bad";
    return { start: Math.max(0, size - last), end: size - 1 };
  }
  const start = Number(m[1]);
  if (m[2] && Number(m[2]) < start) return null; // not a valid range: ignored
  if (start >= size) return "bad";
  return { start, end: m[2] ? Math.min(Number(m[2]), size - 1) : size - 1 };
}

/** `If-None-Match` compares weakly (RFC 9110 § 13.1.2). */
function matchesEtag(header: string, etag: string): boolean {
  return header.split(",").map((t) => t.trim().replace(/^W\//, "")).some((t) =>
    t === "*" || t === etag
  );
}

async function readSlice(path: string, start: number, length: number) {
  const out = new Uint8Array(length);
  using file = await Deno.open(path, { read: true });
  await file.seek(start, Deno.SeekMode.Start);
  let at = 0;
  while (at < length) {
    const n = await file.read(out.subarray(at));
    if (n === null) throw new Error("the file is shorter than its size");
    at += n;
  }
  return out;
}

/**
 * Answers a GET or HEAD for `file`: 200, 206 (`Range`, honouring `If-Range`), 304 (`If-None-Match`, or
 * `If-Modified-Since` without it) or 416. Null if the content is missing.
 */
export async function serveFile(
  req: Request,
  file: ServedFile,
  headers: Record<string, string>,
): Promise<Response | null> {
  let size: number;
  try {
    size = (await Deno.stat(file.path)).size;
  } catch {
    return null;
  }
  const etag = `"${file.contentId.replace(/[^A-Za-z0-9._-]/g, "")}"`;
  const h = new Headers(headers);
  h.set("etag", etag);
  h.set("accept-ranges", "bytes");
  const storedMs = Date.parse(file.storedAt ?? "");
  const modified = Number.isNaN(storedMs) ? null : Math.floor(storedMs / 1000) * 1000;
  if (modified !== null) h.set("last-modified", new Date(modified).toUTCString());

  const ifNoneMatch = req.headers.get("if-none-match");
  const since = Date.parse(req.headers.get("if-modified-since") ?? "");
  const unchanged = ifNoneMatch !== null
    ? matchesEtag(ifNoneMatch, etag)
    : modified !== null && !Number.isNaN(since) && modified <= since;
  if (unchanged) return new Response(null, { status: 304, headers: h });

  h.set("content-type", file.contentType || "application/octet-stream");
  if (req.method === "HEAD") {
    h.set("content-length", String(size));
    return new Response(null, { status: 200, headers: h });
  }
  // With If-Range, the range only applies to the content the client already has part of.
  const ifRange = req.headers.get("if-range");
  const sameContent = ifRange === null || ifRange === etag ||
    (modified !== null && Date.parse(ifRange) === modified);
  const range = sameContent ? parseRange(req.headers.get("range"), size) : null;
  if (range === "bad") {
    return new Response(null, {
      status: 416,
      headers: { "content-range": `bytes */${size}`, "cache-control": PRIVATE_NO_STORE },
    });
  }
  const start = range?.start ?? 0;
  const length = range ? range.end - range.start + 1 : size;
  let body: Uint8Array<ArrayBuffer>;
  try {
    body = await readSlice(file.path, start, length);
  } catch {
    return null;
  }
  h.set("content-length", String(length));
  if (range) h.set("content-range", `bytes ${range.start}-${range.end}/${size}`);
  return new Response(body, { status: range ? 206 : 200, headers: h });
}
