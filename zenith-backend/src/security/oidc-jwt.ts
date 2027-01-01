/**
 * @module @zenith/security/oidc-jwt
 *
 * Verifies an access token issued by a customer's identity provider (Keycloak, Entra ID, Auth0, Okta…) against
 * that provider's published keys (ADR-022). WebCrypto only, no dependency:
 *
 * - The keys come from the issuer's metadata (`/.well-known/openid-configuration`, or the OAuth one), whose
 *   `issuer` must be the configured issuer exactly, then its `jwks_uri`. Both are cached 5 minutes; an unknown
 *   `kid`, or an issuer that cannot be read, is tried again at most every 30 seconds. Meanwhile the keys already known
 *   keep working for up to an hour.
 * - Algorithms: RS256, PS256 and ES256. `none`, HS* and anything else are refused.
 * - Claims: `iss` equal to the issuer, `aud` containing the expected audience, `exp` in the future and `nbf` (if
 *   any) in the past, with 60 seconds of leeway; a non-empty `sub` (RFC 9068: the principal is who the token is
 *   about, so tokens without one would all share the same empty identity); and every required scope in
 *   `scope`/`scp`.
 */
import { decodeBase64Url } from "@std/encoding/base64url";

export interface OidcExpectation {
  issuer: string;
  audience: string;
  /** Scopes the token must carry (space-separated `scope`, or the `scp` list). */
  scopes?: string[];
}

export type OidcResult =
  | { ok: true; claims: Record<string, unknown>; scopes: string[] }
  | { ok: false; reason: string };

type Jwk = JsonWebKey & { kid?: string; alg?: string };

const TTL_MS = 300_000;
const MIN_REFETCH_MS = 30_000;
const LEEWAY_S = 60;
/** How long known keys keep working while the issuer cannot be read. */
const STALE_MS = 3_600_000;

const ALGS: Record<
  string,
  {
    import: RsaHashedImportParams | EcKeyImportParams;
    verify: AlgorithmIdentifier | RsaPssParams | EcdsaParams;
  }
> = {
  RS256: {
    import: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    verify: { name: "RSASSA-PKCS1-v1_5" },
  },
  PS256: {
    import: { name: "RSA-PSS", hash: "SHA-256" },
    verify: { name: "RSA-PSS", saltLength: 32 } as RsaPssParams,
  },
  ES256: {
    import: { name: "ECDSA", namedCurve: "P-256" },
    verify: { name: "ECDSA", hash: "SHA-256" } as EcdsaParams,
  },
};

const text = new TextDecoder();
const json = (part: string): Record<string, unknown> =>
  JSON.parse(text.decode(decodeBase64Url(part)));

/** One verifier per process: it caches each issuer's keys. `fetchFn` is for tests. */
export class OidcVerifier {
  /** `at`: when the keys were read; `refetchedAt`: the last try, failed ones included. */
  #keys = new Map<string, { keys: Jwk[]; at: number; refetchedAt: number }>();
  #loading = new Map<string, Promise<void>>();

  constructor(private readonly fetchFn: typeof fetch = fetch) {}

  async #fetchJson(url: string): Promise<Record<string, unknown>> {
    const res = await this.fetchFn(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return await res.json();
  }

  async #loadKeys(issuer: string): Promise<Jwk[]> {
    const base = issuer.replace(/\/+$/, "");
    let meta: Record<string, unknown> | undefined;
    for (
      const path of ["/.well-known/openid-configuration", "/.well-known/oauth-authorization-server"]
    ) {
      try {
        meta = await this.#fetchJson(base + path);
        break;
      } catch (_e) { /* try the next one */ }
    }
    if (!meta) throw new Error(`no metadata for issuer ${issuer}`);
    if (meta.issuer !== issuer) throw new Error(`issuer metadata names ${String(meta.issuer)}`);
    const jwksUri = String(meta.jwks_uri ?? "");
    if (!/^https:\/\//.test(jwksUri) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(jwksUri)) {
      throw new Error("jwks_uri must be https");
    }
    const jwks = await this.#fetchJson(jwksUri);
    return Array.isArray(jwks.keys) ? jwks.keys as Jwk[] : [];
  }

  /** Reads the issuer's keys, one download at a time. A failure is remembered too: the keys known stay as they were. */
  #refresh(issuer: string): Promise<void> {
    let p = this.#loading.get(issuer);
    if (!p) {
      p = this.#loadKeys(issuer).then(
        (keys) => {
          const now = Date.now();
          this.#keys.set(issuer, { keys, at: now, refetchedAt: now });
        },
        (e) => {
          const old = this.#keys.get(issuer);
          this.#keys.set(issuer, { keys: [], at: 0, ...old, refetchedAt: Date.now() });
          throw e;
        },
      ).finally(() => this.#loading.delete(issuer));
      this.#loading.set(issuer, p);
    }
    return p;
  }

  async #key(issuer: string, kid: string | undefined): Promise<Jwk | undefined> {
    const find = () => {
      const entry = this.#keys.get(issuer);
      if (!entry || Date.now() - entry.at > STALE_MS) return undefined;
      return entry.keys.find((k) => kid === undefined || k.kid === kid);
    };
    const known = this.#keys.get(issuer);
    const now = Date.now();
    const due = !known || now - known.refetchedAt > MIN_REFETCH_MS;
    if (due && (!known || now - known.at > TTL_MS || !find())) {
      try {
        await this.#refresh(issuer);
      } catch (e) {
        if (!find()) throw e;
      }
    }
    // Never read since the last failure: still unreachable, not an unknown key.
    if (!this.#keys.get(issuer)?.at) throw new Error(`the keys of ${issuer} could not be read`);
    return find();
  }

  async verify(token: string, want: OidcExpectation): Promise<OidcResult> {
    const parts = token.split(".");
    if (parts.length !== 3) return { ok: false, reason: "malformed" };
    let header: Record<string, unknown>, claims: Record<string, unknown>;
    try {
      header = json(parts[0]);
      claims = json(parts[1]);
    } catch (_e) {
      return { ok: false, reason: "malformed" };
    }
    const alg = String(header.alg ?? "");
    const spec = ALGS[alg];
    if (!spec) return { ok: false, reason: "bad_alg" };
    // The token names its issuer; only the configured one is ever fetched.
    if (claims.iss !== want.issuer) return { ok: false, reason: "wrong_issuer" };
    let jwk: Jwk | undefined;
    try {
      jwk = await this.#key(want.issuer, typeof header.kid === "string" ? header.kid : undefined);
    } catch (_e) {
      return { ok: false, reason: "jwks_unavailable" };
    }
    if (!jwk || (jwk.alg && jwk.alg !== alg)) return { ok: false, reason: "unknown_key" };
    let valid = false;
    try {
      const key = await crypto.subtle.importKey("jwk", jwk, spec.import, false, ["verify"]);
      const sig = decodeBase64Url(parts[2]);
      valid = await crypto.subtle.verify(
        spec.verify,
        key,
        sig,
        new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
      );
    } catch (_e) {
      valid = false;
    }
    if (!valid) return { ok: false, reason: "bad_signature" };
    const nowS = Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== "number" || claims.exp + LEEWAY_S < nowS) {
      return { ok: false, reason: "expired" };
    }
    if (typeof claims.nbf === "number" && claims.nbf - LEEWAY_S > nowS) {
      return { ok: false, reason: "not_yet_valid" };
    }
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(want.audience)) return { ok: false, reason: "wrong_audience" };
    if (typeof claims.sub !== "string" || claims.sub.trim() === "") {
      return { ok: false, reason: "missing_subject" };
    }
    const scopes = typeof claims.scope === "string"
      ? claims.scope.split(/\s+/).filter(Boolean)
      : Array.isArray(claims.scp)
      ? claims.scp.map(String)
      : typeof claims.scp === "string"
      ? claims.scp.split(/\s+/).filter(Boolean)
      : [];
    for (const s of want.scopes ?? []) {
      if (!scopes.includes(s)) return { ok: false, reason: "missing_scope" };
    }
    return { ok: true, claims, scopes };
  }
}

/** A claim by dotted path (`realm_access.roles`), as a list of strings. */
export function claimList(claims: Record<string, unknown>, path: string | undefined): string[] {
  if (!path) return [];
  let v: unknown = claims;
  for (const k of path.split(".")) {
    // Own properties only: a path like `__proto__.x` never reaches the prototype.
    if (!v || typeof v !== "object" || !Object.hasOwn(v, k)) return [];
    v = Object.getOwnPropertyDescriptor(v, k)?.value;
  }
  if (Array.isArray(v)) return v.map(String);
  return typeof v === "string" && v ? [v] : [];
}
