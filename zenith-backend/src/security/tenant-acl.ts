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
import { ZenithError, ZenithErrorCode } from "../core/errors.ts";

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

/**
 * The `tenantId` of a write to a class declared tenant-scoped (`defineSchema(…, { tenantScoped: true })`), checked
 * against the customer of the request that writes (`requestTenant`). The master key may write any; anyone else:
 *
 * - on create, an absent `tenantId` becomes the request's customer, and a different one is refused (119);
 * - on update, a `tenantId` in the change (a value or `{__op: "Delete"}`) must be the request's customer (119).
 *
 * A request without a customer cannot write one. Other classes are untouched: `tenantId` is a field like any other.
 * Changes `data` in place.
 */
export function stampTenant(
  data: Record<string, unknown>,
  opts: { create: boolean; requestTenant?: string; master: boolean },
): void {
  const has = Object.hasOwn(data, "tenantId") && data.tenantId !== undefined;
  if (opts.master) {
    if (opts.create && !has && opts.requestTenant) data.tenantId = opts.requestTenant;
    return;
  }
  if (!has) {
    if (opts.create && opts.requestTenant) data.tenantId = opts.requestTenant;
    return;
  }
  if (typeof data.tenantId !== "string" || data.tenantId !== opts.requestTenant) {
    throw new ZenithError(
      ZenithErrorCode.OPERATION_FORBIDDEN,
      opts.requestTenant
        ? `tenantId must be this request's customer (${opts.requestTenant}).`
        : "tenantId needs a request of that customer (Zen-Tenant-Id).",
      403,
    );
  }
}
