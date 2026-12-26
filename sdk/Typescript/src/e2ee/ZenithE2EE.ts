/**
 * ZenithE2EE — client side of the server's public key directory (`/e2ee/keys`).
 *
 * Each device generates its own key pair with WebCrypto. The private key is created non-extractable: it never
 * leaves WebCrypto, so it cannot be exported, uploaded or logged. Only the public key (SPKI, base64) goes to
 * the server. The private `CryptoKey` is kept in IndexedDB when the platform has it (a `CryptoKey` is
 * structured-cloneable, so it is stored as is, still non-extractable); otherwise it is returned to the caller,
 * who keeps it in memory or passes its own `E2EEKeyStore`.
 *
 * Routes (all need a user session):
 * - `POST /e2ee/keys` — publish this device's public key; a new key for the same `deviceId` rotates the old one.
 * - `GET /e2ee/keys/:userId` — a user's active public keys, one per device.
 * - `DELETE /e2ee/keys/:keyId` — revoke one of the caller's keys.
 */
import { Zenith } from "../core/Zenith.js";
import { RESTController } from "../rest/RESTController.js";

/** The algorithms the server accepts. */
export type E2EEAlgorithm =
  | "ECDH-P256"
  | "ECDH-P384"
  | "ECDSA-P256"
  | "ECDSA-P384"
  | "X25519"
  | "Ed25519";

/**
 * Post-quantum algorithms the server also accepts. WebCrypto has neither yet: the keys come from syncbin's `kem` and
 * `sign` (WASM) and travel raw, in base64url without padding. `ZenithPostQuantumE2EE`
 * (`@zuccadev-labs/zenith-client/pq/e2ee`) makes, keeps and uses the X-Wing ones.
 * - "X-Wing": X25519 + ML-KEM-768 (draft-connolly-cfrg-xwing-kem), key agreement; 1216-byte public key.
 * - "MLDSA65-Ed25519": the composite signature of RFC 10073; 1984-byte public key.
 */
export type E2EEPostQuantumAlgorithm = "X-Wing" | "MLDSA65-Ed25519";

/** Public key size of each post-quantum algorithm, in bytes. */
export const E2EE_POST_QUANTUM_KEY_BYTES: Record<E2EEPostQuantumAlgorithm, number> = {
  "X-Wing": 1216,
  "MLDSA65-Ed25519": 1984,
};

/** A post-quantum public key of a peer: the raw bytes, to hand to the engine's WASM. */
export interface E2EEPeerRawKey extends E2EEPublicKey {
  algorithm: E2EEPostQuantumAlgorithm;
  raw: Uint8Array;
}

/** A public key as the server returns it. */
export interface E2EEPublicKey {
  keyId: string;
  userId: string;
  deviceId: string;
  algorithm: E2EEAlgorithm | E2EEPostQuantumAlgorithm;
  /** SPKI, base64. */
  publicKey: string;
  createdAt: string;
}

/** A peer's public key, imported into WebCrypto. */
export interface E2EEPeerKey extends E2EEPublicKey {
  key: CryptoKey;
}

/** This device's key: what the server knows plus the private key, which stays on the device. */
export interface E2EEDeviceKey extends E2EEPublicKey {
  /** Non-extractable. */
  privateKey: CryptoKey;
}

/** Where device keys are kept. Values hold `CryptoKey`s, so the store must keep objects (not JSON). */
export interface E2EEKeyStore {
  get(id: string): Promise<E2EEDeviceKey | null>;
  set(id: string, value: E2EEDeviceKey): Promise<void>;
  delete(id: string): Promise<void>;
}

type RequestFn = (method: string, path: string, data?: unknown) => Promise<any>;

interface AlgorithmSpec {
  params: EcKeyGenParams | Algorithm;
  privateUsages: KeyUsage[];
  publicUsages: KeyUsage[];
  /** Bits of shared secret for key agreement algorithms. */
  agreementBits?: number;
}

const ALGORITHMS: Record<E2EEAlgorithm, AlgorithmSpec> = {
  "ECDH-P256": {
    params: { name: "ECDH", namedCurve: "P-256" },
    privateUsages: ["deriveBits"],
    publicUsages: [],
    agreementBits: 256,
  },
  "ECDH-P384": {
    params: { name: "ECDH", namedCurve: "P-384" },
    privateUsages: ["deriveBits"],
    publicUsages: [],
    agreementBits: 384,
  },
  "ECDSA-P256": {
    params: { name: "ECDSA", namedCurve: "P-256" },
    privateUsages: ["sign"],
    publicUsages: ["verify"],
  },
  "ECDSA-P384": {
    params: { name: "ECDSA", namedCurve: "P-384" },
    privateUsages: ["sign"],
    publicUsages: ["verify"],
  },
  "X25519": {
    params: { name: "X25519" },
    privateUsages: ["deriveBits"],
    publicUsages: [],
    agreementBits: 256,
  },
  "Ed25519": { params: { name: "Ed25519" }, privateUsages: ["sign"], publicUsages: ["verify"] },
};

/** The algorithms `ZenithE2EE` can generate and import (the server's list). */
export const E2EE_ALGORITHMS = Object.keys(ALGORITHMS) as E2EEAlgorithm[];

const DEVICE_ID = /^[A-Za-z0-9._-]{1,64}$/;

function specOf(algorithm: string): AlgorithmSpec {
  const spec = (ALGORITHMS as Record<string, AlgorithmSpec>)[algorithm];
  if (!spec) throw new Error(`Unsupported E2EE algorithm: ${algorithm}`);
  return spec;
}

function toBase64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(s: string): Uint8Array {
  const std = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(std + "=".repeat((4 - (std.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

function isPostQuantum(algorithm: string): algorithm is E2EEPostQuantumAlgorithm {
  return Object.hasOwn(E2EE_POST_QUANTUM_KEY_BYTES, algorithm);
}

function toBase64(buf: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

/** Keeps device keys in memory only (lost on reload). The default where there is no IndexedDB. */
export class MemoryE2EEKeyStore implements E2EEKeyStore {
  private readonly keys = new Map<string, E2EEDeviceKey>();
  async get(id: string) {
    return this.keys.get(id) ?? null;
  }
  async set(id: string, value: E2EEDeviceKey) {
    this.keys.set(id, value);
  }
  async delete(id: string) {
    this.keys.delete(id);
  }
}

/** Keeps device keys in IndexedDB. The private key is stored as a `CryptoKey` and stays non-extractable. */
export class IndexedDBE2EEKeyStore implements E2EEKeyStore {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly dbName = "zenith-e2ee", private readonly storeName = "device-keys") {}

  static available(): boolean {
    return typeof (globalThis as any).indexedDB !== "undefined";
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const req = (globalThis as any).indexedDB.open(this.dbName, 1) as IDBOpenDBRequest;
      req.onupgradeneeded = () => req.result.createObjectStore(this.storeName);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.db;
  }

  private async run<T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const req = op(db.transaction(this.storeName, mode).objectStore(this.storeName));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    });
  }

  async get(id: string) {
    return (await this.run<E2EEDeviceKey | undefined>("readonly", (s) => s.get(id))) ?? null;
  }
  async set(id: string, value: E2EEDeviceKey) {
    await this.run("readwrite", (s) => s.put(value, id));
  }
  async delete(id: string) {
    await this.run("readwrite", (s) => s.delete(id));
  }
}

export interface ZenithE2EEOptions {
  /**
   * Where device keys are kept. Default: IndexedDB when available, else memory. `null` keeps nothing: the
   * caller holds the private key returned by `createDeviceKey`.
   */
  store?: E2EEKeyStore | null;
  /** Prefix of the store ids, so two apps or users on one browser do not mix keys. Default: the appId. */
  namespace?: string;
  /** The HTTP layer (tests, custom transports). Default: the SDK's REST controller with the session. */
  request?: RequestFn;
}

export interface DeriveOptions {
  /** HKDF salt. Default: empty. */
  salt?: BufferSource;
  /** HKDF info: binds the key to its use (e.g. a room id). Default: "zenith-e2ee". */
  info?: string | BufferSource;
  /** Whether the derived AES key can be exported (e.g. to hand to an SFrame transform). Default false. */
  extractable?: boolean;
}

export class ZenithE2EE {
  private readonly store: E2EEKeyStore | null;
  private readonly namespace?: string;
  private readonly request: RequestFn;

  constructor(options: ZenithE2EEOptions = {}) {
    this.store = options.store !== undefined
      ? options.store
      : IndexedDBE2EEKeyStore.available()
      ? new IndexedDBE2EEKeyStore()
      : new MemoryE2EEKeyStore();
    this.namespace = options.namespace;
    this.request = options.request ?? ((m, p, d) => RESTController.request(m, p, d));
  }

  private storeId(deviceId: string): string {
    let ns = this.namespace;
    if (ns === undefined) {
      try {
        ns = Zenith.getConfig().appId;
      } catch {
        ns = "";
      }
    }
    return `${ns}/${deviceId}`;
  }

  /** A fresh key pair for `algorithm`, with a non-extractable private key. */
  static async generateKeyPair(algorithm: E2EEAlgorithm = "ECDH-P256"): Promise<CryptoKeyPair> {
    const spec = specOf(algorithm);
    return await crypto.subtle.generateKey(spec.params, false, [
      ...spec.privateUsages,
      ...spec.publicUsages,
    ]) as CryptoKeyPair;
  }

  /** The SPKI of a public key, base64: the format the server stores. */
  static async exportPublicKey(key: CryptoKey): Promise<string> {
    return toBase64(await crypto.subtle.exportKey("spki", key));
  }

  /** Imports a public key (SPKI base64) of `algorithm` into WebCrypto. */
  static async importPublicKey(spki: string, algorithm: E2EEAlgorithm): Promise<CryptoKey> {
    const spec = specOf(algorithm);
    return await crypto.subtle.importKey(
      "spki",
      fromBase64(spki) as BufferSource,
      spec.params,
      true,
      spec.publicUsages,
    );
  }

  /**
   * Generates a key pair for this device, publishes its public key and keeps the private key in the store.
   * Calling it again for the same `deviceId` rotates the key: the server retires the previous one, and the
   * store replaces it. Returns the published record with the private key.
   */
  async createDeviceKey(
    options: { deviceId?: string; algorithm?: E2EEAlgorithm } = {},
  ): Promise<E2EEDeviceKey> {
    const deviceId = options.deviceId ?? "default";
    const algorithm = options.algorithm ?? "ECDH-P256";
    if (!DEVICE_ID.test(deviceId)) {
      throw new Error("deviceId: 1 to 64 letters, digits, '.', '_' or '-'.");
    }
    const pair = await ZenithE2EE.generateKeyPair(algorithm);
    const publicKey = await ZenithE2EE.exportPublicKey(pair.publicKey);
    const record = await this.request("POST", "/e2ee/keys", { publicKey, algorithm, deviceId });
    const deviceKey: E2EEDeviceKey = { ...(record as E2EEPublicKey), privateKey: pair.privateKey };
    await this.store?.set(this.storeId(deviceId), deviceKey);
    return deviceKey;
  }

  /** Same as `createDeviceKey`: a new key for a device retires its previous one. */
  rotateDeviceKey(options: { deviceId?: string; algorithm?: E2EEAlgorithm } = {}) {
    return this.createDeviceKey(options);
  }

  /** This device's stored key, or null (none yet, or no store). */
  async getDeviceKey(deviceId = "default"): Promise<E2EEDeviceKey | null> {
    return (await this.store?.get(this.storeId(deviceId))) ?? null;
  }

  /** The stored key of `deviceId`, or a new one published now. */
  async ensureDeviceKey(
    options: { deviceId?: string; algorithm?: E2EEAlgorithm } = {},
  ): Promise<E2EEDeviceKey> {
    const existing = await this.getDeviceKey(options.deviceId ?? "default");
    if (existing && (!options.algorithm || existing.algorithm === options.algorithm)) {
      return existing;
    }
    return await this.createDeviceKey(options);
  }

  /**
   * The active public keys of `userId`, one per device, newest first, imported into WebCrypto. A user with no
   * active key is an empty list (the server answers 404).
   */
  async getPeerKeys(userId: string): Promise<E2EEPeerKey[]> {
    let res: any;
    try {
      res = await this.request("GET", `/e2ee/keys/${encodeURIComponent(userId)}`);
    } catch (e: any) {
      if (e?.code === 101 || e?.code === 404) return [];
      throw e;
    }
    const keys: E2EEPublicKey[] = Array.isArray(res?.keys) ? res.keys : [];
    const out: E2EEPeerKey[] = [];
    for (const k of keys) {
      if (!(ALGORITHMS as Record<string, unknown>)[k.algorithm]) continue;
      out.push({ ...k, key: await ZenithE2EE.importPublicKey(k.publicKey, k.algorithm as E2EEAlgorithm) });
    }
    return out;
  }

  /**
   * Publishes a post-quantum public key made by the engine's WASM (syncbin `kem` or `sign`) for `deviceId`. The
   * private part (the seed) stays with the caller: keep it wrapped with a non-extractable WebCrypto key. A new key
   * for the same device retires the previous one, as with createDeviceKey.
   */
  async publishPostQuantumKey(options: {
    publicKey: Uint8Array;
    algorithm: E2EEPostQuantumAlgorithm;
    deviceId?: string;
  }): Promise<E2EEPublicKey> {
    const deviceId = options.deviceId ?? "default";
    if (!DEVICE_ID.test(deviceId)) {
      throw new Error("deviceId: 1 to 64 letters, digits, '.', '_' or '-'.");
    }
    if (!isPostQuantum(options.algorithm)) throw new Error(`Not a post-quantum algorithm: ${options.algorithm}`);
    const bytes = E2EE_POST_QUANTUM_KEY_BYTES[options.algorithm];
    if (!(options.publicKey instanceof Uint8Array) || options.publicKey.length !== bytes) {
      throw new Error(`${options.algorithm} public key: ${bytes} bytes.`);
    }
    return (await this.request("POST", "/e2ee/keys", {
      publicKey: toBase64url(options.publicKey),
      algorithm: options.algorithm,
      deviceId,
    })) as E2EEPublicKey;
  }

  /**
   * The active post-quantum public keys of `userId` (all, or those of `algorithm`), newest first, as raw bytes for
   * the engine's WASM. Keys of the wrong size are skipped.
   */
  async getPeerPostQuantumKeys(
    userId: string,
    algorithm?: E2EEPostQuantumAlgorithm,
  ): Promise<E2EEPeerRawKey[]> {
    let res: any;
    try {
      res = await this.request("GET", `/e2ee/keys/${encodeURIComponent(userId)}`);
    } catch (e: any) {
      if (e?.code === 101 || e?.code === 404) return [];
      throw e;
    }
    const keys: E2EEPublicKey[] = Array.isArray(res?.keys) ? res.keys : [];
    const out: E2EEPeerRawKey[] = [];
    for (const k of keys) {
      if (!isPostQuantum(k.algorithm) || (algorithm && k.algorithm !== algorithm)) continue;
      let raw: Uint8Array;
      try {
        raw = fromBase64url(k.publicKey);
      } catch {
        continue;
      }
      if (raw.length !== E2EE_POST_QUANTUM_KEY_BYTES[k.algorithm]) continue;
      out.push({ ...k, algorithm: k.algorithm, raw });
    }
    return out;
  }

  /** Revokes one of the caller's keys (a lost device); forgets it locally if it is this device's. */
  async revokeKey(keyId: string, deviceId?: string): Promise<void> {
    await this.request("DELETE", `/e2ee/keys/${encodeURIComponent(keyId)}`);
    if (deviceId !== undefined) {
      const stored = await this.getDeviceKey(deviceId);
      if (stored?.keyId === keyId) await this.store?.delete(this.storeId(deviceId));
    }
  }

  /**
   * The raw shared secret between a private key and a peer's public key (ECDH or X25519). Do not use it as a
   * key directly: put it through a KDF (`deriveSharedKey` does HKDF-SHA-256).
   */
  static async deriveSharedBits(
    privateKey: CryptoKey,
    peerPublicKey: CryptoKey,
    algorithm: E2EEAlgorithm,
  ): Promise<ArrayBuffer> {
    const spec = specOf(algorithm);
    if (!spec.agreementBits) throw new Error(`${algorithm} is a signature algorithm, not key agreement.`);
    return await crypto.subtle.deriveBits(
      { name: (spec.params as Algorithm).name, public: peerPublicKey } as any,
      privateKey,
      spec.agreementBits,
    );
  }

  /**
   * An AES-GCM 256 key shared with a peer: ECDH/X25519, then HKDF-SHA-256 with `info` (default
   * "zenith-e2ee"). Both sides get the same key from their own private key and the other's public key.
   */
  static async deriveSharedKey(
    privateKey: CryptoKey,
    peerPublicKey: CryptoKey,
    algorithm: E2EEAlgorithm,
    options: DeriveOptions = {},
  ): Promise<CryptoKey> {
    const bits = await ZenithE2EE.deriveSharedBits(privateKey, peerPublicKey, algorithm);
    const ikm = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
    const info = typeof options.info === "string" || options.info === undefined
      ? new TextEncoder().encode(options.info ?? "zenith-e2ee")
      : options.info;
    return await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: options.salt ?? new Uint8Array(0), info },
      ikm,
      { name: "AES-GCM", length: 256 },
      options.extractable ?? false,
      ["encrypt", "decrypt"],
    );
  }
}
