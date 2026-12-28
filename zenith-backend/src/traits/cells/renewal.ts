/**
 * @module @zenith/traits/cells/renewal
 *
 * The identity of a WebSocket with a cell while it stays open. A call's identity lasts `cells.identityMs`; a socket
 * opened from Zenith gets a new one before that, and only after looking again at whom it works for: the session, the
 * user, their roles and their customer. This side of the socket has the session; the cell never sees it.
 *
 * - **It still stands:** the cell's identity is good for another `cells.identityMs`.
 * - **It does not:** the identity ends at once, `env` answers why, and the socket is closed: 4001 when the session or the
 *   user is gone, 4003 when the roles or the place in the customer changed (as LiveQuery and the media rooms do).
 * - **It cannot be known** (the database or engine-auth do not answer): nothing is renewed, it is asked again, and
 *   meanwhile the identity ends by itself when its time comes.
 */
import type { ZenithContext } from "../../core/context.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { sessionTokenOf } from "../../core/session-token.ts";
import type { CellErrorInfo } from "./portable.ts";

/** Why an identity ended: what closes the socket, and what the cell gets from `env`. */
export interface Ended {
  /** The code that closes the socket. */
  code: 4001 | 4003;
  /** The error of `env` from then on. */
  error: ZenithError;
}

/** The pieces that know. */
export interface IdentityDeps {
  /** The `authentication` capability (traits/auth/user.trait.ts). */
  authentication?: () => {
    sessionRef(token: string): Promise<string | null>;
    sessionIdentity(ref: string): Promise<Who | null>;
    verifySession(token: string): Promise<Who | null>;
    resolveUserRoles(userId: string): Promise<string[]>;
    userExists(userId: string): Promise<boolean>;
  } | undefined;
  /** The `multiTenant` piece. */
  tenants?: () => {
    getTenant(tenantId: string): Promise<{ status?: string } | null>;
    memberRole(tenantId: string, userId: string): Promise<string | null>;
  } | undefined;
}
interface Who {
  sub: string;
  roles?: string[];
  groups?: string[];
}

/** A socket whose identity is kept, as its provider sees it. */
export interface KeptSocket {
  /** Whether it is still open. */
  open(): boolean;
  /** Gives the cell a new identity of the same caller. */
  renew(): Promise<void> | void;
  /** Ends the cell's identity and closes the socket. */
  end(code: number, error: CellErrorInfo): Promise<void> | void;
}

const same = (a: readonly string[], b: readonly string[]) =>
  [...new Set(a)].sort().join("\0") === [...new Set(b)].sort().join("\0");

/**
 * What to ask before `store`'s identity is renewed, or undefined when there is nothing to ask and it is not: an API key,
 * a device, an OAuth token, or a user whose session is not known here (a call that a cell started).
 */
export async function identityCheck(
  store: ZenithContext | undefined,
  deps: IdentityDeps,
): Promise<(() => Promise<Ended | null>) | undefined> {
  const { auth, principal, tenantId } = store ?? {};
  const refused = (why: string): Ended => ({ code: 4003, error: ZenithErrors.forbidden(why) });
  const customer = async (): Promise<Ended | null> => {
    const tenants = deps.tenants?.();
    if (!tenantId || typeof tenants?.getTenant !== "function") return null;
    const tenant = await tenants.getTenant(tenantId);
    if (!tenant || tenant.status === "suspended") return refused("This tenant is suspended.");
    // The operator of the server is not a member: its roles say so, and they are looked at too.
    if (!auth || principal?.kind !== "user" || principal.operator) return null;
    const role = await tenants.memberRole(tenantId, auth.userId);
    if (role !== null && role === (principal.tenantRoleRaw ?? principal.tenantRole ?? role)) {
      return null;
    }
    return refused("Your place in this tenant has changed.");
  };
  // The server's own work, or nobody's: there is no session to lose.
  if (!auth && !principal && !store?.keyChain) return customer;

  const token = sessionTokenOf(auth);
  const sessions = deps.authentication?.();
  if (!auth || !token || !sessions || (principal && principal.kind !== "user")) return undefined;
  const gone: Ended = {
    code: 4001,
    error: new ZenithError(
      ZenithErrorCode.INVALID_SESSION_TOKEN,
      "The session of this WebSocket has ended.",
      401,
    ),
  };
  // The session and not its token, which changes while a cookie renews it. A bearer token of engine-auth has none.
  const ref = await sessions.sessionRef(token);
  return async () => {
    const who = await (ref ? sessions.sessionIdentity(ref) : sessions.verifySession(token));
    if (who?.sub !== auth.userId || !await sessions.userExists(auth.userId)) return gone;
    const roles = [...who.roles ?? [], ...await sessions.resolveUserRoles(auth.userId)];
    if (!same(roles, auth.roles ?? []) || !same(who.groups ?? [], auth.groups ?? [])) {
      return refused("Your roles have changed.");
    }
    return await customer();
  };
}

/** Asks `check` every `everyMs` while `socket` is open, and renews or ends its identity. */
export function keepIdentity(
  socket: KeptSocket,
  check: () => Promise<Ended | null>,
  everyMs: number,
  infoOf: (e: unknown) => CellErrorInfo,
): void {
  const arm = () => Deno.unrefTimer(setTimeout(look, everyMs));
  const look = async () => {
    if (!socket.open()) return;
    try {
      const ended = await check();
      if (!socket.open()) return;
      if (ended) return await socket.end(ended.code, infoOf(ended.error));
      await socket.renew();
    } catch (e) {
      console.warn(
        "[cells] the identity of a WebSocket could not be renewed; it is tried again:",
        (e as Error)?.message ?? e,
      );
    }
    arm();
  };
  arm();
}
