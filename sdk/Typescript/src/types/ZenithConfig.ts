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
}

export interface ZenithContext {
  sessionToken?: string;
  installationId?: string;
  /** EN: Customer chosen with `Zenith.setTenant()`; overrides `config.tenantId`. `null` sends none. */
  tenantId?: string | null;
}
