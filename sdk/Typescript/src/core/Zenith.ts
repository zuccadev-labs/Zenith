import type { ZenithConfig, ZenithContext } from "../types/ZenithConfig.js";
import { ZenithStorage, type ZenithPersistence } from "./StorageController.js";
import { ZenithCloud } from "../objects/ZenithCloud.js";
import { ZenithFile } from "../objects/ZenithFile.js";

/**
 * @class ZenithAIWrapper
 * Wrapper for enterprise AI orchestration in the Zenith backend.
 */
class ZenithAIWrapper {
  /**
   * Dispatches a prompt to an AI agent configured in the Zenith Cloud.
   * @param agentId The identifier of the AI agent model to use.
   * @param input The text prompt to process.
   */
  public async prompt(agentId: string, input: string): Promise<string> {
    const res = await ZenithCloud.run("ai_prompt", { agentId, input });
    return res.response || res;
  }
}

/**
 * @class ZenithWeb3Wrapper
 * Wrapper for native Web3 interactions securely brokered by Zenith Cloud.
 */
class ZenithWeb3Wrapper {
  /**
   * Executes a smart contract read/write via the backend to avoid exposing client RPCs.
   * @param contract The contract address.
   * @param method The ABI method to invoke.
   * @param args The arguments for the method.
   */
  public async call(contract: string, method: string, args: any[]): Promise<any> {
    return await ZenithCloud.run("web3_call", { contract, method, args });
  }
}

/**
 * EN: Why the session changed. "signin" and "signout": this tab. "invalid": the server answered 209 (revoked, expired or
 * deleted), so the SDK dropped it. "expired": its `expiresAt` passed. "remote": another tab of the same app signed
 * in or out; read `Zenith.sessionToken` again.
 */
export type ZenithSessionChange = "signin" | "signout" | "invalid" | "expired" | "remote";
export type ZenithSessionListener = (reason: ZenithSessionChange) => void;

const ZenithAI = new ZenithAIWrapper();
const ZenithWeb3 = new ZenithWeb3Wrapper();

class ZenithCore {
  private config: ZenithConfig | null = null;
  private ctx: ZenithContext = {};
  private listeners = new Set<ZenithSessionListener>();
  private channel: BroadcastChannel | null = null;
  private onStorage: ((e: StorageEvent) => void) | null = null;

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
    // Strip trailing slash from server URL
    if (config.serverURL.endsWith('/')) {
      config.serverURL = config.serverURL.slice(0, -1);
    }
    this.config = config;
    if (config.persist && ZenithStorage.persistence !== "custom") ZenithStorage.usePersistence(config.persist);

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
  public get persistence(): ZenithPersistence | "custom" {
    return ZenithStorage.persistence;
  }

  /**
   * EN: Drops the session here without calling the server: the token and the cached user leave memory and storage,
   * other tabs hear of it, and listeners get `reason`. The SDK calls it on a 209; call it with "expired" when
   * `expiresAt` passes.
   */
  public async endSession(reason: "invalid" | "expired" | "signout" = "invalid"): Promise<void> {
    this.ctx.sessionToken = undefined;
    if (this.config) {
      await ZenithStorage.removeItem(this.tokenKey());
      await ZenithStorage.removeItem(this.userKey());
    }
    this.announce(reason, "signout");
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
      channel.onmessage = () => void this.reloadFromStorage();
      this.channel = channel;
    } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      this.onStorage = (e: StorageEvent) => {
        if (e.key === null || e.key === this.tokenKey()) void this.reloadFromStorage();
      };
      window.addEventListener("storage", this.onStorage);
    }
  }

  private async reloadFromStorage(): Promise<void> {
    try {
      this.ctx.sessionToken = (await ZenithStorage.getItem(this.tokenKey())) ?? undefined;
    } catch {
      // Keep what this tab had.
    }
    this.emit("remote");
  }

  private announce(reason: ZenithSessionChange, kind: "signin" | "signout"): void {
    try {
      this.channel?.postMessage({ kind });
    } catch {
      // A closed channel: other tabs find out on their next request.
    }
    this.emit(reason);
  }

  private emit(reason: ZenithSessionChange): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(reason);
      } catch (err) {
        console.error("[Zenith] session listener failed:", err);
      }
    }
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
    if (this.config) {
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
