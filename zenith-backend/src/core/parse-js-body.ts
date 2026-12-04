/**
 * @module @zenith/core/parse-js-body
 *
 * The Parse JavaScript SDK does not send `X-Parse-*` headers. Every request is a `POST` with `Content-Type:
 * text/plain` (so a browser sends no CORS preflight) and a JSON body that carries the credentials and the real
 * method: `_ApplicationId`, `_SessionToken`, `_MasterKey`, `_InstallationId`, `_ClientVersion`, `_method`… Parse
 * Server reads them from there, and so does Zenith now: {@link fromParseJsBody} turns such a request into the one
 * the other SDKs send, before anything else sees it.
 *
 * - **Only then.** A request that already names its app in a header, that is not a `POST`, or whose body is not a
 *   JSON object with a string `_ApplicationId` goes on unchanged (its body re-attached, since it was read).
 * - **Nothing opens.** The credentials become their headers and go through the same checks: the master key is
 *   still refused unless it comes from loopback without proxy headers, and the socket address carries over.
 * - **`GET`/`DELETE`.** The rest of the body becomes the query string, as Parse Server merges it (`where`, `limit`,
 *   `order`…); objects and arrays are written as JSON.
 * - **The body** is read up to the server's `maxBodyBytes` (413 past it), as the router would.
 */
import { withBodyLimit } from "./body-limit.ts";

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
const DROPPED = new Set(["_method", "_context", "_MaintenanceKey"]);
const METHODS = new Set(["GET", "POST", "PUT", "DELETE"]);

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

/** `req` as the header-based SDKs send it when it comes from the Parse JS SDK; otherwise `req` itself. */
export async function fromParseJsBody(req: Request, maxBodyBytes: number): Promise<Request> {
  if (req.method !== "POST" || !req.body) return req;
  const h = req.headers;
  if (h.has("X-Parse-Application-Id") || h.has("Zen-Application-Id")) return req;
  const type = (h.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "" && type !== "text/plain" && type !== "application/json") return req;

  const bounded = await withBodyLimit(req, maxBodyBytes);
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
  const method = METHODS.has(override) ? override : "POST";
  const headers = new Headers(h);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (Object.hasOwn(CREDENTIALS, k)) {
      if (typeof v === "string" && v) headers.set(CREDENTIALS[k], v);
    } else if (!DROPPED.has(k)) {
      rest[k] = v;
    }
  }

  const url = new URL(req.url);
  let payload: string | undefined;
  if (method === "GET" || method === "DELETE") {
    for (const [k, v] of Object.entries(rest)) {
      if (v === undefined || v === null) continue;
      url.searchParams.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
    }
    headers.delete("content-type");
  } else {
    payload = JSON.stringify(rest);
  }
  return carryOver(
    req,
    new Request(url, { method, headers, body: payload, signal: req.signal }),
  );
}
