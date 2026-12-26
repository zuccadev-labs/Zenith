/**
 * The browser key of a cookie session (`persist: "cookie"`), as an interface: the SDK's core carries no signature code.
 *
 * The server checks a composite ML-DSA-65 + Ed25519 signature (RFC 10073, `mldsa65-ed25519`) with engine-auth's
 * `signatures` capability. `@zuccadev-labs/zenith-client/pq` has a signer ready, with syncbin's `sign`
 * (`@zuccadev-labs/syncbin-sign`); an app may pass its own.
 */

/** The only algorithm the server takes for the browser key. */
export const SESSION_KEY_ALG = "mldsa65-ed25519";

/** Domain separation of the refresh proof: the `ctx` the signature is made with. */
export const SESSION_PROOF_CTX = "zenith-session-refresh-v1";

/**
 * Signs the renewals of a cookie session. Keep the key between visits (IndexedDB), with its Ed25519 half as a
 * non-extractable WebCrypto key: a renewal after a reload needs the same key the sign-in bound.
 */
export interface ZenithSessionSigner {
  /** Always `"mldsa65-ed25519"`. */
  readonly alg: typeof SESSION_KEY_ALG;
  /**
   * The current key: `pub`, the public key (1984 bytes) in base64url without padding, and `kid`, its thumbprint as
   * syncbin's `sign.thumbprint` computes it (the server compares it with the proof's `kid`). Creates a key if there
   * is none.
   */
  publicKey(): Promise<{ pub: string; kid: string }>;
  /**
   * Signs `message` with the current key and the context `ctx` (always {@link SESSION_PROOF_CTX}). Returns the
   * signature as bytes, or as base64url without padding.
   */
  sign(message: Uint8Array, ctx: string): Promise<Uint8Array | string>;
  /**
   * Optional: a fresh key for a sign-in, called before each one, so each session has its own. Return it and keep using
   * the current one until `commit`: the sign-in may fail. A signer that returns nothing has replaced its key already.
   */
  rotate?(): Promise<{ pub: string; kid: string } | void>;
  /** Optional: the server accepted the sign-in made with the key `kid` that `rotate` returned: use it from now on. */
  commit?(kid: string): Promise<void>;
}

/** A signer, or a function that loads one (`() => import("…").then((m) => m.signer())`). */
export type ZenithSessionSignerSource =
  | ZenithSessionSigner
  | (() => ZenithSessionSigner | Promise<ZenithSessionSigner>);

/** base64url without padding (RFC 4648 §5). */
export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
