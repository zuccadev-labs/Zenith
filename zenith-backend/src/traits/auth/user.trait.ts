/**
 * Users, sessions and request authentication, Parse Server-compatible, delegated to engine-auth.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import {
  type AuthCrud,
  type EngineAuthConfig,
  EngineAuthFacade,
  type FacadeOptions,
  P,
  ParseError,
  requestPasswordReset,
  userRoutes,
} from "./engine-auth.ts";
import { type HandoffOptions, SessionHandoff } from "./handoff.ts";
import { type RoleCrud, roleResolverFor } from "../../security/roles.ts";
import { AccountFlows, type AccountFlowsOptions } from "./account-flows.ts";
import { sessionScopeGate, sharedFunctionList } from "./session-scope.ts";

export type { EngineAuthConfig } from "./engine-auth.ts";

const NOT_CONFIGURED = "Authentication is not configured (engineAuth).";

/**
 * `user-manager.configure(config.engineAuth)` runs once after composition (the database adapter is
 * injected after composition too). Until then every route answers 503 and every token is
 * anonymous: nothing is accepted without engine-auth.
 *
 * @barrits-trait ZenithUserManagement
 * @barrits-summary ZenithUserManagement
 * @barrits-provides user-routes, user-manager, authentication, session-scope-gate
 * @barrits-consumes database-crud
 * @barrits-state engineAuth
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const UserManagementTrait = createTraitDescriptor({
  name: "ZenithUserManagement",
  provides: ["user-routes", "user-manager", "authentication", "session-scope-gate"],
  consumes: ["database-crud"],
  state: ["engineAuth"],
  runtimes: ["deno"],
  summary:
    "Users, sessions and request authentication (Parse Server-compatible), delegated to engine-auth.",
  create: (deps: Record<string, any>) => {
    // Barrits hands the composed capabilities under `traits`.
    const caps = (deps.traits ?? deps) as Record<string, unknown>;
    let facade: EngineAuthFacade | null = null;
    let account: AccountFlows | null = null;
    let handoff: SessionHandoff | null = null;
    /** Functions every session limited to a micro-app may call (`engineAuth.scopedSessionFunctions`). */
    let sharedFunctions: ReadonlySet<string> = new Set();

    const current = (): EngineAuthFacade => {
      if (!facade) throw new Error(NOT_CONFIGURED);
      return facade;
    };

    const manager = {
      /** Wires engine-auth. Throws on a bad configuration so the server never starts half-secure. */
      configure: (cfg: EngineAuthConfig, opts: FacadeOptions = {}) => {
        facade = new EngineAuthFacade(cfg, caps["database-crud"] as AuthCrud, opts);
      },
      isConfigured: () => facade !== null,
      /**
       * Wires password reset, e-mail verification and sign-in data changes (after `configure`). Without it those
       * routes answer 501.
       */
      configureAccount: (opts: Omit<AccountFlowsOptions, "db" | "endSessions">) => {
        const f = current();
        account = new AccountFlows({
          ...opts,
          db: caps["database-crud"] as AuthCrud,
          endSessions: async (userId, keepToken) => {
            await f.endUserSessions(userId, keepToken);
          },
        });
      },
      isAccountConfigured: () => account !== null,
      /**
       * Wires the session handoff (after `configure`): `minter` is engine-auth's `account/session-issue`. Without it
       * `/account/handoff` and `/account/handoff/redeem` answer 501.
       */
      configureHandoff: (opts: Omit<HandoffOptions, "db" | "sessions">) => {
        handoff = new SessionHandoff({
          ...opts,
          db: caps["database-crud"] as AuthCrud,
          sessions: current(),
        });
      },
      isHandoffConfigured: () => handoff !== null,
      /**
       * The Cloud Code functions every session limited to a micro-app may call besides its app's own
       * (`engineAuth.scopedSessionFunctions`, session-scope.ts). Throws on a bad list, so the boot stops.
       */
      configureSessionScope: (opts: { sharedFunctions?: unknown } = {}) => {
        sharedFunctions = new Set(sharedFunctionList(opts.sharedFunctions));
      },
      /** Opens engine-auth's token verifier now (production boot: a missing library stops the server). */
      loadVerifier: () => current().loadVerifier(),
      /**
       * `POST /requestPasswordReset` for callers that are not the route (the `requestPasswordReset` function): the
       * same trigger, limits and `{}` answer. 501 (`ParseError`) when the account flows are not configured.
       */
      requestPasswordReset: (body: Record<string, unknown>, ip: string) => {
        if (!account) {
          return Promise.reject(
            new ParseError(
              P.OTHER_CAUSE,
              "Password reset is not available: account e-mails are not configured on this server.",
              501,
            ),
          );
        }
        return requestPasswordReset(account, body, ip);
      },
      signUp: (body: Record<string, unknown>, ip: string) => current().signUp(body, ip),
      logIn: (body: Record<string, unknown>, ip: string) => current().logIn(body, ip),
      logOut: (sessionToken: string) => current().logOut(sessionToken),
      getCurrentUser: (sessionToken: string) => current().me(sessionToken),
    };

    const authentication = {
      /** Pipeline hook: identity for a session token or an access token, `null` if not proven. */
      verifySession: async (token: string) => (facade ? await facade.verifySession(token) : null),
      /**
       * Pipeline hook: the `_Role` names of a verified user, inherited ones included (security/roles.ts). They
       * join `ctx.auth.roles`, so ACL `role:<name>`, CLP rules and Cloud Code validators see them.
       */
      resolveUserRoles: (userId: string) =>
        roleResolverFor(caps["database-crud"] as RoleCrud).rolesOf(userId),
      /**
       * Whether `userId` still has its profile (`_User`): work that runs later on a user's behalf (durable events)
       * drops the user when it is gone. An account disabled in engine-auth keeps its profile; its sessions end at
       * their next refresh.
       */
      userExists: async (userId: string): Promise<boolean> => {
        const crud = caps["database-crud"] as
          | { findOne(c: string, q: { where: Record<string, unknown> }): Promise<unknown> }
          | undefined;
        if (!crud || typeof userId !== "string" || !userId) return false;
        return !!(await crud.findOne("_User", { where: { objectId: userId } }));
      },
    };

    const routes = userRoutes(current, () => account, () => handoff).map((r) => ({
      ...r,
      handler: (req: Request, ctx: any) =>
        facade ? r.handler(req, ctx) : Promise.resolve(
          new Response(JSON.stringify({ code: 1, error: NOT_CONFIGURED }), {
            status: 503,
            headers: { "content-type": "application/json" },
          }),
        ),
    }));

    return {
      "user-routes": routes,
      "user-manager": manager,
      authentication,
      // Sessions limited to one micro-app (a handoff with `app`) reach only that app (session-scope.ts).
      "session-scope-gate": sessionScopeGate(
        (token) => facade ? facade.sessionApp(token) : Promise.resolve(undefined),
        () => sharedFunctions,
      ),
    };
  },
});
