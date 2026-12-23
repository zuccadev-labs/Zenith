/**
 * @module @zenith/traits/auth/mfa-policy
 *
 * "Two-factor sign-in required for staff" (`engineAuth.mfa`). With `enabled: true`, a user listed in `requiredUsers`
 * (`_User` objectIds) or holding one of `requiredRoles` (a `_Role` name, inherited ones included, or an engine-auth
 * group) must sign in with a second factor. A session of such a user whose sign-in did not pass one (its `_Session`
 * has no `mfa`, or a bearer token whose `amr` lacks `otp`/`mfa`) is **restricted**: it reaches only
 *
 * - its own session: `GET /users/me` (and `/users/me/roles`), `GET /sessions/me`, `POST /logout`, `GET /health`, and signing in again
 *   (`POST /login`, `POST /login/mfa` and its passkey options, `POST /login/passkey…`, and `POST /users`, which
 *   also signs in with `authData`);
 * - the set-up of the second factor: `GET /account/mfa`, `POST /account/mfa/totp/enroll`,
 *   `POST /account/mfa/totp/confirm`, `POST /account/mfa/recovery`.
 *
 * Everything else answers 403 with code 210 (`MFA_REQUIRED`) and `mfaSetupRequired: true`. Confirming the second
 * factor does not lift the restriction of the session that did it (engine-auth keeps the `amr` a session started
 * with): the user signs in again, now with the code. The master key is never affected.
 *
 * The gate (`mfa-policy-gate`, order 6) runs after the session-scope gate (5) and before the tenant gate (10). Like
 * that one, it checks every Parse session handle the request presents, not only the one the pipeline verified. A
 * failure to read a user's roles refuses the request (fails closed).
 */
import type { GateContext, RequestGate } from "../../core/gates.ts";
import { type MfaRequirement, P } from "./engine-auth.ts";
import { presentedHandles } from "./session-scope.ts";

/** What `engineAuth.mfa` holds. */
export interface MfaPolicyConfig {
  readonly enabled?: boolean;
  readonly requiredRoles?: string[];
  readonly requiredUsers?: string[];
}

/** The routes a restricted session keeps: `METHOD path` of the route template. */
export const MFA_SETUP_ROUTES: ReadonlySet<string> = new Set([
  "GET /users/me",
  "GET /users/me/roles",
  "GET /sessions/me",
  "POST /logout",
  "GET /health",
  "POST /login",
  "POST /login/mfa",
  "POST /login/mfa/webauthn/options",
  "POST /login/passkey/options",
  "POST /login/passkey",
  "POST /users",
  "GET /account/mfa",
  "POST /account/mfa/totp/enroll",
  "POST /account/mfa/totp/confirm",
  "POST /account/mfa/recovery",
]);

const NAME = /^[^\s*]{1,128}$/;

function nameList(value: unknown, where: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${where} must be a list of names.`);
  if (value.length > 1000) throw new Error(`${where}: at most 1000 entries.`);
  for (const v of value) {
    if (typeof v !== "string" || !NAME.test(v)) {
      throw new Error(`${where}: ${JSON.stringify(v)} is not a name (non-empty, no spaces, no *).`);
    }
  }
  return [...new Set(value as string[])];
}

/** The policy: who must sign in with a second factor. */
export class MfaPolicy implements MfaRequirement {
  readonly enabled: boolean;
  readonly roles: ReadonlySet<string>;
  readonly users: ReadonlySet<string>;

  /**
   * Checks `engineAuth.mfa`; throws on a bad value so the boot stops. `rolesOf` gives a user's `_Role` names,
   * inherited ones included (security/roles.ts).
   */
  constructor(
    value: unknown,
    readonly rolesOf: (userId: string) => Promise<string[]>,
  ) {
    if (
      value !== undefined && value !== null && (typeof value !== "object" || Array.isArray(value))
    ) {
      throw new Error("engineAuth.mfa must be an object {enabled, requiredRoles, requiredUsers}.");
    }
    const v = (value ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(v)) {
      if (!["enabled", "requiredRoles", "requiredUsers"].includes(k)) {
        throw new Error(`engineAuth.mfa: unknown key ${k}.`);
      }
    }
    if (v.enabled !== undefined && typeof v.enabled !== "boolean") {
      throw new Error("engineAuth.mfa.enabled must be true or false.");
    }
    this.enabled = v.enabled === true;
    this.roles = new Set(nameList(v.requiredRoles, "engineAuth.mfa.requiredRoles"));
    this.users = new Set(nameList(v.requiredUsers, "engineAuth.mfa.requiredUsers"));
  }

  /**
   * Whether `userId` must sign in with a second factor. `roles`, when the caller already has them (the pipeline's
   * `ctx.auth.roles`), saves reading them again.
   */
  async requires(
    userId: string,
    groups: readonly string[] = [],
    roles?: readonly string[],
  ): Promise<boolean> {
    if (!this.enabled || !userId) return false;
    if (this.users.has(userId)) return true;
    if (this.roles.size === 0) return false;
    if (groups.some((g) => this.roles.has(g))) return true;
    const mine = roles ?? (await this.rolesOf(userId));
    return mine.some((r) => this.roles.has(r));
  }
}

/** The answer to a restricted session outside {@link MFA_SETUP_ROUTES}: 403, code 210. */
export function mfaSetupRefusal(): Response {
  return new Response(
    JSON.stringify({
      code: P.MFA_REQUIRED,
      error:
        "Two-factor authentication is required for this account. Turn it on (POST /account/mfa/totp/enroll, then /account/mfa/totp/confirm) and sign in again with the code.",
      mfaSetupRequired: true,
    }),
    { status: 403, headers: { "Content-Type": "application/json" } },
  );
}

type Subject = {
  userId: string;
  mfa: boolean;
  groups: readonly string[];
  roles?: readonly string[];
};

/**
 * The gate: refuses a request of a session the policy holds back. `inspect` tells who a Parse session handle belongs
 * to and whether its sign-in passed a second factor (the facade's `sessionFactor`).
 */
export function mfaPolicyGate(
  policy: () => MfaPolicy | null,
  inspect: (
    token: string,
  ) => Promise<{ userId: string; mfa: boolean; groups: string[] } | undefined>,
): RequestGate {
  return {
    order: 6,
    async before(g: GateContext) {
      const p = policy();
      if (!p?.enabled) return;
      const ctx = g.ctx;
      if (ctx?.masterKey === true) return;
      if (MFA_SETUP_ROUTES.has(`${g.route.method} ${g.route.path}`)) return;
      const subjects: Subject[] = [];
      const auth = ctx?.auth;
      if (auth?.userId && (auth.via === "session" || auth.via === "bearer")) {
        subjects.push({
          userId: auth.userId,
          mfa: auth.mfa === true,
          groups: auth.groups ?? [],
          roles: auth.roles,
        });
      }
      for (const token of presentedHandles(g.req, ctx)) {
        let s: Subject | undefined;
        try {
          s = await inspect(token);
        } catch (_e) {
          // The session cannot be read now: the pipeline and the handler cannot verify it either.
          s = undefined;
        }
        if (s) subjects.push(s);
      }
      for (const s of subjects) {
        if (s.mfa) continue;
        let required: boolean;
        try {
          required = await p.requires(s.userId, s.groups, s.roles);
        } catch (e) {
          console.error(
            "[mfa-policy] reading the user's roles failed:",
            (e as Error)?.message ?? e,
          );
          return new Response(
            JSON.stringify({
              code: P.CONNECTION_FAILED,
              error: "The user's roles could not be read right now. Try again.",
            }),
            { status: 503, headers: { "Content-Type": "application/json" } },
          );
        }
        if (required) return mfaSetupRefusal();
      }
    },
  };
}
