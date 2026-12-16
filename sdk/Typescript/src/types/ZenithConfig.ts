export interface ZenithConfig {
  appId: string;
  serverURL: string;
  javascriptKey?: string;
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
   */
  persist?: "local" | "session" | "memory";
}

export interface ZenithContext {
  sessionToken?: string;
  installationId?: string;
  /** EN: Customer chosen with `Zenith.setTenant()`; overrides `config.tenantId`. `null` sends none. */
  tenantId?: string | null;
}
