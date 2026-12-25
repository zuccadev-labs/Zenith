/**
 * Where the offline data is kept. An {@link OfflineStore} holds JSON values under string keys; its one demand is that
 * `transact` reads and writes as a single step, in every tab that shares the store.
 */

/** Entries by key, in key order. */
export type OfflineEntries = Map<string, any>;

/** What a transaction writes (`undefined` deletes the key) and what it answers. */
export interface OfflineChanges<T> {
  changes?: Iterable<readonly [key: string, value: unknown]>;
  result: T;
}

export interface OfflineStore {
  /** The entries whose key starts with one of `prefixes`. */
  read(prefixes: string[]): Promise<OfflineEntries>;
  /**
   * Gives `fn` those entries and stores what it answers, with nobody else writing in between. `fn` is synchronous; if
   * it throws, nothing is written and the error goes on.
   */
  transact<T>(prefixes: string[], fn: (entries: OfflineEntries) => OfflineChanges<T>): Promise<T>;
}

const under = (key: string, prefixes: string[]) => prefixes.some((p) => key.startsWith(p));

/** Kept in memory: gone with the page or the process. */
export class MemoryOfflineStore implements OfflineStore {
  private readonly data = new Map<string, string>();

  private load(prefixes: string[]): OfflineEntries {
    const keys = [...this.data.keys()].filter((k) => under(k, prefixes)).sort();
    return new Map(keys.map((k) => [k, JSON.parse(this.data.get(k)!)]));
  }

  async read(prefixes: string[]): Promise<OfflineEntries> {
    return this.load(prefixes);
  }

  async transact<T>(prefixes: string[], fn: (entries: OfflineEntries) => OfflineChanges<T>): Promise<T> {
    // Not one await until the end: nothing else runs in between.
    const { changes = [], result } = fn(this.load(prefixes));
    for (const [k, v] of changes) {
      if (v === undefined) this.data.delete(k);
      else this.data.set(k, JSON.stringify(v));
    }
    return result;
  }
}

const TABLE = "entries";

const done = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** The browser's IndexedDB: survives a reload, and its transactions hold across the tabs of the origin. */
export class IndexedDBOfflineStore implements OfflineStore {
  private db: Promise<IDBDatabase> | null = null;

  constructor(private readonly name = "zenith-offline") {}

  private open(): Promise<IDBDatabase> {
    if (this.db) return this.db;
    const request = indexedDB.open(this.name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(TABLE);
    const opening = done(request).then((db) => {
      const forget = () => {
        if (this.db === opening) this.db = null;
      };
      db.onclose = forget;
      db.onversionchange = () => {
        db.close();
        forget();
      };
      return db;
    });
    this.db = opening;
    opening.catch(() => (this.db = null));
    return opening;
  }

  private async begin(mode: IDBTransactionMode): Promise<IDBTransaction> {
    try {
      return (await this.open()).transaction(TABLE, mode);
    } catch {
      // The browser closed the connection (a page back from the background): open another, once.
      this.db = null;
      return (await this.open()).transaction(TABLE, mode);
    }
  }

  private async entries(tx: IDBTransaction, prefixes: string[]): Promise<OfflineEntries> {
    const table = tx.objectStore(TABLE);
    // Every request at once: a transaction ends by itself when it has nothing left to do.
    const found = await Promise.all(prefixes.map((p) => {
      const range = IDBKeyRange.bound(p, `${p}\uffff`);
      return Promise.all([done(table.getAllKeys(range)), done(table.getAll(range))]);
    }));
    return new Map(found.flatMap(([keys, values]) => keys.map((k, i) => [String(k), values[i]] as const)));
  }

  async read(prefixes: string[]): Promise<OfflineEntries> {
    return await this.entries(await this.begin("readonly"), prefixes);
  }

  async transact<T>(prefixes: string[], fn: (entries: OfflineEntries) => OfflineChanges<T>): Promise<T> {
    const tx = await this.begin("readwrite");
    const ended = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("The offline store refused the write."));
    });
    ended.catch(() => {});
    let result: T;
    try {
      const answer = fn(await this.entries(tx, prefixes));
      result = answer.result;
      const table = tx.objectStore(TABLE);
      for (const [k, v] of answer.changes ?? []) {
        if (v === undefined) table.delete(k);
        else table.put(v, k);
      }
    } catch (e) {
      try {
        tx.abort();
      } catch {
        // It had already ended.
      }
      throw e;
    }
    await ended;
    return result;
  }
}

/** What {@link AsyncStorageOfflineStore} needs of React Native's AsyncStorage: version 3 or 2, or anything like it. */
export interface AsyncStorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
  removeItem(key: string): Promise<unknown>;
  getAllKeys(): Promise<readonly string[]>;
  setMany?(entries: Record<string, string>): Promise<unknown>;
  removeMany?(keys: string[]): Promise<unknown>;
  multiSet?(entries: [string, string][]): Promise<unknown>;
  multiRemove?(keys: string[]): Promise<unknown>;
}

/**
 * React Native's AsyncStorage, which the app passes: `new AsyncStorageOfflineStore(AsyncStorage)`. One process owns it,
 * so its transactions take turns in memory. It writes before it deletes: an app closed in between repeats a request the
 * server already knows, and loses none.
 */
export class AsyncStorageOfflineStore implements OfflineStore {
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly storage: AsyncStorageLike, private readonly prefix = "ZenithOffline/") {}

  async read(prefixes: string[]): Promise<OfflineEntries> {
    await this.turn;
    return await this.load(prefixes);
  }

  private async load(prefixes: string[]): Promise<OfflineEntries> {
    const full = prefixes.map((p) => this.prefix + p);
    const keys = (await this.storage.getAllKeys()).filter((k) => under(k, full)).sort();
    const values = await Promise.all(keys.map((k) => this.storage.getItem(k)));
    return new Map(keys.flatMap((k, i) => {
      const raw = values[i];
      return raw === null || raw === undefined ? [] : [[k.slice(this.prefix.length), JSON.parse(raw)] as const];
    }));
  }

  transact<T>(prefixes: string[], fn: (entries: OfflineEntries) => OfflineChanges<T>): Promise<T> {
    const run = async () => {
      const { changes = [], result } = fn(await this.load(prefixes));
      const set: [string, string][] = [];
      const gone: string[] = [];
      for (const [k, v] of changes) {
        if (v === undefined) gone.push(this.prefix + k);
        else set.push([this.prefix + k, JSON.stringify(v)]);
      }
      const s = this.storage;
      if (set.length) {
        if (s.setMany) await s.setMany(Object.fromEntries(set));
        else if (s.multiSet) await s.multiSet(set);
        else for (const [k, v] of set) await s.setItem(k, v);
      }
      if (gone.length) {
        if (s.removeMany) await s.removeMany(gone);
        else if (s.multiRemove) await s.multiRemove(gone);
        else for (const k of gone) await s.removeItem(k);
      }
      return result;
    };
    const mine = this.turn.then(run, run);
    this.turn = mine.catch(() => {});
    return mine;
  }
}

/** IndexedDB where there is one, memory elsewhere. */
export function defaultOfflineStore(): OfflineStore {
  return typeof indexedDB === "undefined" ? new MemoryOfflineStore() : new IndexedDBOfflineStore();
}
