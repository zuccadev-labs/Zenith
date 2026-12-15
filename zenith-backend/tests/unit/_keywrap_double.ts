/**
 * TEST ONLY. An in-memory stand-in for syncbin's engine-vault (`vault_keywrap` + `vault`), on WebCrypto, with the
 * contract of src/traits/fieldencryption/key-wrap-provider.ts. It is marked `testOnly`, so the fieldEncryption piece
 * refuses it in production mode; nothing under src/ imports it.
 */
import type { KeyWrapProvider } from "../../src/traits/fieldencryption/key-wrap-provider.ts";
import { fromBase64Url, toBase64Url } from "../../src/core/crypto.ts";

const subtle = crypto.subtle;
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const aesKey = (raw: Uint8Array) =>
  subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);

async function gcmSeal(raw: Uint8Array, data: Uint8Array, aad?: Uint8Array): Promise<string> {
  const iv = rand(12);
  const ct = new Uint8Array(
    await subtle.encrypt(
      { name: "AES-GCM", iv, ...(aad ? { additionalData: aad as BufferSource } : {}) },
      await aesKey(raw),
      data as BufferSource,
    ),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return toBase64Url(out);
}

async function gcmOpen(raw: Uint8Array, b64: string, aad?: Uint8Array): Promise<Uint8Array> {
  const all = fromBase64Url(b64);
  return new Uint8Array(
    await subtle.decrypt(
      {
        name: "AES-GCM",
        iv: all.slice(0, 12),
        ...(aad ? { additionalData: aad as BufferSource } : {}),
      },
      await aesKey(raw),
      all.slice(12),
    ),
  );
}

export interface KeyWrapDouble extends KeyWrapProvider {
  /** Rotates the key-encryption key of every tenant: data keys wrapped before answer `current: false`. */
  rotateKek(): void;
  /** Every plaintext the double sealed, decoded as text (to prove nothing else reaches the database). */
  readonly sealed: string[];
  readonly calls: Record<string, number>;
}

/**
 * `destroy: true` offers `destroyTenant` (`dek.destroy`): the tenant's key-encryption and blind keys are dropped, and
 * `dek.unwrap` for it then fails like engine-vault's (code `invalid`, "tenant key destroyed"). `pendingUntil` answers
 * a scheduled destruction, as a cloud KMS would.
 */
export function keyWrapDouble(
  opts: { destroy?: boolean; pendingUntil?: string } = {},
): KeyWrapDouble {
  let version = 1;
  const keks = new Map<string, Uint8Array>();
  const blinds = new Map<string, Uint8Array>();
  const kek = (tenant: string, v: number) => {
    const k = `${tenant}#${v}`;
    if (!keks.has(k)) keks.set(k, rand(32));
    return keks.get(k)!;
  };
  const calls: Record<string, number> = {};
  const count = (op: string) => void (calls[op] = (calls[op] ?? 0) + 1);
  const sealed: string[] = [];
  const destroyed = new Set<string>();
  const unwrap = async (tenant: string, wrapped: string) => {
    if (destroyed.has(tenant)) {
      throw Object.assign(new Error("tenant key destroyed"), { code: "invalid" });
    }
    const m = /^v(\d+)\.(.+)$/.exec(wrapped);
    if (!m) throw new Error("bad wrapped key");
    const v = Number(m[1]);
    return { dek: await gcmOpen(kek(tenant, v), m[2], new TextEncoder().encode(tenant)), v };
  };
  const wrap = async (tenant: string, dek: Uint8Array) =>
    `v${version}.${await gcmSeal(kek(tenant, version), dek, new TextEncoder().encode(tenant))}`;
  const seal = async (key: Uint8Array, aad: Uint8Array, plaintext: Uint8Array) =>
    `zseal:v1:${await gcmSeal(key, plaintext, aad)}`;

  const destroy = opts.destroy
    ? {
      destroyTenant(tenant: string) {
        count("dek.destroy");
        for (const k of [...keks.keys()]) if (k.startsWith(`${tenant}#`)) keks.delete(k);
        blinds.delete(tenant);
        destroyed.add(tenant);
        return Promise.resolve({
          destroyed: true,
          kid: `kek-${tenant}`,
          ...(opts.pendingUntil ? { pendingUntil: opts.pendingUntil } : {}),
        });
      },
    }
    : {};
  return {
    name: "test double",
    testOnly: true,
    ...destroy,
    sealed,
    calls,
    rotateKek: () => void version++,
    async newDek(tenant) {
      count("dek.new");
      if (destroyed.has(tenant)) throw new Error("the tenant's keys were destroyed");
      const dek = rand(32);
      return {
        kid: `kek-${version}`,
        alg: "aes256gcm-wrap",
        wrapped: await wrap(tenant, dek),
        dek,
      };
    },
    async unwrapDek(tenant, wrapped) {
      count("dek.unwrap");
      const { dek, v } = await unwrap(tenant, wrapped);
      return { dek, kid: `kek-${v}`, current: v === version };
    },
    async rewrapDek(tenant, wrapped) {
      count("dek.rewrap");
      const { dek } = await unwrap(tenant, wrapped);
      return { wrapped: await wrap(tenant, dek), kid: `kek-${version}` };
    },
    async blind(tenant, field, value) {
      count("blind");
      if (!blinds.has(tenant)) blinds.set(tenant, rand(32));
      const key = await subtle.importKey(
        "raw",
        blinds.get(tenant)! as BufferSource,
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const mac = await subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(`zenith|${field}|${value}`),
      );
      return toBase64Url(new Uint8Array(mac).slice(0, 16));
    },
    async seal(key, aad, plaintext) {
      count("envelope.seal");
      sealed.push(new TextDecoder().decode(plaintext));
      return await seal(key, aad, plaintext);
    },
    async open(key, aad, value, previousKeys) {
      count("envelope.open");
      if (!value.startsWith("zseal:v1:")) throw new Error("not a zseal:v1 value");
      const body = value.slice("zseal:v1:".length);
      for (const [i, k] of [key, ...(previousKeys ?? [])].entries()) {
        try {
          const plain = await gcmOpen(k, body, aad);
          return i === 0
            ? { value: plain, sealed: value, current: true }
            : { value: plain, sealed: await seal(key, aad, plain), current: false };
        } catch (_e) { /* next key */ }
      }
      throw new Error("does not open");
    },
  };
}
