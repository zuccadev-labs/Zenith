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
 * - `aud` equal to the app's Application ID, and `iss` equal to {@link INTERNAL_TOKEN_ISSUER}: a token minted for
 *   another app, or another JWT signed with the same key, is not a master token here (before, both were optional);
 * - `kid`, when present in the header, naming one of the keys the server accepts: the current one or, while a key
 *   is being rotated, the previous one ({@link internalTokenKeyId});
 * - with a replay cache ({@link InternalTokenReplayCache}, `ZENITH_INTERNAL_TOKEN_ONE_TIME=on`), a `jti` never
 *   seen before by this process.
 *
 * {@link signInternalToken} mints one; the engine exposes it bound to the app's key as
 * `engine.mintInternalToken({ sub })`.
 */
import { createHash, createPublicKey, createSign, createVerify } from "node:crypto";
import { Buffer } from "node:buffer";

/** The `iss` of every Zen-Internal-Token. */
export const INTERNAL_TOKEN_ISSUER = "zenith-internal";

/** Longest lifetime (`exp - iat`) a token may declare: 5 minutes. */
export const INTERNAL_TOKEN_MAX_LIFETIME_SEC = 300;
/** Clock difference tolerated between the node that mints and the node that checks. */
export const INTERNAL_TOKEN_CLOCK_SKEW_SEC = 30;

/** The claims of a `Zen-Internal-Token` (a JWT signed with RS256). */
export interface InternalTokenClaims {
  /** Who the token speaks for: the calling service. */
  sub: string;
  /** Issued at, in Unix seconds. */
  iat: number;
  /** Expires at, in Unix seconds; at most {@link INTERNAL_TOKEN_MAX_LIFETIME_SEC} after `iat`. */
  exp: number;
  /** Audience: the Zenith app the token is meant for. */
  aud?: string;
  /** Issuer: the service that minted the token. */
  iss?: string;
  /** Unique token id; with a replay cache, each `jti` is accepted once. */
  jti?: string;
  /**
   * Read-only master access (security/read-only.ts). Anything but absent or `false` counts as `true`, so a malformed
   * claim never widens the token.
   */
  readonly?: boolean;
  /** Other claims, passed through untouched. */
  [k: string]: unknown;
}

/** Why {@link verifyInternalToken} refused a token. */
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
  | "wrong_audience"
  | "wrong_issuer"
  | "unknown_key"
  | "missing_jti"
  | "replayed";

/** The outcome of {@link verifyInternalToken}: the claims, or the reason for the refusal. */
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
 * The `kid` of a key: the first 16 characters of the base64url SHA-256 of its public key (SPKI DER). Computed from
 * either half of the pair.
 */
export function internalTokenKeyId(pem: string): string {
  const der = createPublicKey(pem).export({ type: "spki", format: "der" });
  return b64urlEncode(createHash("sha256").update(der).digest()).slice(0, 16);
}

/**
 * The `jti` of every accepted token until it expires, in this process: with it, a token works once. Bounded: when
 * it holds {@link InternalTokenReplayCache.max} live tokens, new ones are refused (`replayed`) until some expire,
 * rather than forgetting one that could then be replayed. The pipeline asks the database next, for the other replicas.
 */
export class InternalTokenReplayCache {
  readonly #seen = new Map<string, number>();
  /**
   * Creates an empty cache.
   *
   * @param max Most live `jti`s kept; when full, new tokens are refused until some expire.
   */
  constructor(readonly max = 10_000) {}

  /** Records `jti` (valid until `exp`, in seconds); false if it was already there or the cache is full. */
  use(jti: string, exp: number, now: number): boolean {
    if (this.#seen.has(jti)) return false;
    if (this.#seen.size >= this.max) {
      for (const [k, until] of this.#seen) {
        if (until + INTERNAL_TOKEN_CLOCK_SKEW_SEC < now) this.#seen.delete(k);
      }
      if (this.#seen.size >= this.max) return false;
    }
    this.#seen.set(jti, exp);
    return true;
  }
}

/**
 * Checks a `Zen-Internal-Token` against the app's public key, or keys (the current one first, then any being
 * rotated out). Pure apart from the clock (`now`, in seconds, can be passed for tests) and the replay cache. Never
 * throws: a broken token is `{ ok: false, reason }`.
 */
export function verifyInternalToken(
  token: string,
  publicKeys: string | readonly string[],
  opts: { appId?: string; now?: number; replay?: InternalTokenReplayCache } = {},
): InternalTokenResult {
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0 || !/^[A-Za-z0-9_-]+$/.test(p))) {
    return { ok: false, reason: "malformed" };
  }
  const header = decodeJson(parts[0]);
  if (!header) return { ok: false, reason: "malformed" };
  // Fixed algorithm: the header does not choose how it is checked.
  if (header.alg !== "RS256") return { ok: false, reason: "bad_alg" };

  const keys = (typeof publicKeys === "string" ? [publicKeys] : [...publicKeys]).filter(Boolean);
  let key: string | undefined;
  if (header.kid !== undefined) {
    key = keys.find((k) => {
      try {
        return internalTokenKeyId(k) === header.kid;
      } catch {
        return false;
      }
    });
    if (!key) return { ok: false, reason: "unknown_key" };
  } else {
    key = keys[0]; // without kid, only the current key
  }
  if (!key) return { ok: false, reason: "unknown_key" };

  let signatureOk = false;
  try {
    signatureOk = createVerify("RSA-SHA256").update(`${parts[0]}.${parts[1]}`).verify(
      key,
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
  if (opts.appId === undefined || claims.aud !== opts.appId) {
    return { ok: false, reason: "wrong_audience" };
  }
  if (claims.iss !== INTERNAL_TOKEN_ISSUER) return { ok: false, reason: "wrong_issuer" };
  if (opts.replay) {
    if (typeof claims.jti !== "string" || !claims.jti || claims.jti.length > 128) {
      return { ok: false, reason: "missing_jti" };
    }
    if (!opts.replay.use(claims.jti, claims.exp, now)) return { ok: false, reason: "replayed" };
  }
  return { ok: true, claims: claims as InternalTokenClaims };
}

/**
 * Mints a `Zen-Internal-Token` with the app's private key, for the app `appId`. `ttlSec` defaults to 60 and cannot
 * exceed {@link INTERNAL_TOKEN_MAX_LIFETIME_SEC}. It carries `iss`, `aud`, a random `jti` and the key's `kid`. With
 * `readonly`, the server refuses every write made with it and answers no secrets (security/read-only.ts).
 */
export function signInternalToken(
  privateKeyPem: string,
  opts: { sub: string; appId: string; ttlSec?: number; now?: number; readonly?: boolean },
): string {
  if (!opts.sub) {
    throw new Error("signInternalToken: `sub` (the calling node or service) is required");
  }
  if (!opts.appId) {
    throw new Error("signInternalToken: `appId` (the audience) is required");
  }
  const ttl = opts.ttlSec ?? 60;
  if (!(ttl > 0) || ttl > INTERNAL_TOKEN_MAX_LIFETIME_SEC) {
    throw new Error(
      `signInternalToken: ttlSec must be between 1 and ${INTERNAL_TOKEN_MAX_LIFETIME_SEC} seconds`,
    );
  }
  const iat = opts.now ?? Math.floor(Date.now() / 1000);
  const claims: InternalTokenClaims = {
    iss: INTERNAL_TOKEN_ISSUER,
    sub: opts.sub,
    aud: opts.appId,
    iat,
    exp: iat + ttl,
    jti: b64urlEncode(crypto.getRandomValues(new Uint8Array(16))),
    ...(opts.readonly ? { readonly: true } : {}),
  };
  const head = b64urlEncode(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: internalTokenKeyId(privateKeyPem) }),
  );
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
