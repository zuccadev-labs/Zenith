/**
 * Cookie sessions bound to a browser key (`engineAuth.cookieSessions`), DBSC-shaped.
 *
 * - Sign-in with `Zen-Session-Mode: cookie` and a `sessionKey` ({alg, pub}: the browser's public key) answers as
 *   usual, but its `sessionToken` is a short access handle (`accessSeconds`, 5 minutes by default) for memory only,
 *   and the long-lived secret goes to an HttpOnly cookie (`__Host-zen-rt`, Secure, SameSite=Strict) that no script
 *   can read.
 * - `POST /session/refresh` trades the cookie, plus a proof signed by the browser key (`Zen-Session-Proof`), for a
 *   new access handle and a new cookie. The old cookie stops working; presenting it again later revokes the session
 *   (a stolen copy was used). A stolen cookie alone is useless: the proof needs the key, whose classical half is a
 *   non-extractable WebCrypto key.
 * - The signature is the composite ML-DSA-65 + Ed25519 of RFC 10073 (`mldsa65-ed25519`), checked by engine-auth's
 *   `signatures` capability (syncbin's `sign` feature): Zenith carries no signature code of its own.
 * - Only the origins listed may do any of this (`Origin` checked: no cross-site request forgery), and CORS answers
 *   them with credentials.
 */
import { fromBase64Url, sha256Hex, toBase64Url } from "../../core/crypto.ts";

/** The algorithm of the browser key; the only one for now. */
export const SESSION_KEY_ALG = "mldsa65-ed25519";
/** Public key size of {@link SESSION_KEY_ALG}, bytes. */
export const SESSION_KEY_BYTES = 1984;
/** Domain separation of the refresh proof (syncbin `sign`'s CTX_SESSION_REFRESH). */
export const PROOF_CTX = "zenith-session-refresh-v1";
/** The refresh cookie. `__Host-`: Secure, Path=/, no Domain, so only this host gets it. */
export const COOKIE_NAME = "__Host-zen-rt";
/** Request header that asks for a cookie session at sign-in. */
export const MODE_HEADER = "Zen-Session-Mode";
/** Request header that carries the refresh proof. */
export const PROOF_HEADER = "Zen-Session-Proof";
/** The refresh route, as the proof names it (`htu`). */
export const REFRESH_PATH = "/session/refresh";
/** How far a proof's `iat` may be from the server's clock, seconds. */
export const PROOF_SKEW_S = 60;
/** After a refresh, how long the previous cookie answers "retry" instead of revoking (concurrent tabs), ms. */
export const GRACE_MS = 10_000;

export interface CookieSessionsConfig {
  /** Origins of the webs that use cookie sessions (`https://www.example.com`; `http://localhost:<port>` in dev). */
  readonly origins: string[];
  /** Life of the access handle, seconds: 60 to 900, default 300. */
  readonly accessSeconds?: number;
}

export interface CookieSessionsOptions {
  readonly origins: ReadonlySet<string>;
  readonly accessSeconds: number;
}

/** Validates `engineAuth.cookieSessions`. Throws, so a bad list stops the boot. */
export function cookieSessionsOptions(cfg: CookieSessionsConfig): CookieSessionsOptions {
  if (!cfg || !Array.isArray(cfg.origins) || cfg.origins.length === 0) {
    throw new Error("engineAuth.cookieSessions.origins must list at least one origin");
  }
  const origins = new Set<string>();
  for (const o of cfg.origins) {
    let u: URL;
    try {
      u = new URL(String(o));
    } catch {
      throw new Error(`engineAuth.cookieSessions.origins: ${o} is not a URL`);
    }
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" ||
      u.hostname === "[::1]";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
      throw new Error(
        `engineAuth.cookieSessions.origins: ${o} must be https (http only for localhost)`,
      );
    }
    if (u.origin !== String(o).replace(/\/+$/, "")) {
      throw new Error(`engineAuth.cookieSessions.origins: ${o} must be a bare origin (no path)`);
    }
    origins.add(u.origin);
  }
  const accessSeconds = cfg.accessSeconds ?? 300;
  if (!Number.isInteger(accessSeconds) || accessSeconds < 60 || accessSeconds > 900) {
    throw new Error("engineAuth.cookieSessions.accessSeconds must be an integer from 60 to 900");
  }
  return { origins, accessSeconds };
}

/** The request's `Origin`, if it is one of `origins`. */
export function allowedOrigin(req: Request, origins: ReadonlySet<string>): string | null {
  const o = req.headers.get("origin");
  return o && origins.has(o) ? o : null;
}

/** Whether the request asks for a cookie session. */
export function wantsCookie(req: Request): boolean {
  return req.headers.get(MODE_HEADER)?.trim().toLowerCase() === "cookie";
}

/** The refresh cookie's value, if the request carries a well-formed one. */
export function readRefreshCookie(req: Request): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === COOKIE_NAME) {
      const v = part.slice(eq + 1).trim();
      return /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null;
    }
  }
  return null;
}

/** A new refresh secret: 32 random bytes, base64url (43 characters). */
export function newRefreshSecret(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** What the server keeps of a refresh secret. */
export function refreshHash(secret: string): Promise<string> {
  return sha256Hex(`zen-rt:${secret}`);
}

/** `Set-Cookie` for a new refresh secret, alive `maxAgeS` seconds. */
export function setRefreshCookie(secret: string, maxAgeS: number): string {
  return `${COOKIE_NAME}=${secret}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${
    Math.max(0, Math.floor(maxAgeS))
  }`;
}

/** `Set-Cookie` that removes the refresh cookie. */
export function clearRefreshCookie(): string {
  return `${COOKIE_NAME}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`;
}

/** The browser key sent at sign-in: `{alg, pub}` with `pub` in base64url without padding. Null if malformed. */
export function sessionKeyOf(v: unknown): { alg: string; pub: string } | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const { alg, pub } = v as Record<string, unknown>;
  if (alg !== SESSION_KEY_ALG || typeof pub !== "string" || !/^[A-Za-z0-9_-]+$/.test(pub)) {
    return null;
  }
  try {
    if (fromBase64Url(pub).length !== SESSION_KEY_BYTES) return null;
  } catch {
    return null;
  }
  return { alg, pub };
}

/** A refresh proof, parsed: `<payload>.<signature>`, both base64url; the payload is JSON. */
export interface ParsedProof {
  /** The signed bytes: the payload part as sent (ASCII). */
  readonly signed: string;
  readonly sig: string;
  readonly htm: string;
  readonly htu: string;
  readonly origin: string;
  readonly iat: number;
  readonly jti: string;
  readonly kid: string;
}

/** Parses `Zen-Session-Proof`. Null if it is missing or malformed (no signature is checked here). */
export function parseProof(header: string | null): ParsedProof | null {
  if (!header || header.length > 8192) return null;
  const dot = header.indexOf(".");
  if (dot <= 0 || dot !== header.lastIndexOf(".")) return null;
  const signed = header.slice(0, dot);
  const sig = header.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(signed) || !/^[A-Za-z0-9_-]+$/.test(sig)) return null;
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(new TextDecoder().decode(fromBase64Url(signed)));
  } catch {
    return null;
  }
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const { htm, htu, origin, iat, jti, kid } = p;
  if (
    typeof htm !== "string" || typeof htu !== "string" || typeof origin !== "string" ||
    typeof iat !== "number" || !Number.isInteger(iat) || typeof jti !== "string" ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(jti) || typeof kid !== "string" || kid.length > 128
  ) return null;
  return { signed, sig, htm, htu, origin, iat, jti, kid };
}

/** The checks of a proof that need no key: method, route, origin, time. Returns why it fails, or null. */
export function proofClaimsRefusal(p: ParsedProof, origin: string, nowS: number): string | null {
  if (p.htm !== "POST" || p.htu !== REFRESH_PATH) return "proof for another request";
  if (p.origin !== origin) return "proof for another origin";
  if (Math.abs(nowS - p.iat) > PROOF_SKEW_S) return "proof too old or from the future";
  return null;
}

/** Proof ids seen lately: a proof is good once. In memory: one Zenith process (b-00); see the docs for replicas. */
export class ProofReplay {
  readonly #seen = new Map<string, number>();
  constructor(readonly ttlMs = (PROOF_SKEW_S * 2 + 5) * 1000, readonly max = 100_000) {}

  /** Records `jti`; false if it was already used. */
  claim(jti: string, now = Date.now()): boolean {
    if (this.#seen.size >= this.max || this.#seen.size % 1024 === 0) this.#prune(now);
    const until = this.#seen.get(jti);
    if (until !== undefined && until > now) return false;
    this.#seen.set(jti, now + this.ttlMs);
    return true;
  }

  #prune(now: number) {
    for (const [k, until] of this.#seen) if (until <= now) this.#seen.delete(k);
    while (this.#seen.size >= this.max) {
      const oldest = this.#seen.keys().next().value;
      if (oldest === undefined) break;
      this.#seen.delete(oldest);
    }
  }
}

/** engine-auth's `signatures` capability (syncbin `sign`), as Zenith uses it: verify and thumbprint only. */
export interface SessionSigner {
  verify(
    p: { alg: string; pub: string; msg: string; sig: string; ctx: string },
  ): Promise<{ valid: boolean }>;
  thumbprint(p: { alg: string; pub: string }): Promise<{ kid: string }>;
}

/** The message a proof signs: the payload part's bytes, base64url (what `sign.verify` takes as `msg`). */
export function proofMessage(p: ParsedProof): string {
  return toBase64Url(new TextEncoder().encode(p.signed));
}
