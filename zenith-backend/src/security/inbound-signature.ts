/**
 * @module @zenith/security/inbound-signature
 *
 * Verification of HMAC signatures that other services put on the requests they send to Zenith (GitHub, Gitea,
 * Forgejo, Bitbucket, Shopify…). The receiver computes the HMAC of the raw body bytes, exactly as they arrived, and
 * compares it in constant time with the header.
 *
 * Accepted header forms, for an algorithm `alg` (`sha1`, `sha256`, `sha384`, `sha512`):
 *
 * - `<alg>=<hex>`: GitHub (`X-Hub-Signature-256: sha256=…`). A prefix naming another algorithm fails: a
 *   `sha1=` signature never passes where `sha256` is expected.
 * - `<hex>`: Gitea and Forgejo (`X-Gitea-Signature`).
 * - `<base64>` or base64url, with or without padding: Shopify (`X-Shopify-Hmac-Sha256`).
 *
 * Fails closed: a missing or malformed header, a digest of the wrong length or any mismatch is `false`. A missing
 * secret or an unknown algorithm is a programming error and throws.
 */
import {
  fromBase64Url,
  hmac,
  type HmacAlgorithm,
  isHmacAlgorithm,
  timingSafeEqual,
  timingSafeEqualString,
  toBase64,
  toHex,
} from "../core/crypto.ts";

export type { HmacAlgorithm };

const DIGEST_BYTES: Record<HmacAlgorithm, number> = {
  sha1: 20,
  sha256: 32,
  sha384: 48,
  sha512: 64,
};

/** A header longer than this is not a signature (the longest form, sha512 in hex with prefix, is 135). */
const MAX_SIGNATURE_CHARS = 512;

const PREFIX = /^(sha1|sha256|sha384|sha512)=/i;
const HEX = /^[0-9a-fA-F]+$/;
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

function decodeHex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** The digest a signature header carries for `alg`, or null when the header is not one. */
export function parseSignature(alg: HmacAlgorithm, header: string): Uint8Array | null {
  let value = header.trim();
  if (!value || value.length > MAX_SIGNATURE_CHARS) return null;
  const prefixed = PREFIX.exec(value);
  if (prefixed) {
    if (prefixed[1].toLowerCase() !== alg) return null;
    value = value.slice(prefixed[0].length);
  }
  const size = DIGEST_BYTES[alg];
  if (value.length === size * 2 && HEX.test(value)) return decodeHex(value);
  // The `<alg>=` form is always hex.
  if (prefixed || !BASE64.test(value)) return null;
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(value);
  } catch {
    return null;
  }
  return bytes.length === size ? bytes : null;
}

function keyBytes(secret: string | Uint8Array): Uint8Array {
  const key = typeof secret === "string" ? new TextEncoder().encode(secret) : secret;
  if (!(key instanceof Uint8Array) || key.length === 0) {
    throw new TypeError("verifyHmac: the secret is empty.");
  }
  return key;
}

/**
 * Whether `signatureHeader` is the HMAC (`alg`) of `rawBody` with `secret`. `rawBody` is the body as received
 * (`req.rawBody` in a route of `Zen.API.defineRoute`); a string is taken as its UTF-8 bytes. The comparison takes
 * the same time wherever the digests differ.
 */
export async function verifyHmac(
  alg: HmacAlgorithm,
  secret: string | Uint8Array,
  rawBody: Uint8Array | string,
  signatureHeader: string | null | undefined,
): Promise<boolean> {
  if (!isHmacAlgorithm(alg)) {
    throw new TypeError(`verifyHmac: unsupported algorithm ${String(alg)}.`);
  }
  const key = keyBytes(secret);
  if (typeof rawBody !== "string" && !(rawBody instanceof Uint8Array)) {
    throw new TypeError("verifyHmac: rawBody must be bytes or a string.");
  }
  if (typeof signatureHeader !== "string") return false;
  const provided = parseSignature(alg, signatureHeader);
  if (!provided) return false;
  const expected = await hmac(alg, key, rawBody);
  return timingSafeEqual(expected, provided);
}

/** The HMAC (`alg`) of `data` with `secret`, in lowercase hex (default) or base64. */
export async function signHmac(
  alg: HmacAlgorithm,
  secret: string | Uint8Array,
  data: Uint8Array | string,
  encoding: "hex" | "base64" = "hex",
): Promise<string> {
  const digest = await hmac(alg, keyBytes(secret), data);
  return encoding === "base64" ? toBase64(digest) : toHex(digest);
}

/**
 * Constant-time equality of two secrets of any length (a shared token such as GitLab's `X-Gitlab-Token`). A
 * missing value is `false`.
 */
export async function secretEquals(
  a: string | null | undefined,
  b: string | null | undefined,
): Promise<boolean> {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  return await timingSafeEqualString(a, b);
}
