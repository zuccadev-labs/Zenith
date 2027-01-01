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
  type SaveTriggers,
  userRoutes,
} from "./engine-auth.ts";
import { type HandoffOptions, SessionHandoff } from "./handoff.ts";
import {
  DeviceAuthorization,
  type DeviceAuthorizationOptions,
  deviceAuthorizationSettings,
  type DeviceKeyIssuer,
} from "./device-authorization.ts";
import { type RoleCrud, roleResolverFor } from "../../security/roles.ts";
import { claimDelivery, type DeliveryDb } from "../../security/inbound-replay.ts";
import type { RateLimitStore } from "../../security/rate-limit-store.ts";
import { AccountFlows, type AccountFlowsOptions, type SharedLimits } from "./account-flows.ts";
import { AccountAdmin, type AccountAdminOptions } from "./account-admin.ts";
import { AccountSessions, type AccountSessionsOptions } from "./account-sessions.ts";
import { AccountLookup, type AccountLookupOptions } from "./account-lookup.ts";
import { forgetAccount, type ForgetDeps, PurgeSync, type PurgeSyncOptions } from "./purge-sync.ts";
import { sessionScopeGate, sharedFunctionList } from "./session-scope.ts";
import { MfaPolicy, mfaPolicyGate } from "./mfa-policy.ts";
import {
  type CookieSessionsConfig,
  type CookieSessionsOptions,
  cookieSessionsOptions,
  type SessionSigner,
} from "./cookie-session.ts";
import {
  COOKIE_SIGN_IN_ROUTES,
  type CookieSessionDeps,
  cookieSessionRoutes,
  withCookieSignIn,
} from "./cookie-routes.ts";
import {
  AccountIdentities,
  type AccountIdentitiesOptions,
  socialProviderList,
} from "./account-identities.ts";
import { ZenithError } from "../../core/errors.ts";
import { object } from "../../core/openapi-body.ts";

export type { EngineAuthConfig } from "./engine-auth.ts";

const NOT_CONFIGURED = "Authentication is not configured (engineAuth).";

/** Whether a comma-separated header (`Zen-Include: roles, …`) names `what`. */
const includes = (header: string | null, what: string) =>
  !!header && header.split(",").some((v) => v.trim().toLowerCase() === what);

/**
 * `user-manager.configure(config.engineAuth)` runs once after composition (the database adapter is
 * injected after composition too). Until then every route answers 503 and every token is
 * anonymous: nothing is accepted without engine-auth.
 *
 * @barrits-trait ZenithUserManagement
 * @barrits-summary ZenithUserManagement
 * @barrits-provides user-routes, user-manager, authentication, session-scope-gate, mfa-policy-gate
 * @barrits-consumes database-crud
 * @barrits-tags uses:segmentation, uses:ratelimit, uses:db
 * @barrits-state engineAuth
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const UserManagementTrait = createTraitDescriptor({
  name: "ZenithUserManagement",
  provides: [
    "user-routes",
    "user-manager",
    "authentication",
    "session-scope-gate",
    "mfa-policy-gate",
  ],
  consumes: ["database-crud"],
  // Optional: the segments `GET /users/me/roles` lists (segmentation piece); without it, `segments` is empty.
  tags: ["uses:segmentation", "uses:ratelimit", "uses:db"],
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
    /** The device authorization flow (`engineAuth.deviceAuthorization`); off until configured. */
    let device: DeviceAuthorization | null = null;
    let sessions: AccountSessions | null = null;
    let accountAdmin: AccountAdmin | null = null;
    let lookup: AccountLookup | null = null;
    /** Social sign-in and passkeys (`engineAuth.social`, `engineAuth.passkeys`); off until configured. */
    let identities: AccountIdentities | null = null;
    /** Functions every session limited to a micro-app may call (`engineAuth.scopedSessionFunctions`). */
    let sharedFunctions: ReadonlySet<string> = new Set();
    /** Who must sign in with a second factor (`engineAuth.mfa`, mfa-policy.ts); off until configured. */
    let mfaPolicy: MfaPolicy | null = null;
    /** Cookie sessions bound to a browser key (`engineAuth.cookieSessions`, cookie-session.ts); off until configured. */
    let cookieOptions: CookieSessionsOptions | null = null;
    let cookieSigner: SessionSigner | null = null;

    const current = (): EngineAuthFacade => {
      if (!facade) throw new Error(NOT_CONFIGURED);
      return facade;
    };

    /**
     * Whether the session `sessionToken` may apply `authData` to the profile `objectId`: social sign-in on (else 252),
     * the session's own profile (else 404), a recent sign-in when it links (`engineAuth.reauthWindowSeconds`, else
     * 403/210), and an `authData` engine-auth would take. Changes nothing.
     */
    const checkAuthData = async (sessionToken: string, objectId: string, authData: unknown) => {
      if (!identities?.socialEnabled) {
        throw new ParseError(
          P.UNSUPPORTED_SERVICE,
          "This authentication method is unsupported.",
          400,
        );
      }
      const me = await current().sessionUser(sessionToken);
      if (me.userId !== objectId) {
        throw new ParseError(P.OBJECT_NOT_FOUND, "Object not found.", 404);
      }
      await identities.planAuthData(authData);
      // Linking adds a way in: it needs a recent sign-in; unlinking does not.
      const links = Object.values(authData as Record<string, unknown>).some((v) => v !== null);
      if (links) await current().sessionUser(sessionToken, { recent: true });
      return identities;
    };

    /** Where the account routes count their attempts: with MongoDB, one count for every replica. */
    const limits: SharedLimits = () => (caps["ratelimit"] as { store?: RateLimitStore })?.store;

    const manager = {
      /** Wires engine-auth. Throws on a bad configuration so the server never starts half-secure. */
      configure: (cfg: EngineAuthConfig, opts: FacadeOptions = {}) => {
        // `engineAuth.social`: a bad value throws here, so the boot stops.
        socialProviderList(cfg.social);
        if (cfg.passkeys !== undefined && typeof cfg.passkeys !== "boolean") {
          throw new Error("engineAuth.passkeys must be true or false.");
        }
        const next = new EngineAuthFacade(cfg, caps["database-crud"] as AuthCrud, {
          ...opts,
          triggers: () => caps["cloud"] as SaveTriggers | undefined,
        });
        // `engineAuth.mfa`: a bad value throws here, so the boot stops.
        const policy = new MfaPolicy(
          cfg.mfa,
          (userId) => roleResolverFor(caps["database-crud"] as RoleCrud).rolesOf(userId),
        );
        mfaPolicy = policy.enabled ? policy : null;
        next.setMfaPolicy(mfaPolicy);
        facade = next;
      },
      /** The MFA policy in force (`engineAuth.mfa`), `null` when off. */
      mfaPolicy: () => mfaPolicy,
      isConfigured: () => facade !== null,
      /**
       * Wires password reset, e-mail verification and sign-in data changes (after `configure`). Without it those
       * routes answer 501.
       */
      configureAccount: (opts: Omit<AccountFlowsOptions, "db" | "endSessions">) => {
        const f = current();
        account = new AccountFlows({
          limits,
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
          limits,
          ...opts,
          db: caps["database-crud"] as AuthCrud,
          sessions: current(),
        });
      },
      isHandoffConfigured: () => handoff !== null,
      /**
       * Wires the device authorization flow (after `configure`): `config` is `engineAuth.deviceAuthorization` (throws on
       * a bad one, so the boot stops) and `keys` the tenant piece's device keys. Without it `/device/*` and
       * `/account/device-keys…` answer 501.
       */
      configureDeviceAuthorization: (
        opts: Omit<DeviceAuthorizationOptions, "db" | "sessions" | "settings" | "keys"> & {
          config: unknown;
          keys: () => DeviceKeyIssuer | null;
        },
      ) => {
        const { config, ...rest } = opts;
        device = new DeviceAuthorization({
          limits,
          ...rest,
          settings: deviceAuthorizationSettings(config),
          db: caps["database-crud"] as AuthCrud,
          sessions: current(),
        });
      },
      isDeviceAuthorizationConfigured: () => device !== null,
      /**
       * Wires the session list and revocation (after `configure`): `api` is engine-auth's account socket (0.1.13+).
       * Without it `/account/sessions…` and `/account/users/:objectId/sessions…` answer 501.
       */
      configureSessions: (opts: Omit<AccountSessionsOptions, "db" | "dropSessions">) => {
        const f = current();
        sessions = new AccountSessions({
          limits,
          ...opts,
          db: caps["database-crud"] as AuthCrud,
          dropSessions: (userId, sids) => f.dropSessionsBySid(userId, sids),
        });
      },
      isSessionsConfigured: () => sessions !== null,
      /**
       * Wires the username check (`POST /account/username/check`) and the username prompt of imported accounts
       * (`usernameRequired`, `usernameSuggestion`) to engine-auth's account socket (0.1.14+), after `configure`.
       */
      configureAccountLookup: (opts: AccountLookupOptions) => {
        const next = new AccountLookup({ limits, ...opts });
        current().setAccountHint((userId) => next.accountHint(userId));
        lookup = next;
      },
      /**
       * Wires social sign-in and passkeys (after `configure`) to engine-auth's account socket (0.2.3): `social` are the
       * `engineAuth.social.providers`, `passkeys` is `engineAuth.passkeys`. Without it `/account/socials`,
       * `/account/passkeys…` and `/login/passkey…` answer 501, and `authData` is refused (252).
       */
      configureIdentities: (opts: AccountIdentitiesOptions) => {
        current();
        identities = new AccountIdentities({
          limits,
          ...opts,
          // The account e-mails (configureAccount), when on: a notice after a provider or a passkey is added.
          notify: opts.notify ??
            (async (userId, what) => {
              await account?.notifyNewWayIn(userId, what);
            }),
        });
      },
      isIdentitiesConfigured: () => identities !== null,
      /**
       * `PUT /users/:objectId` with `authData` (crud.trait.ts): links or unlinks providers of the caller's own account.
       * Only a full Parse session of that same user (`sessionUser` refuses bearers and app-scoped sessions); a profile
       * of anyone else is 404. Throws `ZenithError` with Parse's code.
       */
      linkAuthData: async (sessionToken: string, objectId: string, authData: unknown) => {
        try {
          const ids = await checkAuthData(sessionToken, objectId, authData);
          await ids.applyAuthData(objectId, authData);
        } catch (e) {
          if (e instanceof ParseError) throw new ZenithError(e.code as never, e.message, e.status);
          throw e;
        }
      },
      /**
       * What {@link linkAuthData} checks, without changing anything: the CRUD calls it before writing the profile, so a
       * write whose `authData` would be refused saves nothing.
       */
      checkAuthData: async (sessionToken: string, objectId: string, authData: unknown) => {
        try {
          await checkAuthData(sessionToken, objectId, authData);
        } catch (e) {
          if (e instanceof ParseError) throw new ZenithError(e.code as never, e.message, e.status);
          throw e;
        }
      },
      /**
       * Deletes the account behind a `_User` the CRUD is about to delete, and what hangs from it: with only the
       * profile gone, the person could still sign in. Without engine-auth's account socket there is none to reach.
       */
      /** Ends one session by its `_Session` id, also in engine-auth; `userId`: only if it is theirs. */
      endSession: async (objectId: string, userId?: string): Promise<boolean> =>
        await facade!.endSessionById(objectId, userId),
      deleteLogin: async (objectId: string) => {
        try {
          await accountAdmin?.removeLogin(objectId);
        } catch (e) {
          if (e instanceof ParseError) throw new ZenithError(e.code as never, e.message, e.status);
          throw e;
        }
      },
      /**
       * Wires the administration of other people's accounts (account-admin.ts, after `configure`): `api` is
       * engine-auth's account socket. Without it `/account/users…` answers 501.
       */
      configureAccountAdmin: (
        opts: Pick<AccountAdminOptions, "api" | "revokeKeys"> & Omit<ForgetDeps, "endSessions">,
      ) => {
        const f = current();
        const { crud, tenant, ...rest } = opts;
        const endSessions = (id: string) => f.endUserSessions(id);
        accountAdmin = new AccountAdmin({
          ...rest,
          flows: () => account,
          createProfile: (id, seed) => f.createProfile(id, seed),
          endSessions,
          forget: (id, keepProfile) =>
            forgetAccount({ endSessions, crud, tenant }, id, keepProfile),
        });
      },
      /**
       * Wires the purge sync (after `configure`): polls engine-auth's `account/purged-since` (0.1.15+) and deletes
       * Zenith's side of each account it lists (purge-sync.ts). `crud` and `tenant` are the composed capabilities;
       * returns the job, not started.
       */
      configurePurgeSync: (
        opts: Omit<PurgeSyncOptions, "db" | "forget"> & Omit<ForgetDeps, "endSessions">,
      ) => {
        const f = current();
        const { crud, tenant, ...rest } = opts;
        return new PurgeSync({
          ...rest,
          db: caps["database-crud"] as PurgeSyncOptions["db"],
          forget: (userId) =>
            forgetAccount({ endSessions: (id) => f.endUserSessions(id), crud, tenant }, userId),
        });
      },
      /**
       * The Cloud Code functions every session limited to a micro-app may call besides its app's own
       * (`engineAuth.scopedSessionFunctions`, session-scope.ts). Throws on a bad list, so the boot stops.
       */
      configureSessionScope: (opts: { sharedFunctions?: unknown } = {}) => {
        sharedFunctions = new Set(sharedFunctionList(opts.sharedFunctions));
      },
      /**
       * Wires cookie sessions (after `configure`): `config` is `engineAuth.cookieSessions` (throws on a bad one, so the
       * boot stops) and `signer` engine-auth's `signatures` capability (0.4.0, syncbin `sign`). Without them the
       * cookie mode of the sign-in routes and `/session/*` answer 501. Returns the origins, for CORS.
       */
      configureCookieSessions: (
        opts: { config: CookieSessionsConfig; signer: SessionSigner },
      ): ReadonlySet<string> => {
        current();
        cookieOptions = cookieSessionsOptions(opts.config);
        cookieSigner = opts.signer;
        return cookieOptions.origins;
      },
      isCookieSessionsConfigured: () => cookieOptions !== null,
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
      /**
       * Pipeline hook: identity for a session token or an access token, `null` if not proven. A `ZenithError` (503) when
       * engine-auth cannot say.
       */
      verifySession: async (token: string) => {
        try {
          return facade ? await facade.verifySession(token) : null;
        } catch (e) {
          if (e instanceof ParseError) throw new ZenithError(e.code as never, e.message, e.status);
          throw e;
        }
      },
      /** For a socket that stays open: the session behind a token, and whether it still stands (engine-auth.ts). */
      sessionRef: async (token: string) => (facade ? await facade.sessionRef(token) : null),
      sessionStands: async (ref: string, userId: string) =>
        facade ? await facade.sessionStands(ref, userId) : true,
      sessionIdentity: async (ref: string) => (facade ? await facade.sessionIdentity(ref) : null),
      /** Whether the MFA policy holds this session back (the sockets ask; HTTP has its gate). */
      mfaHolds: async (
        auth: { userId: string; mfa?: boolean; groups?: string[]; roles?: string[] },
      ): Promise<boolean> =>
        auth.mfa !== true &&
        (await mfaPolicy?.requires(auth.userId, auth.groups, auth.roles) ?? false),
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

    const cookieDeps: CookieSessionDeps = {
      facade: current,
      signer: () => cookieSigner,
      options: () => cookieOptions,
      claimProof: async (jti, ttlSeconds) =>
        !!await claimDelivery(caps["db"] as DeliveryDb, "session.proof", jti, { ttlSeconds }),
    };
    /**
     * The `_Role` names `userId` holds (inherited ones included, as the pipeline resolves them) and the segments that
     * contain it, when the segmentation piece is composed.
     */
    const rolesAndSegments = async (userId: string) => {
      const roles = await roleResolverFor(caps["database-crud"] as RoleCrud).rolesOf(userId);
      const segmentation = caps["segmentation"] as
        | { segmentsOf?: (id: string) => Promise<string[]> }
        | undefined;
      const segments = typeof segmentation?.segmentsOf === "function"
        ? await segmentation.segmentsOf(userId)
        : [];
      return { roles: [...roles].sort(), segments };
    };
    const rolesRoutes = [
      {
        // The caller's own roles and segments: a session user only (no API key reaches it: `user` without scope).
        access: "user" as const,
        method: "GET" as const,
        path: "/users/me/roles",
        readOnly: false,
        _openapi: {
          summary: "Roles y segmentos del usuario de la sesión",
          description:
            'Responde {roles, segments}: los nombres de _Role del usuario, también los heredados, y los segmentos que lo contienen (pieza segmentation; sin ella, []). Lo mismo llega en GET /users/me con la cabecera "Zen-Include: roles".',
          tags: ["User Management"],
          answers: {
            "200": {
              description: "OK",
              content: {
                "application/json": {
                  schema: object({ roles: "string[]!", segments: "string[]!" }),
                },
              },
            },
          },
        },
        handler: async (_req: Request, ctx: any) => {
          const userId = ctx?.auth?.userId;
          if (typeof userId !== "string" || !userId) {
            return new Response(
              JSON.stringify({ code: P.INVALID_SESSION_TOKEN, error: "Invalid session token." }),
              { status: 400, headers: { "content-type": "application/json" } },
            );
          }
          try {
            return new Response(JSON.stringify(await rolesAndSegments(userId)), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          } catch (e) {
            console.error("[users/me/roles] reading the roles failed:", e);
            return new Response(
              JSON.stringify({
                code: P.CONNECTION_FAILED,
                error: "The user's roles could not be read right now. Try again.",
              }),
              { status: 503, headers: { "content-type": "application/json" } },
            );
          }
        },
      },
    ];
    /**
     * `GET /users/me` adds `roles` and `segments` only when the client asks with `Zen-Include: roles`: the Parse
     * answer stays as it is otherwise. They are read for the user the answer is about (the session's).
     */
    const withIncludedRoles = (r: any) =>
      r.method === "GET" && r.path === "/users/me"
        ? {
          ...r,
          handler: async (req: Request, ctx: any) => {
            const res: Response = await r.handler(req, ctx);
            if (!res.ok || !includes(req.headers.get("zen-include"), "roles")) return res;
            const body = await res.clone().json().catch(() => null);
            if (!body || typeof body.objectId !== "string") return res;
            try {
              const extra = await rolesAndSegments(body.objectId);
              const headers = new Headers(res.headers);
              headers.delete("content-length");
              return new Response(JSON.stringify({ ...body, ...extra }), {
                status: res.status,
                headers,
              });
            } catch (e) {
              console.error("[users/me] reading the roles failed:", e);
              return new Response(
                JSON.stringify({
                  code: P.CONNECTION_FAILED,
                  error: "The user's roles could not be read right now. Try again.",
                }),
                { status: 503, headers: { "content-type": "application/json" } },
              );
            }
          },
        }
        : r;

    const routes = [
      ...rolesRoutes,
      ...userRoutes(
        current,
        () => account,
        () => handoff,
        () => sessions,
        () => lookup,
        () => identities,
        () => device,
        () => accountAdmin,
      ).map((r) =>
        COOKIE_SIGN_IN_ROUTES.has(`${r.method} ${r.path}`)
          ? { ...r, handler: withCookieSignIn(r.handler, cookieDeps) }
          : r
      ).map(withIncludedRoles),
      ...cookieSessionRoutes(cookieDeps),
    ]
      .map((r) => ({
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
      // A user `engineAuth.mfa` requires a second factor of reaches only its session and the MFA set-up until it
      // signs in with one (mfa-policy.ts).
      "mfa-policy-gate": mfaPolicyGate(
        () => mfaPolicy,
        (token) => facade ? facade.sessionFactor(token) : Promise.resolve(undefined),
      ),
    };
  },
});
