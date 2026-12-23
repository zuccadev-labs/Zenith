/**
 * The signed-in user's invitations to customers (tenants), sent by a customer's admin: list, accept, decline.
 * Only once the user's e-mail is verified (`/zen/tenant-invitations`).
 */
import { RESTController } from "../rest/RESTController.js";

/** A pending invitation addressed to the signed-in user's verified e-mail. */
export interface ZenithTenantInvitation {
  invitationId: string;
  tenantId: string;
  tenantName: string;
  role: string;
  /** ISO 8601. */
  expiresAt: string;
}

export class ZenithTenantInvitations {
  /**
   * The pending invitations (`GET /zen/tenant-invitations`). `emailVerified: false` (and no results) until the user
   * confirms the e-mail.
   */
  public static async list(): Promise<{ results: ZenithTenantInvitation[]; emailVerified: boolean }> {
    const res = await RESTController.request("GET", "/zen/tenant-invitations");
    return { results: Array.isArray(res?.results) ? res.results : [], emailVerified: res?.emailVerified !== false };
  }

  /** Joins the customer (`POST …/accept`). Someone else's or an expired invitation is code 101; already a member, 137. */
  public static async accept(invitationId: string): Promise<{ tenantId: string; tenantName: string; role: string }> {
    return await RESTController.request(
      "POST",
      `/zen/tenant-invitations/${encodeURIComponent(invitationId)}/accept`,
      {},
    );
  }

  /** Declines it (`POST …/decline`). */
  public static async decline(invitationId: string): Promise<{ tenantId: string }> {
    return await RESTController.request(
      "POST",
      `/zen/tenant-invitations/${encodeURIComponent(invitationId)}/decline`,
      {},
    );
  }
}
