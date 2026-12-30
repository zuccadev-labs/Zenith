/**
 * @module @zenith/traits/auth/auth-functions
 *
 * Identity as Cloud Code functions, for clients that only speak `POST /functions/<name>` (engine-auth's `parse`
 * provider, through which engine-hub and the desktop sign in). The same users and sessions as `/login` and
 * `/users/me`; nothing new is stored.
 *
 * - **`loginUser {username, password}`** → `{sessionToken, user}`. `username` may be the username or the email.
 * - **`getCurrentUser {}`**, with the session → the user's fields, also under `user` (`{objectId, …, user}`): some
 *   clients read the root (syncbin), others `user` (engine-auth).
 * - **`logoutUser {sessionToken}`** → `{ok: true}`; an unknown session is not an error (best effort).
 * - **`requestPasswordReset {email}`** → `{}`, exactly as `POST /requestPasswordReset`: the same
 *   `beforePasswordResetRequest` trigger, the same limits per address and per IP (155 past them) and the same answer
 *   whether the address has an account or not. Without the account flows (`engineAuth.accountSocket`, `email`,
 *   `accountLinks`) it answers 141 "not available", which such clients read as "no reset here" rather than as a
 *   sent e-mail.
 *
 * `user` is `{objectId, username, email, fullName, active, roles}`: `active` is false only when the profile says so,
 * and `roles` are the user's `_Role` names, inherited ones included. Errors keep Parse's codes (101 wrong
 * credentials, 209 invalid session).
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { zenithContext } from "../../core/context.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { sessionTokenOf } from "../../core/session-token.ts";
import { limitAddress } from "./engine-auth.ts";

/** The functions this piece defines. */
export const AUTH_FUNCTIONS = [
  "loginUser",
  "getCurrentUser",
  "logoutUser",
  "requestPasswordReset",
] as const;

type Profile = Record<string, unknown>;

const text = (v: unknown) => (typeof v === "string" ? v : "");

export const AuthFunctionsTrait = createTraitDescriptor({
  name: "ZenithAuthFunctions",
  provides: ["auth-functions"],
  consumes: ["cloud", "user-manager", "authentication"],
  summary:
    "Identidad como funciones de Cloud Code (loginUser, getCurrentUser, logoutUser, requestPasswordReset)",
  create: (deps: Record<string, any>) => {
    const caps = (deps.traits ?? deps) as Record<string, any>;
    const users = () => caps["user-manager"];
    const auth = () => caps["authentication"];

    /** The shape these clients read. */
    const shape = async (p: Profile) => {
      const objectId = text(p.objectId);
      const roles: string[] = objectId
        ? await Promise.resolve(auth()?.resolveUserRoles?.(objectId)).catch(() => []) ?? []
        : [];
      return {
        objectId,
        username: text(p.username),
        email: text(p.email).toLowerCase(),
        fullName: text(p.fullName) || text(p.name),
        active: p.active !== false,
        roles: roles.map(String),
      };
    };
    // Not from `request.headers`: Cloud Code gets them without credentials.
    const sessionOf = () => sessionTokenOf(zenithContext.getStore()?.auth) ?? "";

    const cloud = caps["cloud"];
    cloud.define("loginUser", async (req: any) => {
      const p = req?.params ?? {};
      const { sessionToken, ...profile } = await users().logIn(
        { username: text(p.username) || text(p.email), password: text(p.password) },
        req?.ip ?? "unknown",
      );
      return { sessionToken, user: await shape(profile) };
    }, { public: true });

    cloud.define("getCurrentUser", async () => {
      const token = sessionOf();
      if (!token) {
        throw new ZenithError(ZenithErrorCode.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
      }
      const { sessionToken: _s, ...profile } = await users().getCurrentUser(token);
      const user = await shape(profile);
      return { ...user, user };
    }, { requireUser: true });

    cloud.define("logoutUser", async (req: any) => {
      const token = text(req?.params?.sessionToken) || sessionOf();
      if (token) await Promise.resolve(users().logOut(token)).catch(() => {});
      return { ok: true };
    }, { public: true });

    cloud.define("requestPasswordReset", async (req: any) => {
      const u = users();
      if (!u?.isAccountConfigured?.() || typeof u.requestPasswordReset !== "function") {
        throw new ZenithError(
          ZenithErrorCode.SCRIPT_FAILED,
          "Invalid function: password reset is not available (account e-mails are not configured on this server).",
          400,
        );
      }
      // The same per-IP limit as the route; refused (503) when clients cannot be told apart, never one shared bucket.
      const ip = limitAddress(text(req?.ip) || undefined, req?.ipSource);
      return await u.requestPasswordReset({ email: req?.params?.email }, ip);
    }, { public: true });

    return { "auth-functions": { names: () => [...AUTH_FUNCTIONS] } };
  },
});
