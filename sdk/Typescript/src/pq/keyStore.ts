/** Where the post-quantum keys are kept. The values hold `CryptoKey`s, so a store keeps objects, not JSON. */
export interface PQKeyStore {
  get(id: string): Promise<unknown>;
  set(id: string, value: unknown): Promise<void>;
  delete(id: string): Promise<void>;
}

/** Keeps the keys in memory: they are lost on reload. The default where there is no IndexedDB. */
export class MemoryPQKeyStore implements PQKeyStore {
  private readonly values = new Map<string, unknown>();
  async get(id: string) {
    return this.values.get(id);
  }
  async set(id: string, value: unknown) {
    this.values.set(id, value);
  }
  async delete(id: string) {
    this.values.delete(id);
  }
}

const TABLE = "keys";

/** Keeps the keys in IndexedDB, for every tab of the origin. A non-extractable `CryptoKey` stays so. */
export class IndexedDBPQKeyStore implements PQKeyStore {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly name = "zenith-pq") {}

  private open(): Promise<IDBDatabase> {
    if (this.db) return this.db;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(this.name, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(TABLE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    this.db = opening;
    const forget = () => {
      if (this.db === opening) this.db = null;
    };
    opening.then((db) => {
      db.onclose = forget;
      db.onversionchange = () => {
        db.close();
        forget();
      };
    }, forget);
    return opening;
  }

  private async run(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<unknown> {
    const db = await this.open();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(TABLE, mode);
      const req = op(tx.objectStore(TABLE));
      // A write is done when its transaction is: the disk may still refuse it after the request succeeded.
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = tx.onerror = () => reject(tx.error ?? req.error);
    });
  }

  async get(id: string) {
    return await this.run("readonly", (s) => s.get(id));
  }
  async set(id: string, value: unknown) {
    await this.run("readwrite", (s) => s.put(value, id));
  }
  async delete(id: string) {
    await this.run("readwrite", (s) => s.delete(id));
  }
}

let shared: PQKeyStore | null = null;

/** IndexedDB where there is one, else memory; one per page. */
export function defaultKeyStore(): PQKeyStore {
  return shared ??= typeof indexedDB === "undefined" ? new MemoryPQKeyStore() : new IndexedDBPQKeyStore();
}

/** Runs `fn` with one tab at a time in `name`, where the browser has Web Locks. */
export async function exclusive<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  return locks?.request ? await locks.request(name, fn) as T : await fn();
}
