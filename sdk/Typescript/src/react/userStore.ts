/**
 * @module userStore
 * Singleton user state store — enterprise pattern for React 18.
 *
 * Design principles (large-corp grade):
 * 1. Single source of truth — one ZenithUser instance for ALL hook consumers.
 *    Multiple `useZenithUser()` calls share state, not each getting its own copy.
 * 2. useSyncExternalStore-compatible — React 18 concurrent-safe external store.
 * 3. Cross-tab synchronization — Zenith.onSessionChange (BroadcastChannel, or the storage event) carries sign-in
 *    and sign-out to every open tab; a 209 on any request or the session's expiry signs out everywhere.
 * 4. Zero redundant requests — init() is idempotent; second call is a no-op.
 * 5. Session token in localStorage, or sessionStorage with `persist: "session"` (same as Parse SDK).
 *    For apps requiring stricter security, swap to an httpOnly cookie via a
 *    server-side token proxy — that's a backend architectural decision.
 */

import type { ZenithUser } from "../objects/ZenithUser.js";
import { Zenith } from "../core/Zenith.js";

type Listener = () => void;

// setTimeout cannot wait longer than this (about 24.8 days); a later expiry is checked again then.
const MAX_TIMER_MS = 2_147_483_647;

class UserStore {
  // ── State ──────────────────────────────────────────────────────────────────
  private _user: ZenithUser | null = null;
  private _loading = true;
  private _expiresAt: Date | null = null;
  private _initialized = false;
  private _listeners = new Set<Listener>();
  private _expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private _generation = 0;

  // ── Initialization ─────────────────────────────────────────────────────────

  /**
   * Idempotent init — safe to call from multiple components.
   * First call loads the stored session and checks it with the server; later calls are no-ops.
   * Follows the session from then on: a 209 on any request, its expiry, and sign-in or sign-out in other tabs.
   */
  async init(): Promise<void> {
    if (this._initialized) return;
    this._initialized = true;

    Zenith.onSessionChange((reason) => {
      if (reason === "remote") {
        void this.refresh();
      } else if (reason === "signin") {
        void this._adoptCurrent();
      } else if (!Zenith.sessionToken) {
        this.clearUser();
      }
    });

    await this.refresh();
  }

  /**
   * Loads the stored user at once, then checks the session with the server (`/users/me` and `/sessions/me`).
   * A 209 signs out; being offline keeps the stored user.
   */
  async refresh(): Promise<void> {
    // Lazy import to avoid circular dependencies
    const { ZenithUser } = await import("../objects/ZenithUser.js");
    const generation = ++this._generation;
    this._loading = true;
    this._notify();
    let user: ZenithUser | null = null;
    try {
      // 1. Fast path: the stored user (localStorage, sessionStorage or memory).
      user = await ZenithUser.currentAsync();
    } catch {
      user = null;
    }
    if (generation !== this._generation) return;
    this._user = user;
    this._loading = false;
    if (!user) this._setExpiry(null);
    this._notify();
    // 2. Check it with the server in the background.
    if (user) void this._validate(generation);
  }

  // ── Mutations ──────────────────────────────────────────────────────────────

  /** Called after signUp / logIn to immediately update all consumers. */
  setUser(user: ZenithUser | null): void {
    if (user && user === this._user && this._expiresAt) return;
    this._generation++;
    this._user = user;
    this._loading = false;
    if (!user) this._setExpiry(null);
    this._notify();
    if (user) void this._loadExpiry(this._generation);
  }

  clearUser(): void {
    this._generation++;
    this._user = null;
    this._loading = false;
    this._setExpiry(null);
    this._notify();
  }

  // ── useSyncExternalStore API ───────────────────────────────────────────────
  // React 18 concurrent-safe: no tearing, no extra renders.

  /** Subscribe to store changes. Returns an unsubscribe function. */
  subscribe(listener: Listener): () => void {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  /** Snapshot for useSyncExternalStore — must be referentially stable when unchanged. */
  getUser = (): ZenithUser | null => this._user;
  getLoading = (): boolean => this._loading;
  /** When the current session expires (from `/sessions/me`); null while unknown or signed out. */
  getExpiresAt = (): Date | null => this._expiresAt;

  // ── Private ────────────────────────────────────────────────────────────────

  private async _adoptCurrent(): Promise<void> {
    const { ZenithUser } = await import("../objects/ZenithUser.js");
    const user = ZenithUser.current();
    if (user && user !== this._user) this.setUser(user);
  }

  private async _validate(generation: number): Promise<void> {
    const { ZenithUser } = await import("../objects/ZenithUser.js");
    try {
      const fresh = await ZenithUser.fetchCurrent();
      if (generation !== this._generation) return;
      if (!fresh) {
        this.clearUser();
        return;
      }
      this._user = fresh;
      this._notify();
      await this._loadExpiry(generation);
    } catch {
      // Offline or a server error: keep the stored user; the next request tells.
    }
  }

  private async _loadExpiry(generation: number): Promise<void> {
    const { ZenithUser } = await import("../objects/ZenithUser.js");
    try {
      const session = await ZenithUser.currentSession();
      if (generation !== this._generation) return;
      if (!session) {
        this.clearUser();
        return;
      }
      this._setExpiry(session.expiresAt);
      this._notify();
    } catch {
      // Unknown for now: no timer.
    }
  }

  private _setExpiry(expiresAt: Date | null): void {
    if (this._expiryTimer) clearTimeout(this._expiryTimer);
    this._expiryTimer = null;
    this._expiresAt = expiresAt;
    if (!expiresAt) return;
    const wait = expiresAt.getTime() - Date.now();
    if (wait <= 0) {
      void Zenith.endSession("expired");
      return;
    }
    this._expiryTimer = setTimeout(() => this._setExpiry(expiresAt), Math.min(wait, MAX_TIMER_MS));
    // Node and Deno: do not keep the process alive for this timer.
    (this._expiryTimer as unknown as { unref?: () => void }).unref?.();
  }

  private _notify(): void {
    this._listeners.forEach((l) => l());
  }
}

/** Singleton — one per app instance. */
export const userStore = new UserStore();
