/**
 * Ed25519 keypair management para plugin signing.
 *
 * Formato en disco (raw 32 bytes, base64):
 *   - Public key:  32 bytes raw → base64
 *   - Private key: 32 bytes (seed) → base64
 *
 * Usamos raw (no SPKI/PKCS8) por simplicidad e interoperabilidad
 * con herramientas CLI externas. Si en el futuro se quiere
 * compatibilidad X.509/HSM, se puede agregar una capa de adaptación.
 *
 * WebCrypto en Deno 2.x soporta Ed25519 nativamente.
 */

import { createHash } from "node:crypto";
import { HYBRID_ALG, hybridPublic, isHybrid } from "./hybrid.ts";
import type { SignatureAlgorithm } from "./types.ts";

/** The algorithm of a key, public or private. */
export const algOf = (key: string): SignatureAlgorithm => isHybrid(key) ? HYBRID_ALG : "Ed25519";

/** A key pair, as text. */
export interface KeyPairRaw {
  /** The public key, base64. */
  publicKey: string;
  /** The private key, base64. Keep it secret. */
  privateKey: string;
}

/** Generates a new Ed25519 key pair. */
export async function generateKeyPair(): Promise<KeyPairRaw> {
  const kp = await crypto.subtle.generateKey(
    { name: "Ed25519" },
    true,
    ["sign", "verify"],
  ) as CryptoKeyPair;
  return {
    publicKey: await exportPublicRaw(kp.publicKey),
    privateKey: await exportPrivateRaw(kp.privateKey),
  };
}

/** Exports a public key as base64 SPKI DER (about 44 bytes for Ed25519). */
export async function exportPublicRaw(key: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey("spki", key);
  return uint8ToBase64(new Uint8Array(raw));
}

/** Exports a private key as base64 PKCS8 DER (about 48 bytes for Ed25519). */
export async function exportPrivateRaw(key: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey("pkcs8", key);
  return uint8ToBase64(new Uint8Array(raw));
}

/** Imports a base64 SPKI DER public key. */
export async function importPublicRaw(b64: string): Promise<CryptoKey> {
  const raw = base64ToUint8(b64);
  return await crypto.subtle.importKey(
    "spki",
    raw as BufferSource,
    { name: "Ed25519" },
    true,
    ["verify"],
  );
}

/** Imports a base64 PKCS8 DER private key. */
export async function importPrivateRaw(b64: string): Promise<CryptoKey> {
  const raw = base64ToUint8(b64);
  return await crypto.subtle.importKey(
    "pkcs8",
    raw as BufferSource,
    { name: "Ed25519" },
    true,
    ["sign"],
  );
}

/**
 * Derives the public key (SPKI DER, base64) from an Ed25519 private key (PKCS8 DER, base64), or reads the one a
 * hybrid private key carries: signing needs
 * only the private key, whatever the source (`--key`, `ZENITH_PLUGIN_KEY` or a `.priv` file).
 */
export async function publicKeyFromPrivate(privateKeyB64: string): Promise<string> {
  if (isHybrid(privateKeyB64)) return hybridPublic(privateKeyB64);
  const priv = await importPrivateRaw(privateKeyB64);
  const jwk = await crypto.subtle.exportKey("jwk", priv);
  if (!jwk.x) throw new Error("The private key does not carry its Ed25519 public part.");
  const pub = await crypto.subtle.importKey(
    "jwk",
    { kty: "OKP", crv: "Ed25519", x: jwk.x },
    { name: "Ed25519" },
    true,
    ["verify"],
  );
  return await exportPublicRaw(pub);
}

/** Signs `data` with the private key; returns the raw 64-byte signature in base64. */
export async function sign(
  privateKey: CryptoKey,
  data: Uint8Array,
): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: "Ed25519" },
    privateKey,
    data as BufferSource,
  );
  return uint8ToBase64(new Uint8Array(sig));
}

/** Checks a signature with the public key. */
export async function verify(
  publicKey: CryptoKey,
  data: Uint8Array,
  signatureB64: string,
): Promise<boolean> {
  const sig = base64ToUint8(signatureB64);
  if (sig.byteLength !== 64) {
    throw new Error(
      `Ed25519 signature must be 64 bytes raw, got ${sig.byteLength}`,
    );
  }
  return await crypto.subtle.verify(
    { name: "Ed25519" },
    publicKey,
    sig as BufferSource,
    data as BufferSource,
  );
}

/**
 * A readable fingerprint of a public key: `ed25519:AB:CD:EF:GH`, the first 4 bytes of its
 * SHA-256 in hex, `:` between bytes.
 *
 * Compact, and enough to tell keys apart at a glance in logs and the CLI (4 bytes is 2^32
 * values); the `keyId` carries the same 8 hex chars without separators
 * (`<author-id>-ed25519-<fingerprint-short>`). A hybrid key starts with `mldsa65-ed25519:`.
 */
export function fingerprint(publicKeyB64: string): string {
  const hash = digestOf(publicKeyB64);
  const first4 = hash.subarray(0, 4);
  const hexPairs: string[] = [];
  for (let i = 0; i < first4.length; i++) {
    hexPairs.push(first4[i].toString(16).padStart(2, "0").toUpperCase());
  }
  return `${algOf(publicKeyB64).toLowerCase()}:${hexPairs.join(":")}`;
}

/**
 * Short fingerprint: the first 8 hex chars of the public key's SHA-256, without separators.
 * Used to build the `keyId`.
 */
export function fingerprintShort(publicKeyB64: string): string {
  const hash = digestOf(publicKeyB64);
  // 4 bytes = 8 hex chars
  let out = "";
  for (let i = 0; i < 4; i++) {
    out += hash[i].toString(16).padStart(2, "0").toUpperCase();
  }
  return out;
}

/** SHA-256 of a public key: of its bytes, or of the text of a hybrid one. */
const digestOf = (publicKey: string) =>
  createHash("sha256").update(isHybrid(publicKey) ? publicKey : base64ToUint8(publicKey)).digest();

/** Builds the standard `keyId`: `<author-id>-<algorithm>-<fingerprint-short>`. */
export function buildKeyId(authorId: string, publicKeyB64: string): string {
  // Sanitize authorId: lowercase alphanumeric + hyphens
  const safe = authorId.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return `${safe}-${algOf(publicKeyB64).toLowerCase()}-${fingerprintShort(publicKeyB64)}`;
}

/** Whether `keyId` has the standard format. */
export function isValidKeyId(keyId: string): boolean {
  return /^[a-z0-9-]+-ed25519-[A-F0-9]{8}$/.test(keyId);
}

// ── Base64 helpers (evitamos atob/btoa que no están en Deno std) ───────────

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
