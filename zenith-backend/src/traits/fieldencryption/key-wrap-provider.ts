/**
 * @module @zenith/traits/fieldencryption/key-wrap-provider
 *
 * The one place that knows the contract with syncbin's engine-vault (vault_keywrap 0.3.0+, vault 1.3.0+; keyring.check
 * from vault_keywrap 0.4.0, engine-vault 0.3.2). Zenith does no cryptography of its own for sensitive fields: data
 * keys, key wrapping, envelope sealing and blind indexes are operations of two native features loaded over FFI
 * (`@zuccadev-labs/syncbin-ffi`), JSON in and out:
 *
 * | Feature         | Operation       | Arguments                                            | Result                               |
 * | --------------- | --------------- | ---------------------------------------------------- | ------------------------------------ |
 * | `vault_keywrap` | `dek.new`       | `{tenant, keyring}`                                  | `{kid, alg, wrapped, dek}`           |
 * | `vault_keywrap` | `dek.unwrap`    | `{tenant, wrapped, keyring}`                         | `{dek, kid, current}`                |
 * | `vault_keywrap` | `dek.rewrap`    | `{tenant, wrapped, keyring}`                         | `{wrapped, kid}`                     |
 * | `vault_keywrap` | `dek.destroy`   | `{tenant, keyring}`                                  | `{destroyed, kid, immediate}`        |
 * | `vault_keywrap` | `blind`         | `{tenant, field, value, purpose: "zenith", keyring}` | `{mac}`                              |
 * | `vault_keywrap` | `keyring.check` | `{keyring}`                                          | `{provider, feature, version, path}` |
 * | `vault`         | `envelope.seal` | `{key, aad, plaintext}`                              | `"zseal:v1:…"`                       |
 * | `vault`         | `envelope.open` | `{key, previousKeys?, aad, sealed, strict: true}`    | `{value, sealed, current}`           |
 *
 * - `keyring` is `fieldEncryption.keyring` (`{provider, ref}`). `local` keeps the tenant keys in the directory `ref`;
 *   `hashicorp` keeps them in the Transit engine mounted at `ref` of a HashiCorp Vault (the feature
 *   `keyring_hashicorp`, which reads `SYNCBIN_KEYRING_VAULT_ADDR`, `SYNCBIN_KEYRING_VAULT_TOKEN` and
 *   `SYNCBIN_KEYRING_VAULT_NAMESPACE` from the server's environment, or without the first one (0.1.0 only reads these)
 *   `VAULT_ADDR`, `VAULT_TOKEN` or `~/.vault-token`, and `VAULT_NAMESPACE`). It is the only way Zenith names its keys:
 *   no master key (`key`, `keyPath`) and no Vault credential ever goes through Zenith.
 * - `kid` is the tenant's key-encryption key, created by the keyring on first use; `wrapped` is `zwrap:v2:…` (`v1`
 *   and keys stored before still open); `dek` is 64 hex characters, the `key` of `envelope.seal/open`.
 *   `current: false` means: rewrap it (`dek.rewrap`).
 * - `dek.destroy` destroys the tenant's key-encryption key, and with it the key of its blind indexes (derived from
 *   it), so a backup of `_TenantKey` no longer unwraps. It is final: afterwards `dek.unwrap` and `dek.rewrap` fail
 *   with code `invalid`, "tenant key destroyed (<kid>)", and so do `dek.new` and `blind` ("…: pass allowRecreate"):
 *   {@link TenantKeyDestroyedError}. Zenith never passes `allowRecreate`: a shredded tenant does not come back, even
 *   when a database restore brings back its `_TenantKey` rows without the tombstone. `dek.destroy` is idempotent
 *   (`kid: null` when there was none); `immediate: false` would mean the keyring only scheduled it.
 * - A wrapped key presented under another tenant fails with code `invalid` (not `bad_args`), like any wrapped key
 *   that does not open: the caller reads it as undecryptable, never as destroyed.
 * - `blind` is a 16-byte MAC in base64url (22 characters); `tenant`, `field` and `purpose` cannot contain `|`.
 * - `aad`, `plaintext` and `value` are UTF-8 text (Zenith seals JSON); `key` and `previousKeys` are 64 hex
 *   characters. `envelope.open` gets `strict: true`, so a value that is not an envelope fails with `invalid`; an
 *   answer of `sealed: false` is still refused here. Opening never reseals: `current: false` means one of
 *   `previousKeys` opened it, and this adapter seals it again under `key` with `envelope.seal`.
 * - `keyring.check` (vault_keywrap 0.4.0+) finds and loads the keyring's connector (`keyring_<provider>`, from the
 *   first of `SYNCBIN_KEYRING_DIR`, `SYNCBIN_LIB_DIR` and vault_keywrap's own folder whose `features.json` lists it,
 *   sha256 checked) and checks that it answers `kek.wrap`, `kek.unwrap`, `kek.destroy` and `kek.mac`, without
 *   touching a key. `local` loads nothing (`path: null`). A connector that is not installed fails with `bad_args`,
 *   "the keyring provider `<p>` is not installed: …"; a broken one with `external`. An older vault_keywrap answers
 *   `unknown_operation`: {@link KeyWrapProvider.checkKeyring} returns null and the boot only warns.
 *
 * If syncbin renames an operation or a field, this file is the only one that changes.
 */
import { type Feature, findInstalled } from "@zuccadev-labs/syncbin-ffi";
import { openPinnedFeature } from "../../core/native-feature.ts";
import { sha256Hex, toHex } from "../../core/crypto.ts";

/** A data key for one tenant, as the keyring issues it: the raw key (only in memory) and its wrapped form. */
export interface NewDataKey {
  /** The key-encryption key that wraps it. */
  readonly kid: string;
  /** How it is wrapped (`aes256gcm-wrap`). */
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
  /** False when it is not wrapped the current way: rewrap it. */
  readonly current: boolean;
}

/** What `dek.destroy` answers. */
export interface DestroyedTenant {
  readonly destroyed: true;
  /** The key-encryption key destroyed (an id, never key material); null when the tenant had none (already gone). */
  readonly kid: string | null;
  /** False when the keyring only scheduled the destruction: until then the key still exists. */
  readonly immediate: boolean;
}

/**
 * The keyring destroyed this tenant's keys (`dek.destroy`): `dek.unwrap` and `dek.rewrap` cannot open its data keys,
 * and `dek.new` and `blind` refuse it. Its values read as erased and its writes are 119, like a shredded tenant's.
 */
export class TenantKeyDestroyedError extends Error {
  constructor() {
    super("tenant key destroyed");
    this.name = "TenantKeyDestroyedError";
  }
}

/**
 * Whether an error of engine-vault is "tenant key destroyed" (code `invalid`): from `dek.unwrap` and `dek.rewrap`,
 * "tenant key destroyed (<kid>)"; from `dek.new` and `blind`, the same followed by ": pass allowRecreate…".
 */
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

/** What `keyring.check` answers: which connector serves the keyring. Never a secret. */
export interface KeyringCheck {
  readonly provider: string;
  /** The connector's feature (`keyring_<provider>`), or `vault_keywrap` for `local`, which is built in. */
  readonly feature: string;
  /** The version the connector's `info` gives. */
  readonly version: string;
  /** The library loaded, after its sha256 matched its features.json; null for `local`. */
  readonly path: string | null;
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
   * Destroys the tenant's key-encryption key in the keyring (and the blind-index key derived from it):
   * crypto-shredding that reaches backups of `_TenantKey`.
   */
  destroyTenant(tenant: string): Promise<DestroyedTenant>;
  /**
   * Checks the configured keyring without touching a key (`keyring.check`): throws, with engine-vault's message, when
   * its connector is missing or broken; null when the loaded vault_keywrap is older and has no such operation.
   */
  checkKeyring?(): Promise<KeyringCheck | null>;
  /** A deterministic MAC of `value` (blind index), keyed per tenant by the keyring. */
  blind(tenant: string, field: string, value: string): Promise<string>;
  /** Seals `plaintext` (UTF-8) under `key`, bound to `aad` (UTF-8): a `zseal:v1:` string. */
  seal(key: Uint8Array, aad: Uint8Array, plaintext: Uint8Array): Promise<string>;
  /** Opens a sealed value; fails when the key, the AAD or the value do not match. */
  open(
    key: Uint8Array,
    aad: Uint8Array,
    sealed: string,
    previousKeys?: Uint8Array[],
  ): Promise<OpenedValue>;
}

/**
 * Where the keyring keeps the tenants' key-encryption keys: `fieldEncryption.keyring`, a reference, never key
 * material or a credential.
 *
 * - `local`: `ref` is a directory, created 0700, with `master.key` (0600) created on first use, or the master in
 *   `$SYNCBIN_KEYRING_MASTER` (64 hex) of the server's environment.
 * - `hashicorp`: `ref` is the mount path of a Transit engine (e.g. `transit`). The connector (keyring_hashicorp 0.1.1+)
 *   reads `SYNCBIN_KEYRING_VAULT_ADDR`, `SYNCBIN_KEYRING_VAULT_TOKEN` (required with the address) and
 *   `SYNCBIN_KEYRING_VAULT_NAMESPACE` from the server's environment; without `SYNCBIN_KEYRING_VAULT_ADDR`, `VAULT_ADDR`,
 *   `VAULT_TOKEN` (or `~/.vault-token`) and `VAULT_NAMESPACE`. It never mixes the two sets. The first set keeps the
 *   keyring apart from Zenith's own Vault plugin, which reads `VAULT_ADDR`.
 */
export interface KeyringRef {
  readonly provider: KeyringProvider;
  readonly ref: string;
}

/** The keyring providers Zenith accepts. */
export const KEYRING_PROVIDERS = ["local", "hashicorp"] as const;
export type KeyringProvider = typeof KEYRING_PROVIDERS[number];

/** Fields that would carry a master key: Zenith never holds or passes one. */
const MASTER_FIELDS = ["key", "keyPath", "previousKeys", "previousKeyPaths", "master", "masterKey"];

/** `fieldEncryption.keyring`, checked: throws, with the reason, when it is missing or malformed. */
export function keyringOf(v: unknown): KeyringRef {
  const hint =
    'set fieldEncryption.keyring, e.g. { provider: "local", ref: "/var/lib/zenith/keyring" } ' +
    'or { provider: "hashicorp", ref: "transit" }';
  if (v === undefined || v === null) throw new Error(`fieldEncryption: no keyring: ${hint}.`);
  if (typeof v !== "object" || Array.isArray(v)) {
    throw new Error(`fieldEncryption.keyring must be an object: ${hint}.`);
  }
  const k = v as Record<string, unknown>;
  const master = MASTER_FIELDS.filter((f) => f in k);
  if (master.length) {
    throw new Error(
      `fieldEncryption.keyring cannot carry ${
        master.join(", ")
      }: Zenith never holds a master key ` +
        `(the keyring keeps it; for local, in its directory or $SYNCBIN_KEYRING_MASTER).`,
    );
  }
  if (
    typeof k.provider !== "string" ||
    !(KEYRING_PROVIDERS as readonly string[]).includes(k.provider)
  ) {
    throw new Error(
      `fieldEncryption.keyring.provider must be ${KEYRING_PROVIDERS.join(" or ")}: ${hint}.`,
    );
  }
  if (typeof k.ref !== "string" || !k.ref.trim()) {
    throw new Error(`fieldEncryption.keyring.ref must say where the keyring is: ${hint}.`);
  }
  const extra = Object.keys(k).filter((f) => f !== "provider" && f !== "ref");
  if (extra.length) {
    throw new Error(
      `fieldEncryption.keyring takes only provider and ref, not ${extra.join(", ")}: ` +
        `credentials never go in Zenith's config (hashicorp reads SYNCBIN_KEYRING_VAULT_ADDR, ` +
        `SYNCBIN_KEYRING_VAULT_TOKEN and SYNCBIN_KEYRING_VAULT_NAMESPACE, or VAULT_ADDR, VAULT_TOKEN or ` +
        `~/.vault-token and VAULT_NAMESPACE, from the server's environment).`,
    );
  }
  return { provider: k.provider as KeyringProvider, ref: k.ref };
}

/** The feature that issues, wraps and unwraps data keys, destroys tenant keys and computes blind indexes. */
export const KEYWRAP_FEATURE = "vault_keywrap";
/** The feature that seals and opens values. */
export const VAULT_FEATURE = "vault";
/** `purpose` of every blind index Zenith asks for: separates them from other users of the same keyring. */
export const BLIND_PURPOSE = "zenith";

/** The operation of `vault_keywrap` that destroys a tenant's keys in the keyring. */
export const DESTROY_OPERATION = "dek.destroy";

/** The operation of `vault_keywrap` that checks a keyring's connector at boot (vault_keywrap 0.4.0+). */
export const CHECK_OPERATION = "keyring.check";

/** The operations each feature must offer, as its `info` lists them: without one, the boot stops. */
export const REQUIRED_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  [KEYWRAP_FEATURE]: ["dek.new", "dek.unwrap", "dek.rewrap", DESTROY_OPERATION, "blind"],
  [VAULT_FEATURE]: ["envelope.seal", "envelope.open"],
};

/** The part of a loaded feature this adapter uses (a `Feature` of syncbin-ffi, or a stand-in in tests). */
export type FeatureCalls = Pick<Feature, "call" | "callAsync">;

const enc = new TextEncoder();
const utf8 = new TextDecoder("utf-8", { fatal: true });

const str = (v: unknown, what: string): string => {
  if (typeof v !== "string" || !v) throw new Error(`engine-vault answered without ${what}`);
  return v;
};
const HEX_KEY = /^[0-9a-f]{64}$/;
/** A 32-byte key from its 64 hex characters. */
const keyBytes = (v: unknown, what: string): Uint8Array => {
  const hex = str(v, what);
  if (!HEX_KEY.test(hex)) throw new Error(`engine-vault answered a malformed ${what}`);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};
/** `blind` refuses `|` in these: say which one, before the call. */
const noPipe = (v: string, what: string) => {
  if (v.includes("|")) {
    throw new Error(`fieldEncryption: a blind index ${what} cannot contain "|" (${what}: ${v})`);
  }
};
const destroyedOr = (e: unknown): never => {
  if (isTenantKeyDestroyed(e)) throw new TenantKeyDestroyedError();
  throw e;
};

/** The provider over two loaded features, `vault_keywrap` and `vault`, and the keyring every key call names. */
export function syncbinKeyWrapProvider(
  features: { keywrap: FeatureCalls; vault: FeatureCalls; keyring: KeyringRef },
): KeyWrapProvider {
  const { keywrap, vault } = features;
  const keyring = keyringOf(features.keyring);
  // Key operations may reach a remote keyring: off the event loop.
  const kw = (op: string, args: Record<string, unknown>) =>
    keywrap.callAsync<Record<string, unknown>>(op, { ...args, keyring });
  // Pure computation in memory: a synchronous call is cheaper than a trip to the worker pool.
  const sealWith = (key: string, aad: string, plaintext: string): string =>
    str(vault.call<unknown>("envelope.seal", { key, aad, plaintext }), "the sealed value");

  return {
    name: "syncbin engine-vault",
    async newDek(tenant) {
      // Never `allowRecreate`: a destroyed tenant stays destroyed.
      const r = await kw("dek.new", { tenant }).catch(destroyedOr);
      return {
        kid: str(r?.kid, "kid"),
        alg: str(r?.alg, "alg"),
        wrapped: str(r?.wrapped, "wrapped"),
        dek: keyBytes(r?.dek, "dek"),
      };
    },
    async unwrapDek(tenant, wrapped) {
      const r = await kw("dek.unwrap", { tenant, wrapped }).catch(destroyedOr);
      return {
        dek: keyBytes(r?.dek, "dek"),
        kid: str(r?.kid, "kid"),
        current: r?.current !== false,
      };
    },
    async rewrapDek(tenant, wrapped) {
      const r = await kw("dek.rewrap", { tenant, wrapped }).catch(destroyedOr);
      return { wrapped: str(r?.wrapped, "wrapped"), kid: str(r?.kid, "kid") };
    },
    async destroyTenant(tenant) {
      const r = await kw(DESTROY_OPERATION, { tenant });
      if (r?.destroyed !== true) throw new Error("engine-vault did not destroy the tenant key");
      return {
        destroyed: true,
        kid: typeof r.kid === "string" ? r.kid : null,
        immediate: r.immediate !== false,
      };
    },
    async checkKeyring() {
      let r: Record<string, unknown>;
      try {
        r = await keywrap.callAsync<Record<string, unknown>>(CHECK_OPERATION, { keyring });
      } catch (e) {
        // vault_keywrap before 0.4.0 (engine-vault before 0.3.2): nothing to check with.
        if ((e as { code?: unknown })?.code === "unknown_operation") return null;
        throw new Error(
          `fieldEncryption: the ${keyring.provider} keyring failed engine-vault's ${CHECK_OPERATION}: ` +
            `${e instanceof Error ? e.message : e}. ` +
            (keyring.provider === "local"
              ? ""
              : `Put libzutool_keyring_${keyring.provider} and engine-vault's ` +
                `features.json (which pins its sha256) next to libzutool_vault_keywrap ` +
                `(fieldEncryption.libDir or SYNCBIN_LIB_DIR) or in SYNCBIN_KEYRING_DIR; `) +
            `sensitive fields are never stored in plaintext instead.`,
        );
      }
      return {
        provider: str(r?.provider, "provider"),
        feature: str(r?.feature, "feature"),
        version: str(r?.version, "version"),
        path: typeof r?.path === "string" && r.path ? r.path : null,
      };
    },
    async blind(tenant, field, value) {
      noPipe(tenant, "tenant");
      noPipe(field, "field");
      const r = await kw("blind", { tenant, field, value, purpose: BLIND_PURPOSE })
        .catch(destroyedOr);
      return str(r?.mac, "mac");
    },
    // async: a failure is a rejection, never a synchronous throw.
    // deno-lint-ignore require-await
    async seal(key, aad, plaintext) {
      return sealWith(toHex(key), utf8.decode(aad), utf8.decode(plaintext));
    },
    // deno-lint-ignore require-await
    async open(key, aad, sealed, previousKeys) {
      const hexKey = toHex(key);
      const text = utf8.decode(aad);
      const r = vault.call<Record<string, unknown>>("envelope.open", {
        key: hexKey,
        ...(previousKeys?.length ? { previousKeys: previousKeys.map((k) => toHex(k)) } : {}),
        aad: text,
        sealed,
        // A value that is not an envelope fails with `invalid` instead of coming back as plaintext.
        strict: true,
      });
      // Defence in depth: should an answer still say `sealed: false`, it is never taken as a sealed value.
      if (r?.sealed !== true) throw new Error("engine-vault: not a sealed value");
      if (typeof r.value !== "string") throw new Error("engine-vault answered without value");
      const current = r.current !== false;
      return {
        value: enc.encode(r.value),
        sealed: current ? sealed : sealWith(hexKey, text, r.value),
        current,
      };
    },
  };
}

/** Where the features are loaded from, and the keyring. */
export interface KeyWrapLoadOptions {
  /** Directory holding `libzutool_vault_keywrap` and `libzutool_vault` (default `$SYNCBIN_LIB_DIR`). */
  readonly libDir?: string;
  /**
   * Load them from the engines syncbin installed (`~/.syncbin/engines/<engine>/features/features.json`), each
   * library checked against the sha256 its manifest pins. `true` takes the first engine that ships each feature.
   */
  readonly installed?: boolean | { readonly engine?: string; readonly enginesDir?: string };
  /** The keyring every key operation names (required). */
  readonly keyring?: unknown;
}

/** Opens one feature and checks that it offers the operations this adapter calls. */
async function loadFeature(id: string, opts: KeyWrapLoadOptions): Promise<Feature> {
  let feature: Feature;
  if (opts.installed) {
    const where = typeof opts.installed === "object" ? opts.installed : {};
    const found = await findInstalled(id, where);
    const digest = await sha256Hex(await Deno.readFile(found.path));
    if (digest !== found.sha256) {
      throw new Error(`${found.path}: sha256 does not match the one its manifest pins; not loaded`);
    }
    feature = openPinnedFeature(id, { path: found.path });
  } else {
    feature = openPinnedFeature(id, opts.libDir ? { dir: opts.libDir } : {});
  }
  const offered = new Set(feature.info().operations.map((o) => o.name));
  const missing = REQUIRED_OPERATIONS[id].filter((op) => !offered.has(op));
  if (missing.length) {
    feature.close();
    throw new Error(`feature ${id} lacks ${missing.join(", ")}: update syncbin's engine-vault`);
  }
  return feature;
}

/**
 * The provider over the installed features. Throws, with the reason, when the keyring is missing, either library
 * is missing, does not match its manifest or lacks an operation (`dek.destroy` included): the boot stops instead of
 * storing sensitive fields in plaintext.
 */
export async function loadSyncbinKeyWrapProvider(
  opts: KeyWrapLoadOptions = {},
): Promise<KeyWrapProvider> {
  const keyring = keyringOf(opts.keyring);
  try {
    const keywrap = await loadFeature(KEYWRAP_FEATURE, opts);
    const vault = await loadFeature(VAULT_FEATURE, opts);
    return syncbinKeyWrapProvider({ keywrap, vault, keyring });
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
