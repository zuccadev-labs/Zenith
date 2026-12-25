/**
 * @module @zenith/traits/media/tenant-door
 *
 * Whether somebody may enter the media rooms of a customer: the same answer for the mesh (media-room.ts) and for the
 * rooms with a media server (sfu.trait.ts).
 */
import { ZenithErrors } from "../../core/errors.ts";
import type { SocketCaller } from "../../core/ws.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";

interface Tenants {
  getTenant(tenantId: string): Promise<{ status?: string } | null>;
  memberRole(tenantId: string, userId: string): Promise<string | null | undefined>;
}

export interface TenantDoor {
  /** Whether this server has customers (multiTenant piece). */
  enabled(): boolean;
  /** Why `userId` is not in: null when they belong to the customer and it is active. */
  refusal(tenantId: string, userId: string): Promise<string | null>;
  /** The customer a `join` asks for, checked; undefined when it names none. Throws `ZenithError`. */
  check(tenantId: unknown, caller: SocketCaller): Promise<string | undefined>;
}

export function tenantDoor(piece: () => Partial<Tenants> | undefined): TenantDoor {
  const enabled = () => typeof piece()?.getTenant === "function";
  const refusal = async (tenantId: string, userId: string) => {
    if (!enabled()) return "Tenants are not enabled on this server.";
    const t = piece() as Tenants;
    const tenant = await t.getTenant(tenantId);
    if (!tenant) return "You are not a member of this tenant.";
    if (tenant.status === "suspended") return "This tenant is suspended.";
    const role = await t.memberRole(tenantId, userId);
    return role === null || role === undefined ? "You are not a member of this tenant." : null;
  };
  return {
    enabled,
    refusal,
    async check(tenantId, caller) {
      if (tenantId === undefined || tenantId === null) return undefined;
      if (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId)) {
        throw ZenithErrors.validationFailed("tenantId must be a tenant id.");
      }
      if (!caller.master) {
        const no = await refusal(tenantId, caller.user!.objectId);
        if (no) throw ZenithErrors.forbidden(no);
      }
      return tenantId;
    },
  };
}
