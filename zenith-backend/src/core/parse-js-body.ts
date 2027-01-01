/**
 * @module @zenith/core/parse-js-body
 *
 * The Parse JavaScript SDK does not send `X-Parse-*` headers. Every request is a `POST` with `Content-Type:
 * text/plain` (so a browser sends no CORS preflight) and a JSON body that carries the credentials and the real
 * method: `_ApplicationId`, `_SessionToken`, `_MasterKey`, `_InstallationId`, `_ClientVersion`, `_method`… Parse
 * Server reads them from there, and so does Zenith now: {@link fromParseJsBody} turns such a request into the one
 * the other SDKs send, before anything else sees it.
 *
 * - **The Android and Apple SDKs** do send the headers, but a query or a delete is also a `POST` whose JSON body names
 *   the real method in `_method`: {@link fromMethodOverride}.
 * - **Only then.** Any other request that names its app in a header, that is not a `POST`, or whose body is not a
 *   JSON object with a string `_ApplicationId` goes on unchanged (its body re-attached, since it was read).
 * - **Nothing opens.** The credentials become their headers and go through the same checks: the master key is
 *   still refused unless it comes from loopback without proxy headers, and the socket address carries over.
 * - **`_context`**, the SDK's `context` option, becomes `X-Parse-Cloud-Context` (cloud/request-info.ts).
 * - **`GET`/`DELETE`.** The rest of the body becomes the query string, as Parse Server merges it (`where`, `limit`,
 *   `order`…); objects and arrays are written as JSON.
 * - **The body** is read up to the server's `maxBodyBytes` (413 past it), as the router would.
 * - **Files.** `Parse.File` from a browser `File`, a `{base64}` source or a Buffer with metadata posts
 *   `{base64, _ContentType, fileData}` to `/files/:name`. That becomes the binary upload the route expects: the
 *   decoded bytes with `_ContentType` as their type, so the route's own size, type and content checks apply. Such
 *   a body may be as large as the base64 of the largest upload (`uploadBytes`). `fileData` (metadata and tags)
 *   goes on as the `Zen-File-Data` header.
 */
import { decodeBase64 } from "@std/encoding/base64";
import { withBodyLimit } from "./body-limit.ts";
import { ZenithError, ZenithErrorCode } from "./errors.ts";

/** Body fields of the Parse JS SDK and the header each one stands for. */
const CREDENTIALS: Record<string, string> = {
  _ApplicationId: "X-Parse-Application-Id",
  _JavaScriptKey: "X-Parse-JavaScript-Key",
  _ClientKey: "X-Parse-Client-Key",
  _MasterKey: "X-Parse-Master-Key",
  _SessionToken: "X-Parse-Session-Token",
  _InstallationId: "X-Parse-Installation-Id",
  _ClientVersion: "X-Parse-Client-Version",
  _RevocableSession: "X-Parse-Revocable-Session",
};
/** Body fields the SDK sends that Zenith has no use for. */
const DROPPED = new Set(["_method", "_MaintenanceKey"]);
const METHODS = new Set(["GET", "POST", "PUT", "DELETE"]);
/** Whether a field of the body says who or how, and is not data (parse/mod.ts). */
export const isRequestField = (k: string): boolean =>
  Object.hasOwn(CREDENTIALS, k) || DROPPED.has(k) || k === "_context";

/** The route of a file upload (POST /files/:filename). */
const FILE_UPLOAD = /^\/files\/[^/]+$/;
/** Largest file taken as base64, whatever `files.maxBytes` allows: the whole of it is held in memory. */
export const MAX_BASE64_UPLOAD_BYTES = 100 * 1024 * 1024;
/** Room for the JSON around the base64 of a file. */
const FILE_ENVELOPE_BYTES = 64 * 1024;

/** JSON for a header, where only ASCII fits. */
const asciiJson = (text: string): string =>
  text.replace(
    /[^\x20-\x7e]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** Copies what the server put on `from` (`__socketAddr`) to `to`. */
function carryOver(from: Request, to: Request): Request {
  for (const key of Object.keys(from)) {
    (to as unknown as Record<string, unknown>)[key] =
      (from as unknown as Record<string, unknown>)[key];
  }
  return to;
}

/** Parse's SDKs send these as a `GET` in a `POST`. They stay a `POST`: a password belongs in no address. */
const WITH_PASSWORD: ReadonlySet<string> = new Set(["/login", "/verifyPassword"]);

/** The fields of a `GET` or `DELETE` body as its query string: objects and arrays as JSON. */
function intoQuery(url: URL, fields: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue;
    url.searchParams.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  }
}

/**
 * The `GET` or `DELETE` behind a `POST` of Parse's Android or Apple SDK (`{"where": …, "_method": "GET"}`); any other
 * request goes on as it came. Only a body of a declared size within the router's limit is read.
 */
async function fromMethodOverride(req: Request, maxBodyBytes: number): Promise<Request> {
  const size = Number(req.headers.get("content-length") ?? NaN);
  if (!(size <= maxBodyBytes)) return req;
  const bytes = await (await withBodyLimit(req, maxBodyBytes)).arrayBuffer();
  const again = (url: string | URL, init: RequestInit) =>
    carryOver(req, new Request(url, { signal: req.signal, ...init }));
  const same = () => again(req.url, { method: req.method, headers: req.headers, body: bytes });
  const text = new TextDecoder().decode(bytes);
  if (!text.includes('"_method"')) return same();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return same();
  }
  if (!isObject(body) || (body._method !== "GET" && body._method !== "DELETE")) return same();
  const { _method, ...fields } = body;
  const url = new URL(req.url);
  const headers = new Headers(req.headers);
  headers.delete("content-length");
  if (WITH_PASSWORD.has(url.pathname)) {
    return again(url, { method: "POST", headers, body: JSON.stringify(fields) });
  }
  intoQuery(url, fields);
  headers.delete("content-type");
  return again(url, { method: _method as string, headers });
}

/**
 * `req` as the header-based SDKs send it when it comes from the Parse JS SDK; otherwise `req` itself.
 *
 * @param maxBodyBytes Largest body read, as the router's.
 * @param uploadBytes Largest file upload (`files.maxBytes`), when the files piece is on: a base64 upload to
 *   `/files/:name` may be read up to its base64 size.
 */
export async function fromParseJsBody(
  req: Request,
  maxBodyBytes: number,
  uploadBytes?: number,
): Promise<Request> {
  if (req.method !== "POST" || !req.body) return req;
  const h = req.headers;
  const type = (h.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (h.has("X-Parse-Application-Id") || h.has("Zen-Application-Id")) {
    return type === "application/json" && h.has("X-Parse-Application-Id")
      ? await fromMethodOverride(req, maxBodyBytes)
      : req;
  }
  if (type !== "" && type !== "text/plain" && type !== "application/json") return req;

  const url = new URL(req.url);
  const fileUpload = FILE_UPLOAD.test(url.pathname);
  const limit = fileUpload && uploadBytes
    ? Math.max(maxBodyBytes, 4 * Math.ceil(uploadBytes / 3) + FILE_ENVELOPE_BYTES)
    : maxBodyBytes;
  const bounded = await withBodyLimit(req, limit);
  const text = await bounded.text();
  const unchanged = () =>
    carryOver(
      req,
      new Request(req.url, { method: req.method, headers: h, body: text, signal: req.signal }),
    );

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return unchanged();
  }
  if (!isObject(body) || typeof body._ApplicationId !== "string") return unchanged();

  const override = typeof body._method === "string" ? body._method.toUpperCase() : "POST";
  const method = METHODS.has(override) && !WITH_PASSWORD.has(url.pathname) ? override : "POST";
  const headers = new Headers(h);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (Object.hasOwn(CREDENTIALS, k)) {
      if (typeof v === "string" && v) headers.set(CREDENTIALS[k], v);
    } else if (k === "_context") {
      // The SDK's `context` option, for Cloud Code: as its header, where only ASCII fits.
      if (v) {
        headers.set(
          "X-Parse-Cloud-Context",
          asciiJson(typeof v === "string" ? v : JSON.stringify(v)),
        );
      }
    } else if (!DROPPED.has(k)) {
      rest[k] = v;
    }
  }

  let payload: BodyInit | undefined;
  if (fileUpload && method === "POST" && typeof rest.base64 === "string") {
    try {
      payload = decodeBase64(rest.base64) as Uint8Array<ArrayBuffer>;
    } catch {
      throw new ZenithError(ZenithErrorCode.FILE_SAVE_ERROR, "The file is not valid base64.", 400);
    }
    const type = typeof rest._ContentType === "string" ? rest._ContentType.trim() : "";
    if (type) headers.set("content-type", type);
    else headers.delete("content-type");
    if (isObject(rest.fileData)) {
      headers.set("Zen-File-Data", asciiJson(JSON.stringify(rest.fileData)));
    }
  } else if (method === "GET" || method === "DELETE") {
    intoQuery(url, rest);
    headers.delete("content-type");
  } else {
    payload = JSON.stringify(rest);
  }
  return carryOver(
    req,
    new Request(url, { method, headers, body: payload, signal: req.signal }),
  );
}
