/**
 * TEST ONLY. An in-memory stand-in for syncbin's engine-vault features (`vault_keywrap` 0.4.0 and `vault` 1.3.1)
 * that speaks their wire contract (JSON in and out, the same shapes and error codes), wrapped by the real adapter of
 * src/traits/fieldencryption/key-wrap-provider.ts, so the tests exercise it too. It is marked `testOnly`, so the
 * fieldEncryption piece refuses it in production mode; nothing under src/ imports it.
 *
 * What it imitates: a `local` keyring with one key-encryption key (KEK) per tenant, created on first use; `wrapped`
 * as `zwrap:v2:aes256gcm-wrap:<kid>:…`; `dek` as 64 hex; `dek.destroy` dropping the tenant's KEK (and the blind key
 * derived from it), after which `dek.unwrap` and `dek.rewrap` fail with code `invalid`, "tenant key destroyed
 * (<kid>)", and `dek.new` and `blind` too unless `allowRecreate` (which Zenith never sends: `recreated` counts it);
 * a wrapped key of another tenant fails with `invalid`; `blind` as a 22-character base64url MAC keyed by the tenant's
 * KEK; `envelope.seal/open` over UTF-8 `aad` and `plaintext`, `strict` refusing a value that is not an envelope.
 * `rotateKek()` gives every tenant a new KEK (the real `local` keyring has no rotation yet) to exercise the rewrap
 * path; the blind key stays the one derived from the tenant's first KEK.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { SyncbinError } from "@zuccadev-labs/syncbin-ffi";
import {
  type FeatureCalls,
  type KeyringRef,
  type KeyWrapProvider,
  syncbinKeyWrapProvider,
} from "../../src/traits/fieldencryption/key-wrap-provider.ts";

/** The keyring the tests configure: the double never touches it. */
export const TEST_KEYRING: KeyringRef = { provider: "local", ref: "test-keyring" };

export interface KeyWrapDouble extends KeyWrapProvider {
  /** Gives every tenant a new key-encryption key: data keys wrapped before answer `current: false`. */
  rotateKek(): void;
  /** Every plaintext the double sealed (to prove nothing else reaches the database). */
  readonly sealed: string[];
  readonly calls: Record<string, number>;
  /** How many calls carried `allowRecreate` (Zenith must never send it). */
  readonly recreated: () => number;
}

type Args = Record<string, any>;

const b64url = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (s: string) => Uint8Array.from(s.match(/../g)!.map((h) => parseInt(h, 16)));

function gcmSeal(key: Uint8Array, data: Uint8Array, aad: Uint8Array): [Uint8Array, Uint8Array] {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(aad);
  const ct = new Uint8Array([...c.update(data), ...c.final(), ...c.getAuthTag()]);
  return [new Uint8Array(iv), ct];
}

function gcmOpen(key: Uint8Array, iv: Uint8Array, ct: Uint8Array, aad: Uint8Array): Uint8Array {
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAAD(aad);
  d.setAuthTag(ct.slice(-16));
  return new Uint8Array([...d.update(ct.slice(0, -16)), ...d.final()]);
}

const enc = new TextEncoder();

/**
 * `immediate: false` answers `dek.destroy` as a keyring that only schedules the deletion; `keyringCheck: false` is a
 * vault_keywrap before 0.4.0, which answers `keyring.check` with `unknown_operation`.
 */
export function keyWrapDouble(
  opts: { immediate?: boolean; keyringCheck?: boolean } = {},
): KeyWrapDouble {
  const calls: Record<string, number> = {};
  const sealed: string[] = [];
  /** Every KEK by kid; the current one per tenant; the kids `dek.destroy` dropped. */
  const keks = new Map<string, { tenant: string; key: Uint8Array }>();
  const current = new Map<string, string>();
  /** Each tenant's blind key, derived from its first KEK: it goes with `dek.destroy`. */
  const blindKeys = new Map<string, Uint8Array>();
  const destroyed = new Set<string>();
  /** The tenants `dek.destroy` reached, with the kid it destroyed: `dek.new` and `blind` refuse them. */
  const destroyedTenants = new Map<string, string>();
  let recreated = 0;

  const fail = (feature: string, op: string, code: string, message: string): never => {
    throw new SyncbinError(code, message, feature, op);
  };
  const newKek = (tenant: string) => {
    const kid = hex(randomBytes(8));
    const key = new Uint8Array(randomBytes(32));
    keks.set(kid, { tenant, key });
    current.set(tenant, kid);
    if (!blindKeys.has(tenant)) {
      blindKeys.set(tenant, new Uint8Array(createHmac("sha256", key).update("blind").digest()));
    }
    return kid;
  };
  const kekOf = (tenant: string) => current.get(tenant) ?? newKek(tenant);

  const keywrapOp = (op: string, a: Args): unknown => {
    const bad = (m: string) => fail("vault_keywrap", op, "bad_args", m);
    if (op === "keyring.check") {
      if (opts.keyringCheck === false) {
        fail("vault_keywrap", op, "unknown_operation", "unknown operation `keyring.check`");
      }
      // The built-in local keyring, as vault_keywrap 0.4.0 answers it: nothing loaded.
      if (a.keyring?.provider !== "local") {
        bad(`the keyring provider \`${a.keyring?.provider}\` is not installed`);
      }
      return { provider: "local", feature: "vault_keywrap", version: "0.4.0", path: null };
    }
    if (typeof a.tenant !== "string" || !a.tenant) bad("`tenant` is required");
    const k = a.keyring;
    if (!k) bad("`keyring` is required");
    if (k.provider !== "local" && k.provider !== "hashicorp") {
      bad(`unknown keyring provider \`${k.provider}\``);
    }
    for (const f of Object.keys(k)) {
      if (f !== "provider" && f !== "ref") bad(`unknown field \`${f}\``);
    }
    const masterToo = "key" in a || "keyPath" in a;
    if (masterToo && op !== "dek.unwrap" && op !== "dek.rewrap") {
      bad("give `keyring` or the master key (`key`, `keyPath`…), not both");
    }
    const tenant: string = a.tenant;
    if ("allowRecreate" in a) recreated++;
    /** `dek.new` and `blind` of a destroyed tenant, as engine-vault 0.3.0 answers them. */
    const refuseDestroyed = () => {
      const kid = destroyedTenants.get(tenant);
      if (kid === undefined) return;
      if (a.allowRecreate === true) {
        destroyedTenants.delete(tenant);
        return;
      }
      fail(
        "vault_keywrap",
        op,
        "invalid",
        `tenant key destroyed (${kid}): pass allowRecreate to give the tenant a new key`,
      );
    };
    const unwrap = () => {
      const m = /^zwrap:v2:aes256gcm-wrap:([0-9a-f]{16}):([A-Za-z0-9_-]+)$/.exec(a.wrapped ?? "");
      if (!m) return bad("not a wrapped data key");
      const kid = m[1];
      if (destroyed.has(kid)) fail("vault_keywrap", op, "invalid", `tenant key destroyed (${kid})`);
      const kek = keks.get(kid);
      if (!kek || kek.tenant !== tenant) {
        fail(
          "vault_keywrap",
          op,
          "invalid",
          `the keyring has no key ${kid} for this tenant (another tenant's key, or altered data)`,
        );
      }
      const all = fromB64url(m[2]);
      try {
        return { kid, dek: gcmOpen(kek!.key, all.slice(0, 12), all.slice(12), enc.encode(tenant)) };
      } catch (_e) {
        return fail("vault_keywrap", op, "invalid", "the wrapped key does not open");
      }
    };
    const wrap = (dek: Uint8Array) => {
      const kid = kekOf(tenant);
      const [iv, ct] = gcmSeal(keks.get(kid)!.key, dek, enc.encode(tenant));
      return {
        kid,
        wrapped: `zwrap:v2:aes256gcm-wrap:${kid}:${b64url(new Uint8Array([...iv, ...ct]))}`,
      };
    };
    switch (op) {
      case "dek.new": {
        refuseDestroyed();
        const dek = new Uint8Array(randomBytes(32));
        const w = wrap(dek);
        return { kid: w.kid, alg: "aes256gcm-wrap", wrapped: w.wrapped, dek: hex(dek) };
      }
      case "dek.unwrap": {
        const { kid, dek } = unwrap();
        return { dek: hex(dek), kid, current: current.get(tenant) === kid };
      }
      case "dek.rewrap":
        return wrap(unwrap().dek);
      case "dek.destroy": {
        const kid = current.get(tenant) ?? null;
        for (const [id, kek] of keks) {
          if (kek.tenant === tenant) {
            kek.key.fill(0);
            keks.delete(id);
            destroyed.add(id);
          }
        }
        current.delete(tenant);
        if (kid) destroyedTenants.set(tenant, kid);
        blindKeys.get(tenant)?.fill(0);
        blindKeys.delete(tenant);
        return { destroyed: true, kid, immediate: opts.immediate !== false };
      }
      case "blind": {
        for (const f of ["tenant", "field", "purpose"]) {
          if (String(a[f] ?? "").includes("|")) bad(`\`${f}\` must not contain \`|\``);
        }
        refuseDestroyed();
        kekOf(tenant);
        const blindKey = blindKeys.get(tenant)!;
        const mac = createHmac("sha256", blindKey)
          .update(`${a.purpose ?? ""}|${a.field}|${a.value}`)
          .digest();
        return { mac: b64url(new Uint8Array(mac).slice(0, 16)) };
      }
    }
    return bad(`unknown operation ${op}`);
  };

  const vaultOp = (op: string, a: Args): unknown => {
    const bad = (m: string) => fail("vault", op, "bad_args", m);
    const keyOf = (k: unknown) =>
      typeof k === "string" && /^[0-9a-f]{64}$/.test(k) ? fromHex(k) : bad("a key is 64 hex");
    const aad = enc.encode(typeof a.aad === "string" ? a.aad : "");
    if (op === "envelope.seal") {
      if (typeof a.plaintext !== "string") bad("`plaintext` is required");
      sealed.push(a.plaintext);
      const [iv, ct] = gcmSeal(keyOf(a.key), enc.encode(a.plaintext), aad);
      return `zseal:v1:${b64(iv)}:${b64(ct)}`;
    }
    if (op === "envelope.open") {
      const s = String(a.sealed ?? "");
      if (!s.startsWith("zseal:")) {
        if (a.strict === true) {
          fail(
            "vault",
            op,
            "invalid",
            "not an envelope (zseal:v1:…); without `strict` it would come back as plain text",
          );
        }
        return { value: s, sealed: false, current: true };
      }
      const m = /^zseal:v1:([A-Za-z0-9+/]{16}):([A-Za-z0-9+/]+={0,2})$/.exec(s);
      if (!m) bad("not a zseal:v1 envelope");
      const keys = [a.key, ...(a.previousKeys ?? [])];
      for (const [i, k] of keys.entries()) {
        try {
          const plain = gcmOpen(keyOf(k), fromB64(m![1]), fromB64(m![2]), aad);
          return { value: new TextDecoder().decode(plain), sealed: true, current: i === 0 };
        } catch (_e) { /* next key */ }
      }
      return fail(
        "vault",
        op,
        "invalid",
        "Decryption failed (wrong key, wrong associated data or tampered data)",
      );
    }
    return bad(`unknown operation ${op}`);
  };

  const feature = (run: (op: string, a: Args) => unknown): FeatureCalls => {
    const call = <T>(op: string, args?: unknown): T => {
      calls[op] = (calls[op] ?? 0) + 1;
      // A round trip through JSON, like the FFI boundary.
      return JSON.parse(JSON.stringify(run(op, JSON.parse(JSON.stringify(args ?? {}))))) as T;
    };
    return {
      call,
      callAsync: <T>(op: string, args?: unknown) => {
        try {
          return Promise.resolve(call<T>(op, args));
        } catch (e) {
          return Promise.reject(e);
        }
      },
    } as FeatureCalls;
  };

  const provider = syncbinKeyWrapProvider({
    keywrap: feature(keywrapOp),
    vault: feature(vaultOp),
    keyring: TEST_KEYRING,
  });
  return {
    ...provider,
    name: "test double",
    testOnly: true,
    sealed,
    calls,
    recreated: () => recreated,
    rotateKek: () => {
      for (const tenant of [...current.keys()]) newKek(tenant);
    },
  };
}
