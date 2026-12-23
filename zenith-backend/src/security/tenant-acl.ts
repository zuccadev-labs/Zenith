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
  if (principal.kind === "apiKey" || principal.kind === "device") {
    return principal.tenantId === tenantId ? tenantId : undefined;
  }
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
 * against the customer of the request that writes (`requestTenant`). A tenant-scoped class is isolated per customer:
 * besides this check, reads see only the request's customer and updates and deletes match only its rows
 * (rest/crud.guard.ts tenantScopeFilter, core/cloud.ts Zen.DB). The master key may write any customer; anyone else:
 *
 * - needs a request of a customer: without one nothing is written (119);
 * - on create, an absent `tenantId` becomes the request's customer, and a different one is refused (119);
 * - on update, a `tenantId` in the change must be the request's customer (119).
 *
 * `tenantId` takes plain values only: an operation on it (`Delete`, `AddRelation`, `Add`…) is refused (119), the
 * master key's `Delete` excepted. Callers pass the fields as sent, before relation operations are taken out of them.
 * Other classes are untouched: `tenantId` is a field like any other. Changes `data` in place.
 */
export function stampTenant(
  data: Record<string, unknown>,
  opts: { create: boolean; requestTenant?: string; master: boolean },
): void {
  const has = Object.hasOwn(data, "tenantId") && data.tenantId !== undefined;
  const value = data.tenantId as { __op?: unknown } | undefined;
  if (has && value !== null && typeof value === "object") {
    if (!(opts.master && value.__op === "Delete")) {
      throw forbiddenTenant("tenantId takes a customer's id, not an operation.");
    }
  }
  if (opts.master) {
    if (opts.create && !has && opts.requestTenant) data.tenantId = opts.requestTenant;
    return;
  }
  if (!opts.requestTenant) {
    throw forbiddenTenant(
      "This class is tenant-scoped: write it from a request of a customer (Zen-Tenant-Id).",
    );
  }
  if (!has) {
    if (opts.create) data.tenantId = opts.requestTenant;
    return;
  }
  if (data.tenantId !== opts.requestTenant) {
    throw forbiddenTenant(`tenantId must be this request's customer (${opts.requestTenant}).`);
  }
}

const forbiddenTenant = (message: string) =>
  new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, message, 403);

/**
 * Whether a write of the request's caller to a row of a tenant-scoped class may go on: a caller other than the
 * master key needs a request of a customer (119 otherwise, before anything is read).
 */
export function requireRequestTenant(requestTenant: string | undefined, master: boolean): void {
  if (!master && !requestTenant) {
    throw forbiddenTenant(
      "This class is tenant-scoped: write it from a request of a customer (Zen-Tenant-Id).",
    );
  }
}

/** The adapter calls a write to one row of a tenant-scoped class needs. */
// deno-lint-ignore no-explicit-any
type RowWriter = any;

/**
 * Updates `objectId` of `className` only while its `tenantId` is `tenantId`: in the same database operation when the
 * adapter has conditional writes that take Parse operations (`deleteIf`, MongoDB), otherwise read and then written.
 * False when no such row exists (the caller answers 101, as Parse does for a missing object).
 */
export async function updateInTenant(
  adapter: RowWriter,
  className: string,
  objectId: string,
  tenantId: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  if (typeof adapter.deleteIf === "function" && typeof adapter.updateIf === "function") {
    return !!(await adapter.updateIf(className, objectId, { tenantId }, data));
  }
  const row = await adapter.findOne(className, { where: { objectId, tenantId } });
  if (!row) return false;
  await adapter.update(className, objectId, data);
  return true;
}

/** Deletes `objectId` of `className` only while its `tenantId` is `tenantId` (as updateInTenant). */
export async function deleteInTenant(
  adapter: RowWriter,
  className: string,
  objectId: string,
  tenantId: string,
): Promise<boolean> {
  if (typeof adapter.deleteIf === "function") {
    return !!(await adapter.deleteIf(className, objectId, { tenantId }));
  }
  const row = await adapter.findOne(className, { where: { objectId, tenantId } });
  if (!row) return false;
  await adapter.delete(className, objectId);
  return true;
}
