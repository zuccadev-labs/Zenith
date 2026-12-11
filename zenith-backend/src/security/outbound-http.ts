/**
 * @module @zenith/security/outbound-http
 *
 * Peticiones HTTP salientes hacia URLs que no controla Zenith: webhooks, Cloud Code Hooks y la acción
 * `send_webhook` de las automatizaciones. Una sola implementación, con las protecciones de Standard
 * Webhooks (§ Security) y OWASP API7:2023 (SSRF):
 *
 * - **Esquema:** solo `https:`. `http:` solo con `allowHttp`, pensado para desarrollo.
 * - **Destino:** el host se resuelve y todas sus direcciones tienen que ser públicas (`core/net.ts`).
 *   Quedan fuera loopback, redes privadas, link-local y metadatos de nube (169.254.169.254). Un literal
 *   IP se comprueba igual. `allowPrivate` lo desactiva, pensado para desarrollo y pruebas.
 * - **Redirecciones:** no se siguen (`redirect: "manual"`). Un 3xx es una respuesta más, no un salto a
 *   otro destino que nadie validó.
 * - **Tiempo:** 15 s por defecto (Standard Webhooks: 15-30 s).
 *
 * Riesgo residual: entre la resolución y la conexión el DNS puede cambiar (DNS rebinding). Para
 * eliminarlo, las entregas deben salir por un proxy de salida que filtre destinos (por ejemplo
 * smokescreen) en una red aislada, como recomienda Standard Webhooks.
 */
import { isPublicAddress, parseIp } from "../core/net.ts";

export interface OutboundPolicy {
  /** Permite `http:`. Por defecto, solo `https:`. */
  readonly allowHttp?: boolean;
  /** Permite destinos privados o de loopback. Solo para desarrollo y pruebas. */
  readonly allowPrivate?: boolean;
  /** Milisegundos antes de abortar. Por defecto, 15 000. */
  readonly timeoutMs?: number;
  /** Resolutor DNS (inyectable en pruebas). */
  readonly resolve?: (host: string) => Promise<string[]>;
}

/** Un destino rechazado por la política. El mensaje se puede devolver al operador. */
export class OutboundBlockedError extends Error {
  override name = "OutboundBlockedError";
}

export const DEFAULT_OUTBOUND_TIMEOUT_MS = 15_000;

async function resolveAll(host: string): Promise<string[]> {
  const [a, aaaa] = await Promise.all([
    Deno.resolveDns(host, "A").catch(() => [] as string[]),
    Deno.resolveDns(host, "AAAA").catch(() => [] as string[]),
  ]);
  return [...a, ...aaaa];
}

/**
 * Las direcciones de `host` si todas son públicas; si alguna no lo es, o no resuelve, `OutboundBlockedError`. Para
 * quien conecta por su cuenta (IMAP, SMTP): conectar a estas direcciones, y no volver a resolver el nombre, cierra
 * la ventana de DNS rebinding entre la comprobación y la conexión.
 */
export async function resolvePublicAddresses(
  host: string,
  policy: Pick<OutboundPolicy, "resolve"> = {},
): Promise<string[]> {
  const bare = host.replace(/^\[|\]$/g, "");
  const addresses = parseIp(bare) ? [bare] : await (policy.resolve ?? resolveAll)(bare);
  if (addresses.length === 0) throw new OutboundBlockedError(`Host "${bare}" does not resolve.`);
  const blocked = addresses.filter((a) => !isPublicAddress(a));
  if (blocked.length) {
    throw new OutboundBlockedError(
      `Host "${bare}" resolves to a non-public address (${blocked.join(", ")}).`,
    );
  }
  return addresses;
}

/** Valida una URL de destino: esquema y, sin `allowPrivate`, que todas sus direcciones sean públicas. */
export async function checkOutboundUrl(raw: string, policy: OutboundPolicy = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OutboundBlockedError(`"${raw}" is not a valid URL.`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && policy.allowHttp)) {
    throw new OutboundBlockedError(`Only https URLs are allowed (got ${url.protocol}).`);
  }
  if (url.username || url.password) {
    throw new OutboundBlockedError("URLs with credentials are not allowed.");
  }
  if (policy.allowPrivate) return url;
  await resolvePublicAddresses(url.hostname, policy);
  return url;
}

/** `fetch` hacia un destino externo con la política aplicada. Lanza `OutboundBlockedError` si se rechaza. */
export async function safeFetch(
  raw: string,
  init: RequestInit = {},
  policy: OutboundPolicy = {},
): Promise<Response> {
  const url = await checkOutboundUrl(raw, policy);
  const timeout = AbortSignal.timeout(policy.timeoutMs ?? DEFAULT_OUTBOUND_TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return await fetch(url, { ...init, redirect: "manual", signal });
}

// ─── Requests with redirects and a bounded response ─────────────────────────

/** Most redirects a request may follow, whatever it asks for. */
export const MAX_OUTBOUND_REDIRECTS = 10;
/** Largest response body read by default: 10 MiB. */
export const DEFAULT_OUTBOUND_RESPONSE_BYTES = 10 * 1024 * 1024;

export interface OutboundRequestPolicy extends OutboundPolicy {
  /** Redirects to follow; each hop is checked again like the first URL. 0 (default) follows none. */
  readonly maxRedirects?: number;
  /** Largest response body; past it the read stops with `OutboundBlockedError`. */
  readonly maxResponseBytes?: number;
}

/** A finished outbound request: the response head and its body, read up to the limit. */
export interface OutboundResult {
  readonly status: number;
  readonly headers: Headers;
  readonly body: Uint8Array;
  /** The URL that answered, after any redirects. */
  readonly url: string;
  readonly redirects: number;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** Headers that carry credentials: dropped when a redirect leaves the origin. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];

/**
 * A request to an external URL under the outbound policy, following up to `maxRedirects` redirects and reading
 * the body up to `maxResponseBytes`. Every hop passes {@link checkOutboundUrl} again (a redirect to 127.0.0.1 or
 * 169.254.169.254 is refused like a first URL would be); a hop from `https:` to `http:` is refused; leaving the
 * origin drops `Authorization`, `Cookie` and `Proxy-Authorization`; a 303, or a 301/302 after a POST, continues
 * as a GET without body. The timeout covers the whole exchange, redirects and body included.
 */
export async function outboundRequest(
  raw: string,
  init: RequestInit = {},
  policy: OutboundRequestPolicy = {},
): Promise<OutboundResult> {
  const maxRedirects = Math.min(
    Math.max(0, Math.floor(policy.maxRedirects ?? 0)),
    MAX_OUTBOUND_REDIRECTS,
  );
  const maxBytes = policy.maxResponseBytes ?? DEFAULT_OUTBOUND_RESPONSE_BYTES;
  const deadline = AbortSignal.timeout(policy.timeoutMs ?? DEFAULT_OUTBOUND_TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
  let url = raw;
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  const headers = new Headers(init.headers);
  for (let hop = 0;; hop++) {
    const res = await safeFetch(url, { ...init, method, headers, body, signal }, policy);
    const location = res.headers.get("location");
    if (!REDIRECTS.has(res.status) || !location || hop >= maxRedirects) {
      const declared = Number(res.headers.get("content-length") ?? NaN);
      if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel().catch(() => {});
        throw new OutboundBlockedError(`The response is larger than ${maxBytes} bytes.`);
      }
      const bytes = await readBounded(res.body, maxBytes);
      return { status: res.status, headers: res.headers, body: bytes, url, redirects: hop };
    }
    await res.body?.cancel().catch(() => {});
    let next: URL;
    try {
      next = new URL(location, url);
    } catch {
      throw new OutboundBlockedError("The redirect target is not a valid URL.");
    }
    const from = new URL(url);
    if (from.protocol === "https:" && next.protocol !== "https:") {
      throw new OutboundBlockedError("A redirect from https to another scheme is not followed.");
    }
    if (next.origin !== from.origin) { for (const h of CREDENTIAL_HEADERS) headers.delete(h); }
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      if (method !== "HEAD") method = "GET";
      body = undefined;
      headers.delete("content-type");
      headers.delete("content-length");
    }
    url = next.href;
  }
}

/** The body of a response, up to `limit` bytes; past it the stream is cancelled. */
async function readBounded(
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
        throw new OutboundBlockedError(`The response is larger than ${limit} bytes.`);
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
