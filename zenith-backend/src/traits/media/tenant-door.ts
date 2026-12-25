/**
 * @module @zenith/traits/media/tenant-door
 *
 * Whether somebody may enter the media rooms of a customer, and whether a member may stay: the same answers for the mesh (media-room.ts) and for the
 * rooms with a media server (sfu.trait.ts).
 */
import { ZenithErrors } from "../../core/errors.ts";
import type { SocketCaller } from "../../core/ws.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";

/** How often a member's session and customer are looked at again, unless `sfu.recheckSeconds` says otherwise. */
export const RECHECK_SECONDS = 10;
/** Why a socket is closed: the client does not come back by itself. */
export const SESSION_ENDED = 4001;
export const REFUSED = 4003;
/** A token just renewed stops working before the new one arrives here. */
const RENEWAL_MS = 2_000;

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

/** What a member entered with. It changes when they send the token that renews theirs. */
export interface Stay {
  caller: SocketCaller;
  sessionToken?: string;
  /** The session behind the token, when it has one. */
  sessionRef?: string;
  tenantId?: string;
}

export interface StayDeps {
  authenticate(token: string): Promise<SocketCaller | null>;
  /** Whether the session `ref` still stands; throws when it cannot be known. */
  sessionStands?(ref: string, userId: string): Promise<boolean>;
  tenants?: TenantDoor;
  /** Throws when the database does not answer. */
  probe(): Promise<unknown>;
}

/**
 * Why this member may no longer be in the room; null while they may. An error is no answer: whoever calls leaves them in
 * and asks again later.
 */
export async function whyOut(m: Stay, deps: StayDeps): Promise<[code: number, why: string] | null> {
  const userId = m.caller.user?.objectId;
  if (m.caller.master || !userId) return null;
  const token = m.sessionToken;
  const known = async () => (await deps.authenticate(token!))?.user?.objectId === userId;
  if (token && !await known()) {
    // No caller may be a session that ended, but also a database or an engine-auth that did not answer.
    if (m.sessionRef && deps.sessionStands) {
      if (!await deps.sessionStands(m.sessionRef, userId)) return ended;
    } else {
      await new Promise((r) => setTimeout(r, RENEWAL_MS));
      if (m.sessionToken !== token) return whyOut(m, deps);
      await deps.probe();
      if (!await known()) return ended;
    }
  }
  const no = m.tenantId && deps.tenants ? await deps.tenants.refusal(m.tenantId, userId) : null;
  return no ? [REFUSED, no] : null;
}
const ended: [number, string] = [SESSION_ENDED, "Your session ended."];
