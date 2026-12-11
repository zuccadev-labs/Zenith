/**
 * @module @zenith/core/body-limit
 *
 * The largest request body a route reads. The router applies it to every route before its handler runs (router.ts),
 * so each `req.json()`, `req.text()` or `req.formData()` of a trait reads at most this many bytes: before, nothing
 * bounded them, and a public route such as `/login` or `POST /users` would buffer a body of any size.
 *
 * The default is {@link DEFAULT_MAX_BODY_BYTES}; `maxBodyBytes` in the configuration or `ZENITH_MAX_BODY_BYTES`
 * change it. A route may declare its own `maxBodyBytes` (a larger CSV import), or `"own"` when its handler bounds
 * the body itself while it streams it (file uploads, `files.maxBytes`).
 */
import { ZenithError, ZenithErrorCode } from "./errors.ts";
import { readLimited, TooLargeError } from "../traits/storage/upload-policy.ts";

/** Largest body of a request by default: 1 MiB. */
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

/** A route's body limit: bytes, or `"own"` when its handler enforces one while streaming. */
export type BodyLimit = number | "own";

/**
 * Routes whose handler bounds the body while it streams it, though the route does not say so itself:
 * `POST /files/:filename` reads up to `files.maxBytes` (traits/storage/upload-policy.ts).
 */
const STREAMED_UPLOADS = new Set(["POST /files/:filename"]);

/** The limit a route declares, or `"own"` for a streamed upload that does not declare one. */
export function declaredBodyLimit(
  method: string,
  path: string,
  declared: unknown,
): BodyLimit | undefined {
  if (declared === "own" || (typeof declared === "number" && declared > 0)) return declared;
  return STREAMED_UPLOADS.has(`${method.toUpperCase()} ${path}`) ? "own" : undefined;
}

/** The 413 a body past the limit gets (Parse code 116, object too large). */
export function bodyTooLarge(limit: number): ZenithError {
  return new ZenithError(
    ZenithErrorCode.OBJECT_TOO_LARGE,
    `The request body is larger than ${limit} bytes.`,
    413,
  );
}

/**
 * The body limit in force: `ZENITH_MAX_BODY_BYTES` wins over `configured`; a value that is not a positive integer
 * stops the boot rather than leave bodies unbounded.
 */
export function resolveMaxBodyBytes(configured: number | undefined, env?: string): number {
  const raw = env?.trim() ? Number(env.trim()) : configured;
  if (raw === undefined) return DEFAULT_MAX_BODY_BYTES;
  if (!Number.isSafeInteger(raw) || raw <= 0) {
    throw new Error(
      `maxBodyBytes must be a positive integer of bytes, not ${JSON.stringify(raw)}.`,
    );
  }
  return raw;
}

/**
 * `req` with its body read up to `limit` bytes, or a {@link bodyTooLarge} error. A declared Content-Length over the
 * limit is refused without reading; otherwise the bytes are counted as they arrive (Content-Length can lie, or be
 * absent with chunked transfer) and the stream is cancelled at the limit. Properties the server put on the request
 * (`__socketAddr`) carry over.
 */
export async function withBodyLimit(req: Request, limit: BodyLimit): Promise<Request> {
  if (limit === "own" || !req.body || req.method === "GET" || req.method === "HEAD") return req;
  const declared = Number(req.headers.get("content-length") ?? NaN);
  if (Number.isFinite(declared) && declared > limit) {
    await req.body.cancel().catch(() => {});
    throw bodyTooLarge(limit);
  }
  let bytes: Uint8Array;
  try {
    bytes = await readLimited(req.body, limit);
  } catch (e) {
    if (e instanceof TooLargeError) throw bodyTooLarge(limit);
    throw e;
  }
  const bounded = new Request(req.url, {
    method: req.method,
    headers: req.headers,
    body: bytes as BodyInit,
    signal: req.signal,
  });
  for (const key of Object.keys(req)) {
    (bounded as unknown as Record<string, unknown>)[key] =
      (req as unknown as Record<string, unknown>)[key];
  }
  // The bytes as they arrived, for a signature check (core/inbound.ts, `req.rawBody`): `new Request` copied them
  // into its body, so they are not shared with it. Not enumerable, so nothing copies them by accident.
  Object.defineProperty(bounded, "rawBody", { value: bytes, enumerable: false });
  return bounded;
}
