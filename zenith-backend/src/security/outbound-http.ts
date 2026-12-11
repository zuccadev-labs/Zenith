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
import { ipAllowed, isMetadataAddress, isPublicAddress, parseCidr, parseIp } from "../core/net.ts";

export interface OutboundPolicy {
  /** Permite `http:`. Por defecto, solo `https:`. */
  readonly allowHttp?: boolean;
  /** Permite destinos privados o de loopback (nunca los metadatos de nube). Solo para desarrollo y pruebas. */
  readonly allowPrivate?: boolean;
  /**
   * Destinos internos que el operador abre uno a uno. Un origen exacto (`http://127.0.0.1:1337`) vale con ese
   * esquema, host y puerto, también por `http:` y hacia una dirección privada. `host`, `host:port` y un CIDR
   * (`10.0.4.0/24`) admiten direcciones privadas solo por `https:`. Los metadatos de nube siguen cerrados.
   */
  readonly allowHosts?: readonly string[];
  /** Milisegundos antes de abortar. Por defecto, 15 000. */
  readonly timeoutMs?: number;
  /** Resolutor DNS (inyectable en pruebas). */
  readonly resolve?: (host: string, signal?: AbortSignal) => Promise<string[]>;
}

/**
 * Un destino rechazado por la política. `message` no lleva direcciones resueltas, así que se puede devolver a Cloud
 * Code o a un cliente; `detail`, solo para el log, dice cuáles eran.
 */
export class OutboundBlockedError extends Error {
  override name = "OutboundBlockedError";
  constructor(message: string, readonly detail?: string) {
    super(message);
  }
}

export const DEFAULT_OUTBOUND_TIMEOUT_MS = 15_000;

async function resolveAll(host: string, signal?: AbortSignal): Promise<string[]> {
  const opts = signal ? { signal } : undefined;
  const [a, aaaa] = await Promise.all([
    Deno.resolveDns(host, "A", opts).catch(() => [] as string[]),
    Deno.resolveDns(host, "AAAA", opts).catch(() => [] as string[]),
  ]);
  signal?.throwIfAborted();
  return [...a, ...aaaa];
}

const bareHost = (host: string) => host.toLowerCase().replace(/^\[|\]$/g, "");

/** The allowlist split into exact origins (`http://127.0.0.1:1337`), host names (`host`, `host:port`) and CIDRs. */
function allowlist(
  entries: readonly string[] = [],
): { origins: Set<string>; hosts: Set<string>; cidrs: string[] } {
  const origins = new Set<string>();
  const hosts = new Set<string>();
  const cidrs: string[] = [];
  for (const raw of entries) {
    const e = raw.trim().toLowerCase();
    if (!e) continue;
    if (e.includes("://")) {
      try {
        const u = new URL(e);
        if ((u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password) {
          origins.add(u.origin);
        }
      } catch { /* not an origin: ignored */ }
    } else if (e.includes("/") && parseCidr(e)) cidrs.push(e);
    else hosts.add(e.startsWith("[") ? e.replace(/^\[([^\]]+)\]/, "$1") : e);
  }
  return { origins, hosts, cidrs };
}

/** Whether `url`'s host (alone or with its port) is a host entry of the allowlist. */
function hostListed(url: URL, hosts: Set<string>): boolean {
  if (hosts.size === 0) return false;
  const host = bareHost(url.hostname);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return hosts.has(host) || hosts.has(`${host}:${port}`);
}

async function addressesOf(
  host: string,
  policy: Pick<OutboundPolicy, "resolve">,
  signal?: AbortSignal,
): Promise<string[]> {
  const bare = bareHost(host);
  return parseIp(bare) ? [bare] : await (policy.resolve ?? resolveAll)(bare, signal);
}

async function resolveChecked(
  host: string,
  policy: Pick<OutboundPolicy, "resolve">,
  allowed: (address: string) => boolean,
  signal?: AbortSignal,
): Promise<string[]> {
  const bare = bareHost(host);
  const addresses = await addressesOf(bare, policy, signal);
  if (addresses.length === 0) throw new OutboundBlockedError(`Host "${bare}" does not resolve.`);
  const blocked = addresses.filter((a) => isMetadataAddress(a) || !allowed(a));
  if (blocked.length) {
    // The addresses go to the log only: a client must not map the internal network through the error.
    throw new OutboundBlockedError(
      `Host "${bare}" resolves to a non-public address.`,
      `${bare} -> ${blocked.join(", ")}`,
    );
  }
  return addresses;
}

/**
 * Las direcciones de `host` si todas son públicas; si alguna no lo es, o no resuelve, `OutboundBlockedError`. Para
 * quien conecta por su cuenta (IMAP, SMTP): conectar a estas direcciones, y no volver a resolver el nombre, cierra
 * la ventana de DNS rebinding entre la comprobación y la conexión.
 */
export async function resolvePublicAddresses(
  host: string,
  policy: Pick<OutboundPolicy, "resolve"> = {},
  signal?: AbortSignal,
): Promise<string[]> {
  return await resolveChecked(host, policy, isPublicAddress, signal);
}

/**
 * Valida una URL de destino: esquema, sin credenciales, y que cada dirección sea pública o esté en `allowHosts`
 * (con `allowPrivate`, cualquiera). Los metadatos de nube no valen nunca. `signal` acota las consultas DNS.
 */
export async function checkOutboundUrl(
  raw: string,
  policy: OutboundPolicy = {},
  signal?: AbortSignal,
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // Not the URL itself: its query may carry a token.
    throw new OutboundBlockedError("Not a valid URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new OutboundBlockedError(`Only https URLs are allowed (got ${url.protocol}).`);
  }
  if (url.username || url.password) {
    throw new OutboundBlockedError("URLs with credentials are not allowed.");
  }
  const { origins, hosts, cidrs } = allowlist(policy.allowHosts);
  // An exact origin of the allowlist: that scheme, host and port, private or not (never the metadata).
  const listedOrigin = origins.has(url.origin);
  if (policy.allowPrivate && !listedOrigin) {
    if (url.protocol === "http:" && !policy.allowHttp) {
      throw new OutboundBlockedError(`Only https URLs are allowed (got ${url.protocol}).`);
    }
    // Development: anything but the cloud metadata. A name that does not resolve here is left to fetch.
    try {
      await resolveChecked(url.hostname, policy, () => true, signal);
    } catch (e) {
      if (e instanceof OutboundBlockedError && e.detail) throw e;
    }
    return url;
  }
  // http: only with allowHttp (public destinations) or to an exact `http://` origin of the allowlist.
  if (url.protocol === "http:" && !policy.allowHttp && !listedOrigin) {
    throw new OutboundBlockedError(`Only https URLs are allowed (got ${url.protocol}).`);
  }
  const listedHost = listedOrigin || (url.protocol === "https:" && hostListed(url, hosts));
  const inCidr = (a: string) =>
    url.protocol === "https:" && cidrs.length > 0 && ipAllowed(a, cidrs);
  await resolveChecked(
    url.hostname,
    policy,
    (a) => isPublicAddress(a) || listedHost || inCidr(a),
    signal,
  );
  return url;
}

/** `fetch` hacia un destino externo con la política aplicada. Lanza `OutboundBlockedError` si se rechaza. */
export async function safeFetch(
  raw: string,
  init: RequestInit = {},
  policy: OutboundPolicy = {},
): Promise<Response> {
  const timeout = AbortSignal.timeout(policy.timeoutMs ?? DEFAULT_OUTBOUND_TIMEOUT_MS);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  // The DNS lookups of the check count against the same deadline as the request.
  const url = await checkOutboundUrl(raw, policy, signal);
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
  /** Lets a 307/308 to another origin resend the body. Off by default. */
  readonly crossOriginBody?: boolean;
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
/** The only request headers a redirect to another origin keeps (CORS-safelisted, plus the user agent). */
const CROSS_ORIGIN_HEADERS = new Set([
  "accept",
  "accept-language",
  "content-language",
  "user-agent",
  "content-type",
]);

/**
 * A request to an external URL under the outbound policy, following up to `maxRedirects` redirects and reading
 * the body up to `maxResponseBytes`. Every hop passes {@link checkOutboundUrl} again (a redirect to 127.0.0.1 or
 * 169.254.169.254 is refused like a first URL would be); a hop from `https:` to `http:` is refused; leaving the
 * origin keeps only safelisted headers (`Accept`, `Accept-Language`, `Content-Language`, `User-Agent`,
 * `Content-Type` with a body) and refuses to resend a body unless `crossOriginBody`; a 303, or a 301/302 after a POST, continues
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
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      if (method !== "HEAD") method = "GET";
      body = undefined;
      headers.delete("content-type");
      headers.delete("content-length");
    }
    if (next.origin !== from.origin) {
      // Another origin gets none of the caller's headers but a safelist: any custom header may be a credential
      // (X-Api-Key, PRIVATE-TOKEN, X-Parse-Master-Key, Zen-Internal-Token…). A 307/308 would also resend the body
      // to a host nobody chose: refused unless the request opts in.
      if (body !== undefined && body !== null && !policy.crossOriginBody) {
        throw new OutboundBlockedError(
          "A redirect to another origin that resends the body is not followed.",
        );
      }
      for (const name of [...headers.keys()]) {
        if (!CROSS_ORIGIN_HEADERS.has(name) || (name === "content-type" && body == null)) {
          headers.delete(name);
        }
      }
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
