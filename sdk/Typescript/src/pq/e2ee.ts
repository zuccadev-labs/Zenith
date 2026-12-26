/**
 * End-to-end encryption with post-quantum keys, over the server's public key directory (`/e2ee/keys`).
 *
 *   const e2ee = new ZenithPostQuantumE2EE();
 *   await e2ee.ensureDeviceKey();
 *   const [bob] = await e2ee.getPeerKeys(bobId);
 *   const sealed = await e2ee.encrypt(bob, "hello"); // JSON, to keep or send
 *   // on Bob's device
 *   new TextDecoder().decode(await e2ee.decrypt(sealed));
 *
 * X-Wing (X25519 + ML-KEM-768) agrees a fresh secret per message, HKDF-SHA-256 derives the key and AES-256-GCM
 * encrypts. X-Wing is syncbin's `syncbin-kem`, on JSR, an optional peer dependency: with
 * `@jsr:registry=https://npm.jsr.io` in `.npmrc`, `npm install @jsr/zuccadev-labs__syncbin-kem`. It implements a draft
 * and has had no external audit.
 *
 * What it does not give: who sent a message (anybody can encrypt to a public key), nor forward secrecy (whoever gets a
 * device's private key reads what was sent to it). And the directory is the server's: to be sure of whose a key is,
 * compare its `kid` with the person by another way.
 */
import { decaps, encaps, fromBase64url, init, keypair, thumbprint, toBase64url } from "@jsr/zuccadev-labs__syncbin-kem";
import { Zenith } from "../core/Zenith.js";
import { type E2EEPeerRawKey, type E2EEPublicKey, ZenithE2EE } from "../e2ee/ZenithE2EE.js";
import { ZenithUser } from "../objects/ZenithUser.js";
import { defaultKeyStore, exclusive, type PQKeyStore } from "./keyStore.js";

export { IndexedDBPQKeyStore, MemoryPQKeyStore } from "./keyStore.js";
export type { PQKeyStore } from "./keyStore.js";

/** Domain separation of the message key: the start of the HKDF info. */
export const E2EE_LABEL = "zenith-e2ee-v1";
const ALGORITHM = "X-Wing";

/** A public key of the directory, with its fingerprint. */
export interface PQPeerKey extends E2EEPeerRawKey {
  kid: string;
}

/** This device's public key. The private one is not in it. */
export interface PQDeviceKey extends E2EEPublicKey {
  kid: string;
}

/** An encrypted message: JSON, every binary value in base64url without padding. */
export interface PQSealed {
  v: 1;
  alg: "X-Wing";
  /** The `kid` it is encrypted to. */
  to: string;
  /** The `kid` the sender says is theirs. Not proof of who sent it. */
  from: string;
  ct: string;
  iv: string;
  data: string;
}

/** What is kept of a key: its seed encrypted with an AES-GCM key that WebCrypto does not let out. */
interface Kept {
  key: PQDeviceKey;
  wrap: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  seed: ArrayBuffer;
}

export interface ZenithPostQuantumE2EEOptions {
  /** Where the private keys are kept. Default: IndexedDB when available, else memory. */
  store?: PQKeyStore;
  /** Prefix of the store ids. Default: the appId and the signed-in user, so two people on one browser do not mix. */
  namespace?: string;
  /** `syncbin_kem_bg.wasm`, its URL or its bytes, when the bundler does not leave it next to its module. */
  wasm?: Parameters<typeof init>[0];
}

const utf8 = new TextEncoder();
const AES = { name: "AES-GCM", length: 256 };
const nonce = () => crypto.getRandomValues(new Uint8Array(12));

async function messageKey(ss: string, m: { from: string; to: string; ct: string }, usage: "encrypt" | "decrypt") {
  const info = new Uint8Array([
    ...utf8.encode(E2EE_LABEL),
    0,
    ...fromBase64url(m.from),
    ...fromBase64url(m.to),
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", fromBase64url(m.ct))),
  ]);
  const ikm = await crypto.subtle.importKey("raw", fromBase64url(ss), "HKDF", false, ["deriveKey"]);
  return await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info },
    ikm,
    AES,
    false,
    [usage],
  );
}

function isSealed(m: unknown): m is PQSealed {
  const s = m as Record<string, unknown> | null;
  return !!s && s.v === 1 && s.alg === ALGORITHM &&
    ["to", "from", "ct", "iv", "data"].every((k) => typeof s[k] === "string");
}

export class ZenithPostQuantumE2EE {
  private readonly store: PQKeyStore;
  private readonly directory = new ZenithE2EE({ store: null });

  constructor(private readonly options: ZenithPostQuantumE2EEOptions = {}) {
    this.store = options.store ?? defaultKeyStore();
  }

  private async namespace(): Promise<string> {
    if (this.options.namespace !== undefined) return this.options.namespace;
    const user = (await ZenithUser.currentAsync())?.id;
    if (!user) throw new Error("ZenithPostQuantumE2EE needs a signed-in user, or a `namespace`.");
    return `${Zenith.getConfig().appId}/${user}`;
  }

  /**
   * A new key for this device: publishes the public one, which retires the device's previous one. The previous private
   * key is kept, to read what was already sent to it.
   *
   * The directory has one key per device id, so this one goes under an id of its own: `default.xwing` by default. It
   * counts as one more device of the 20 a user may have.
   */
  async createDeviceKey(deviceId = "default.xwing"): Promise<PQDeviceKey> {
    const ns = await this.namespace();
    await init(this.options.wasm);
    const { pub, seed } = keypair();
    const { kid } = thumbprint(pub);
    const wrap = await crypto.subtle.generateKey(AES, false, ["encrypt", "decrypt"]);
    const iv = nonce();
    const kept: Omit<Kept, "key"> = {
      wrap,
      iv,
      seed: await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8.encode(kid) }, wrap, fromBase64url(seed)),
    };
    // Kept before it is published: nobody must encrypt to a key that this device then loses.
    await this.store.set(`${ns}/key/${kid}`, kept);
    const published = await this.directory.publishPostQuantumKey({
      publicKey: fromBase64url(pub),
      algorithm: ALGORITHM,
      deviceId,
    });
    const key: PQDeviceKey = { ...published, kid };
    await this.store.set(`${ns}/key/${kid}`, { ...kept, key });
    await this.store.set(`${ns}/device/${deviceId}`, kid);
    return key;
  }

  /** This device's key, or null. */
  async getDeviceKey(deviceId = "default.xwing"): Promise<PQDeviceKey | null> {
    const ns = await this.namespace();
    const kid = await this.store.get(`${ns}/device/${deviceId}`);
    const kept = kid ? await this.store.get(`${ns}/key/${kid}`) as Kept | undefined : undefined;
    return kept?.key ?? null;
  }

  /** This device's key, or a new one published now. */
  async ensureDeviceKey(deviceId = "default.xwing"): Promise<PQDeviceKey> {
    return await this.getDeviceKey(deviceId) ??
      await exclusive(
        `Zenith/${await this.namespace()}/e2ee/${deviceId}`,
        async () => await this.getDeviceKey(deviceId) ?? await this.createDeviceKey(deviceId),
      );
  }

  /** The X-Wing keys of `userId`, one per device, newest first. Encrypt once for each to reach all of them. */
  async getPeerKeys(userId: string): Promise<PQPeerKey[]> {
    await init(this.options.wasm);
    const keys = await this.directory.getPeerPostQuantumKeys(userId, ALGORITHM);
    return keys.map((k) => ({ ...k, kid: thumbprint(toBase64url(k.raw)).kid }));
  }

  /** Encrypts `data` for one key of somebody, with a secret of its own. */
  async encrypt(peer: { raw: Uint8Array }, data: string | Uint8Array, deviceId?: string): Promise<PQSealed> {
    const mine = await this.ensureDeviceKey(deviceId);
    await init(this.options.wasm);
    const pub = toBase64url(peer.raw);
    const { ct, ss } = encaps(pub);
    const head = { from: mine.kid, to: thumbprint(pub).kid, ct };
    const iv = nonce();
    const bytes = typeof data === "string" ? utf8.encode(data) : new Uint8Array(data);
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await messageKey(ss, head, "encrypt"), bytes);
    return { v: 1, alg: ALGORITHM, ...head, iv: toBase64url(iv), data: toBase64url(new Uint8Array(sealed)) };
  }

  /** Decrypts a message sent to a key of this device, also a retired one. Rejects if anything in it was changed. */
  async decrypt(message: PQSealed): Promise<Uint8Array<ArrayBuffer>> {
    if (!isSealed(message)) throw new Error("Not a message of ZenithPostQuantumE2EE.");
    const kept = await this.store.get(`${await this.namespace()}/key/${message.to}`) as Kept | undefined;
    if (!kept) throw new Error("This message is for a key that is not on this device.");
    await init(this.options.wasm);
    const seed = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: kept.iv, additionalData: utf8.encode(message.to) },
      kept.wrap,
      kept.seed,
    );
    const { ss } = decaps(toBase64url(new Uint8Array(seed)), message.ct);
    const key = await messageKey(ss, message, "decrypt");
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64url(message.iv) }, key, fromBase64url(message.data)),
    );
  }

  /** Withdraws this device's key from the directory. Its private key stays, to read what was sent to it. */
  async revokeDeviceKey(deviceId = "default.xwing"): Promise<void> {
    const key = await this.getDeviceKey(deviceId);
    if (!key) return;
    await this.directory.revokeKey(key.keyId);
    await this.store.delete(`${await this.namespace()}/device/${deviceId}`);
  }

  /** Deletes a private key from this device: what was sent to it can no longer be read here. */
  async forgetKey(kid: string): Promise<void> {
    await this.store.delete(`${await this.namespace()}/key/${kid}`);
  }
}
