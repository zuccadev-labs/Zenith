/**
 * @module @zenith/security/pinned-https
 *
 * One HTTPS request to addresses that were already checked. `fetch` resolves the name by itself, so between the check of
 * `outbound-http.ts` and the connection the DNS could answer something else (DNS rebinding); here the connection goes to the
 * given address, and the name is only for the certificate and the `Host` header. For destinations with the credentials of
 * a customer, such as its CalDAV server.
 *
 * Redirects are not followed: the credentials would go to a place nobody checked. A response is read up to a limit.
 */
import { request } from "node:https";
import { parseIp } from "../core/net.ts";

export interface PinnedRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** What to connect to, in order: the next one only when a connection fails. */
  addresses: readonly string[];
  /** Largest response body. Past it, {@link ResponseTooLargeError}. */
  maxBytes: number;
  /** Milliseconds without traffic before giving up. */
  idleMs: number;
  signal?: AbortSignal;
  /** PEM of a CA to trust instead of the ones of the system. */
  ca?: string;
}

export interface PinnedResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

export class ResponseTooLargeError extends Error {}

const NOT_CONNECTED = /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT/;

function once(url: URL, address: string, init: PinnedRequest): Promise<PinnedResponse> {
  const name = url.hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve, reject) => {
    const req = request({
      host: address,
      port: Number(url.port || 443),
      ...(parseIp(name) ? {} : { servername: name }),
      path: url.pathname + url.search,
      method: init.method ?? "GET",
      headers: {
        ...init.headers,
        host: url.host,
        ...(init.body === undefined
          ? {}
          : { "content-length": String(new TextEncoder().encode(init.body).length) }),
      },
      agent: false,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      ...(init.ca ? { ca: init.ca } : {}),
      ...(init.signal ? { signal: init.signal } : {}),
    }, (res) => {
      const chunks: Uint8Array[] = [];
      let size = 0;
      res.on("data", (chunk: Uint8Array) => {
        size += chunk.length;
        if (size > init.maxBytes) {
          reject(new ResponseTooLargeError(`The response is larger than ${init.maxBytes} bytes.`));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("aborted", () => reject(new Error("the response was cut")));
      res.on("end", () => {
        const body = new Uint8Array(size);
        let at = 0;
        for (const c of chunks) {
          body.set(c, at);
          at += c.length;
        }
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(", ") : v;
        }
        resolve({ status: res.statusCode ?? 0, headers, body });
      });
    });
    req.setTimeout(init.idleMs, () => {
      req.destroy(Object.assign(new Error("no answer in time"), { code: "ETIMEDOUT" }));
    });
    req.on("error", reject);
    req.end(init.body);
  });
}

/** `url` (https only), connecting to one of `init.addresses`. */
export async function pinnedHttps(url: URL, init: PinnedRequest): Promise<PinnedResponse> {
  if (url.protocol !== "https:") throw new Error("Only https URLs are allowed.");
  let last: unknown = new Error("there is no address to connect to");
  for (const address of init.addresses) {
    try {
      return await once(url, address, init);
    } catch (e) {
      last = e;
      if (!NOT_CONNECTED.test(String((e as { code?: unknown })?.code ?? ""))) break;
    }
  }
  throw last;
}
