/**
 * @module @zenith/traits/rest/users-self
 *
 * What a signed-in user may do with its own `_User` profile through `/users/:objectId` (which the router serves as
 * `/classes/_User/:objectId`), as Parse Server lets a user read and save itself. Pure functions here; crud.trait.ts
 * applies them. Everything else on `_User` (listing, other users, deleting, creating) stays master: sign-up is
 * `POST /users` (engine-auth). A `/users/:objectId` operation inside `/batch` resolves to the same class and the same
 * rules (crud.trait.ts, batchTarget); sign-up and `/users/me` are refused there.
 *
 * - **Only itself**: the session's user and the profile's `objectId` must be the same, and a profile whose ACL the
 *   master key set must still let it read or write. To anybody else the profile does not exist (101).
 * - **Credentials live in engine-auth**, not in `_User` (ADR-012): `password`, `username` and `email` are its login
 *   data, so changing them here would leave the profile saying one thing and the login another. They are refused
 *   with 501 naming the route that changes them (`POST /account/password|email|username`, account-flows.ts).
 * - **Server-owned fields** (`emailVerified`, `authData`, `ACL`, roles…) are refused with 403: a user cannot verify
 *   its own e-mail, write an identity or widen who may read or write its profile.
 * - **Except `authData` for linking**: with `engineAuth.social` on, the CRUD splits the owner's `authData` from the
 *   write and hands it to the user manager, which links (`{<provider>: {…proof}}`) or unlinks (`{<provider>: null}`)
 *   the identity in engine-auth (account-identities.ts). `authData` itself is never stored in `_User`.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { aclAllows, type Caller, type Doc } from "./crud.guard.ts";

export const USER = "_User";

/** engine-auth's login data: a profile that changed them would no longer match the account. */
export const ENGINE_AUTH_FIELDS: readonly string[] = ["password", "username", "email"];

/** Fields only the server (engine-auth, Cloud Code, the master key) sets on a profile. */
export const SERVER_USER_FIELDS: readonly string[] = [
  "emailVerified",
  "authData",
  "authSub",
  "sessionToken",
  "passwordHash",
  "ACL",
  "roles",
];

/** What nobody may store in a profile. */
const STORED_CREDENTIALS: readonly string[] = ["password", "passwordHash", "sessionToken"];

/** Fields never sent back to a client, whoever asks. */
const HIDDEN = new Set(["password", "passwordHash", "authData", "sessionToken"]);

/**
 * Refuses a credential in a write to `_User`, whoever sends it: the engine keeps none (they are in engine-auth), so it
 * would stay in the profile as it came, readable by any master access. `keys`: only what this write changes.
 */
export function refuseCredentials(data: Doc, keys: Iterable<string> = Object.keys(data)): void {
  for (const k of keys) {
    if (!STORED_CREDENTIALS.includes(k) || data[k] === undefined || data[k] === null) continue;
    throw new ZenithError(
      ZenithErrorCode.COMMAND_UNAVAILABLE,
      `${k} is not kept in the _User profile, not even for the master key: create the account with POST /users, and ` +
        "change its password with POST /account/password or /requestPasswordReset.",
      501,
    );
  }
}

/** Is `obj` the profile of `caller`, and does its ACL (when the master key set one) allow `perm`? */
export function isOwnProfile(obj: Doc | null, perm: "r" | "w", caller: Caller): boolean {
  if (!obj || !caller.user) return false;
  if (String(obj.objectId) !== caller.user.objectId) return false;
  return obj.ACL === undefined || obj.ACL === null || aclAllows(obj.ACL, perm, caller);
}

/**
 * The changes a user may make to its own profile; throws on any field it may not change. A protected field sent with
 * the value it already has (an SDK that resends what it holds) is dropped, not refused: it changes nothing.
 */
export function ownProfileWrite(fields: Doc, existing: Doc = {}): Doc {
  const out: Doc = { ...fields };
  for (const k of Object.keys(fields)) {
    const guarded = ENGINE_AUTH_FIELDS.includes(k) || SERVER_USER_FIELDS.includes(k);
    if (guarded && k in existing && JSON.stringify(fields[k]) === JSON.stringify(existing[k])) {
      delete out[k];
      continue;
    }
    if (ENGINE_AUTH_FIELDS.includes(k)) {
      throw new ZenithError(
        ZenithErrorCode.COMMAND_UNAVAILABLE,
        `${k} is part of the engine-auth account, not of the _User profile: change it with POST /account/${
          k === "password" ? "password" : k
        }${k === "username" ? "" : " (it needs currentPassword)"}.`,
        501,
      );
    }
    if (SERVER_USER_FIELDS.includes(k)) {
      throw new ZenithError(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        `${k} cannot be changed by the user; only the master key can.`,
        403,
      );
    }
  }
  return out;
}

/** A profile as a client sees it: no credentials, linked identities or internal (`_`) fields. */
export function publicProfile(obj: Doc): Doc {
  return Object.fromEntries(
    Object.entries(obj).filter(([k]) => !HIDDEN.has(k) && !k.startsWith("_")),
  );
}
