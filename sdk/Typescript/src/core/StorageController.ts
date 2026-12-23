/**
 * Enterprise StorageController Interface
 * Agnóstico y asíncrono para soportar LocalStorage, Cookies, Memory y AsyncStorage (React Native).
 */
export interface StorageController {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryStorageAdapter implements StorageController {
  private store: Map<string, string> = new Map();

  async getItem(key: string): Promise<string | null> {
    return this.store.get(key) || null;
  }

  async setItem(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }

  async removeItem(key: string): Promise<void> {
    this.store.delete(key);
  }

  async clear(): Promise<void> {
    this.store.clear();
  }
}

/** EN: Where the session is kept: the browser's localStorage, its sessionStorage (gone when the tab closes), or memory. */
export type ZenithPersistence = "local" | "session" | "memory";

function webStore(kind: "local" | "session"): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return (kind === "session" ? window.sessionStorage : window.localStorage) ?? null;
  } catch {
    // A browser that blocks storage (privacy settings, sandboxed frames) throws on access.
    return null;
  }
}

/**
 * EN: The browser's Web Storage: `localStorage` by default (kept between visits), or `sessionStorage` (one tab, gone
 * when it closes).
 */
export class WebStorageAdapter implements StorageController {
  constructor(private readonly kind: "local" | "session" = "local") {}

  /** EN: The underlying Storage, or null where there is none. */
  public get store(): Storage | null {
    return webStore(this.kind);
  }

  async getItem(key: string): Promise<string | null> {
    return this.store?.getItem(key) ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    this.store?.setItem(key, value);
  }

  async removeItem(key: string): Promise<void> {
    this.store?.removeItem(key);
  }

  async clear(): Promise<void> {
    this.store?.clear();
  }
}

/**
 * @deprecated A cookie a script can read is no safer than localStorage, and it travels with every request to the
 * host. Use `persist: "cookie"`: the long-lived secret then lives in an HttpOnly cookie the server sets and no script
 * reads. This adapter now writes session cookies only (gone when the browser closes), `Secure` and
 * `SameSite=Strict`; it used to keep the token a year.
 */
export class CookieStorageAdapter implements StorageController {
  private static warned = false;

  constructor() {
    if (!CookieStorageAdapter.warned) {
      CookieStorageAdapter.warned = true;
      console.warn('[Zenith] CookieStorageAdapter is deprecated: use persist: "cookie" (an HttpOnly cookie set by the server).');
    }
  }

  async getItem(key: string): Promise<string | null> {
    if (typeof document === "undefined") return null;
    // Plain parsing: the key used to go into a RegExp unescaped (wrong matches, ReDoS with odd keys).
    const name = encodeURIComponent(key);
    for (const part of document.cookie.split(";")) {
      const eq = part.indexOf("=");
      if (eq > 0 && part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
    }
    // A year-long cookie of an older version (unencoded name): drop it rather than keep using it.
    if (name !== key && document.cookie.split(";").some((p) => p.trim().startsWith(`${key}=`))) {
      document.cookie = `${key}=; path=/; max-age=0`;
    }
    return null;
  }

  async setItem(key: string, value: string): Promise<void> {
    if (typeof document !== "undefined") {
      // No Max-Age or Expires: a session cookie, gone when the browser closes.
      document.cookie = `${encodeURIComponent(key)}=${encodeURIComponent(value)}; path=/; secure; samesite=strict`;
    }
  }

  async removeItem(key: string): Promise<void> {
    if (typeof document !== "undefined") {
      document.cookie = `${encodeURIComponent(key)}=; path=/; secure; samesite=strict; max-age=0`;
      document.cookie = `${key}=; path=/; max-age=0`; // and an older version's cookie
    }
  }

  async clear(): Promise<void> {
    // Cannot clear all cookies generically, would need to track keys. Not implementing for now.
    console.warn("CookieStorageAdapter.clear() is not implemented for security reasons.");
  }
}

/**
 * Singleton proxy manager para el almacenamiento, igual a Parse.Storage
 */
class ZenithStorageCore {
  private controller: StorageController;
  private mode: ZenithPersistence | "custom";

  constructor() {
    // Default to localStorage if available, otherwise memory.
    this.mode = webStore("local") ? "local" : "memory";
    this.controller = this.mode === "local" ? new WebStorageAdapter("local") : new MemoryStorageAdapter();
  }

  /** EN: A storage of your own (React Native's AsyncStorage, an encrypted store…). `persistence` then says "custom". */
  public setController(controller: StorageController) {
    this.controller = controller;
    this.mode = "custom";
  }

  /**
   * EN: Switches to a built-in storage. "local" or "session" fall back to memory where the browser has none. Moves
   * nothing: use `Zenith.setPersistence()` to carry the current session across.
   */
  public usePersistence(mode: ZenithPersistence): void {
    const web = mode === "memory" ? null : webStore(mode);
    this.mode = web ? mode : "memory";
    this.controller = web ? new WebStorageAdapter(mode as "local" | "session") : new MemoryStorageAdapter();
  }

  /** EN: The storage in use. */
  public get persistence(): ZenithPersistence | "custom" {
    return this.mode;
  }

  /** EN: Synchronous read, only for the browser's Web Storage (null otherwise). Lets the first render know the token. */
  public getItemSync(key: string): string | null {
    return this.controller instanceof WebStorageAdapter ? this.controller.store?.getItem(key) ?? null : null;
  }

  public async getItem(key: string): Promise<string | null> {
    return this.controller.getItem(key);
  }

  public async setItem(key: string, value: string): Promise<void> {
    return this.controller.setItem(key, value);
  }

  public async removeItem(key: string): Promise<void> {
    return this.controller.removeItem(key);
  }

  public async clear(): Promise<void> {
    return this.controller.clear();
  }
}

export const ZenithStorage = new ZenithStorageCore();
