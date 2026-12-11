/**
 * @module @zenith/security/tenant-acl
 *
 * ACL and CLP entries `tenant:<tenantId>`: "the members of that customer" (ADR-022, multiTenant piece).
 *
 * A caller holds `tenant:<id>` only for the customer its request runs in, and only when that customer is its own:
 *
 * - a signed-in user whose `_TenantMember` row the tenant gate found (`principal.tenantRole` set by the gate), never
 *   the operator acting in a customer it is not a member of (`principal.operator`);
 * - an API key that belongs to that customer (`apiKey.tenantId`).
 *
 * A member of two customers holds `tenant:a` while it acts in `a` (`Zen-Tenant-Id: a`) and `tenant:b` while it acts
 * in `b`, never both at once: an object shared with one customer is never read from a request of another. Without the
 * multiTenant piece nobody holds one (nothing sets `tenantRole`), so such entries grant nothing: fail closed.
 */
import type { ZenithPrincipal } from "../core/types.ts";

/** A customer's id, as the multiTenant piece accepts it (tenant.trait.ts). */
export const TENANT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** The prefix of an ACL or CLP entry that names a customer's members. */
export const TENANT_ACL_PREFIX = "tenant:";

/** Whether `who` is a well-formed `tenant:<id>` entry. */
export const isTenantEntry = (who: string): boolean =>
  who.startsWith(TENANT_ACL_PREFIX) && TENANT_ID_PATTERN.test(who.slice(TENANT_ACL_PREFIX.length));

/**
 * The customer whose `tenant:<id>` entries the caller holds, or undefined. `tenantId` is the request's customer as
 * the tenant gate left it; `principal` who calls (core/router.ts, principalOf, after the gates).
 */
export function tenantMemberOf(
  tenantId: unknown,
  principal: ZenithPrincipal | undefined,
): string | undefined {
  if (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId) || !principal) {
    return undefined;
  }
  if (principal.kind === "apiKey") return principal.tenantId === tenantId ? tenantId : undefined;
  if (principal.kind === "user") {
    const role = principal.tenantRoleRaw ?? principal.tenantRole;
    return principal.tenantId === tenantId && !principal.operator && typeof role === "string"
      ? tenantId
      : undefined;
  }
  return undefined;
}
