/**
 * @module @zenith/security/internal-token
 *
 * `Zen-Internal-Token`: master access over the network for services the operator runs (another node, a job,
 * a deploy hook). It is a JWT signed with the app's RSA key, the pair the boot loads from Vault
 * (`zenith/<appId>/jwt-keys`) or from MongoDB (`_GlobalConfig`, document `jwt_keys`).
 *
 * What a token must carry to be accepted:
 * - header `alg: "RS256"`; any other algorithm (`none`, `HS256` with the public key as secret…) is refused
 *   before the signature is looked at;
 * - a valid RS256 signature for the app's public key;
 * - `sub`: who is calling (a node or service name), for the audit;
 * - `iat` and `exp`, both numbers, with `exp - iat` at most {@link INTERNAL_TOKEN_MAX_LIFETIME_SEC}: a leaked
 *   token is useful for minutes, not forever;
 * - `aud`, when present, equal to the app's Application ID.
 *
 * {@link signInternalToken} mints one; the engine exposes it bound to the app's key as
 * `engine.mintInternalToken({ sub })`.
 */
import { createSign, createVerify } from "node:crypto";
import { Buffer } from "node:buffer";

/** Longest lifetime (`exp - iat`) a token may declare: 5 minutes. */
export const INTERNAL_TOKEN_MAX_LIFETIME_SEC = 300;
/** Clock difference tolerated between the node that mints and the node that checks. */
export const INTERNAL_TOKEN_CLOCK_SKEW_SEC = 30;

export interface InternalTokenClaims {
  sub: string;
  iat: number;
  exp: number;
  aud?: string;
  [k: string]: unknown;
}

export type InternalTokenRejection =
  | "malformed"
  | "bad_alg"
  | "bad_signature"
  | "missing_sub"
  | "missing_iat"
  | "missing_exp"
  | "lifetime_too_long"
  | "issued_in_future"
  | "expired"
  | "wrong_audience";

export type InternalTokenResult =
  | { ok: true; claims: InternalTokenClaims }
  | { ok: false; reason: InternalTokenRejection };

function b64urlDecode(part: string): Buffer {
  return Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

function b64urlEncode(data: string | Uint8Array): string {
  return Buffer.from(data).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(
    /=+$/,
    "",
  );
}

function decodeJson(part: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(b64urlDecode(part).toString("utf-8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Checks a `Zen-Internal-Token`. Pure apart from the clock (`now`, in seconds, can be passed for tests).
 * Never throws: a broken token is `{ ok: false, reason }`.
 */
export function verifyInternalToken(
  token: string,
  publicKeyPem: string,
  opts: { appId?: string; now?: number } = {},
): InternalTokenResult {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0 || !/^[A-Za-z0-9_-]+$/.test(p))) {
    return { ok: false, reason: "malformed" };
  }
  const header = decodeJson(parts[0]);
  if (!header) return { ok: false, reason: "malformed" };
  // Fixed algorithm: the header does not choose how it is checked.
  if (header.alg !== "RS256") return { ok: false, reason: "bad_alg" };

  let signatureOk = false;
  try {
    signatureOk = createVerify("RSA-SHA256").update(`${parts[0]}.${parts[1]}`).verify(
      publicKeyPem,
      b64urlDecode(parts[2]),
    );
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) return { ok: false, reason: "bad_signature" };

  const claims = decodeJson(parts[1]);
  if (!claims) return { ok: false, reason: "malformed" };
  if (typeof claims.sub !== "string" || claims.sub.length === 0) {
    return { ok: false, reason: "missing_sub" };
  }
  if (typeof claims.iat !== "number" || !Number.isFinite(claims.iat)) {
    return { ok: false, reason: "missing_iat" };
  }
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) {
    return { ok: false, reason: "missing_exp" };
  }
  if (claims.exp - claims.iat > INTERNAL_TOKEN_MAX_LIFETIME_SEC) {
    return { ok: false, reason: "lifetime_too_long" };
  }
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  if (claims.iat > now + INTERNAL_TOKEN_CLOCK_SKEW_SEC) {
    return { ok: false, reason: "issued_in_future" };
  }
  if (now > claims.exp + INTERNAL_TOKEN_CLOCK_SKEW_SEC) return { ok: false, reason: "expired" };
  if (claims.aud !== undefined && (opts.appId === undefined || claims.aud !== opts.appId)) {
    return { ok: false, reason: "wrong_audience" };
  }
  return { ok: true, claims: claims as InternalTokenClaims };
}

/**
 * Mints a `Zen-Internal-Token` with the app's private key. `ttlSec` defaults to 60 and cannot exceed
 * {@link INTERNAL_TOKEN_MAX_LIFETIME_SEC}.
 */
export function signInternalToken(
  privateKeyPem: string,
  opts: { sub: string; appId?: string; ttlSec?: number; now?: number },
): string {
  if (!opts.sub) {
    throw new Error("signInternalToken: `sub` (the calling node or service) is required");
  }
  const ttl = opts.ttlSec ?? 60;
  if (!(ttl > 0) || ttl > INTERNAL_TOKEN_MAX_LIFETIME_SEC) {
    throw new Error(
      `signInternalToken: ttlSec must be between 1 and ${INTERNAL_TOKEN_MAX_LIFETIME_SEC} seconds`,
    );
  }
  const iat = opts.now ?? Math.floor(Date.now() / 1000);
  const claims: InternalTokenClaims = { sub: opts.sub, iat, exp: iat + ttl };
  if (opts.appId) claims.aud = opts.appId;
  const head = b64urlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64urlEncode(JSON.stringify(claims));
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(privateKeyPem);
  return `${head}.${body}.${b64urlEncode(sig)}`;
}

/**
 * Where the boot may take the signing key from, and whether internal tokens are on.
 *
 * - With Vault (`VAULT_ADDR`): on.
 * - Without Vault, in development: on, with the key in MongoDB.
 * - Without Vault, in production: off unless `ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo`. The private key would sit
 *   in the database next to the data, so anyone who can read it (a backup, a read replica, a reporting user)
 *   could mint master tokens: read access would become master access. The operator turns that on knowingly.
 */
export function internalTokenPolicy(env: {
  vault: boolean;
  production: boolean;
  keystore?: string;
}): { enabled: boolean; reason: string } {
  if (env.vault) return { enabled: true, reason: "key in Vault" };
  if (!env.production) return { enabled: true, reason: "development, key in MongoDB" };
  if (env.keystore === "mongo") {
    return {
      enabled: true,
      reason: "production, key in MongoDB (ZENITH_INTERNAL_TOKEN_KEYSTORE=mongo)",
    };
  }
  return { enabled: false, reason: "production without Vault" };
}
