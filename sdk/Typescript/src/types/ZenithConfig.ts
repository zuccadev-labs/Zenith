import type { ZenithSessionSignerSource } from "../auth/sessionSigner.js";

export interface ZenithConfig {
  appId: string;
  serverURL: string;
  javascriptKey?: string;
  /**
   * EN: Server-side scripts only (Node, Deno). `Zenith.initialize()` refuses it in a browser: a master key in a web
   * bundle is readable by anyone, and the server only takes it from loopback anyway.
   */
  masterKey?: string;
  clientKey?: string;
  restApiKey?: string;
  /**
   * EN: Customer (tenant) sent as `Zen-Tenant-Id` on every request; a signed-in user must be a member of it.
   * Change it later with `Zenith.setTenant()`, or per call with `{ tenantId }`.
   */
  tenantId?: string;
  /**
   * EN: Where the session (token and current user) is kept. "local" (default in a browser): between visits, until it
   * expires or signs out. "session": this tab only, gone when it closes (a "keep me signed in" left unticked).
   * "memory": nowhere, gone on reload. Change it later with `Zenith.setPersistence()`. Ignored after
   * `ZenithStorage.setController()`.
   *
   * "cookie" (browsers, a server with `engineAuth.cookieSessions`): the long-lived secret lives in an HttpOnly cookie
   * no script can read, the page keeps a short access token in memory only, and the SDK renews it with a proof
   * signed by a browser key (`sessionSigner`). Only the non-secret cached user is kept in localStorage.
   */
  persist?: "local" | "session" | "memory" | "cookie";
  /**
   * EN: The browser key of `persist: "cookie"`: a {@link ZenithSessionSigner}, or a function that loads one (called
   * on the first sign-in or renewal, so a dynamic `import()` keeps it out of the main bundle).
   */
  sessionSigner?: ZenithSessionSignerSource;
  /**
   * EN: A device key (`dk_live_…`) from the device flow (`pollDeviceToken`). Sent as an API key instead of the
   * session; change it later with `Zenith.useDeviceKey()`. Keep it in the device's own secret store, never in a web
   * bundle.
   */
  deviceKey?: string;
}

export interface ZenithContext {
  sessionToken?: string;
  installationId?: string;
  /** EN: Customer chosen with `Zenith.setTenant()`; overrides `config.tenantId`. `null` sends none. */
  tenantId?: string | null;
  /** EN: Device key chosen with `Zenith.useDeviceKey()`; overrides `config.deviceKey`. `null` sends none. */
  deviceKey?: string | null;
}
