/**
 * Tipos del sistema de firma de plugins.
 *
 * El modelo sigue una cadena de confianza similar a la de npm/GitHub:
 *
 *   Author (hybrid keypair, ML-DSA-65 and Ed25519; or Ed25519 alone)
 *     └─> firma PluginManifest
 *            └─> backend verifica con TrustStore (TOFU)
 *
 * Ver ADR-004-plugin-signing.md para el threat model completo.
 */

/** Manifest format version; bumped when the structure changes. */
export const MANIFEST_VERSION = "1.0" as const;

/** The signature algorithms: Ed25519 (RFC 8032), and ML-DSA-65 with Ed25519 (RFC 10073, post-quantum). */
export type SignatureAlgorithm = "Ed25519" | "mldsa65-ed25519";

/** Permissions a plugin may request; the same set as API key scopes. */
export type PluginPermission =
  | "data:read"
  | "data:write"
  | "users:read"
  | "users:write"
  | "files:read"
  | "files:write"
  | "functions:invoke"
  | "analytics:read"
  | "webhooks:read"
  | "webhooks:write";

/** The plugin's author. */
export interface PluginAuthor {
  /** Unique, stable id (e.g. "acme-corp"): lowercase letters, digits and hyphens. */
  readonly id: string;
  /** Id of the public key in the author's keyring. */
  readonly keyId: string;
  /** Contact e-mail (optional, not covered cryptographically). */
  readonly contact?: string;
}

/** The plugin part of the manifest: what is signed. */
export interface PluginArtifact {
  /** File name of the plugin (e.g. "crm.plugin.ts"). */
  readonly name: string;
  /** The plugin's semver version. */
  readonly version: string;
  /** SHA-256 of the file contents, in hex. */
  readonly sha256: string;
  /** File size in bytes. */
  readonly size: number;
  /** Permissions required; the backend refuses the plugin when the API key scope does not cover them. */
  readonly permissions: readonly PluginPermission[];
  /** The author. */
  readonly author: PluginAuthor;
}

/** The cryptographic signature. */
export interface PluginSignature {
  /** Algorithm used. */
  readonly alg: SignatureAlgorithm;
  /** Id of the signing key; must match `PluginAuthor.keyId`. */
  readonly keyId: string;
  /** The signature: base64 for Ed25519 (64 bytes, 88 chars), base64url for the hybrid. */
  readonly value: string;
  /** ISO 8601 time of signing. Not used to validate (no clock skew), only for auditing. */
  readonly signedAt: string;
}

/**
 * A complete signed manifest.
 *
 * On disk (`<plugin-file>.manifest.json`):
 * ```json
 * {
 *   "manifestVersion": "1.0",
 *   "plugin": { ... },
 *   "signature": { ... }
 * }
 * ```
 */
export interface SignedPluginManifest {
  /** Manifest format version; always {@link MANIFEST_VERSION}. */
  readonly manifestVersion: typeof MANIFEST_VERSION;
  /** The signed artifact: its canonical JSON is exactly what `signature` covers. */
  readonly plugin: PluginArtifact;
  /** Signature of the canonical JSON of `plugin`. */
  readonly signature: PluginSignature;
}

/** An entry of the trust store. */
export interface TrustedAuthorKey {
  /** Key id, as `<author-id>-ed25519-<fingerprint-short>` or `<author-id>-mldsa65-ed25519-<fingerprint-short>`. */
  readonly keyId: string;
  /** Public key: base64 SPKI for Ed25519, `mldsa65-ed25519.<base64url>` for the hybrid. */
  readonly publicKey: string;
  /** Its algorithm: the only one a signature of this key may have. */
  readonly alg: SignatureAlgorithm;
  /** ISO 8601 time the key was added to the trust store. */
  readonly addedAt: string;
  /** Who added it: "user" (by hand), "root" (signed by root) or "tofu" (approved on first use). */
  readonly addedBy: "user" | "root" | "tofu";
  /** A human label for the key (e.g. "acme-corp prod key 2024"). */
  readonly label?: string;
  /** Whether the key is revoked. A revoked key still verifies earlier signatures in audit mode, never new ones. */
  readonly revokedAt?: string;
  /** Why the key was revoked. */
  readonly revokedReason?: string;
}

/** A complete trust store. */
export interface TrustStore {
  /** Trust store file format version. */
  readonly version: "1.0";
  /** Author keys trusted to sign plugins, including revoked ones kept for auditing. */
  readonly keys: TrustedAuthorKey[];
}

/** The outcome of a verification. */
export type VerificationResult =
  | { readonly ok: true; readonly keyId: string; readonly author: string }
  | {
    readonly ok: false;
    readonly reason: VerificationFailure;
    readonly detail?: string;
  };

/** Why a verification failed; each reason is a code that can be logged or alerted on. */
export type VerificationFailure =
  | "manifest_version_unsupported"
  | "manifest_malformed"
  | "signature_alg_unsupported"
  | "signature_missing"
  | "signature_value_malformed"
  | "signature_invalid"
  | "keyid_mismatch"
  | "key_not_trusted"
  | "key_revoked"
  | "plugin_name_mismatch"
  | "plugin_sha256_mismatch"
  | "plugin_size_mismatch";

/** Options of {@link verifyPlugin}. */
export interface VerifyOptions {
  /** Path of the plugin file; it is hashed again to check `sha256`. */
  readonly pluginPath: string;
  /** The signed manifest, parsed. */
  readonly manifest: SignedPluginManifest;
  /** The trust store to check the key against. */
  readonly trust: TrustStore;
  /** When true, a revoked key still verifies (audit mode). Default false. */
  readonly allowRevoked?: boolean;
}
