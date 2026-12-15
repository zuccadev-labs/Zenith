/**
 * @module @zenith/traits/fieldencryption/key-wrap-provider
 *
 * The one place that knows the contract with syncbin's engine-vault. Zenith does no cryptography of its own for
 * sensitive fields: data keys, key wrapping, envelope sealing and blind indexes are operations of two native
 * features loaded over FFI (`@zuccadev-labs/syncbin-ffi`), JSON in and out, binary values as base64url:
 *
 * | Feature         | Operation        | Arguments                                   | Result                          |
 * | --------------- | ---------------- | ------------------------------------------- | ------------------------------- |
 * | `vault_keywrap` | `dek.new`        | `{tenant}`                                  | `{kid, alg, wrapped, dek}`      |
 * | `vault_keywrap` | `dek.unwrap`     | `{tenant, wrapped}`                         | `{dek, kid, current}`           |
 * | `vault_keywrap` | `dek.rewrap`     | `{tenant, wrapped}`                         | `{wrapped, kid}`                |
 * | `vault_keywrap` | `blind`          | `{tenant, field, value, purpose: "zenith"}` | `{mac}`                         |
 * | `vault_keywrap` | `dek.destroy`    | `{tenant, keyring?}` (optional operation)   | `{destroyed, kid, pendingUntil?}` |
 * | `vault`         | `envelope.seal`  | `{key, aad, plaintext}`                     | `"zseal:v1:…"`                  |
 * | `vault`         | `envelope.open`  | `{key, previousKeys?, aad, sealed}`         | `{value, sealed, current}`      |
 *
 * `kid` and `alg` of a data key name the key-encryption key that wraps it (`aes256gcm-wrap`, or `x25519-mlkem768`,
 * whose private half never leaves the keyring); `current: false` means that key was rotated and the data key must be
 * rewrapped. Which keyring holds the key-encryption key (Vault, a cloud KMS…) is syncbin's `keyring_*` connectors'
 * business, configured on the syncbin side. `envelope.open` with `previousKeys` opens a value sealed under any of
 * them and answers it sealed again under `key` (`current: false`).
 *
 * `dek.destroy` is optional (in `info().operations` only when a keyring is configured): it destroys what the keyring
 * keeps for one tenant (a per-tenant key-encryption key, its blind-index key), so a backup of `_TenantKey` can no
 * longer be unwrapped. `pendingUntil` says the keyring only scheduled it (a cloud KMS waits 7 to 30 days). Afterwards
 * `dek.unwrap` for that tenant fails with code `invalid`, "tenant key destroyed": {@link TenantKeyDestroyedError}.
 * `keyring` is passed as configured (`fieldEncryption.keyring`), opaque to Zenith. Without the operation, the wrapped
 * data keys of a shredded tenant that survive in a backup still open with the master key.
 *
 * If syncbin renames an operation or a field, this file is the only one that changes.
 */
import { type Feature, findInstalled, openFeature } from "@zuccadev-labs/syncbin-ffi";
import { fromBase64Url, sha256Hex, toBase64Url } from "../../core/crypto.ts";

/** A data key for one tenant, as the keyring issues it: the raw key (only in memory) and its wrapped form. */
export interface NewDataKey {
  /** The key-encryption key that wraps it. */
  readonly kid: string;
  /** How it is wrapped: `aes256gcm-wrap` or `x25519-mlkem768`. */
  readonly alg: string;
  /** The wrapped key, opaque: the only form that is stored. */
  readonly wrapped: string;
  /** The raw key. Zeroize it when done. */
  readonly dek: Uint8Array;
}

/** A data key unwrapped by the keyring. */
export interface UnwrappedDataKey {
  readonly dek: Uint8Array;
  readonly kid: string;
  /** False when the key-encryption key that wraps it was rotated: rewrap it. */
  readonly current: boolean;
}

/** What `dek.destroy` answers. */
export interface DestroyedTenant {
  readonly destroyed: boolean;
  /** The key-encryption key destroyed (an id, never key material). */
  readonly kid?: string;
  /** Set when the keyring only scheduled the destruction (ISO date): until then the key still exists. */
  readonly pendingUntil?: string;
}

/** `dek.unwrap` of a tenant whose keyring keys were destroyed: its values read as erased, like a shredded tenant's. */
export class TenantKeyDestroyedError extends Error {
  constructor() {
    super("tenant key destroyed");
    this.name = "TenantKeyDestroyedError";
  }
}

/** Whether an error of engine-vault is "tenant key destroyed" (code `invalid`). */
export function isTenantKeyDestroyed(e: unknown): boolean {
  if (e instanceof TenantKeyDestroyedError) return true;
  const err = e as { code?: unknown; message?: unknown };
  return /tenant key destroyed/i.test(String(err?.message ?? "")) &&
    (err?.code === undefined || err.code === "invalid");
}

/** What `envelope.open` answers. */
export interface OpenedValue {
  readonly value: Uint8Array;
  /** The value sealed under `key` (a new sealing when it was opened with one of `previousKeys`). */
  readonly sealed: string;
  /** False when it was sealed under one of `previousKeys`. */
  readonly current: boolean;
}

/** The key-wrapping and sealing operations Zenith's field encryption needs. */
export interface KeyWrapProvider {
  /** For the status route and the logs: never a secret. */
  readonly name: string;
  /** True only for the test double: the piece refuses it in production mode. */
  readonly testOnly?: boolean;
  newDek(tenant: string): Promise<NewDataKey>;
  unwrapDek(tenant: string, wrapped: string): Promise<UnwrappedDataKey>;
  rewrapDek(tenant: string, wrapped: string): Promise<{ wrapped: string; kid: string }>;
  /**
   * Destroys what the keyring keeps for `tenant` (a per-tenant key-encryption key, its blind-index key): crypto-shredding
   * that reaches backups of `_TenantKey`. Absent when the keyring does not offer it (`dek.destroy`).
   */
  destroyTenant?(tenant: string): Promise<DestroyedTenant>;
  /** A deterministic MAC of `value` (blind index), keyed per tenant by the keyring. */
  blind(tenant: string, field: string, value: string): Promise<string>;
  /** Seals `plaintext` under `key`, bound to `aad`: a `zseal:v1:` string. */
  seal(key: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<string>;
  /** Opens a sealed value; fails when the key, the AAD or the value do not match. */
  open(
    key: Uint8Array,
    aad: Uint8Array,
    sealed: string,
    previousKeys?: Uint8Array[],
  ): Promise<OpenedValue>;
}

/** The feature that issues, wraps and unwraps data keys and computes blind indexes. */
export const KEYWRAP_FEATURE = "vault_keywrap";
/** The feature that seals and opens values. */
export const VAULT_FEATURE = "vault";
/** `purpose` of every blind index Zenith asks for: separates them from other users of the same keyring. */
export const BLIND_PURPOSE = "zenith";

/** The optional operation of `vault_keywrap` that destroys a tenant's keys in the keyring. */
export const DESTROY_OPERATION = "dek.destroy";

/** The operations each feature must offer, as its `info` lists them. */
export const REQUIRED_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  [KEYWRAP_FEATURE]: ["dek.new", "dek.unwrap", "dek.rewrap", "blind"],
  [VAULT_FEATURE]: ["envelope.seal", "envelope.open"],
};

/** The part of a loaded feature this adapter uses (a `Feature` of syncbin-ffi, or a stand-in in tests). */
export type FeatureCalls = Pick<Feature, "call" | "callAsync">;

const b64 = (bytes: Uint8Array) => toBase64Url(bytes);
const str = (v: unknown, what: string): string => {
  if (typeof v !== "string" || !v) throw new Error(`engine-vault answered without ${what}`);
  return v;
};

/**
 * The provider over two loaded features: `vault_keywrap` and `vault`. `destroy` says whether `vault_keywrap` offers
 * `dek.destroy` (its `info().operations`); only then has the provider `destroyTenant`.
 */
export function syncbinKeyWrapProvider(
  features: {
    keywrap: FeatureCalls;
    vault: FeatureCalls;
    destroy?: boolean;
    /** `keyring` of `dek.destroy`, as configured: opaque here (its shape is syncbin's). */
    keyring?: unknown;
  },
): KeyWrapProvider {
  const { keywrap, vault } = features;
  const destroy = features.destroy === true
    ? {
      async destroyTenant(tenant: string): Promise<DestroyedTenant> {
        const r = await keywrap.callAsync<Record<string, unknown>>(DESTROY_OPERATION, {
          tenant,
          ...(features.keyring !== undefined ? { keyring: features.keyring } : {}),
        });
        if (r?.destroyed !== true) throw new Error("engine-vault did not destroy the tenant key");
        return {
          destroyed: true,
          ...(typeof r.kid === "string" ? { kid: r.kid } : {}),
          ...(typeof r.pendingUntil === "string" ? { pendingUntil: r.pendingUntil } : {}),
        };
      },
    }
    : {};
  return {
    name: "syncbin engine-vault",
    ...destroy,
    async newDek(tenant) {
      // Key operations may reach a remote keyring (Vault, a KMS): off the event loop.
      const r = await keywrap.callAsync<Record<string, unknown>>("dek.new", { tenant });
      return {
        kid: str(r?.kid, "kid"),
        alg: str(r?.alg, "alg"),
        wrapped: str(r?.wrapped, "wrapped"),
        dek: fromBase64Url(str(r?.dek, "dek")),
      };
    },
    async unwrapDek(tenant, wrapped) {
      let r: Record<string, unknown>;
      try {
        r = await keywrap.callAsync<Record<string, unknown>>("dek.unwrap", { tenant, wrapped });
      } catch (e) {
        if (isTenantKeyDestroyed(e)) throw new TenantKeyDestroyedError();
        throw e;
      }
      return {
        dek: fromBase64Url(str(r?.dek, "dek")),
        kid: str(r?.kid, "kid"),
        current: r?.current !== false,
      };
    },
    async rewrapDek(tenant, wrapped) {
      const r = await keywrap.callAsync<Record<string, unknown>>("dek.rewrap", { tenant, wrapped });
      return { wrapped: str(r?.wrapped, "wrapped"), kid: str(r?.kid, "kid") };
    },
    async blind(tenant, field, value) {
      const r = await keywrap.callAsync<Record<string, unknown>>("blind", {
        tenant,
        field,
        value,
        purpose: BLIND_PURPOSE,
      });
      return str(r?.mac, "mac");
    },
    seal(key, aad, plaintext) {
      // Pure computation in memory: a synchronous call is cheaper than a trip to the worker pool.
      const sealed = vault.call<unknown>("envelope.seal", {
        key: b64(key),
        aad: b64(aad),
        plaintext: b64(plaintext),
      });
      return Promise.resolve(str(sealed, "the sealed value"));
    },
    open(key, aad, sealed, previousKeys) {
      const r = vault.call<Record<string, unknown>>("envelope.open", {
        key: b64(key),
        ...(previousKeys?.length ? { previousKeys: previousKeys.map(b64) } : {}),
        aad: b64(aad),
        sealed,
      });
      return Promise.resolve({
        value: fromBase64Url(str(r?.value, "value")),
        sealed: str(r?.sealed, "sealed"),
        current: r?.current !== false,
      });
    },
  };
}

/** Where the features are loaded from. */
export interface KeyWrapLoadOptions {
  /** Directory holding `libzutool_vault_keywrap` and `libzutool_vault` (default `$SYNCBIN_LIB_DIR`). */
  readonly libDir?: string;
  /**
   * Load them from the engines syncbin installed (`~/.syncbin/engines/<engine>/features/features.json`), each
   * library checked against the sha256 its manifest pins. `true` takes the first engine that ships each feature.
   */
  readonly installed?: boolean | { readonly engine?: string; readonly enginesDir?: string };
  /** The keyring `dek.destroy` acts on, passed through as it is (its shape is syncbin's). */
  readonly keyring?: unknown;
}

/** Opens one feature and checks that it offers the operations this adapter calls. */
async function loadFeature(
  id: string,
  opts: KeyWrapLoadOptions,
): Promise<{ feature: Feature; offered: Set<string> }> {
  let feature: Feature;
  if (opts.installed) {
    const where = typeof opts.installed === "object" ? opts.installed : {};
    const found = await findInstalled(id, where);
    const digest = await sha256Hex(await Deno.readFile(found.path));
    if (digest !== found.sha256) {
      throw new Error(`${found.path}: sha256 does not match the one its manifest pins; not loaded`);
    }
    feature = openFeature(id, { path: found.path });
  } else {
    feature = openFeature(id, opts.libDir ? { dir: opts.libDir } : {});
  }
  const offered = new Set(feature.info().operations.map((o) => o.name));
  const missing = REQUIRED_OPERATIONS[id].filter((op) => !offered.has(op));
  if (missing.length) {
    feature.close();
    throw new Error(`feature ${id} lacks ${missing.join(", ")}: update syncbin's engine-vault`);
  }
  return { feature, offered };
}

/**
 * The provider over the installed features. Throws, with the reason, when either library is missing, does not
 * match its manifest or lacks an operation: the boot stops instead of storing sensitive fields in plaintext.
 */
export async function loadSyncbinKeyWrapProvider(
  opts: KeyWrapLoadOptions = {},
): Promise<KeyWrapProvider> {
  try {
    const keywrap = await loadFeature(KEYWRAP_FEATURE, opts);
    const vault = await loadFeature(VAULT_FEATURE, opts);
    return syncbinKeyWrapProvider({
      keywrap: keywrap.feature,
      vault: vault.feature,
      destroy: keywrap.offered.has(DESTROY_OPERATION),
      ...(opts.keyring !== undefined ? { keyring: opts.keyring } : {}),
    });
  } catch (e) {
    throw new Error(
      `fieldEncryption: cannot load syncbin's engine-vault features (${KEYWRAP_FEATURE}, ${VAULT_FEATURE}): ` +
        `${
          e instanceof Error ? e.message : e
        }. Install them with syncbin or set fieldEncryption.libDir ` +
        `(or SYNCBIN_LIB_DIR); sensitive fields are never stored in plaintext instead.`,
    );
  }
}
