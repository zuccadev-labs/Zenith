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
import { currentTraceparent } from "../observability/otlp-traces.ts";
import {
  ipAllowed,
  isMetadataAddress,
  isPublicAddress,
  LINK_LOCAL_RANGES,
  parseCidr,
  parseIp,
} from "../core/net.ts";

export interface OutboundPolicy {
  /** Permite `http:`. Por defecto, solo `https:`. */
  readonly allowHttp?: boolean;
  /** Permite destinos privados o de loopback (nunca los metadatos de nube). Solo para desarrollo y pruebas. */
  readonly allowPrivate?: boolean;
  /**
   * Destinos internos que el operador abre uno a uno. Un origen exacto (`http://127.0.0.1:1409`) vale con ese
   * esquema, host y puerto, también por `http:` y hacia una dirección privada. `host`, `host:port`, `[ipv6]:port` y
   * un CIDR (`10.0.4.0/24`, como mucho /8 en IPv4 y /32 en IPv6) admiten direcciones privadas solo por `https:`; un
   * CIDR vale para una IP literal o para un nombre cuyas direcciones caen todas en él. Link-local solo se abre con un
   * origen exacto; los metadatos de nube, nunca.
   */
  readonly allowHosts?: readonly string[];
  /**
   * With `allowPrivate`, refuse a name that the DNS lookup cannot resolve instead of leaving it to `fetch`.
   * `Zen.Cloud.httpRequest` sets it. Operator-configured targets (metrics shipping, webhooks and hooks) leave it off:
   * `Deno.resolveDns` ignores `/etc/hosts` (Docker `extra_hosts`, Kubernetes `hostAliases`), and a transient DNS
   * failure must not stop the boot. A name that resolves to a metadata address is refused either way.
   */
  readonly strictDns?: boolean;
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
  constructor(
    message: string,
    readonly detail?: string,
    /**
     * Why it was refused: `policy` (the destination or a redirect is not allowed), `dns` (the name does not resolve)
     * or `too_large` (the response passed `maxResponseBytes`).
     */
    readonly reason: OutboundBlockReason = "policy",
  ) {
    super(message);
  }
}

/** What {@link OutboundBlockedError.reason} can be. */
export type OutboundBlockReason = "policy" | "dns" | "too_large";

export const DEFAULT_OUTBOUND_TIMEOUT_MS = 15_000;

let warnedWebhooksPrivateInProduction = false;

/**
 * The outbound policy of webhooks and Cloud Code Hooks, from the environment:
 *
 * - `ZENITH_WEBHOOKS_ALLOW_HOSTS`: internal destinations the operator opens one by one, as `allowHosts`
 *   (comma-separated). Valid in production.
 * - `ZENITH_WEBHOOKS_ALLOW_PRIVATE=1`: `http:` and any private or loopback destination, for development. Ignored in
 *   production, with a warning, like `ZENITH_EGRESS_ALLOW_PRIVATE`.
 */
export function webhookOutboundPolicy(
  production: boolean,
  env: (name: string) => string | undefined = (name) => {
    try {
      return Deno.env.get(name);
    } catch {
      return undefined;
    }
  },
  warn: (msg: string) => void = (m) => console.warn(m),
): OutboundPolicy {
  let allowPrivate = env("ZENITH_WEBHOOKS_ALLOW_PRIVATE") === "1";
  if (allowPrivate && production) {
    allowPrivate = false;
    if (!warnedWebhooksPrivateInProduction) {
      warnedWebhooksPrivateInProduction = true;
      warn(
        "[webhooks] ZENITH_WEBHOOKS_ALLOW_PRIVATE is ignored in production; list internal hosts in ZENITH_WEBHOOKS_ALLOW_HOSTS.",
      );
    }
  }
  const hosts = (env("ZENITH_WEBHOOKS_ALLOW_HOSTS") ?? "").split(",").map((h) => h.trim())
    .filter(Boolean);
  return {
    ...(allowPrivate ? { allowHttp: true, allowPrivate: true } : {}),
    ...(hosts.length ? { allowHosts: hosts } : {}),
  };
}

/**
 * A URL as it may appear in a log: without userinfo, query string or fragment, which can carry tokens. A string
 * that does not parse as a URL is reduced to `<invalid url>`.
 */
export function redactUrlForLog(url: unknown): string {
  if (typeof url !== "string") return "<invalid url>";
  try {
    const u = new URL(url);
    const auth = u.username || u.password ? "***@" : "";
    const rest = u.search || u.hash ? "?…" : "";
    return `${u.protocol}//${auth}${u.host}${u.pathname}${rest}`;
  } catch {
    return "<invalid url>";
  }
}

async function resolveAll(host: string, signal?: AbortSignal): Promise<string[]> {
  // RFC 6761: localhost is loopback, and DNS servers need not answer for it.
  if (host === "localhost" || host.endsWith(".localhost")) return ["127.0.0.1", "::1"];
  const opts = signal ? { signal } : undefined;
  const [a, aaaa] = await Promise.all([
    Deno.resolveDns(host, "A", opts).catch(() => [] as string[]),
    Deno.resolveDns(host, "AAAA", opts).catch(() => [] as string[]),
  ]);
  signal?.throwIfAborted();
  return [...a, ...aaaa];
}

const bareHost = (host: string) => host.toLowerCase().replace(/^\[|\]$/g, "");

/** The widest CIDR an allowlist may name: a /8 in IPv4, a /32 in IPv6. */
const MIN_CIDR_PREFIX = { 4: 8, 6: 32 } as const;
const warned = new Set<string>();
function warnOnce(entry: string, why: string): void {
  if (warned.has(entry)) return;
  warned.add(entry);
  console.warn(`[egress] allow-list entry "${entry}" ignored: ${why}`);
}

/** A host entry as a host and a port (`*` for any): `host`, `host:443`, `[fd00::1]:8443`, `fd00::1`. */
function hostEntry(e: string): { host: string; port: string } | null {
  const v6 = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(e);
  if (v6) return parseIp(v6[1]) ? { host: v6[1], port: v6[2] ?? "*" } : null;
  // An IPv6 literal without brackets has no port: its colons are the address's.
  if ((e.match(/:/g) ?? []).length > 1) return parseIp(e) ? { host: e, port: "*" } : null;
  const m = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(e);
  return m ? { host: m[1], port: m[2] ?? "*" } : null;
}

/**
 * The allowlist split into exact origins (`http://127.0.0.1:1409`), host entries (a host and a port, so
 * `[fd00::1]:8443` and `fd00::1:8443` stay apart) and CIDRs no wider than /8 (IPv4) or /32 (IPv6).
 */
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
        } else warnOnce(e, "not an http(s) origin");
      } catch {
        warnOnce(e, "not a valid origin");
      }
    } else if (e.includes("/")) {
      const net = parseCidr(e);
      if (!net) warnOnce(e, "not a valid CIDR");
      else if (net.prefix < MIN_CIDR_PREFIX[net.v]) {
        warnOnce(e, `wider than /${MIN_CIDR_PREFIX[net.v]}`);
      } else cidrs.push(e);
    } else {
      const h = hostEntry(e);
      if (h) hosts.add(`${h.host} ${h.port}`);
      else warnOnce(e, "not a host, host:port or [ipv6]:port");
    }
  }
  return { origins, hosts, cidrs };
}

/** Whether `url`'s host (alone or with its port) is a host entry of the allowlist. */
function hostListed(url: URL, hosts: Set<string>): boolean {
  if (hosts.size === 0) return false;
  const host = bareHost(url.hostname);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return hosts.has(`${host} *`) || hosts.has(`${host} ${port}`);
}

async function addressesOf(
  host: string,
  policy: Pick<OutboundPolicy, "resolve">,
  signal?: AbortSignal,
): Promise<string[]> {
  const bare = bareHost(host);
  return parseIp(bare) ? [bare] : await (policy.resolve ?? resolveAll)(bare, signal);
}

function blockedError(bare: string, blocked: string[]): OutboundBlockedError {
  // The addresses go to the log only: a client must not map the internal network through the error.
  return new OutboundBlockedError(
    `Host "${bare}" resolves to a non-public address.`,
    `${bare} -> ${blocked.join(", ")}`,
  );
}

/**
 * The addresses of `host`, if it resolves and every address passes `allowed` (never a metadata one). `all`, when
 * given, is a second chance for the whole set: it passes when every address meets it.
 */
async function resolveChecked(
  host: string,
  policy: Pick<OutboundPolicy, "resolve">,
  allowed: (address: string) => boolean,
  signal?: AbortSignal,
  all?: (address: string) => boolean,
): Promise<string[]> {
  const bare = bareHost(host);
  const addresses = await addressesOf(bare, policy, signal);
  if (addresses.length === 0) {
    throw new OutboundBlockedError(`Host "${bare}" does not resolve.`, undefined, "dns");
  }
  const metadata = addresses.filter(isMetadataAddress);
  if (metadata.length) throw blockedError(bare, metadata);
  const blocked = addresses.filter((a) => !allowed(a));
  if (blocked.length && !(all && addresses.every(all))) throw blockedError(bare, blocked);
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
  // An exact origin of the allowlist: that scheme, host and port, private or link-local (never the metadata).
  const listedOrigin = origins.has(url.origin);
  if (listedOrigin) {
    await resolveChecked(url.hostname, policy, () => true, signal);
    return url;
  }
  if (policy.allowPrivate) {
    if (url.protocol === "http:" && !policy.allowHttp) {
      throw new OutboundBlockedError(`Only https URLs are allowed (got ${url.protocol}).`);
    }
    // Anything but the cloud metadata. A name DNS cannot resolve (only in /etc/hosts, or DNS down) is left to fetch,
    // unless the caller is strict.
    try {
      await resolveChecked(url.hostname, policy, () => true, signal);
    } catch (e) {
      if (policy.strictDns || !(e instanceof OutboundBlockedError) || e.detail) throw e;
    }
    return url;
  }
  // http: only with allowHttp (public destinations) or to an exact `http://` origin of the allowlist.
  if (url.protocol === "http:" && !policy.allowHttp) {
    throw new OutboundBlockedError(`Only https URLs are allowed (got ${url.protocol}).`);
  }
  const https = url.protocol === "https:";
  // A host entry or a CIDR opens private addresses over https, never link-local ones.
  const notLinkLocal = (a: string) => !ipAllowed(a, LINK_LOCAL_RANGES);
  const listedHost = https && hostListed(url, hosts);
  // A CIDR covers an IP literal, or a name only when every address it resolves to falls in it.
  const inCidr = https && cidrs.length > 0
    ? (a: string) => notLinkLocal(a) && ipAllowed(a, cidrs)
    : undefined;
  await resolveChecked(
    url.hostname,
    policy,
    (a) => isPublicAddress(a) || (listedHost && notLinkLocal(a)),
    signal,
    inCidr,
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
  const traceparent = currentTraceparent();
  if (!traceparent) return await fetch(url, { ...init, redirect: "manual", signal });
  const headers = new Headers(init.headers);
  if (!headers.has("traceparent")) headers.set("traceparent", traceparent);
  return await fetch(url, { ...init, headers, redirect: "manual", signal });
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
        throw new OutboundBlockedError(
          `The response is larger than ${maxBytes} bytes.`,
          undefined,
          "too_large",
        );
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
        throw new OutboundBlockedError(
          `The response is larger than ${limit} bytes.`,
          undefined,
          "too_large",
        );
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
