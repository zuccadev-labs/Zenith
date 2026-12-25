import type { ZenithConfig, ZenithContext } from "../types/ZenithConfig.js";
import { ZenithStorage, type ZenithPersistence } from "./StorageController.js";
import { ZenithCloud } from "../objects/ZenithCloud.js";
import { ZenithFile } from "../objects/ZenithFile.js";
import { ZenithCloudFunctionMissingError, ZenithError, ZenithErrorCode } from "./ZenithError.js";
import type { CookieSession } from "../auth/cookieSession.js";

/**
 * Calls a Cloud Code function of the app's own, and explains its absence: the server has no such function built in.
 */
async function appFunction(name: string, params: Record<string, unknown>, what: string): Promise<any> {
  try {
    return await ZenithCloud.run(name, params);
  } catch (e) {
    if (e instanceof ZenithCloudFunctionMissingError) {
      throw new ZenithCloudFunctionMissingError(
        `${what} calls the Cloud Code function "${name}", which this app does not define. ` +
          `Define it with Zen.Cloud.define("${name}", …) (the server has none built in).`,
        name,
      );
    }
    throw e;
  }
}

/**
 * @class ZenithAIWrapper
 * Calls the app's own Cloud Code function `ai_prompt` (`{agentId, input}` → `{response}`). Zenith has none built in:
 * its `ai` piece (`/ai/chat`, `/ai/rag`) is master-only, so a client goes through a function the app defines.
 */
class ZenithAIWrapper {
  /**
   * Runs the app's `ai_prompt` function. Throws `ZenithCloudFunctionMissingError` when the app has not defined it.
   * @param agentId The identifier of the AI agent model to use.
   * @param input The text prompt to process.
   */
  public async prompt(agentId: string, input: string): Promise<string> {
    const res = await appFunction("ai_prompt", { agentId, input }, "Zenith.AI.prompt");
    return res?.response || res;
  }
}

/**
 * @class ZenithWeb3Wrapper
 * Calls the app's own Cloud Code function `web3_call` (`{contract, method, args}`). Zenith has none built in.
 */
class ZenithWeb3Wrapper {
  /**
   * Runs the app's `web3_call` function. Throws `ZenithCloudFunctionMissingError` when the app has not defined it.
   * @param contract The contract address.
   * @param method The ABI method to invoke.
   * @param args The arguments for the method.
   */
  public async call(contract: string, method: string, args: any[]): Promise<any> {
    return await appFunction("web3_call", { contract, method, args }, "Zenith.Web3.call");
  }
}

/**
 * EN: Why the session changed. "signin" and "signout": this tab. "invalid": the server answered 209 (revoked, expired or
 * deleted), so the SDK dropped it. "expired": its `expiresAt` passed. "remote": another tab of the same app signed
 * in or out; read `Zenith.sessionToken` again. "refresh": a cookie session renewed its access token (same user).
 */
export type ZenithSessionChange = "signin" | "signout" | "invalid" | "expired" | "remote" | "refresh";

/** A browser page: a master key there would ship in the bundle. */
function inBrowser(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}
/** `Zenith.endSession()` and `ZenithUser.logOut()` wait for the promises their listeners return. */
export type ZenithSessionListener = (reason: ZenithSessionChange) => void | Promise<void>;

const ZenithAI = new ZenithAIWrapper();
const ZenithWeb3 = new ZenithWeb3Wrapper();

class ZenithCore {
  private config: ZenithConfig | null = null;
  private ctx: ZenithContext = {};
  private listeners = new Set<ZenithSessionListener>();
  private channel: BroadcastChannel | null = null;
  private onStorage: ((e: StorageEvent) => void) | null = null;
  private cookieMode = false;
  private cookieP: Promise<CookieSession> | null = null;

  // Namespaces (DX Parity)
  public Cloud = ZenithCloud;
  public File = ZenithFile;
  public AI = ZenithAI;
  public Web3 = ZenithWeb3;

  /**
   * EN: Initializes the Zenith SDK. Must be called before using any features.
   * ES: Inicializa el SDK de Zenith. Debe llamarse antes de usar cualquier característica.
   * 
   * @param config The server configuration
   */
  public initialize(config: ZenithConfig) {
    if (config.masterKey && inBrowser()) {
      throw new ZenithError(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        "The master key cannot be used in a browser: anyone can read it from the bundle. Use it only in server-side scripts.",
      );
    }
    // Strip trailing slash from server URL
    if (config.serverURL.endsWith('/')) {
      config.serverURL = config.serverURL.slice(0, -1);
    }
    this.config = config;
    this.cookieMode = config.persist === "cookie";
    this.cookieP = null;
    if (config.persist && ZenithStorage.persistence !== "custom") {
      // A cookie session keeps only non-secret data (the cached user, a marker) in localStorage.
      ZenithStorage.usePersistence(config.persist === "cookie" ? "local" : config.persist);
    }

    if (this.cookieMode) {
      // The access token lives in memory only; a token left by an earlier "local" session is removed.
      void ZenithStorage.removeItem(this.tokenKey()).catch(() => {});
      this.listenToOtherTabs();
      return;
    }

    // Read Web Storage synchronously so the first render already has the token; any other storage loads in the
    // background (the proper way is ZenithUser.currentAsync()).
    const storedToken = ZenithStorage.getItemSync(this.tokenKey());
    if (storedToken) {
      this.ctx.sessionToken = storedToken;
    } else {
      ZenithStorage.getItem(this.tokenKey()).then(token => {
        if (token && !this.ctx.sessionToken) this.ctx.sessionToken = token;
      }).catch(() => {});
    }
    this.listenToOtherTabs();
  }

  /** EN: Storage key of the session token. */
  public tokenKey(): string {
    return `Zenith/${this.getConfig().appId}/sessionToken`;
  }

  /** EN: Storage key of the cached current user. */
  public userKey(): string {
    return `Zenith/${this.getConfig().appId}/currentUser`;
  }

  /**
   * EN: Calls `listener` whenever the session changes: signed in or out here, dropped after a 209 or its expiry, or
   * changed by another tab. Returns the function that stops listening.
   */
  public onSessionChange(listener: ZenithSessionListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * EN: Moves the session to another storage and keeps it there from now on: call it with the "keep me signed in"
   * choice before or after signing in. "local" keeps it between visits; "session", in this tab until it closes.
   */
  public async setPersistence(mode: ZenithPersistence): Promise<void> {
    if (this.cookieMode) {
      throw new ZenithError(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        'A cookie session keeps its token in memory only: setPersistence() does not apply with persist: "cookie".',
      );
    }
    if (ZenithStorage.persistence === mode) return;
    const token = this.config ? await ZenithStorage.getItem(this.tokenKey()) : null;
    const user = this.config ? await ZenithStorage.getItem(this.userKey()) : null;
    if (this.config) {
      await ZenithStorage.removeItem(this.tokenKey());
      await ZenithStorage.removeItem(this.userKey());
    }
    ZenithStorage.usePersistence(mode);
    if (this.config) {
      if (token) await ZenithStorage.setItem(this.tokenKey(), token);
      if (user) await ZenithStorage.setItem(this.userKey(), user);
    }
  }

  /** EN: The storage the session is kept in. */
  public get persistence(): ZenithPersistence | "custom" | "cookie" {
    return this.cookieMode ? "cookie" : ZenithStorage.persistence;
  }

  /** EN: Whether the session is a cookie session (`persist: "cookie"`). */
  public get usesCookieSession(): boolean {
    return this.cookieMode;
  }

  /** EN: The cookie session machinery, loaded on first use (only with `persist: "cookie"`). */
  public cookieSession(): Promise<CookieSession> {
    if (!this.cookieP) {
      this.cookieP = import("../auth/cookieSession.js").then((m) => new m.CookieSession());
      this.cookieP.catch(() => (this.cookieP = null));
    }
    return this.cookieP;
  }

  /**
   * EN: With `persist: "cookie"`: renews the access token now (`POST /session/refresh`), one tab at a time. Resolves
   * true when this tab holds a fresh token. The SDK also renews on its own before the token expires and before a
   * request that would carry an expired one.
   */
  public async refreshSession(): Promise<boolean> {
    if (!this.cookieMode) return false;
    return await (await this.cookieSession()).refresh(true);
  }

  /**
   * EN: The token the next request should carry: with a cookie session, renewed first when it is missing or about to
   * expire (after a reload, say). Otherwise the stored one.
   */
  public async ensureSession(): Promise<string | undefined> {
    if (!this.cookieMode) return this.ctx.sessionToken;
    return await (await this.cookieSession()).ensure();
  }

  /** EN: Internal: a renewed access token (memory only), from this tab's renewal or another tab's. */
  public adoptAccessToken(token: string, reason: "refresh" | "remote"): void {
    this.ctx.sessionToken = token;
    this.emit(reason === "remote" ? "refresh" : reason);
  }

  /**
   * EN: Sends `key` (a device key, `dk_live_…`) as the API key of every request instead of the session; `null` sends
   * none and `undefined` goes back to `initialize({ deviceKey })`.
   */
  public useDeviceKey(key: string | null | undefined): void {
    this.ctx.deviceKey = key;
  }

  /** EN: The device key the next requests carry, if any. */
  public get deviceKey(): string | undefined {
    if (this.ctx.deviceKey === null) return undefined;
    return this.ctx.deviceKey ?? this.config?.deviceKey;
  }

  /**
   * EN: Drops the session here without calling the server: the token and the cached user leave memory and storage,
   * other tabs hear of it, and listeners get `reason`. The SDK calls it on a 209; call it with "expired" when
   * `expiresAt` passes.
   */
  public async endSession(reason: "invalid" | "expired" | "signout" = "invalid"): Promise<void> {
    this.ctx.sessionToken = undefined;
    if (this.cookieP) (await this.cookieP.catch(() => null))?.forget();
    if (this.config) {
      await ZenithStorage.removeItem(this.tokenKey());
      await ZenithStorage.removeItem(this.userKey());
    }
    await this.announce(reason, "signout");
  }

  // Other tabs of the same app: a BroadcastChannel where there is one, else the storage event (localStorage only).
  // Messages carry no token: the tab that hears one reads its own storage again.
  private listenToOtherTabs(): void {
    this.channel?.close();
    this.channel = null;
    if (this.onStorage && typeof window !== "undefined") window.removeEventListener("storage", this.onStorage);
    this.onStorage = null;
    const appId = this.getConfig().appId;
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(`Zenith/${appId}/session`);
      // Node and Deno: do not keep the process alive for this channel.
      (channel as unknown as { unref?: () => void }).unref?.();
      channel.onmessage = (e: MessageEvent<{ kind?: string }>) => void this.reloadFromStorage(e.data?.kind);
      this.channel = channel;
    } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      this.onStorage = (e: StorageEvent) => {
        if (e.key === null || e.key === this.tokenKey()) void this.reloadFromStorage();
      };
      window.addEventListener("storage", this.onStorage);
    }
  }

  private async reloadFromStorage(kind?: string): Promise<void> {
    if (this.cookieMode) {
      // The token never touches storage: a new one arrives on the cookie session's channel; a sign-out drops it.
      if (kind === "signout") {
        this.ctx.sessionToken = undefined;
        if (this.cookieP) (await this.cookieP.catch(() => null))?.forget();
      }
      this.emit("remote");
      return;
    }
    try {
      this.ctx.sessionToken = (await ZenithStorage.getItem(this.tokenKey())) ?? undefined;
    } catch {
      // Keep what this tab had.
    }
    this.emit("remote");
  }

  private announce(reason: ZenithSessionChange, kind: "signin" | "signout"): Promise<unknown> {
    try {
      this.channel?.postMessage({ kind });
    } catch {
      // A closed channel: other tabs find out on their next request.
    }
    return this.emit(reason);
  }

  private emit(reason: ZenithSessionChange): Promise<unknown> {
    const failed = (err: unknown) => console.error("[Zenith] session listener failed:", err);
    const waiting: Promise<void>[] = [];
    for (const listener of [...this.listeners]) {
      try {
        const done = listener(reason);
        if (done instanceof Promise) waiting.push(done.catch(failed));
      } catch (err) {
        failed(err);
      }
    }
    return Promise.all(waiting);
  }

  public getConfig(): ZenithConfig {
    if (!this.config) {
      throw new Error("Zenith SDK is not initialized. Call Zenith.initialize() first.");
    }
    return this.config;
  }

  public getContext(): ZenithContext {
    return this.ctx;
  }

  public async setSessionTokenAsync(token: string | undefined): Promise<void> {
    const changed = token !== this.ctx.sessionToken;
    this.ctx.sessionToken = token;
    if (this.config && this.cookieMode) {
      // Memory only.
    } else if (this.config) {
      if (token) {
        await ZenithStorage.setItem(this.tokenKey(), token);
      } else {
        await ZenithStorage.removeItem(this.tokenKey());
      }
    }
    if (changed) this.announce(token ? "signin" : "signout", token ? "signin" : "signout");
  }

  public setSessionToken(token: string | undefined) {
    // Legacy synchronous method, delegates to async in background
    this.setSessionTokenAsync(token).catch(err => console.error("[Zenith] Error setting session token:", err));
  }

  /**
   * EN: Chooses the customer (tenant) sent as `Zen-Tenant-Id` on the next requests; `null` sends none and
   * `undefined` goes back to `initialize({ tenantId })`. LiveQuery sends it in `connect` when its socket opens.
   */
  public setTenant(tenantId: string | null | undefined): void {
    this.ctx.tenantId = tenantId;
  }

  /** EN: The customer the next requests are sent for, if any. */
  public get tenantId(): string | undefined {
    if (this.ctx.tenantId === null) return undefined;
    return this.ctx.tenantId ?? this.config?.tenantId;
  }

  public get sessionToken(): string | undefined {
    return this.ctx.sessionToken;
  }
}

export const Zenith = new ZenithCore();
