import { RESTController, type RequestOptions } from "../rest/RESTController.js";

/** A member of a customer (tenant). `username` and `email` come only for those who joined by accepting an invitation. */
export interface ZenithTenantMember {
  userId: string;
  role: string;
  accepted?: true;
  createdAt?: string;
  username?: string;
  email?: string;
  missing?: true;
}

/** A pending invitation to a customer. */
export interface ZenithTenantPendingInvitation {
  invitationId: string;
  email: string;
  role: string;
  expiresAt: string;
  /** `key:<id>` or `master`. */
  invitedBy: string;
  createdAt?: string;
}

/** An API key of a customer, members' device keys included (`kind: "device"`). Never the secret. */
export interface ZenithTenantKey {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  createdBy?: string;
  lastUsedAt?: string;
  expiresAt?: string;
  revokedAt?: string;
  tenantId: string;
  kind?: "device";
  ownerId?: string;
  app?: string;
  [field: string]: unknown;
}

/** A licence of a customer, with its plan's effective limits. */
export interface ZenithLicense {
  app: string;
  plan: string;
  status: string;
  limits: Record<string, unknown>;
  unlimited?: true;
  expiresAt?: string;
}

/** Usage of a month (`/metering/usage`): totals and breakdowns, each `{ok, error, denied}`. */
export interface ZenithUsage {
  month: string;
  tenantId?: string;
  totals: { ok: number; error: number; denied: number; billable: number; operator?: number };
  byTenant?: Record<string, { ok: number; error: number; denied: number }>;
  byMicroApp: Record<string, { ok: number; error: number; denied: number }>;
  bySubject: Record<string, { ok: number; error: number; denied: number }>;
  byOperation: Record<string, { ok: number; error: number; denied: number }>;
  byDay: Record<string, { ok: number; error: number; denied: number }>;
}

const enc = encodeURIComponent;

/**
 * Administers one customer (`/t/:tenantId/*`): members, invitations and keys. The server takes only a key of that
 * customer with the scope `tenant:admin` (or the master key): a user session, even the owner's, is refused with code
 * 119. So this runs where that key is safe (a server, a CLI), never in a web page.
 *
 * @example
 * const acme = new ZenithTenantAdmin("acme", process.env.ACME_ADMIN_KEY);
 * await acme.invite("ana@example.com", "admin");
 */
export class ZenithTenantAdmin {
  constructor(public readonly tenantId: string, private readonly adminKey?: string) {}

  private opts(): RequestOptions {
    return this.adminKey ? { apiKey: this.adminKey } : {};
  }

  private path(rest: string): string {
    return `/t/${enc(this.tenantId)}${rest}`;
  }

  /** The members and their roles. */
  public async members(): Promise<ZenithTenantMember[]> {
    const res = await RESTController.request("GET", this.path("/members"), undefined, this.opts());
    return Array.isArray(res?.results) ? res.results : [];
  }

  /**
   * Invites `email` with `role` (`member` by default), valid 7 days, whether or not it has an account; the person
   * accepts with `ZenithTenantInvitations.accept`. At most 100 pending and 30 an hour (code 155).
   */
  public async invite(email: string, role?: string): Promise<{ invitationId: string; role: string; expiresAt: string }> {
    return await RESTController.request("POST", this.path("/members"), { email, ...(role ? { role } : {}) }, this.opts());
  }

  /** Changes a member's role. The last owner cannot stop being one (code 119). */
  public async setRole(userId: string, role: string): Promise<{ userId: string; role: string }> {
    return await RESTController.request("PUT", this.path(`/members/${enc(userId)}`), { role }, this.opts());
  }

  /** Removes a member; closes their LiveQuery connections in this customer. */
  public async removeMember(userId: string): Promise<void> {
    await RESTController.request("DELETE", this.path(`/members/${enc(userId)}`), undefined, this.opts());
  }

  /** The pending invitations. */
  public async invitations(): Promise<ZenithTenantPendingInvitation[]> {
    const res = await RESTController.request("GET", this.path("/invitations"), undefined, this.opts());
    return Array.isArray(res?.results) ? res.results : [];
  }

  /** Withdraws a pending invitation. */
  public async revokeInvitation(invitationId: string): Promise<void> {
    await RESTController.request("DELETE", this.path(`/invitations/${enc(invitationId)}`), undefined, this.opts());
  }

  /** The customer's keys, members' device keys included. */
  public async keys(): Promise<ZenithTenantKey[]> {
    const res = await RESTController.request("GET", this.path("/keys"), undefined, this.opts());
    return Array.isArray(res?.results) ? res.results : [];
  }

  /**
   * Creates a key of this customer: scopes within the caller's (never `*`, `keys:*` or `keys:manage`), within the
   * licence's cap. The secret comes back once, in `key`.
   */
  public async createKey(options: {
    name: string;
    scopes?: string[];
    metadata?: Record<string, unknown>;
    /** ISO 8601 date or a duration such as "90d". */
    expiresIn?: string;
  }): Promise<{ key: string; record: ZenithTenantKey }> {
    return await RESTController.request("POST", this.path("/keys"), options, this.opts());
  }

  /** Revokes a key at once (a member's device key too). The last `tenant:admin` key cannot be revoked (code 119). */
  public async revokeKey(keyId: string): Promise<void> {
    await RESTController.request("DELETE", this.path(`/keys/${enc(keyId)}`), undefined, this.opts());
  }

  /**
   * The customer's licences (`GET /t/:tenantId/licenses`). Also works with the session of a member (any role) or any
   * key of the customer, so a page can call it: `ZenithTenantAdmin.licenses("acme")`.
   */
  public static async licenses(tenantId: string, options?: RequestOptions): Promise<ZenithLicense[]> {
    const res = await RESTController.request("GET", `/t/${enc(tenantId)}/licenses`, undefined, options);
    return Array.isArray(res?.results) ? res.results : [];
  }

  /**
   * Usage of a month (`GET /metering/usage`, `month` as `YYYY-MM`, the current one by default). The server takes a
   * key of the customer with `analytics:read` (pinned to its own customer) or the master key; a user session gets
   * code 119.
   */
  public static async usage(options: { month?: string; apiKey?: string } = {}): Promise<ZenithUsage> {
    return await RESTController.request(
      "GET",
      "/metering/usage",
      options.month ? { month: options.month } : undefined,
      options.apiKey ? { apiKey: options.apiKey } : {},
    );
  }
}
