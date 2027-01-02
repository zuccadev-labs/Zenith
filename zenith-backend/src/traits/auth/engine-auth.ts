/**
 * @module @zenith/traits/auth/engine-auth
 *
 * Parse Server users and sessions on top of engine-auth (the ecosystem's single issuer).
 *
 * Who you are is decided by engine-auth: passwords, LDAP/FreeIPA, OIDC providers, lockout, key
 * rotation. Zenith keeps what Parse clients expect:
 *
 * - **`sessionToken`** (`r:<64 hex>`): an opaque handle. `_Session` stores only its SHA-256, the
 *   engine-auth refresh token sealed with AES-256-GCM (`engineAuth.sessionKey`), and the identity of
 *   the last verified access token. A Parse client never sees an engine-auth token.
 * - **Requests** with a handle are answered from `_Session` (cached 5 s per instance, as Parse
 *   Server does) while the access token is fresh (15 min by default); after that one instance refreshes it under a lease (`updateIf`), so two requests
 *   at once never present the same refresh token (engine-auth would take that as theft and end the
 *   session). A revoked or disabled account stops working at the next refresh.
 * - **`Authorization: Bearer <access token>`** from any service or agent of the ecosystem is
 *   verified locally through FFI (`@zuccadev-labs/syncbin-ffi`, `auth.verify`) against the cached
 *   JWKS: issuer, audience (`engineAuth.audience`), `typ: at+jwt`, expiry and the key's algorithm.
 * - **`_User`** is the Parse profile, keyed by the engine-auth subject (`objectId = sub`), so ACLs
 *   and pointers keep working. It holds no password.
 *
 * Password reset, e-mail verification and sign-in changes go through engine-auth's account socket
 * (account-flows.ts) and answer 501 until it is configured; the session handoff between webs (handoff.ts)
 * answers 501 until `engineAuth.handoff`.
 *
 * The signed-in user lists and ends their own engine-auth sessions under `/account/sessions` (account-sessions.ts,
 * engine-auth 0.1.13+ over the account socket); the master key does it for any user under
 * `/account/users/:objectId/sessions`. Both answer 501 until `accountSocket` is configured.
 *
 * Two-factor sign-in (TOTP, engine-auth 0.1.9+): when the account has it, `POST /login` answers 401 with code 210 and
 * a `mfaToken`, and `POST /login/mfa` finishes the sign-in (with the authenticator's code, a recovery code or, with
 * `engineAuth.passkeys`, a passkey). The signed-in user manages it under `/account/mfa`
 * (proxied to engine-auth's `/api/mfa` endpoints with the session's own access token). A session remembers whether
 * its sign-in passed a second factor (`_Session.mfa`), which the MFA policy (mfa-policy.ts) reads.
 *
 * Social sign-in (`engineAuth.social`, engine-auth 0.2.3): `POST /users` with Parse's `authData` signs in (or up) with
 * engine-auth's `/api/login/social`; linking, unlinking and listing go through account-identities.ts. Passkeys
 * (`engineAuth.passkeys`): `POST /login/passkey` signs in without a password (`/api/passkeys/login`), and the
 * signed-in user manages them under `/account/passkeys` (account-identities.ts).
 */

import {
  describeAnswers,
  describeBodies,
  empty,
  free,
  object,
  oneOf,
  parseDate,
  refused,
  results,
} from "../../core/openapi-body.ts";
import { type Feature, openFeature } from "@zuccadev-labs/syncbin-ffi";
import {
  fromBase64Url as unb64u,
  randomBytes,
  sha256Hex as sha256,
  toBase64Url as b64u,
  toHex as hex,
} from "../../core/crypto.ts";
import { zenithContext } from "../../core/context.ts";
import { runRegistryTrigger } from "../cloud/registry-triggers.ts";
import { triggerFailure } from "../cloud/validator.ts";
import type { AccountFlows } from "./account-flows.ts";
import { isAnonymousAmr } from "./account-client.ts";
import { GRACE_MS, newRefreshSecret, refreshHash } from "./cookie-session.ts";
import type { AccountAdmin } from "./account-admin.ts";
import type { AccountSessions } from "./account-sessions.ts";
import type { AccountHint, AccountLookup } from "./account-lookup.ts";
import type { SessionHandoff, SessionMinter } from "./handoff.ts";
import type { DeviceAuthorization, DeviceAuthorizationConfig } from "./device-authorization.ts";
import type { AccountIdentities } from "./account-identities.ts";

// ─── Configuration ────────────────────────────────────────────────────────────

/** How Zenith reaches and trusts engine-auth for users, sessions and bearer tokens. */
export interface EngineAuthConfig {
  /** `iss` of the tokens, e.g. `https://auth.example.com`. */
  readonly issuer: string;
  /** Where Zenith reaches engine-auth when it is not the issuer URL (e.g. `http://engine-auth:8470`). */
  readonly url?: string;
  /** First-party client registered in engine-auth (`firstParty: true`). */
  readonly clientId: string;
  /** This Zenith's resource indicator: tokens must carry it in `aud`. */
  readonly audience: string;
  /** 32 random bytes, base64 or base64url: seals refresh tokens in `_Session`. Same on every instance. */
  readonly sessionKey: string;
  /**
   * Directory of the token verifier: `libzutool_auth_core` (engine-auth 0.2.0+) or, without it, the `libzutool_auth`
   * facade (default `$SYNCBIN_LIB_DIR`, then `$ZUTOOL_LIB_DIR`).
   */
  readonly libDir?: string;
  /** Password provider for `/login`: `local` (default) or the id of an LDAP provider. */
  readonly provider?: string;
  /** Upper bound of a Parse session in seconds (default 90 days, engine-auth's own maximum). */
  readonly sessionLength?: number;
  /**
   * engine-auth's local account API socket (its `socket`, reachable through `socketGroup`): password reset, e-mail
   * verification and changing the sign-in data. Without it (or without `email` and `accountLinks`) those answer 501.
   */
  readonly accountSocket?: string;
  /** engine-auth's `passwordMinLength`: Zenith checks it when a reset code sets the password. Default 15, as its own. */
  readonly passwordMinLength?: number;
  /**
   * Session handoff between webs of the same user (`POST /account/handoff` and `/account/handoff/redeem`). Needs
   * `accountSocket` and an engine-auth that offers `account/session-issue`; off (501) by default.
   */
  readonly handoff?: boolean;
  /**
   * Refuse a handoff code that does not name a micro-app (`app` in `POST /account/handoff`): every handed-off session
   * is then limited to one app. Off by default, so existing panels keep working.
   */
  readonly handoffRequireApp?: boolean;
  /**
   * Cloud Code functions every session limited to a micro-app may call besides its app's own, such as a panel's
   * read-only `org_mine`: exact names, none claimed by a micro-app (session-scope.ts). They run as the user, so their
   * own checks apply. Empty by default.
   */
  readonly scopedSessionFunctions?: string[];
  /**
   * Who must sign in with a second factor (mfa-policy.ts): `{enabled, requiredRoles, requiredUsers}`. With it on, a
   * session of a listed user that did not pass a second factor reaches only its own session and the MFA set-up
   * routes. Off by default.
   */
  readonly mfa?: {
    readonly enabled?: boolean;
    readonly requiredRoles?: string[];
    readonly requiredUsers?: string[];
  };
  /**
   * The purge sync (purge-sync.ts): Zenith deletes its side (`_User`, sessions, installations, memberships) of the
   * accounts engine-auth deleted for not confirming their e-mail in time (`emailVerification.mode: grace`, engine-auth
   * 0.1.15+). On with `accountSocket`; `false` turns it off, `{intervalSeconds}` sets the round (30 to 3600, default
   * 180).
   */
  readonly purgeSync?: boolean | { readonly intervalSeconds?: number };
  /**
   * Cookie sessions bound to a browser key (cookie-session.ts): `{origins, accessSeconds?}`. The listed webs sign in
   * with `Zen-Session-Mode: cookie`, keep a short access handle in memory and renew it with an HttpOnly cookie and a
   * proof signed by the browser's ML-DSA-65 + Ed25519 key. Needs `accountSocket` and engine-auth 0.4.0 with `sign`
   * (the `signatures` capability); off by default.
   */
  readonly cookieSessions?: { readonly origins: string[]; readonly accessSeconds?: number };
  /**
   * Social sign-in with Parse's `authData` (account-identities.ts): `POST /users` signs in or up, `PUT /users/:objectId`
   * links (`authData.<provider> = null` unlinks) and `GET /account/socials` lists. `providers` are ids of engine-auth's
   * oidc and oauth2 providers, which are the `authData` keys too (`google`, `apple`, `github`…). Needs `accountSocket`
   * and engine-auth 0.2.3; off by default.
   */
  readonly social?: { readonly providers?: string[] };
  /**
   * Passkeys (WebAuthn, account-identities.ts): sign-in without a password (`POST /login/passkey`), a passkey as the
   * second factor of `POST /login/mfa`, and `/account/passkeys` for the signed-in user. Needs `accountSocket` and an
   * engine-auth with its `webauthn` block (0.2.1+); off by default.
   */
  readonly passkeys?: boolean;
  /**
   * How recent a sign-in must be (seconds) for changes to the account's ways in: linking a provider (`PUT /users/:id`
   * with `authData`) and registering a passkey. An older session answers 403 (code 210, `reason: "reauth_required"`):
   * sign in again. 60 to 86400; default 600.
   */
  readonly reauthWindowSeconds?: number;
  /**
   * The device authorization flow (RFC 8628, device-authorization.ts): a CLI, a laptop or a phone gets a device key
   * (`dk_…`) a member approves on the panel (`verificationUri`). Needs the tenant piece; off (501) by default.
   */
  readonly deviceAuthorization?: DeviceAuthorizationConfig;
}

/** The subset of `database-crud` the facade needs. `updateIf` is required: it is the lease. */
export interface AuthCrud {
  /** Objects of `collection` matching `where`, up to `limit`. */
  find(
    collection: string,
    query: { where?: Record<string, unknown>; limit?: number },
  ): Promise<Record<string, unknown>[]>;
  /** The first object of `collection` matching `where`, or `null`. */
  findOne(
    collection: string,
    query: { where?: Record<string, unknown> },
  ): Promise<Record<string, unknown> | null>;
  /** Creates an object; returns it with its objectId. */
  insert(collection: string, data: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Updates an object by objectId. */
  update(collection: string, objectId: string, data: Record<string, unknown>): Promise<unknown>;
  /** Updates an object only if it still matches `conditions`; `null` when it did not. */
  updateIf?(
    collection: string,
    objectId: string,
    conditions: Record<string, unknown>,
    data: Record<string, unknown>,
  ): Promise<unknown | null>;
  /** Deletes an object by objectId. */
  delete(collection: string, objectId: string): Promise<void>;
}

/** What a verified request carries (`ctx.auth`). */
export interface Identity {
  readonly sub: string;
  readonly roles: string[];
  readonly groups: string[];
  readonly scope: string;
  readonly clientId: string;
  readonly sessionId?: string;
  readonly actor?: string;
  /** `session` (Parse handle) or `bearer` (an access token presented directly). */
  readonly via: "session" | "bearer";
  /**
   * The micro-app a handed-off session is limited to (`_Session.app`, session-scope.ts). Stored with the session,
   * never taken from the client.
   */
  readonly app?: string;
  /** The sign-in passed a second factor (`amr` with `otp` or `mfa`, or a handoff from such a session). */
  readonly mfa?: boolean;
  /**
   * When the user last proved who they are (ms since the epoch): `_Session.authAt` (its sign-in, or the parent's for
   * a handoff), or a bearer token's `auth_time`. Absent when unknown: `Zen.Auth.requireRecentAuth` then refuses.
   */
  readonly authTime?: number;
}

/** Parse Server error: `{code, error}` with an HTTP status. */
export class ParseError extends Error {
  /** engine-auth's own error code (`invalid_grant`, …) when the error came from it. */
  engineError?: string;
  /** Fields the answer carries besides `{code, error}` (the `mfaToken` of a sign-in that owes its second factor). */
  extra?: Record<string, unknown>;
  /** `reason`: the stable word an interface translates, when the code alone does not tell the cases apart. */
  constructor(readonly code: number, message: string, readonly status = 400, reason?: string) {
    super(message);
    this.name = "ParseError";
    if (reason) this.extra = { reason };
  }
}

/** engine-auth 0.6.9 and later refuse a new password that is in public lists of leaked ones. */
export const breachedPassword = () =>
  new ParseError(
    P.VALIDATION_ERROR,
    "This password is in public lists of leaked passwords. Choose another one.",
    400,
    "breached_password",
  );

// Parse Server error codes (parse-server/src/ParseError).
export const P = {
  OTHER_CAUSE: -1,
  INTERNAL_SERVER_ERROR: 1,
  CONNECTION_FAILED: 100,
  OBJECT_NOT_FOUND: 101,
  INVALID_KEY_NAME: 105,
  INVALID_JSON: 107,
  VALIDATION_ERROR: 142,
  INVALID_EMAIL_ADDRESS: 125,
  USERNAME_MISSING: 200,
  PASSWORD_MISSING: 201,
  USERNAME_TAKEN: 202,
  EMAIL_TAKEN: 203,
  EMAIL_MISSING: 204,
  OPERATION_FORBIDDEN: 119,
  REQUEST_LIMIT_EXCEEDED: 155,
  ACCOUNT_ALREADY_LINKED: 208,
  INVALID_SESSION_TOKEN: 209,
  MFA_REQUIRED: 210,
  UNSUPPORTED_SERVICE: 252,
} as const;

/**
 * Whether a user must sign in with a second factor (the MFA policy, mfa-policy.ts). `groups` are engine-auth's;
 * the policy reads the user's `_Role` names itself.
 */
export interface MfaRequirement {
  readonly enabled: boolean;
  requires(userId: string, groups: readonly string[], roles?: readonly string[]): Promise<boolean>;
}

/** `amr` values that mean a second factor was checked (RFC 8176; engine-auth adds `otp` and `mfa`; a passkey `mfa`). */
const MFA_AMR = new Set(["otp", "mfa"]);
/** `amr` values of a hardware key alone: the key itself (`hwk`, `swk`), user verification (`user`) and `mfa`. */
const KEY_ONLY_AMR = new Set(["hwk", "swk", "user", "mfa"]);

/**
 * Whether an engine-auth `amr` means two factors. A passkey alone (only `hwk`, `user`, `mfa`) counts only with user
 * verification (`user`: a PIN or biometric unlocked the key); with another factor (`pwd`, `ext`…) the key is the
 * second one, verified or not.
 */
export function passedMfa(amr: unknown): boolean {
  if (!Array.isArray(amr)) return false;
  const a = amr.map(String);
  if (!a.some((x) => MFA_AMR.has(x))) return false;
  if (a.includes("otp")) return true;
  const keyOnly = a.every((x) => KEY_ONLY_AMR.has(x));
  return !keyOnly || (a.includes("hwk") || a.includes("swk")) && a.includes("user");
}

/**
 * The answer to a change of the account's ways in from a session whose sign-in is older than
 * `engineAuth.reauthWindowSeconds`: 403, code 210 (`MFA_REQUIRED`, the step-up of the MFA policy), with
 * `reason: "reauth_required"`. The client signs in again and retries with the new session.
 */
export function reauthRequired(): ParseError {
  return new ParseError(
    P.MFA_REQUIRED,
    "Sign in again to confirm it is you: this change needs a recent sign-in.",
    403,
    "reauth_required",
  );
}

/** `{authTime}` (ms) from an OIDC `auth_time` claim in seconds, or nothing when it is missing or not a number. */
function authTimeOf(raw: unknown): { authTime?: number } {
  const s = typeof raw === "number"
    ? raw
    : typeof raw === "string" && /^\d+$/.test(raw)
    ? Number(raw)
    : NaN;
  return Number.isFinite(s) && s > 0 ? { authTime: s * 1000 } : {};
}

/** The JWS algorithms of engine-auth's ID tokens Zenith verifies itself (WebCrypto). */
const ID_TOKEN_ALGS: Record<
  string,
  { imp: EcKeyImportParams | RsaHashedImportParams | Algorithm; ver: EcdsaParams | Algorithm }
> = {
  ES256: { imp: { name: "ECDSA", namedCurve: "P-256" }, ver: { name: "ECDSA", hash: "SHA-256" } },
  RS256: {
    imp: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    ver: { name: "RSASSA-PKCS1-v1_5" },
  },
  EdDSA: { imp: { name: "Ed25519" }, ver: { name: "Ed25519" } },
};

/** The answer to a session limited to the micro-app `app` (session-scope.ts) outside that app: 403, code 119. */
export function scopedSessionRefusal(app: string): ParseError {
  return new ParseError(
    P.OPERATION_FORBIDDEN,
    `This session is limited to the micro-app ${app}; it cannot reach this route.`,
    403,
    "session_limited",
  );
}

const SESSIONS = "_Session";
const USERS = "_User";
const LEASE_MS = 30_000;
const LEASE_WAIT_MS = 5_000;
const JWKS_TTL_MS = 300_000;
const JWKS_MIN_REFETCH_MS = 30_000;
// Like Parse Server's cacheTTL: a logout on one instance reaches the others within 5 s.
const CACHE_MS = 5_000;
const CACHE_MAX = 10_000;
const HTTP_TIMEOUT_MS = 10_000;
const HANDLE = /^r:[0-9a-f]{64}$/;

/** Fields a client may never set on its own profile at sign-up. */
const RESERVED = new Set([
  "objectId",
  "createdAt",
  "updatedAt",
  "className",
  "ACL",
  "_id",
  "username",
  "password",
  "email",
  "emailVerified",
  "sessionToken",
  "authData",
  "authSub",
]);

// ─── Small helpers ────────────────────────────────────────────────────────────

const enc = new TextEncoder();
const nowS = () => Math.floor(Date.now() / 1000);
const looksLikeJwt = (t: string) => t.startsWith("eyJ") && t.split(".").length === 3;

const sessionUnchecked = () =>
  new ParseError(
    P.CONNECTION_FAILED,
    "The session could not be checked right now. Try again in a moment.",
    503,
  );

/** engine-auth 0.1.14's refusals of a user name (RFC 8265 PRECIS and its own rule). */
export const USERNAME_REFUSALS = new Set([
  "username_length",
  "username_character",
  "username_mixed_script",
]);

/**
 * A user name engine-auth refuses, as Parse sees it: 400, code 142 (as Zenith's own username checks), engine-auth's
 * message, and `reason` (`username_length`, `username_character` or `username_mixed_script`) for the client to
 * translate. engine-auth before 0.1.14 says `invalid_request` instead, without a reason.
 */
export function usernameRefusal(reason: string, message?: string): ParseError {
  return new ParseError(
    P.VALIDATION_ERROR,
    message || "username: 3 to 64 letters, digits, '.', '_' or '-', in one alphabet.",
    400,
    reason,
  );
}

/**
 * Parse's anonymous users (`authData.anonymous`, `Parse.AnonymousUtils.logIn`, `linkWith("anonymous")`): Zenith has
 * none, by design, whatever engine-auth's `anonymous.enabled` says. Parse Server answers 252 when they are off.
 */
export function refuseAnonymousAuthData(body: Record<string, unknown>): void {
  const authData = body.authData;
  if (authData && typeof authData === "object" && "anonymous" in authData) {
    throw new ParseError(
      P.UNSUPPORTED_SERVICE,
      "Anonymous users are not supported: sign up with an e-mail and a password.",
      400,
    );
  }
}

/** engine-auth error codes → Parse codes. Messages come from engine-auth and are user-facing. */
function fromEngine(
  status: number,
  body: { error?: string; error_description?: string },
): ParseError {
  return Object.assign(parseErrorOf(status, body), { engineError: body.error });
}

function parseErrorOf(
  status: number,
  body: { error?: string; error_description?: string },
): ParseError {
  const msg = body.error_description ?? body.error ?? `engine-auth answered ${status}`;
  if (body.error && USERNAME_REFUSALS.has(body.error)) return usernameRefusal(body.error, msg);
  switch (body.error) {
    case "invalid_credentials":
      return new ParseError(P.OBJECT_NOT_FOUND, "Invalid username/password.", 404);
    case "account_exists":
      return new ParseError(
        P.USERNAME_TAKEN,
        "Account already exists for this username or email.",
        400,
      );
    // engine-auth 0.1.15+ names which one; Parse answers 202 for a username and 203 for an e-mail.
    case "username_taken":
      return new ParseError(P.USERNAME_TAKEN, "Account already exists for this username.", 400);
    case "email_taken":
      return new ParseError(P.EMAIL_TAKEN, "Account already exists for this email address.", 400);
    // Every account has an e-mail (engine-auth 0.1.15+): Parse's 204, as Zenith answers before asking.
    case "email_required":
      return new ParseError(P.EMAIL_MISSING, msg, 400);
    // `accounts.identifiers: ["email"]`: this server takes no usernames (142, with the reason, like the others).
    case "identifier_not_allowed":
      return usernameRefusal("identifier_not_allowed", msg);
    // Too many wrong passwords for this account; the message says how long to wait.
    case "slow_down":
      return new ParseError(P.REQUEST_LIMIT_EXCEEDED, msg, 429);
    case "rate_limited":
      return new ParseError(P.REQUEST_LIMIT_EXCEEDED, "Too many requests; try again later.", 429);
    // Social sign-in (engine-auth 0.2.3). Parse answers a token its adapter refuses with 101.
    case "bad_token":
      return new ParseError(
        P.OBJECT_NOT_FOUND,
        "Invalid authData: the provider did not accept it.",
        404,
      );
    // engine-auth 0.3.1: the provider (its token, profile or tokenCheck endpoint) did not answer, or answered 5xx.
    // Its description names the provider's URL: never to the client.
    case "upstream_unavailable":
      return new ParseError(
        P.CONNECTION_FAILED,
        "The sign-in provider is unavailable; try again later.",
        502,
      );
    case "provider_unknown":
      return new ParseError(
        P.UNSUPPORTED_SERVICE,
        "This authentication method is unsupported.",
        400,
      );
    // Parse's ACCOUNT_ALREADY_LINKED: the identity is another account's, or this one has another of the provider.
    case "identity_taken":
      return new ParseError(P.ACCOUNT_ALREADY_LINKED, "this auth is already used", 400);
    case "already_linked":
      return new ParseError(P.ACCOUNT_ALREADY_LINKED, msg, 400);
    // The provider or passkey is the only way into the account.
    case "last_factor":
      return new ParseError(P.OPERATION_FORBIDDEN, msg, 403);
    // A WebAuthn ceremony is single-use and lasts 5 minutes: start again (142, with the reason).
    case "ceremony_expired":
      return new ParseError(P.VALIDATION_ERROR, msg, 400, "ceremony_expired");
    case "passwordless_disabled":
    case "passkeys_unavailable":
    case "webauthn_unavailable":
      return new ParseError(P.OTHER_CAUSE, msg, 501);
    // Two-factor sign-in (engine-auth 0.1.9). The `mfaToken` of `mfa_required` is added by #call.
    case "mfa_required":
      return new ParseError(P.MFA_REQUIRED, "Two-factor authentication code required.", 401);
    case "bad_code":
      return new ParseError(P.MFA_REQUIRED, msg, 400);
    case "mfa_expired":
      return new ParseError(P.OBJECT_NOT_FOUND, msg, 400);
    case "mfa_unavailable":
      return new ParseError(P.OPERATION_FORBIDDEN, msg, 403);
    case "mfa_enrolled":
    case "mfa_not_pending":
    case "mfa_not_enrolled":
      return new ParseError(P.VALIDATION_ERROR, msg, 400);
    case "session_ended":
    case "unknown_subject":
    case "missing_token":
      return new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    case "signup_closed":
      return new ParseError(P.OTHER_CAUSE, msg, 403);
    case "too_short":
    case "too_long":
    case "contextual":
    case "repetitive":
    case "empty_password":
      return new ParseError(P.VALIDATION_ERROR, msg, 400);
    case "breached":
      return breachedPassword();
    case "invalid_request":
      return new ParseError(
        /e-mail/i.test(msg) ? P.INVALID_EMAIL_ADDRESS : P.VALIDATION_ERROR,
        msg,
        400,
      );
    // A code Zenith does not map: never engine-auth's own description, which may say more than a client should see.
    default:
      return new ParseError(
        P.INTERNAL_SERVER_ERROR,
        status >= 500
          ? "The authentication service failed."
          : "The authentication service refused the request.",
        status >= 500 ? 502 : 400,
      );
  }
}

/**
 * The second factor a request sends: `{recoveryCode}` when it has one, else `{code}` (the authenticator's). 142 when
 * it has neither or one is not a short string. The code never reaches a log.
 */
function factorOf(body: Record<string, unknown>): { code: string } | { recoveryCode: string } {
  const pick = (k: string) => {
    const v = body[k];
    return typeof v === "string" && v.trim() && v.length <= 64 ? v.trim() : "";
  };
  const recoveryCode = pick("recoveryCode");
  if (recoveryCode) return { recoveryCode };
  const code = pick("code");
  if (code) return { code };
  throw new ParseError(
    P.VALIDATION_ERROR,
    "Send the authenticator's code or a recovery code (code or recoveryCode).",
    400,
    "code_missing",
  );
}

/** A WebAuthn assertion as a request sends it: the `ceremony` its options came with and the credential's `toJSON()`. */
export type PasskeyAssertion = { ceremony: string; response: Record<string, unknown> };

/** `{ceremony, response}` from `v`, or 142. Never logged: it is a credential. */
export function passkeyAssertion(v: unknown): PasskeyAssertion {
  const o = v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const ceremony = typeof o.ceremony === "string" ? o.ceremony.trim() : "";
  const response = o.response;
  if (
    !ceremony || ceremony.length > 512 || !response || typeof response !== "object" ||
    Array.isArray(response)
  ) {
    throw new ParseError(
      P.VALIDATION_ERROR,
      "Send the `ceremony` the options came with and the credential's `response` (its toJSON()).",
      400,
    );
  }
  return { ceremony, response: response as Record<string, unknown> };
}

/** The second factor of `POST /login/mfa`: a passkey (`webauthn`) when sent, else {@link factorOf}. */
function mfaFactorOf(
  body: Record<string, unknown>,
): { code: string } | { recoveryCode: string } | { webauthn: PasskeyAssertion } {
  if (body.webauthn !== undefined && body.webauthn !== null) {
    return { webauthn: passkeyAssertion(body.webauthn) };
  }
  return factorOf(body);
}

/** `mfaToken` from a body, or 142. */
function mfaTokenOf(body: Record<string, unknown>): string {
  const mfaToken = typeof body.mfaToken === "string" ? body.mfaToken.trim() : "";
  if (!mfaToken || mfaToken.length > 512) {
    throw new ParseError(P.VALIDATION_ERROR, "mfaToken is required.", 400);
  }
  return mfaToken;
}

/**
 * engine-auth answers of a passkey sign-in that keep their own meaning; every other refusal (the passkey, its
 * signature, user verification, the account's state…) gets one answer, so no account is ever told apart.
 */
const PASSKEY_KEPT = new Set([
  "ceremony_expired",
  "rate_limited",
  "slow_down",
  "passwordless_disabled",
  "passkeys_unavailable",
  "webauthn_unavailable",
]);

/** What a refused passkey sign-in answers, whatever the reason: 101, as a wrong password. */
export const passkeyRefusal = () =>
  new ParseError(P.OBJECT_NOT_FOUND, "The passkey was not accepted.", 404);

/**
 * engine-auth's refusal over the account socket (`AccountApiError`: `code` and message) as a Parse error: the same
 * table as its HTTP answers, plus the socket's own `not_found`, `bad_args`, `unknown_operation` and `unavailable`.
 */
export function engineRefusal(code: string, message: string): ParseError {
  switch (code) {
    case "not_found":
      return new ParseError(P.OBJECT_NOT_FOUND, message || "Not found.", 404);
    case "bad_args":
    case "invalid_request":
      return new ParseError(P.VALIDATION_ERROR, message, 400);
    case "unknown_operation":
      return new ParseError(
        P.OTHER_CAUSE,
        "The engine-auth behind engineAuth.accountSocket does not offer this (engine-auth 0.2.3 or later).",
        501,
      );
    case "unavailable":
      return new ParseError(P.CONNECTION_FAILED, "The authentication service is unreachable.", 503);
    // An account the socket does not know (deleted meanwhile): what a bad session gets.
    case "unauthorized":
    case "anonymous_account":
      return new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    default:
      return fromEngine(400, { error: code, error_description: message });
  }
}

// ─── The token verifier (FFI) ────────────────────────────────────────────────

/**
 * The features that answer `auth.verify`, in the order they are tried: `auth_core` (engine-auth 0.2.0+, tokens only),
 * then the `auth` facade of every operation, which syncbin will retire once its consumers move to `auth_core`.
 * syncbin-ffi tries the `syncbin_<id>_*` symbols of each library, then the older `zutool_<id>_*`.
 */
export const VERIFIER_FEATURES = ["auth_core", "auth"] as const;

/** The verifier that loaded, and why the ones before it did not. */
export interface LoadedVerifier {
  readonly feature: Feature;
  /** `auth_core` or `auth`. */
  readonly id: string;
  readonly version: string;
  /** `{id, reason}` of each feature tried before this one. */
  readonly skipped: { id: string; reason: string }[];
}

/**
 * Opens the first of {@link VERIFIER_FEATURES} found in `libDir` (or `$SYNCBIN_LIB_DIR`, then `$ZUTOOL_LIB_DIR`) whose
 * `info()` lists `auth.verify`. Throws, naming each feature and why it was not used, when none does.
 */
export function openVerifier(
  libDir?: string,
  open: (id: string, o: { dir?: string }) => Feature = openFeature,
): LoadedVerifier {
  const skipped: { id: string; reason: string }[] = [];
  for (const id of VERIFIER_FEATURES) {
    let f: Feature;
    try {
      f = open(id, libDir ? { dir: libDir } : {});
    } catch (e) {
      skipped.push({ id, reason: e instanceof Error ? e.message : String(e) });
      continue;
    }
    let version = "";
    try {
      const info = f.info();
      version = info.version;
      if (info.operations.some((o) => o.name === "auth.verify")) {
        return { feature: f, id, version, skipped };
      }
      skipped.push({ id, reason: `${id} ${version} does not offer auth.verify` });
    } catch (e) {
      skipped.push({ id, reason: `info failed: ${e instanceof Error ? e.message : e}` });
    }
    f.close();
  }
  throw new Error(
    `no token verifier (auth.verify): ${skipped.map((s) => `${s.id}: ${s.reason}`).join("; ")}`,
  );
}

/** The one line logged when the verifier loads: which feature answers tokens. No token material. */
export function verifierNotice(v: Pick<LoadedVerifier, "id" | "version" | "skipped">): string {
  const line = `token verifier: ${v.id} ${v.version}`.trimEnd();
  if (v.id === VERIFIER_FEATURES[0]) return line;
  return `${line} (the facade syncbin will retire; engine-auth 0.2.0+ ships auth_core)` +
    (v.skipped.length ? `; ${v.skipped.map((s) => `${s.id}: ${s.reason}`).join("; ")}` : "");
}

// ─── The facade ───────────────────────────────────────────────────────────────

export interface FacadeOptions {
  /** Injected for tests; defaults to the global fetch. */
  readonly fetch?: typeof fetch;
  /** Injected for tests; defaults to {@link openVerifier} on `libDir`. */
  readonly feature?: Pick<Feature, "call">;
  readonly log?: (msg: string) => void;
  /** Cloud Code's triggers (the `cloud` capability), read at call time: a new `_User` runs its save triggers. */
  readonly triggers?: () => SaveTriggers | undefined;
}

/** What a new `_User` runs (traits/cloud/cloudcode.trait.ts). */
export interface SaveTriggers {
  runBeforeSave(className: string, request: Record<string, unknown>): Promise<void>;
  runAfterSave(className: string, request: Record<string, unknown>): Promise<void>;
}

/** Who asked for a new profile, for its triggers. `checked`: its beforeSave already ran. */
type ProfileOrigin = { master?: boolean; ip?: string; installationId?: string; checked?: boolean };

type SessionDoc = {
  objectId: string;
  tokenHash: string;
  user: { __type: "Pointer"; className: "_User"; objectId: string };
  sub: string;
  sid?: string;
  refresh: string;
  accessExp: number;
  groups: string[];
  scope: string;
  clientId: string;
  leaseUntil: number;
  expiresAt: number;
  installationId?: string;
  /** The micro-app this session is limited to (a handoff with `app`); absent for a full session. */
  app?: string;
  /** The sign-in passed a second factor (or the session was handed off from one that did). */
  mfa?: boolean;
  /** The last engine-auth access token, sealed like `refresh`: Zenith presents it to engine-auth's `/api/mfa`. */
  access?: string;
  createdWith: { action: string; authProvider: string };
  /** When the user last proved who they are for this session (ms): its sign-in, or the parent's for a handoff. */
  authAt?: number;
  // A cookie session (cookie-session.ts): the access handle (`tokenHash`) dies at `accessUntil`; the refresh cookie's
  // hash is `cookieHash`, the previous one's `cookiePrevHash` (answers "retry" until `cookiePrevUntil`, then revokes).
  // `bindAlg`/`bindPub`/`bindKid`: the browser key every refresh proof must be signed with.
  accessUntil?: number;
  cookieHash?: string;
  cookiePrevHash?: string;
  cookiePrevUntil?: number;
  bindAlg?: string;
  bindPub?: string;
  bindKid?: string;
  /**
   * A session handed off from a cookie session (or from one tied to it) is tied to that cookie session: the
   * `objectId` of the cookie session's `_Session`. It ends when that session ends and never outlives it.
   */
  parentSession?: string;
};

/** A browser key a cookie session is bound to. */
export interface SessionBinding {
  alg: string;
  pub: string;
  kid: string;
}

/** What a cookie session gives the client: the access handle and the cookie's secret, with their lifetimes (ms). */
export interface CookieGrant {
  sessionToken: string;
  secret: string;
  accessUntil: number;
  expiresAt: number;
  userId: string;
}

type Tokens = { access_token: string; refresh_token: string; expires_in: number };

export class EngineAuthFacade {
  readonly #cfg:
    & Required<
      Pick<
        EngineAuthConfig,
        "issuer" | "clientId" | "audience" | "provider" | "sessionLength" | "reauthWindowSeconds"
      >
    >
    & { url: string };
  readonly #db: AuthCrud & { updateIf: NonNullable<AuthCrud["updateIf"]> };
  readonly #fetch: typeof fetch;
  /** The verifier, opened on first use (`#verifier`): Zenith without engine-auth never loads the library. */
  #ffi: Pick<Feature, "call"> | null;
  readonly #libDir?: string;
  readonly #log: (msg: string) => void;
  #key: CryptoKey | null = null;
  readonly #rawKey: Uint8Array;
  #jwks: { keys: unknown[] } | null = null;
  #jwksAt = 0;
  #jwksFailedAt = 0;
  readonly #cache = new Map<string, { id: Identity; until: number }>();
  #mfaPolicy: MfaRequirement | null = null;
  readonly #triggers: () => SaveTriggers | undefined;
  /** The username prompt of imported accounts (account-lookup.ts); off without the account socket. */
  #accountHint: ((userId: string) => Promise<AccountHint>) | null = null;

  constructor(cfg: EngineAuthConfig, db: AuthCrud, opts: FacadeOptions = {}) {
    for (const k of ["issuer", "clientId", "audience", "sessionKey"] as const) {
      if (!cfg?.[k]) throw new Error(`engineAuth.${k} is required`);
    }
    if (typeof db?.updateIf !== "function") {
      throw new Error(
        "engine-auth sessions need a database adapter with conditional updates (database-crud.updateIf)",
      );
    }
    let raw: Uint8Array;
    try {
      raw = unb64u(cfg.sessionKey.trim());
    } catch {
      throw new Error("engineAuth.sessionKey must be base64 or base64url");
    }
    if (raw.length !== 32) {
      throw new Error(`engineAuth.sessionKey must decode to 32 bytes (got ${raw.length})`);
    }
    this.#rawKey = raw;
    this.#cfg = {
      issuer: cfg.issuer,
      url: (cfg.url ?? cfg.issuer).replace(/\/+$/, ""),
      clientId: cfg.clientId,
      audience: cfg.audience,
      provider: cfg.provider ?? "local",
      sessionLength: cfg.sessionLength ?? 90 * 86_400,
      reauthWindowSeconds: cfg.reauthWindowSeconds ?? 600,
    };
    const w = this.#cfg.reauthWindowSeconds;
    if (!Number.isInteger(w) || w < 60 || w > 86_400) {
      throw new Error("engineAuth.reauthWindowSeconds must be an integer from 60 to 86400");
    }
    this.#db = db as AuthCrud & { updateIf: NonNullable<AuthCrud["updateIf"]> };
    this.#fetch = opts.fetch ?? fetch;
    // Lazy: before, the constructor opened libzutool_auth, so configuring engine-auth without the library
    // (tests, `zen dev` before the first login) threw at boot. A token that cannot be verified is still refused.
    this.#ffi = opts.feature ?? null;
    this.#libDir = cfg.libDir;
    this.#triggers = opts.triggers ?? (() => undefined);
    this.#log = opts.log ?? ((m) => console.warn(`[engine-auth] ${m}`));
  }

  // ── Public API (user-manager) ──────────────────────────────────────────────

  /** Parse `POST /users`. Returns the profile plus a new session token. */
  async signUp(body: Record<string, unknown>, ip: string, installationId?: string) {
    refuseAnonymousAuthData(body);
    const password = typeof body.password === "string" ? body.password : "";
    const email = typeof body.email === "string" ? body.email.trim() : "";
    const username = typeof body.username === "string" ? body.username.trim() : "";
    if (!password) throw new ParseError(P.PASSWORD_MISSING, "A password is required.");
    if (!email) {
      throw new ParseError(
        P.EMAIL_MISSING,
        "An email is required (engine-auth accounts are reached by email).",
      );
    }
    // Internal fields (`_rperm`, `_wperm`, any `_…`) and keys Mongo cannot store (`$`, `.`) are refused
    // before engine-auth creates the account: before, `_rperm` went into _User, and a `$` key made the
    // insert fail after the account existed.
    const bad = Object.keys(body).find((k) => !RESERVED.has(k) && /^_|[$.]/.test(k));
    if (bad) throw new ParseError(P.INVALID_KEY_NAME, `Invalid field name: ${bad}.`, 400);
    // A Parse client that signs up with its e-mail as the username (the SDK requires a username) sends no username
    // to engine-auth: a name is never an address there, and `accounts.identifiers: ["email"]` takes none at all.
    const asName = username && username.toLowerCase() !== email.toLowerCase() ? username : "";
    // Before the account exists, so a beforeSave that refuses leaves nothing behind.
    const origin = { ip, installationId };
    const draft = await this.#beforeSave({
      username: username || email,
      email: email.toLowerCase(),
      // Proven only by the verification link (account flows); a client can never set it (RESERVED).
      emailVerified: false,
      ...Object.fromEntries(Object.entries(body).filter(([k]) => !RESERVED.has(k))),
    }, origin);
    const tokens = await this.#engine<Tokens>("/api/signup", {
      clientId: this.#cfg.clientId,
      email,
      password,
      audience: [this.#cfg.audience],
      ...(asName ? { username: asName } : {}),
      ...(typeof body.name === "string" ? { name: body.name } : {}),
    }, ip);
    const id = this.#verifyOrThrow(tokens.access_token);
    const profile = await this.#ensureProfile(id.sub, draft, { ...origin, checked: true });
    const sessionToken = await this.#createSession(id, tokens, "signup", installationId);
    // `emailVerified` and, with `emailVerification.mode: grace`, the `verifyBy` deadline the app counts down.
    const hint = await this.#hint(id.sub);
    return {
      objectId: profile.objectId,
      createdAt: profile.createdAt,
      sessionToken,
      ...(hint.verifyBy ? { verifyBy: hint.verifyBy } : {}),
      ...(typeof hint.emailVerified === "boolean" ? { emailVerified: hint.emailVerified } : {}),
    };
  }

  /** The credentials of a `/login` body, checked by engine-auth: its limits against guessing count here too. */
  async #passwordLogin(body: Record<string, unknown>, ip: string) {
    const login = typeof body.username === "string" && body.username
      ? body.username
      : typeof body.email === "string"
      ? body.email
      : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!login) throw new ParseError(P.USERNAME_MISSING, "A username or email is required.");
    if (!password) throw new ParseError(P.PASSWORD_MISSING, "A password is required.");
    // An account with a second factor: engine-auth answers `mfa_required` and #call turns it into a 401 (code 210)
    // with the `mfaToken` for `POST /login/mfa`. No session exists yet and no trigger runs.
    const tokens = await this.#engine<Tokens & { id_token?: string }>("/api/login", {
      clientId: this.#cfg.clientId,
      login,
      password,
      provider: this.#cfg.provider,
      audience: [this.#cfg.audience],
    }, ip);
    // An account Zenith did not sign up (a directory's, the CLI's) may have no profile yet: its e-mail is engine-auth's.
    const seed = {
      username: login,
      ...(login.includes("@") ? { email: login.toLowerCase() } : {}),
      ...(await this.#vouchedEmail(tokens)),
    };
    return { tokens, seed };
  }

  /**
   * Parse `POST /verifyPassword`: the user of a username (or e-mail) and password, without a session. It is a sign-in
   * for engine-auth, whose session ends here, so guessing is no easier than at `/login`. No login trigger runs. An
   * account with a second factor answers as `/login` does.
   */
  async verifyPassword(body: Record<string, unknown>, ip: string) {
    const { tokens, seed } = await this.#passwordLogin(body, ip);
    try {
      const id = this.#verifyOrThrow(tokens.access_token);
      return this.#public(await this.#ensureProfile(id.sub, seed));
    } finally {
      await this.#form("/oauth/revoke", {
        token: tokens.refresh_token,
        token_type_hint: "refresh_token",
      }).catch((e) => this.#log(`revocation after verifyPassword failed: ${(e as Error).message}`));
    }
  }

  /**
   * The e-mail engine-auth vouches for, from its own ID token once its signature, issuer and audience (this client) are
   * verified, and only for the subject of the access token: the seed of a profile seen for the first time.
   */
  async #vouchedEmail(
    t: { access_token: string; id_token?: string },
  ): Promise<{ email?: string; emailVerified?: boolean }> {
    if (typeof t.id_token !== "string") return {};
    const c = await this.#verifiedIdClaims(t.id_token, t.access_token);
    return typeof c.email === "string" && c.email
      ? { email: c.email.toLowerCase(), emailVerified: c.email_verified === true }
      : {};
  }

  /** Parse `POST /login` (`username` or `email`, and `password`). */
  async logIn(body: Record<string, unknown>, ip: string, installationId?: string) {
    refuseAnonymousAuthData(body);
    const { tokens, seed } = await this.#passwordLogin(body, ip);
    return await this.#completeLogin(tokens, seed, ip, installationId);
  }

  /**
   * `POST /login/mfa {mfaToken, code | recoveryCode}`: the second step of a sign-in whose account has a second
   * factor. Answers as `/login`. A wrong code is 400 (code 210, try again with the same `mfaToken`); an expired,
   * spent or worn-out `mfaToken` (5 wrong codes) is 400 (code 101): sign in again.
   */
  async logInMfa(
    body: Record<string, unknown>,
    ip: string,
    installationId?: string,
    opts: { passkeys?: boolean } = {},
  ) {
    const mfaToken = mfaTokenOf(body);
    const factor = mfaFactorOf(body);
    if ("webauthn" in factor && !opts.passkeys) {
      throw new ParseError(
        P.OTHER_CAUSE,
        "Passkeys are not configured on this server (engineAuth.passkeys).",
        501,
      );
    }
    const tokens = await this.#engine<Tokens>("/api/login/mfa", {
      clientId: this.#cfg.clientId,
      mfaToken,
      ...factor,
    }, ip);
    return await this.#completeLogin(tokens, {}, ip, installationId);
  }

  /**
   * `POST /login/mfa/webauthn/options {mfaToken}`: the WebAuthn options for a passkey as the second factor of the
   * sign-in that owes it (engine-auth's `/api/login/mfa/webauthn/options`). `{ceremony, options}`; the passkey's
   * answer goes to `POST /login/mfa` as `webauthn: {ceremony, response}`.
   */
  async mfaWebauthnOptions(body: Record<string, unknown>, ip: string) {
    const mfaToken = mfaTokenOf(body);
    return await this.#post("/api/login/mfa/webauthn/options", {
      clientId: this.#cfg.clientId,
      mfaToken,
    }, ip);
  }

  /**
   * Social sign-in (engine-auth 0.2.3 `/api/login/social`): the provider's token (or `code`), checked by engine-auth;
   * an account is created only when the provider vouches for the e-mail (`autoCreate`). Answers as `/login`, plus
   * `created`. An account with TOTP answers 401 (210) with the `mfaToken` for `POST /login/mfa`, as `/login` does.
   * `check` runs once the tokens are verified and before any session exists (Parse's `authData.id` must be the
   * identity's): a refusal revokes what engine-auth issued.
   */
  async logInSocial(
    provider: string,
    proof: Record<string, string>,
    ip: string,
    installationId?: string,
    check?: (userId: string) => Promise<void>,
  ): Promise<{ created: boolean; user: Record<string, unknown> }> {
    const t = await this.#engine<Tokens & { created?: boolean; id_token?: string }>(
      "/api/login/social",
      { clientId: this.#cfg.clientId, audience: [this.#cfg.audience], provider, ...proof },
      ip,
    );
    const vouched = await this.#vouchedEmail(t);
    const seed = vouched.email ? { ...vouched, username: vouched.email } : {};
    const user = await this.#completeLogin(t, seed, ip, installationId, {
      authProvider: provider,
      check,
    });
    return { created: t.created === true, user };
  }

  /**
   * `POST /login/passkey/options`: the WebAuthn options of a passwordless sign-in. Always discoverable (no login is
   * sent to engine-auth), so the answer is the same for everyone and never tells which accounts exist.
   */
  async passkeyLoginOptions(ip: string) {
    return await this.#post("/api/passkeys/login/options", { clientId: this.#cfg.clientId }, ip);
  }

  /**
   * `POST /login/passkey {ceremony, response}`: a passwordless sign-in (engine-auth `/api/passkeys/login`, `amr`
   * `hwk`, `user`, `mfa`). Answers as `/login`. Every refusal about the passkey or the account is the same 101; an
   * expired or spent ceremony is 142 with `reason: "ceremony_expired"`.
   */
  async logInPasskey(body: Record<string, unknown>, ip: string, installationId?: string) {
    const a = passkeyAssertion(body);
    let t: Tokens;
    try {
      t = await this.#engine<Tokens>("/api/passkeys/login", {
        clientId: this.#cfg.clientId,
        audience: [this.#cfg.audience],
        ceremony: a.ceremony,
        response: a.response,
      }, ip);
    } catch (e) {
      // engine-auth refused (4xx): one answer, unless it is about the ceremony or the server. Unreachable (503) and
      // engine-auth failures (5xx) keep theirs.
      if (
        e instanceof ParseError && e.status < 500 &&
        !(e.engineError && PASSKEY_KEPT.has(e.engineError))
      ) {
        throw passkeyRefusal();
      }
      throw e;
    }
    return await this.#completeLogin(t, {}, ip, installationId, { authProvider: "passkey" });
  }

  /** The end of a sign-in, once engine-auth issued its tokens: profile, triggers and the Parse session. */
  async #completeLogin(
    tokens: Tokens,
    seed: Record<string, unknown>,
    ip: string,
    installationId?: string,
    opts: { authProvider?: string; check?: (userId: string) => Promise<void> } = {},
  ) {
    const id = this.#verifyOrThrow(tokens.access_token);
    if (opts.check) {
      try {
        await opts.check(id.sub);
      } catch (e) {
        await this.#form("/oauth/revoke", {
          token: tokens.refresh_token,
          token_type_hint: "refresh_token",
        }).catch((r) =>
          this.#log(`revocation after a refused sign-in failed: ${(r as Error).message}`)
        );
        throw e;
      }
    }
    let user: Record<string, unknown>;
    let hook: Record<string, unknown>;
    // Zen.Cloud.beforeLogin (Parse Server): after the credentials are checked, before Zenith's session exists.
    // A refusal also revokes what engine-auth already issued, so no session outlives it.
    // So does one of the beforeSave of a profile seen for the first time.
    try {
      user = this.#public(await this.#ensureProfile(id.sub, seed, { ip, installationId }));
      hook = { object: user, user, master: false, ip, installationId };
      await runRegistryTrigger("beforeLogin", "_User", hook);
    } catch (e) {
      await this.#form("/oauth/revoke", {
        token: tokens.refresh_token,
        token_type_hint: "refresh_token",
      }).catch((r) => this.#log(`revocation after beforeLogin failed: ${(r as Error).message}`));
      const f = triggerFailure(e);
      throw new ParseError(f.code, f.message, f.httpStatus);
    }
    const mfa = this.#passedMfa(tokens.access_token);
    const sessionToken = await this.#createSession(
      id,
      tokens,
      "login",
      installationId,
      undefined,
      mfa,
      opts.authProvider,
    );
    await runRegistryTrigger("afterLogin", "_User", hook).catch((e) =>
      this.#log(`afterLogin failed: ${(e as Error)?.message ?? e}`)
    );
    const setup = !mfa && (await this.#mfaSetupRequired(id.sub, id.groups));
    return {
      ...user,
      sessionToken,
      ...(setup ? { mfaSetupRequired: true } : {}),
      ...(await this.#hint(id.sub)),
    };
  }

  /** Parse `POST /logout`: ends the engine-auth session too. Always succeeds for the caller. */
  async logOut(sessionToken: string) {
    if (!HANDLE.test(sessionToken)) return;
    const hash = await sha256(sessionToken);
    this.#cache.delete(hash);
    const doc = await this.#session(hash);
    if (!doc) return;
    // Zen.Cloud.beforeLogout / afterLogout: they observe; a logout always happens (a failing hook must not keep a
    // session alive).
    const hook = {
      object: { objectId: doc.objectId, user: doc.user },
      user: doc.user?.objectId ? { objectId: doc.user.objectId } : undefined,
      master: false,
    };
    await runRegistryTrigger("beforeLogout", "_Session", hook).catch((e) =>
      this.#log(`beforeLogout failed: ${(e as Error)?.message ?? e}`)
    );
    await this.#db.delete(SESSIONS, doc.objectId);
    await this.#endTiedSessions(doc);
    try {
      const refresh = await this.#open(doc.refresh, hash);
      await this.#form("/oauth/revoke", { token: refresh, token_type_hint: "refresh_token" });
    } catch (e) {
      this.#log(`revocation of session ${doc.sid ?? "?"} failed: ${(e as Error).message}`);
    }
    await runRegistryTrigger("afterLogout", "_Session", hook).catch((e) =>
      this.#log(`afterLogout failed: ${(e as Error)?.message ?? e}`)
    );
  }

  // ── Cookie sessions (cookie-session.ts) ────────────────────────────────────

  /**
   * Turns the session of `token` (just signed in) into a cookie session bound to `key`: `token` becomes an access
   * handle that lives `accessSeconds`, and a new refresh secret (for the cookie) renews it. Throws 209 if the session
   * is gone.
   */
  async bindCookie(
    token: string,
    key: SessionBinding,
    accessSeconds: number,
  ): Promise<CookieGrant> {
    const invalid = new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    if (!HANDLE.test(token ?? "")) throw invalid;
    const hash = await sha256(token);
    const doc = await this.#session(hash);
    if (!doc) throw invalid;
    const secret = newRefreshSecret();
    const accessUntil = Math.min(Date.now() + accessSeconds * 1000, doc.expiresAt);
    const ok = await this.#db.updateIf(SESSIONS, doc.objectId, { tokenHash: hash }, {
      accessUntil,
      cookieHash: await refreshHash(secret),
      bindAlg: key.alg,
      bindPub: key.pub,
      bindKid: key.kid,
    });
    if (!ok) throw invalid;
    this.#cache.delete(hash);
    return { sessionToken: token, secret, accessUntil, expiresAt: doc.expiresAt, userId: doc.sub };
  }

  /**
   * `POST /session/refresh`: the cookie's `secret` for a new access handle and a new secret; the old ones stop
   * working. `check` gets the session's browser key and throws when the request's proof is not signed with it.
   * - An unknown secret is 209.
   * - The previous secret within {@link GRACE_MS} of its refresh (another tab refreshed first) is 409 (retry: the
   *   browser now holds the new cookie).
   * - The previous secret later than that means a copy of the cookie was used: the session is revoked, 209.
   */
  async refreshCookie(
    secret: string,
    check: (key: SessionBinding) => Promise<void>,
    accessSeconds: number,
  ): Promise<CookieGrant> {
    const invalid = new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    const raced = new ParseError(
      P.OTHER_CAUSE,
      "The session was refreshed at the same time: try again.",
      409,
    );
    raced.extra = { reason: "refresh_raced" };
    const now = Date.now();
    const h = await refreshHash(secret);
    const doc = (await this.#db.findOne(SESSIONS, { where: { cookieHash: h } })) as
      | SessionDoc
      | null;
    if (!doc) {
      const prev = (await this.#db.findOne(SESSIONS, { where: { cookiePrevHash: h } })) as
        | SessionDoc
        | null;
      if (prev) {
        if ((prev.cookiePrevUntil ?? 0) > now) throw raced;
        this.#log(`a refresh cookie was used twice: session ${prev.sid ?? "?"} revoked`);
        await this.#endSession(prev);
      }
      throw invalid;
    }
    if (doc.expiresAt <= now) {
      await this.#db.delete(SESSIONS, doc.objectId);
      throw invalid;
    }
    if (!doc.bindAlg || !doc.bindPub || !doc.bindKid) throw invalid;
    await check({ alg: doc.bindAlg, pub: doc.bindPub, kid: doc.bindKid });

    const token = `r:${hex(randomBytes(32))}`;
    const hash = await sha256(token);
    const next = newRefreshSecret();
    const accessUntil = Math.min(now + accessSeconds * 1000, doc.expiresAt);
    const refresh = await this.#open(doc.refresh, doc.tokenHash);
    const access = doc.access ? await this.#open(doc.access, `${doc.tokenHash}:access`) : undefined;
    // Not while engine-auth's tokens are being refreshed (the lease), nor after a refresh that finished since this
    // read (`refresh` changed): both re-seal what the other reads.
    const ok = await this.#db.updateIf(SESSIONS, doc.objectId, {
      cookieHash: h,
      tokenHash: doc.tokenHash,
      refresh: doc.refresh,
      leaseUntil: { $lt: now },
    }, {
      tokenHash: hash,
      refresh: await this.#seal(refresh, hash),
      ...(access ? { access: await this.#seal(access, `${hash}:access`) } : {}),
      accessUntil,
      cookieHash: await refreshHash(next),
      cookiePrevHash: h,
      cookiePrevUntil: now + GRACE_MS,
    });
    if (!ok) throw raced;
    this.#cache.delete(doc.tokenHash);
    return {
      sessionToken: token,
      secret: next,
      accessUntil,
      expiresAt: doc.expiresAt,
      userId: doc.sub,
    };
  }

  /** `POST /session/logout`: ends the session of the cookie's `secret` (also engine-auth's). Unknown: nothing. */
  async logOutCookie(secret: string): Promise<void> {
    const h = await refreshHash(secret);
    const doc = (await this.#db.findOne(SESSIONS, { where: { cookieHash: h } })) as
      | SessionDoc
      | null;
    if (doc) await this.#endSession(doc);
  }

  /** Deletes a session and revokes its engine-auth tokens; the logout triggers do not run (no caller asked). */
  async #endSession(doc: SessionDoc): Promise<void> {
    this.#cache.delete(doc.tokenHash);
    await this.#db.delete(SESSIONS, doc.objectId);
    await this.#endTiedSessions(doc);
    try {
      const refresh = await this.#open(doc.refresh, doc.tokenHash);
      await this.#form("/oauth/revoke", { token: refresh, token_type_hint: "refresh_token" });
    } catch (e) {
      this.#log(`revocation of session ${doc.sid ?? "?"} failed: ${(e as Error).message}`);
    }
  }

  /** Ends the session `objectId` (of `userId`, when given) and revokes its tokens. Whether there was one. */
  async endSessionById(objectId: string, userId?: string): Promise<boolean> {
    const doc = (await this.#db.findOne(SESSIONS, { where: { objectId } })) as SessionDoc | null;
    if (!doc || (userId !== undefined && doc.sub !== userId)) return false;
    await this.#endSession(doc);
    return true;
  }

  /** Parse `GET /users/me`. */
  async me(token: string) {
    const id = await this.verifySession(token);
    if (!id) throw new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    const profile = await this.#ensureProfile(id.sub, {});
    const setup = !id.mfa && (await this.#mfaSetupRequired(id.sub, id.groups));
    return {
      ...this.#public(profile),
      ...(id.via === "session" ? { sessionToken: token } : {}),
      ...(id.app ? { sessionApp: id.app } : {}),
      ...(setup ? { mfaSetupRequired: true } : {}),
      ...(await this.#hint(id.sub)),
    };
  }

  /**
   * Parse `GET /sessions/me`: the caller's session, in Parse's shape. Only for session handles (a JWT
   * bearer is not a Parse session). Never returns the sealed refresh token or the lease.
   */
  async currentSession(token: string) {
    const id = HANDLE.test(token ?? "") ? await this.verifySession(token) : null;
    if (!id) throw new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    const doc = await this.#session(await sha256(token));
    if (!doc) throw new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    const d = doc as SessionDoc & { createdAt?: string; updatedAt?: string };
    const setup = d.mfa !== true && (await this.#mfaSetupRequired(d.sub, d.groups ?? []));
    return {
      objectId: d.objectId,
      sessionToken: token,
      user: d.user,
      createdWith: d.createdWith,
      // Parse's flag for a session that cannot do everything its user can: one limited to a micro-app, or one the
      // MFA policy holds back until its user signs in with a second factor.
      restricted: !!d.app || setup,
      mfa: d.mfa === true,
      ...(setup ? { mfaSetupRequired: true } : {}),
      expiresAt: { __type: "Date", iso: new Date(d.expiresAt).toISOString() },
      ...(d.installationId ? { installationId: d.installationId } : {}),
      ...(d.createdAt ? { createdAt: d.createdAt } : {}),
      ...(d.updatedAt ? { updatedAt: d.updatedAt } : {}),
    };
  }

  /**
   * The `authentication` capability: the pipeline calls it for every request with a token.
   * Returns the identity, or `null` (anonymous) for anything not proven right now.
   */
  async verifySession(token: string): Promise<(Identity & { userId: string }) | null> {
    if (!token) return null;
    const id = looksLikeJwt(token)
      ? await this.#verifyBearer(token)
      : HANDLE.test(token)
      ? await this.#verifyHandle(token)
      : null;
    return id ? { ...id, userId: id.sub } : null;
  }

  /**
   * The signed-in user behind a session handle, and its engine-auth session id: account changes need a Parse
   * session (a bearer token from another service does not change a password).
   */
  async sessionUser(
    token: string,
    opts: { recent?: boolean } = {},
  ): Promise<{ userId: string; sid?: string }> {
    if (!HANDLE.test(token)) {
      throw new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    }
    const id = await this.#verifyHandle(token);
    if (!id) throw new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    // A session limited to a micro-app never changes the account nor hands off (session-scope.ts): checked here
    // too, since these routes read the token themselves.
    if (id.app) throw scopedSessionRefusal(id.app);
    const doc = await this.#session(await sha256(token));
    // A new way into the account (a provider, a passkey) needs a recent sign-in, not just a live session: a stolen
    // session must not be able to add its own way in.
    if (opts.recent) {
      const at = typeof doc?.authAt === "number" ? doc.authAt : 0;
      if (Date.now() - at > this.#cfg.reauthWindowSeconds * 1000) throw reauthRequired();
    }
    return { userId: id.sub, ...(doc?.sid ? { sid: doc.sid } : {}) };
  }

  /**
   * The micro-app the Parse session handle `token` is limited to, if any: from this instance's cache or `_Session`.
   * No refresh and no side effect; `undefined` for anything that is not a live scoped handle.
   */
  async sessionApp(token: string): Promise<string | undefined> {
    if (typeof token !== "string" || !HANDLE.test(token)) return undefined;
    const hash = await sha256(token);
    const hit = this.#cache.get(hash);
    if (hit && hit.until > Date.now()) return hit.id.app;
    const doc = await this.#session(hash);
    return typeof doc?.app === "string" && doc.app ? doc.app : undefined;
  }

  /**
   * Who the Parse session handle `token` belongs to and whether its sign-in passed a second factor: from this
   * instance's cache or `_Session`, no refresh and no side effect (the MFA policy gate). `undefined` for anything that
   * is not a live handle.
   */
  async sessionFactor(
    token: string,
  ): Promise<{ userId: string; mfa: boolean; groups: string[] } | undefined> {
    if (typeof token !== "string" || !HANDLE.test(token)) return undefined;
    const hash = await sha256(token);
    const hit = this.#cache.get(hash);
    if (hit && hit.until > Date.now()) {
      return { userId: hit.id.sub, mfa: hit.id.mfa === true, groups: hit.id.groups };
    }
    const doc = await this.#session(hash);
    if (!doc || doc.expiresAt <= Date.now()) return undefined;
    return { userId: doc.sub, mfa: doc.mfa === true, groups: doc.groups ?? [] };
  }

  /**
   * Where `usernameRequired`, `usernameSuggestion`, `emailVerified` and `verifyBy` come from (account-lookup.ts,
   * engine-auth 0.1.14+): added to the answers of `POST /users`, `/login`, `/login/mfa` and `/users/me`. `null`
   * turns it off.
   */
  setAccountHint(fn: ((userId: string) => Promise<AccountHint>) | null): void {
    this.#accountHint = fn;
  }

  async #hint(userId: string): Promise<AccountHint> {
    return this.#accountHint ? await this.#accountHint(userId) : {};
  }

  /** The MFA policy (mfa-policy.ts); `null` turns it off. */
  setMfaPolicy(policy: MfaRequirement | null): void {
    this.#mfaPolicy = policy;
  }

  /** Whether the policy holds `userId` back until it signs in with a second factor. */
  async #mfaSetupRequired(userId: string, groups: readonly string[]): Promise<boolean> {
    const p = this.#mfaPolicy;
    if (!p?.enabled) return false;
    try {
      return await p.requires(userId, groups);
    } catch (e) {
      // The gate fails closed on its own; here it is only a hint in an answer.
      this.#log(`MFA policy check failed: ${(e as Error)?.message ?? e}`);
      return false;
    }
  }

  // ── Second factor of the signed-in user (engine-auth /api/mfa) ──────────────

  /** `GET /account/mfa`: engine-auth's `{available, totp, pending, recoveryLeft}` plus this session and policy. */
  async mfaStatus(token: string, ip: string): Promise<Record<string, unknown>> {
    const { at, doc } = await this.#mfaBearer(token);
    const status = await this.#withBearer("GET", "/api/mfa", at, ip);
    return {
      ...status,
      sessionMfa: doc.mfa === true,
      required: !!this.#mfaPolicy?.enabled &&
        (await this.#mfaSetupRequiredOrTrue(doc.sub, doc.groups ?? [])),
    };
  }

  /** `POST /account/mfa/totp/enroll`: `{secret, otpauthUri}` for the authenticator app. */
  async mfaEnroll(token: string, ip: string): Promise<Record<string, unknown>> {
    const { at } = await this.#mfaBearer(token);
    return await this.#withBearer("POST", "/api/mfa/totp/enroll", at, ip, {});
  }

  /** `POST /account/mfa/totp/confirm {code}`: the app's first code; `{recoveryCodes}`, shown once. */
  async mfaConfirm(
    token: string,
    body: Record<string, unknown>,
    ip: string,
  ): Promise<Record<string, unknown>> {
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!code || code.length > 16) {
      throw new ParseError(
        P.VALIDATION_ERROR,
        "Send the first code the authenticator app shows.",
        400,
        "code_missing",
      );
    }
    const { at } = await this.#mfaBearer(token);
    return await this.#withBearer("POST", "/api/mfa/totp/confirm", at, ip, { code });
  }

  /** `POST /account/mfa/recovery {code | recoveryCode}`: a new set of recovery codes (the old ones stop working). */
  async mfaRecovery(
    token: string,
    body: Record<string, unknown>,
    ip: string,
  ): Promise<Record<string, unknown>> {
    const factor = factorOf(body);
    const { at } = await this.#mfaBearer(token);
    return await this.#withBearer("POST", "/api/mfa/recovery", at, ip, factor);
  }

  /**
   * `POST /account/mfa/disable {code | recoveryCode}`: takes the second factor off. A user the MFA policy requires it
   * of cannot (403, code 119): support does it (`engine-auth user mfa-off <email>`).
   */
  async mfaDisable(
    token: string,
    body: Record<string, unknown>,
    ip: string,
  ): Promise<Record<string, unknown>> {
    const factor = factorOf(body);
    const { at, doc } = await this.#mfaBearer(token);
    if (
      this.#mfaPolicy?.enabled && (await this.#mfaSetupRequiredOrTrue(doc.sub, doc.groups ?? []))
    ) {
      throw new ParseError(
        P.OPERATION_FORBIDDEN,
        "Two-factor authentication is required for this account; it cannot be turned off here.",
        403,
        "mfa_required_by_policy",
      );
    }
    return await this.#withBearer("POST", "/api/mfa/disable", at, ip, factor);
  }

  /** The policy's verdict; a failure to read it counts as required (fails closed). */
  async #mfaSetupRequiredOrTrue(userId: string, groups: readonly string[]): Promise<boolean> {
    try {
      return await this.#mfaPolicy!.requires(userId, groups);
    } catch (e) {
      this.#log(`MFA policy check failed: ${(e as Error)?.message ?? e}`);
      return true;
    }
  }

  /**
   * The engine-auth access token behind a full Parse session handle, fresh for at least 30 s: engine-auth's `/api/mfa`
   * takes a first-party Bearer. The socket's `account/mfa-recovery` and `account/mfa-disable` are support operations
   * that check no factor, so the user's own changes go through HTTP. A session limited to a micro-app is refused.
   */
  async #mfaBearer(token: string): Promise<{ at: string; doc: SessionDoc }> {
    const invalid = () => new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    if (!HANDLE.test(token ?? "")) throw invalid();
    const id = await this.#verifyHandle(token);
    if (!id) throw invalid();
    if (id.app) throw scopedSessionRefusal(id.app);
    const hash = await sha256(token);
    let doc = await this.#session(hash);
    if (!doc) throw invalid();
    // A session from before Zenith kept the access token, or one about to expire: refresh it now (under the lease).
    if (!doc.access || doc.accessExp - 30 <= nowS()) {
      doc = await this.#refresh(doc, hash);
      if (!doc?.access) throw invalid();
      this.#cache.delete(hash);
    }
    return { at: await this.#open(doc.access, `${hash}:access`), doc };
  }

  async #withBearer(
    method: "GET" | "POST",
    path: string,
    at: string,
    ip: string,
    body?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return await this.#call(path, {
      method,
      headers: {
        authorization: `Bearer ${at}`,
        "x-forwarded-for": ip,
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  /** Whether engine-auth's access token says its sign-in passed a second factor (`amr`). */
  #passedMfa(token: string): boolean {
    return passedMfa(this.#claims(token).amr);
  }

  /**
   * Ends every Zenith session of a user but `keepToken`'s: their `_Session` rows and this instance's cache. engine-auth
   * already ended (or keeps) its own sessions; other instances drop theirs when the 5 s cache expires.
   */
  async endUserSessions(userId: string, keepToken?: string): Promise<number> {
    const keep = keepToken && HANDLE.test(keepToken) ? await sha256(keepToken) : undefined;
    let n = 0;
    for (const d of await this.#db.find(SESSIONS, { where: { sub: userId }, limit: 1000 })) {
      if (d.tokenHash === keep) continue;
      await this.#db.delete(SESSIONS, String(d.objectId));
      if (typeof d.tokenHash === "string") this.#cache.delete(d.tokenHash);
      n++;
    }
    return n;
  }

  /**
   * Ends the Zenith sessions of `userId` whose engine-auth session (`sid`) is in `sids`: their `_Session` rows and
   * this instance's cache (account-sessions.ts, after engine-auth ended them). Other instances follow within 5 s.
   */
  async dropSessionsBySid(userId: string, sids: ReadonlySet<string>): Promise<number> {
    let n = 0;
    for (const d of await this.#db.find(SESSIONS, { where: { sub: userId }, limit: 1000 })) {
      if (typeof d.sid !== "string" || !sids.has(d.sid)) continue;
      await this.#db.delete(SESSIONS, String(d.objectId));
      if (typeof d.tokenHash === "string") this.#cache.delete(d.tokenHash);
      await this.#endTiedSessions(d as SessionDoc);
      n++;
    }
    return n;
  }

  // ── Handoff (handoff.ts) ────────────────────────────────────────────────────

  /** {@link sessionUser} plus the handle's hash, which binds a handoff code to the session that issued it. */
  async sessionOwner(token: string): Promise<{ userId: string; sid?: string; tokenHash: string }> {
    const me = await this.sessionUser(token);
    return { ...me, tokenHash: await sha256(token) };
  }

  /** The id of the session behind `token`, the same when a cookie renews it; null for an access token, which has none. */
  async sessionRef(token: string): Promise<string | null> {
    return (await this.#session(await sha256(token)))?.objectId ?? null;
  }

  /**
   * Whether the session `ref` still stands for `userId`, whatever its token is now. It throws when the database does not
   * answer; engine-auth being away is not the end of a session.
   */
  async sessionStands(ref: string, userId: string): Promise<boolean> {
    const doc = (await this.#db.findOne(SESSIONS, { where: { objectId: ref } })) as
      | SessionDoc
      | null;
    if (!doc || doc.sub !== userId || doc.expiresAt <= Date.now()) return false;
    if (!doc.parentSession) return true;
    const parent = (await this.#db.findOne(SESSIONS, {
      where: { objectId: doc.parentSession },
    })) as SessionDoc | null;
    return !!parent && parent.sub === doc.sub && parent.expiresAt > Date.now();
  }

  /**
   * Who the session `ref` is now, whatever its token: read from the database and, past the life of its access token,
   * asked of engine-auth, as for a request. `null` when it ended. It throws when that cannot be known.
   */
  async sessionIdentity(ref: string): Promise<Identity | null> {
    const read = async () => {
      const doc = (await this.#db.findOne(SESSIONS, { where: { objectId: ref } })) as
        | SessionDoc
        | null;
      return doc && await this.sessionStands(ref, doc.sub) ? doc : null;
    };
    const doc = await read();
    if (!doc || doc.accessExp - 5 > nowS()) return doc && this.#identityOf(doc);
    const fresh = await this.#refresh(doc, doc.tokenHash);
    return fresh && this.#identityOf(fresh);
  }

  /** Whether the session of `tokenHash` still exists, belongs to `userId` and has not expired. */
  async sessionAlive(tokenHash: string, userId: string): Promise<boolean> {
    const doc = await this.#session(tokenHash);
    return !!doc && doc.sub === userId && doc.expiresAt > Date.now();
  }

  /**
   * A new Parse session for `userId`, minted by engine-auth (`minter`) for a user already signed in elsewhere: its
   * own refresh token, so it ends on its own. Answers as `/login` does: the profile plus `sessionToken`.
   */
  async mintSession(
    userId: string,
    parentSid: string,
    minter: SessionMinter,
    installationId?: string,
    app?: string,
    parentHash?: string,
  ): Promise<Record<string, unknown>> {
    if (!parentSid) {
      throw new ParseError(
        P.OBJECT_NOT_FOUND,
        "Invalid or expired handoff code.",
        400,
        "handoff_invalid",
      );
    }
    let tokens: Tokens;
    try {
      tokens = await minter.issueSession({
        userId,
        clientId: this.#cfg.clientId,
        audience: [this.#cfg.audience],
        parentSid,
      });
    } catch (e) {
      throw this.#mintFailure(e);
    }
    // From here engine-auth has a live session: whatever fails before Zenith's own session exists revokes it, so
    // no refresh token outlives a failed handoff (as logIn does when beforeLogin refuses).
    try {
      await this.#loadJwks(false);
      if (this.#check(tokens.access_token) === "unknown_key") await this.#loadJwks(true);
      const id = this.#verify(tokens.access_token);
      if (!id || id.sub !== userId) {
        // Never hand out a session for someone else.
        throw new ParseError(
          P.INTERNAL_SERVER_ERROR,
          "engine-auth returned a session Zenith cannot accept for this user.",
          502,
        );
      }
      const profile = await this.#ensureProfile(id.sub, {});
      // engine-auth marks a handoff `amr: ["handoff"]`: the second factor is the parent session's, as Zenith saw it.
      const parent = parentHash ? await this.#session(parentHash) : null;
      // The issuing session ended between the code's check and now: no session from it (fail closed, so a cookie
      // session's child is never left untied).
      if (parentHash && (!parent || parent.sub !== id.sub || parent.expiresAt <= Date.now())) {
        throw new ParseError(
          P.OBJECT_NOT_FOUND,
          "Invalid or expired handoff code.",
          400,
          "handoff_invalid",
        );
      }
      // From a cookie session (bound to a browser key), the new session is tied to it: it ends with it and never
      // outlives it, so a short access handle cannot turn into a free-standing long-lived session.
      const tie = parent ? this.#tieOf(parent) : undefined;
      const mfa = parent?.sub === id.sub && parent.mfa === true;
      // Nobody signed in for a handoff: the moment of proof is the parent's (a session without one is never recent).
      const authAt = parent?.sub === id.sub && typeof parent.authAt === "number"
        ? parent.authAt
        : 0;
      const sessionToken = await this.#createSession(
        id,
        tokens,
        "handoff",
        installationId,
        app,
        mfa,
        undefined,
        authAt,
        tie,
      );
      return { ...this.#public(profile), sessionToken, ...(app ? { sessionApp: app } : {}) };
    } catch (e) {
      await this.#form("/oauth/revoke", {
        token: tokens.refresh_token,
        token_type_hint: "refresh_token",
      }).catch((r) =>
        this.#log(`revocation after a failed handoff failed: ${(r as Error).message}`)
      );
      throw e;
    }
  }

  /** engine-auth's refusal to mint a session, as a Parse error; never says more than the redeem route does. */
  #mintFailure(e: unknown): ParseError {
    if (e instanceof ParseError) return e;
    const code = (e as { code?: unknown })?.code;
    // engine-auth 0.1.6 refusals about the account or the parent session: the redeem route's one answer.
    if (
      code === "account_disabled" || code === "unauthorized" || code === "invalid_grant" ||
      code === "bad_args"
    ) {
      return new ParseError(
        P.OBJECT_NOT_FOUND,
        "Invalid or expired handoff code.",
        400,
        "handoff_invalid",
      );
    }
    // invalid_client, unauthorized_client (not first-party), invalid_target, an unreachable socket: this server's
    // configuration or infrastructure, logged below and answered 503.
    if (code === "rate_limited") {
      return new ParseError(P.REQUEST_LIMIT_EXCEEDED, "Too many requests; try again later.", 429);
    }
    this.#log(
      `handoff mint failed${typeof code === "string" ? ` (${code})` : ""}: ${
        (e as Error)?.message ?? e
      }`,
    );
    return new ParseError(P.CONNECTION_FAILED, "Session handoff is not available right now.", 503);
  }

  // ── Sessions ────────────────────────────────────────────────────────────────

  async #createSession(
    id: Identity,
    t: Tokens,
    action: string,
    installationId?: string,
    app?: string,
    mfa = false,
    authProvider?: string,
    authAt = Date.now(),
    tie?: { parentSession: string; expiresAt: number },
  ): Promise<string> {
    const token = `r:${hex(randomBytes(32))}`;
    const hash = await sha256(token);
    const exp = this.#exp(t.access_token);
    const device = zenithContext.getStore()?.device;
    const createdAt = new Date();
    await this.#db.insert(SESSIONS, {
      createdAt,
      updatedAt: createdAt,
      tokenHash: hash,
      user: { __type: "Pointer", className: USERS, objectId: id.sub },
      sub: id.sub,
      sid: id.sessionId,
      refresh: await this.#seal(t.refresh_token, hash),
      access: await this.#seal(t.access_token, `${hash}:access`),
      accessExp: exp,
      groups: id.groups,
      scope: id.scope,
      clientId: id.clientId,
      leaseUntil: 0,
      expiresAt: Math.min(Date.now() + this.#cfg.sessionLength * 1000, tie?.expiresAt ?? Infinity),
      createdWith: {
        action,
        authProvider: authProvider ??
          (this.#cfg.provider === "local" ? "password" : this.#cfg.provider),
      },
      restricted: !!app,
      mfa,
      authAt,
      ...(device ? { device } : {}),
      ...(installationId ? { installationId } : {}),
      ...(app ? { app } : {}),
      ...(tie ? { parentSession: tie.parentSession } : {}),
    });
    return token;
  }

  /**
   * What a session handed off from `parent` is tied to: the cookie session `parent` is (or is tied to), and its end.
   * `undefined` for a parent that is neither (a handed-off session from a token session ends on its own).
   */
  #tieOf(parent: SessionDoc): { parentSession: string; expiresAt: number } | undefined {
    if (typeof parent.parentSession === "string" && parent.parentSession) {
      return { parentSession: parent.parentSession, expiresAt: parent.expiresAt };
    }
    if (parent.cookieHash || parent.bindPub) {
      return { parentSession: parent.objectId, expiresAt: parent.expiresAt };
    }
    return undefined;
  }

  /** Ends every session tied to `doc` if it is a cookie session (they never outlive it). Otherwise nothing. */
  async #endTiedSessions(doc: SessionDoc): Promise<void> {
    if (!doc.cookieHash && !doc.bindPub) return;
    const objectId = doc.objectId;
    try {
      const tied = (await this.#db.find(SESSIONS, {
        where: { parentSession: objectId },
        limit: 1000,
      })) as SessionDoc[];
      for (const d of tied) await this.#endSession(d);
    } catch (e) {
      // Each tied session still checks its parent when it is next used (#session).
      this.#log(`ending the sessions tied to ${objectId} failed: ${(e as Error).message}`);
    }
  }

  async #session(hash: string): Promise<SessionDoc | null> {
    const doc = (await this.#db.findOne(SESSIONS, { where: { tokenHash: hash } })) as
      | SessionDoc
      | null;
    // A cookie session's access handle is short: past `accessUntil` it is no session (the cookie still renews it).
    if (doc && typeof doc.accessUntil === "number" && doc.accessUntil <= Date.now()) return null;
    // Tied to a cookie session: it ends when that one has (logout, revocation, expiry), however it ended.
    if (doc && typeof doc.parentSession === "string" && doc.parentSession) {
      const parent = (await this.#db.findOne(SESSIONS, {
        where: { objectId: doc.parentSession },
      })) as SessionDoc | null;
      if (!parent || parent.sub !== doc.sub || parent.expiresAt <= Date.now()) {
        await this.#endSession(doc);
        return null;
      }
    }
    return doc;
  }

  #identityOf(d: SessionDoc): Identity {
    return {
      sub: d.sub,
      roles: [],
      groups: d.groups ?? [],
      scope: d.scope ?? "",
      clientId: d.clientId ?? "",
      sessionId: d.sid,
      via: "session",
      ...(typeof d.app === "string" && d.app ? { app: d.app } : {}),
      ...(d.mfa === true ? { mfa: true } : {}),
      ...(typeof d.authAt === "number" && Number.isFinite(d.authAt) ? { authTime: d.authAt } : {}),
    };
  }

  async #verifyHandle(token: string): Promise<Identity | null> {
    const hash = await sha256(token);
    const hit = this.#cache.get(hash);
    if (hit && hit.until > Date.now()) return hit.id;
    this.#cache.delete(hash);

    let doc = await this.#session(hash);
    if (!doc) return null;
    if (doc.expiresAt <= Date.now()) {
      await this.#db.delete(SESSIONS, doc.objectId);
      return null;
    }
    if (doc.accessExp - 5 <= nowS()) {
      doc = await this.#refresh(doc, hash);
      if (!doc) return null;
    }
    const id = this.#identityOf(doc);
    this.#remember(
      hash,
      id,
      Math.min(Date.now() + CACHE_MS, doc.accessExp * 1000, doc.accessUntil ?? Infinity),
    );
    return id;
  }

  /**
   * Refreshes the engine-auth tokens behind a session; exactly one instance does it at a time. `null`: it ended. It
   * throws (503) when engine-auth cannot say: a 209 would have the apps sign their users out for its restart.
   */
  async #refresh(doc: SessionDoc, hash: string): Promise<SessionDoc | null> {
    const lease = Date.now() + LEASE_MS;
    const won = await this.#db.updateIf(SESSIONS, doc.objectId, {
      tokenHash: hash,
      leaseUntil: { $lt: Date.now() },
    }, { leaseUntil: lease });
    if (!won) return await this.#awaitRefresh(hash);

    const release = () =>
      this.#db.updateIf(SESSIONS, doc.objectId, { leaseUntil: lease }, { leaseUntil: 0 });
    let refresh: string;
    try {
      refresh = await this.#open(doc.refresh, hash);
    } catch (e) {
      // Sealed with another `sessionKey`: no retry will open it, so the user signs in again.
      await release();
      this.#log(`a session could not be opened: ${(e as Error).message}`);
      return null;
    }
    let tokens: Tokens;
    try {
      tokens = await this.#form<Tokens>("/oauth/token", {
        grant_type: "refresh_token",
        client_id: this.#cfg.clientId,
        refresh_token: refresh,
      });
    } catch (e) {
      if (e instanceof ParseError && e.engineError === "invalid_grant") {
        // invalid_grant: the session ended in engine-auth (logout elsewhere, disabled account, reuse).
        // Only then: before, any 4xx (a proxy's 403, a misrouted 404, invalid_client) deleted it, so a
        // transient misconfiguration logged out everyone who refreshed during it.
        await this.#db.delete(SESSIONS, doc.objectId);
        return null;
      }
      // engine-auth unreachable: deny this request, keep the session for when it is back.
      await release();
      this.#log(`refresh failed, request refused: ${(e as Error).message}`);
      throw sessionUnchecked();
    }
    const id = this.#verify(tokens.access_token);
    if (!id) {
      await this.#db.delete(SESSIONS, doc.objectId);
      return null;
    }
    const next = {
      refresh: await this.#seal(tokens.refresh_token, hash),
      access: await this.#seal(tokens.access_token, `${hash}:access`),
      accessExp: this.#exp(tokens.access_token),
      groups: id.groups,
      scope: id.scope,
      sid: id.sessionId,
      leaseUntil: 0,
    };
    const saved = await this.#db.updateIf(SESSIONS, doc.objectId, { leaseUntil: lease }, next);
    if (!saved) {
      // Our lease ran out mid-refresh and another instance took over: its result wins.
      this.#log(`lease of session ${doc.sid ?? "?"} expired during refresh`);
      return await this.#awaitRefresh(hash);
    }
    return { ...doc, ...next };
  }

  /** Lost the lease: wait for the winner's fresh access token, or for the session to disappear. */
  async #awaitRefresh(hash: string): Promise<SessionDoc | null> {
    const until = Date.now() + LEASE_WAIT_MS;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 100));
      const doc = await this.#session(hash);
      if (!doc) return null;
      if (doc.accessExp - 5 > nowS()) return doc;
    }
    throw sessionUnchecked();
  }

  #remember(hash: string, id: Identity, until: number) {
    if (this.#cache.size >= CACHE_MAX) {
      const oldest = this.#cache.keys().next().value;
      if (oldest !== undefined) this.#cache.delete(oldest);
    }
    this.#cache.set(hash, { id, until });
  }

  // ── Access tokens (FFI) ─────────────────────────────────────────────────────

  async #verifyBearer(token: string): Promise<Identity | null> {
    await this.#loadJwks(false);
    let r = this.#check(token);
    if (r === "unknown_key" && (await this.#loadJwks(true))) r = this.#check(token);
    return typeof r === "object" ? r : null;
  }

  /** For tokens engine-auth just gave us: JWKS refreshed on demand. */
  #verify(token: string): Identity | null {
    const r = this.#check(token);
    return typeof r === "object" ? r : null;
  }

  #verifyOrThrow(token: string): Identity {
    const r = this.#check(token);
    // An anonymous account's token (engine-auth with `anonymous.enabled`): what a bad session token gets.
    if (r === "anonymous") {
      throw new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    }
    const id = typeof r === "object" ? r : null;
    if (!id) {
      throw new ParseError(
        P.INTERNAL_SERVER_ERROR,
        "engine-auth returned a token Zenith cannot verify (check issuer, audience and JWKS).",
        502,
      );
    }
    return id;
  }

  /**
   * The claims of engine-auth's ID token `idToken` once verified here (`auth.verify` takes access tokens only): its
   * signature against engine-auth's JWKS (by `kid`; ES256, RS256 or EdDSA), `iss`, `aud` (this client), `exp`, and a
   * `sub` equal to the access token's. `{}` otherwise: nothing is seeded from an ID token Zenith cannot verify.
   */
  async #verifiedIdClaims(idToken: string, accessToken: string): Promise<Record<string, unknown>> {
    try {
      const [h, p, sig] = idToken.split(".");
      if (!h || !p || !sig) return {};
      const header = JSON.parse(new TextDecoder().decode(unb64u(h))) as {
        alg?: string;
        kid?: string;
      };
      const keys = (this.#jwks?.keys ?? []) as (JsonWebKey & { kid?: string })[];
      const jwk = keys.find((k) => k.kid === header.kid);
      const alg = header.alg ? ID_TOKEN_ALGS[header.alg] : undefined;
      if (!jwk || !alg) return {};
      const { alg: _a, key_ops: _k, use: _u, ...bare } = jwk as Record<string, unknown>;
      const key = await crypto.subtle.importKey("jwk", bare as JsonWebKey, alg.imp, false, [
        "verify",
      ]);
      const signed = new TextEncoder().encode(`${h}.${p}`);
      if (!(await crypto.subtle.verify(alg.ver, key, unb64u(sig), signed))) return {};
      const c = this.#claims(idToken);
      const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
      const fresh = typeof c.exp === "number" && c.exp * 1000 > Date.now();
      if (c.iss !== this.#cfg.issuer || !aud.includes(this.#cfg.clientId) || !fresh) return {};
      return c.sub !== undefined && c.sub === this.#claims(accessToken).sub ? c : {};
    } catch (e) {
      this.#log(`engine-auth's ID token could not be verified: ${(e as Error)?.message ?? e}`);
      return {};
    }
  }

  /** Identity, or the refusal code. */
  #check(token: string): Identity | string {
    if (!this.#jwks) return "no_jwks";
    let c: Record<string, unknown>;
    try {
      c = this.#verifier().call<Record<string, unknown>>("auth.verify", {
        token,
        jwks: this.#jwks,
        issuer: this.#cfg.issuer,
        audience: this.#cfg.audience,
      });
    } catch (e) {
      // auth.verify answers a bad token with `refused` (malformed, expired, bad signature…). It throws
      // (SyncbinError) only when the verifier itself cannot run: arguments it rejects (a JWKS it cannot
      // parse, no issuer) or an internal failure. That is the server's fault, not the caller's: 503,
      // never an escaped 500.
      const code = (e as { code?: unknown })?.code;
      this.#log(
        `auth.verify failed${typeof code === "string" ? ` (${code})` : ""}: ${
          (e as Error)?.message ?? e
        }`,
      );
      throw new ParseError(
        P.CONNECTION_FAILED,
        "Token verification is unavailable right now.",
        503,
      );
    }
    const refused = c.refused as { code?: string } | undefined;
    if (refused) return refused.code ?? "refused";
    // Zenith accepts no anonymous account, whatever engine-auth's `anonymous.enabled` says: a token whose `amr` has
    // `anon` (in what auth.verify answers or in the verified payload) is refused like a bad one.
    if (isAnonymousAmr(c.amr) || isAnonymousAmr(this.#claims(token).amr)) return "anonymous";
    const act = c.act as { sub?: string } | undefined;
    return {
      sub: String(c.sub),
      roles: [],
      groups: Array.isArray(c.groups) ? c.groups.map(String) : [],
      scope: typeof c.scope === "string" ? c.scope : "",
      clientId: typeof c.client_id === "string" ? c.client_id : "",
      sessionId: typeof c.sid === "string" ? c.sid : undefined,
      actor: act?.sub,
      via: "bearer",
      ...(this.#passedMfa(token) ? { mfa: true } : {}),
      // OIDC `auth_time` (seconds), only: `iat` is when this token was issued, a refresh included, not the sign-in.
      ...(authTimeOf(c.auth_time ?? this.#claims(token).auth_time)),
    };
  }

  /** Opens the verifier the first time a token must be verified. Throws (the caller refuses) when it cannot. */
  #verifier(): Pick<Feature, "call"> {
    if (!this.#ffi) {
      const v = openVerifier(this.#libDir);
      this.#log(verifierNotice(v));
      this.#ffi = v.feature;
    }
    return this.#ffi;
  }

  /**
   * Opens the verifier now: production calls it at boot so a missing verifier library stops the server instead of
   * turning every sign-in into a 503.
   */
  loadVerifier(): void {
    this.#verifier();
  }

  #exp(token: string): number {
    const exp = this.#claims(token).exp;
    return typeof exp === "number" ? exp : 0;
  }

  /** The payload of a token already verified (or just issued by engine-auth); `{}` when it cannot be read. */
  #claims(token: string): Record<string, unknown> {
    try {
      const c = JSON.parse(new TextDecoder().decode(unb64u(token.split(".")[1])));
      return c && typeof c === "object" ? c : {};
    } catch {
      return {};
    }
  }

  /** Fetches the JWKS when stale (or `force`, at most every 30 s). True if a new set arrived. */
  async #loadJwks(force: boolean): Promise<boolean> {
    const age = Date.now() - this.#jwksAt;
    if (this.#jwks && (force ? age < JWKS_MIN_REFETCH_MS : age < JWKS_TTL_MS)) return false;
    // Without a set yet, a failed fetch still waits 30 s: before, while engine-auth was down every bearer
    // that looked like a JWT triggered a fetch that could hang for 10 s.
    if (!this.#jwks && Date.now() - this.#jwksFailedAt < JWKS_MIN_REFETCH_MS) return false;
    try {
      const r = await this.#fetch(`${this.#cfg.url}/.well-known/jwks.json`, {
        redirect: "error",
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (!Array.isArray(j?.keys)) throw new Error("not a JWK set");
      this.#jwks = j;
      this.#jwksAt = Date.now();
      return true;
    } catch (e) {
      this.#log(`JWKS fetch failed: ${(e as Error).message}`);
      this.#jwksAt = Date.now() - JWKS_TTL_MS + JWKS_MIN_REFETCH_MS; // retry in 30 s, keep the old set
      this.#jwksFailedAt = Date.now();
      return false;
    }
  }

  // ── engine-auth HTTP ────────────────────────────────────────────────────────

  async #engine<T>(path: string, body: unknown, ip: string): Promise<T> {
    const r = await this.#call(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    });
    // Tokens just minted: make sure their key is known before verifying them.
    await this.#loadJwks(false);
    const t = r as unknown as Tokens;
    if (this.#check(t.access_token) === "unknown_key") await this.#loadJwks(true);
    return r as T;
  }

  /** A JSON POST to engine-auth that issues no tokens (the WebAuthn options). */
  async #post(path: string, body: unknown, ip: string): Promise<Record<string, unknown>> {
    return await this.#call(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    });
  }

  async #form<T = unknown>(path: string, form: Record<string, string>): Promise<T> {
    const r = await this.#call(path, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form),
    });
    if (path === "/oauth/token") {
      await this.#loadJwks(false);
      const t = r as unknown as Tokens;
      if (this.#check(t.access_token) === "unknown_key") await this.#loadJwks(true);
    }
    return r as T;
  }

  async #call(path: string, init: RequestInit): Promise<Record<string, unknown>> {
    let r: Response;
    try {
      r = await this.#fetch(`${this.#cfg.url}${path}`, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
    } catch (e) {
      throw new ParseError(
        P.CONNECTION_FAILED,
        `The authentication service is unreachable (${(e as Error).message}).`,
        503,
      );
    }
    const text = await r.text();
    let body: Record<string, unknown> = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch { /* non-JSON error page */ }
    if (!r.ok) {
      const engineBody = body as { error?: string; error_description?: string };
      const err = fromEngine(r.status, engineBody);
      if (typeof engineBody.error === "string") err.engineError = engineBody.error;
      if (engineBody.error === "mfa_required" && typeof body.mfa_token === "string") {
        // The second step's handle (5 min, single use, 5 tries): only for the client, never logged.
        err.extra = {
          mfaToken: body.mfa_token,
          expiresIn: typeof body.expires_in === "number" ? body.expires_in : 300,
          methods: Array.isArray(body.methods) ? body.methods.map(String) : ["totp", "recovery"],
        };
      }
      throw err;
    }
    return body;
  }

  // ── Profiles ────────────────────────────────────────────────────────────────

  /** The `_User` profile of an account made for somebody (account-admin.ts), or the one there is. */
  createProfile(userId: string, seed: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.#ensureProfile(userId, seed, { master: true });
  }

  /** The profile fields Cloud Code's `beforeSave` leaves, without what a profile never stores. It refuses by throwing. */
  async #beforeSave(
    seed: Record<string, unknown>,
    { master = false, ip, installationId }: ProfileOrigin,
  ): Promise<Record<string, unknown>> {
    const triggers = this.#triggers();
    if (!triggers) return seed;
    const object = { ...seed };
    try {
      await triggers.runBeforeSave(USERS, { object, master, ip, installationId, context: {} });
    } catch (e) {
      const f = triggerFailure(e);
      throw new ParseError(f.code, f.message, f.httpStatus);
    }
    // The names and the address are engine-auth's, and whether it is proven too: a trigger adds fields, no identity.
    return {
      ...Object.fromEntries(
        Object.entries(object).filter(([k]) => !RESERVED.has(k) && !/^_|[$.]/.test(k)),
      ),
      ...Object.fromEntries(
        ["username", "email", "emailVerified"].filter((k) => k in seed).map((k) => [k, seed[k]]),
      ),
    };
  }

  /** The `_User` profile of a subject, created on first sight (accounts from LDAP/OIDC/CLI too). */
  async #ensureProfile(
    sub: string,
    seed: Record<string, unknown>,
    origin: ProfileOrigin = {},
  ): Promise<Record<string, unknown>> {
    const found = await this.#db.findOne(USERS, { where: { objectId: sub } });
    if (found) return found;
    const doc = {
      objectId: sub,
      emailVerified: false,
      ...(origin.checked ? seed : await this.#beforeSave(seed, origin)),
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    try {
      await this.#db.insert(USERS, doc);
    } catch (e) {
      // Another request created it first (duplicate key): theirs is as good as ours.
      const again = await this.#db.findOne(USERS, { where: { objectId: sub } });
      if (again) return again;
      throw e;
    }
    // It never throws: the profile is already stored.
    await this.#triggers()?.runAfterSave(USERS, {
      object: this.#public(doc),
      master: origin.master === true,
      ip: origin.ip,
      installationId: origin.installationId,
      context: {},
    });
    return doc;
  }

  #public(p: Record<string, unknown>) {
    const { passwordHash: _h, _id, authData: _a, ...safe } = p as Record<string, unknown> & {
      passwordHash?: unknown;
      authData?: unknown;
    };
    return safe;
  }

  // ── Sealing (AES-256-GCM, bound to the session) ─────────────────────────────

  async #aes(): Promise<CryptoKey> {
    this.#key ??= await crypto.subtle.importKey(
      "raw",
      this.#rawKey as Uint8Array<ArrayBuffer>,
      "AES-GCM",
      false,
      ["encrypt", "decrypt"],
    );
    return this.#key;
  }

  async #seal(plain: string, hash: string): Promise<string> {
    const iv = randomBytes(12);
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: enc.encode(hash) },
        await this.#aes(),
        enc.encode(plain),
      ),
    );
    const out = new Uint8Array(12 + ct.length);
    out.set(iv);
    out.set(ct, 12);
    return `v1.${b64u(out)}`;
  }

  async #open(sealed: string, hash: string): Promise<string> {
    if (!sealed?.startsWith("v1.")) throw new Error("unknown seal format");
    const b = unb64u(sealed.slice(3));
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: b.slice(0, 12), additionalData: enc.encode(hash) },
      await this.#aes(),
      b.slice(12),
    );
    return new TextDecoder().decode(pt);
  }
}

// ─── HTTP (Parse Server routes) ───────────────────────────────────────────────

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

/** The `reason` of an error of `/account` that brings none of its own: what its Parse code already says. */
const REASONS: Record<number, string> = {
  [P.CONNECTION_FAILED]: "unavailable",
  [P.OBJECT_NOT_FOUND]: "not_found",
  [P.INVALID_JSON]: "invalid_request",
  [P.OPERATION_FORBIDDEN]: "forbidden",
  [P.INVALID_EMAIL_ADDRESS]: "email_invalid",
  [P.VALIDATION_ERROR]: "invalid_request",
  [P.REQUEST_LIMIT_EXCEEDED]: "rate_limited",
  [P.USERNAME_MISSING]: "username_missing",
  [P.PASSWORD_MISSING]: "password_missing",
  [P.USERNAME_TAKEN]: "username_taken",
  [P.EMAIL_TAKEN]: "email_taken",
  [P.EMAIL_MISSING]: "email_missing",
  [P.ACCOUNT_ALREADY_LINKED]: "already_linked",
  [P.INVALID_SESSION_TOKEN]: "session_invalid",
  [P.MFA_REQUIRED]: "mfa_required",
  [P.UNSUPPORTED_SERVICE]: "provider_unknown",
};
/** What engine-auth called each error answered by {@link fail}, for {@link withReason}. */
const engineReasons = new WeakMap<Response, string>();

const fail = (e: unknown) => {
  if (e instanceof ParseError) {
    const res = json({ ...(e.extra ?? {}), code: e.code, error: e.message }, e.status);
    // Not a code Zenith does not map: it answers those without saying more.
    if (e.engineError && e.code !== P.INTERNAL_SERVER_ERROR) engineReasons.set(res, e.engineError);
    return res;
  }
  console.error("[engine-auth] unexpected error:", e);
  return json({ code: P.INTERNAL_SERVER_ERROR, error: "Internal server error." }, 500);
};

/**
 * Every error of an `/account` route says its `reason`: a word that does not change, for an interface to translate.
 * Parse's own routes (`/login`, `/users`) answer as they did.
 */
async function withReason(res: Response): Promise<Response> {
  if (res.status < 400) return res;
  const said = await res.clone().json().catch(() => null);
  if (!said || typeof said !== "object" || said.reason) return res;
  // A session or an e-mail that is missing is one case, whatever engine-auth calls it.
  const one = said.code === P.INVALID_SESSION_TOKEN || said.code === P.EMAIL_MISSING;
  const reason = (one ? undefined : engineReasons.get(res)) ?? REASONS[said.code] ??
    (res.status === 501 ? "not_configured" : res.status === 503 ? "unavailable" : "internal_error");
  return new Response(JSON.stringify({ ...said, reason }), {
    status: res.status,
    headers: res.headers,
  });
}

/** An account route: 501 until the account flows are configured; errors as Parse errors. */
const withAccount = (
  account: () => AccountFlows | null,
  run: (flows: AccountFlows, req: Request, ctx: Ctx) => Promise<Response>,
) =>
async (req: Request, ctx: Ctx): Promise<Response> => {
  const flows = account();
  if (!flows) {
    return fail(
      new ParseError(
        P.OTHER_CAUSE,
        "Account e-mails are not configured on this server (engineAuth.accountSocket, email and accountLinks).",
        501,
      ),
    );
  }
  try {
    return await run(flows, req, ctx);
  } catch (e) {
    return fail(e);
  }
};

/** Where the pipeline took the client address from (`ZenithRequestContext.clientIpSource`). */
export type ClientIpSource = "socket" | "forwarded" | "relayed" | "unknown";

type Ctx = {
  appId?: string;
  sessionToken?: string;
  params?: Record<string, string | undefined>;
  clientIp?: string;
  clientIpSource?: ClientIpSource;
  installationId?: string;
};

let warnedUnknownClients = false;

/**
 * The address the per-IP limits of the account flows and the handoff count by. When the server cannot tell clients
 * apart (no client address, or a request relayed by a proxy that is not in `trustedProxies`, whose address is the
 * proxy's), it refuses (503) instead of counting everyone in one bucket: a shared bucket lets one client use up the
 * limit for all (no reset mails, no handoffs for anyone). The refusal comes from the deployment, not from a client,
 * so no client can cause it for others; it ends when the address is known (`trustedProxies`).
 */
export function limitAddress(clientIp: string | undefined, source?: ClientIpSource): string {
  const known = !!clientIp && /^[0-9A-Fa-f:.]+$/.test(clientIp) && source !== "unknown";
  if (known && source !== "relayed") return clientIp;
  if (!warnedUnknownClients) {
    warnedUnknownClients = true;
    console.warn(
      "[engine-auth] account e-mails and session handoff refused: the client address is " +
        (known
          ? "a proxy's (list it in trustedProxies)."
          : "unknown (the server must pass the socket address)."),
    );
  }
  throw new ParseError(
    P.INTERNAL_SERVER_ERROR,
    "This server cannot tell clients apart (unknown client address, or a proxy not listed in trustedProxies).",
    503,
  );
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    if (b && typeof b === "object" && !Array.isArray(b)) return b as Record<string, unknown>;
  } catch { /* fallthrough */ }
  throw new ParseError(P.INVALID_JSON, "The body must be a JSON object.");
}

const tokenOf = (req: Request, ctx: Ctx) =>
  ctx.sessionToken ?? req.headers.get("x-parse-session-token") ??
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";

/** A session route: 501 until the account socket is configured; errors as Parse errors. */
const withSessions = (
  sessions: () => AccountSessions | null,
  run: (s: AccountSessions, req: Request, ctx: Ctx) => Promise<Response>,
) =>
async (req: Request, ctx: Ctx): Promise<Response> => {
  const s = sessions();
  if (!s) {
    return json({
      code: P.OTHER_CAUSE,
      error: "Session management is not configured on this server (engineAuth.accountSocket).",
    }, 501);
  }
  try {
    return await run(s, req, ctx);
  } catch (e) {
    return fail(e);
  }
};

/** An account as its administration tells it (account-admin.ts). */
const ACCOUNT = {
  objectId: "string!",
  email: "string?!",
  emailVerified: "boolean!",
  username: "string?!",
  disabled: "boolean!",
  provider: "string?!",
  verifyBy: "string?!",
} as const;

/** A route on somebody's account: 501 until it is configured; errors as Parse errors. */
const withAdmin = (
  admin: () => AccountAdmin | null,
  run: (a: AccountAdmin, req: Request, id: string) => Promise<Response>,
) =>
async (req: Request, ctx: Ctx): Promise<Response> => {
  const a = admin();
  if (!a) {
    return json({
      code: P.OTHER_CAUSE,
      error: "Accounts are not managed on this server (engineAuth.accountSocket).",
    }, 501);
  }
  try {
    return await run(a, req, String(ctx.params?.objectId ?? ""));
  } catch (e) {
    return fail(e);
  }
};

/** A social or passkey route: 501 until they are configured; errors as Parse errors. */
const withIdentities = (
  identities: () => AccountIdentities | null,
  run: (ids: AccountIdentities, req: Request, ctx: Ctx) => Promise<Response>,
) =>
async (req: Request, ctx: Ctx): Promise<Response> => {
  const ids = identities();
  if (!ids) {
    return json({
      code: P.OTHER_CAUSE,
      error:
        "Social sign-in and passkeys are not configured on this server (engineAuth.social or engineAuth.passkeys, and accountSocket).",
    }, 501);
  }
  try {
    return await run(ids, req, ctx);
  } catch (e) {
    return fail(e);
  }
};

/** Whether a sign-up body carries Parse's `authData` (an object with at least one provider). */
function hasAuthData(body: Record<string, unknown>): boolean {
  const a = body.authData;
  return !!a && typeof a === "object" && !Array.isArray(a) && Object.keys(a).length > 0;
}

/** A handoff route: 501 until the handoff is configured; errors as Parse errors. */
const withHandoff = (
  handoff: () => SessionHandoff | null,
  run: (h: SessionHandoff, req: Request, ctx: Ctx) => Promise<Response>,
) =>
async (req: Request, ctx: Ctx): Promise<Response> => {
  const h = handoff();
  if (!h) {
    return json({
      code: P.OTHER_CAUSE,
      error:
        "Session handoff is not configured on this server (engineAuth.handoff and accountSocket).",
    }, 501);
  }
  try {
    return await run(h, req, ctx);
  } catch (e) {
    return fail(e);
  }
};

/** A device authorization route: 501 until `engineAuth.deviceAuthorization`; errors as Parse errors. */
const withDevice = (
  device: () => DeviceAuthorization | null,
  run: (d: DeviceAuthorization, req: Request, ctx: Ctx) => Promise<Response>,
) =>
async (req: Request, ctx: Ctx): Promise<Response> => {
  const d = device();
  if (!d) {
    return json({
      code: P.OTHER_CAUSE,
      error:
        "Device authorization is not configured on this server (engineAuth.deviceAuthorization).",
    }, 501);
  }
  try {
    return await run(d, req, ctx);
  } catch (e) {
    return fail(e);
  }
};

/** `POST /device/token`'s body: JSON or a form (`application/x-www-form-urlencoded`, as RFC 8628 §3.4 sends it). */
async function readGrant(req: Request): Promise<Record<string, unknown>> {
  if ((req.headers.get("content-type") ?? "").includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(await req.text()));
  }
  return await readJson(req);
}

/**
 * `POST /requestPasswordReset {email}` and the `requestPasswordReset` function: Zen.Cloud.beforePasswordResetRequest
 * (key `_User`) first, then the account flows. The same `{}` whether the address has an account or not.
 */
export async function requestPasswordReset(
  flows: AccountFlows,
  body: Record<string, unknown>,
  ip: string,
): Promise<Record<string, never>> {
  try {
    await runRegistryTrigger("beforePasswordResetRequest", USERS, {
      object: { email: body.email },
      master: false,
    });
  } catch (e) {
    const f = triggerFailure(e);
    throw new ParseError(f.code, f.message, f.httpStatus);
  }
  return await flows.requestPasswordReset(body, ip);
}

/** Parse Server-compatible routes, all backed by `facade()` (resolved per request: it is configured after composition). */
export function userRoutes(
  facade: () => EngineAuthFacade,
  account: () => AccountFlows | null = () => null,
  handoff: () => SessionHandoff | null = () => null,
  sessions: () => AccountSessions | null = () => null,
  lookup: () => AccountLookup | null = () => null,
  identities: () => AccountIdentities | null = () => null,
  device: () => DeviceAuthorization | null = () => null,
  admin: () => AccountAdmin | null = () => null,
) {
  // Only a real address is forwarded to engine-auth (the pipeline says "unknown" when it has none).
  const ip = (
    ctx: Ctx,
  ) => (ctx.clientIp && /^[0-9A-Fa-f:.]+$/.test(ctx.clientIp) ? ctx.clientIp : "0.0.0.0");
  // The per-IP limits of the account flows and the handoff: refused when clients cannot be told apart.
  const limitIp = (ctx: Ctx) => limitAddress(ctx.clientIp, ctx.clientIpSource);
  const routes = [
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/users",
      _openapi: {
        summary: "Registra un usuario o inicia sesión con authData",
        description:
          "Crea la cuenta de engine-auth y el perfil de Parse. Con authData.<proveedor> (engineAuth.social) inicia sesión con ese proveedor, o crea la cuenta si el proveedor da el correo por verificado: 201 si la creó, 200 si ya existía; un token que el proveedor no acepta, 101; un proveedor que no está en engineAuth.social, 252.",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          const body = await readJson(req);
          refuseAnonymousAuthData(body);
          if (hasAuthData(body)) {
            // Parse's sign-up with authData (`logInWith`): a social sign-in, never together with a password.
            if (body.password !== undefined) {
              throw new ParseError(
                P.VALIDATION_ERROR,
                "Sign up with authData or with a password, not both: link the other once signed in.",
              );
            }
            const ids = identities();
            if (!ids?.socialEnabled) {
              throw new ParseError(
                P.UNSUPPORTED_SERVICE,
                "This authentication method is unsupported.",
                400,
              );
            }
            const login = await ids.socialLogin(body.authData);
            const r = await facade().logInSocial(
              login.provider,
              login.proof,
              ip(ctx),
              ctx.installationId,
              (userId) => ids.checkSubject(userId, login.provider, login.id),
            );
            return json(r.user, r.created ? 201 : 200);
          }
          const created = await facade().signUp(body, ip(ctx), ctx.installationId);
          // With the account flows on, the new address gets its verification link at once. Best effort: a mail that
          // cannot be sent (or a limit) never undoes the sign-up; the user can ask again (/verificationEmailRequest).
          const flows = account();
          if (flows) {
            try {
              await flows.requestVerification({ email: body.email }, limitIp(ctx));
            } catch (e) {
              console.warn(
                `[engine-auth] sign-up verification mail not sent: ${(e as Error)?.message ?? e}`,
              );
            }
          }
          return json(created, 201);
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/login",
      _openapi: {
        summary: "Inicia sesión",
        description: "Con username o email y password.",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          return json(await facade().logIn(await readJson(req), ip(ctx), ctx.installationId));
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/verifyPassword",
      _openapi: {
        summary: "Comprueba una contraseña sin abrir sesión",
        description:
          "Con username o email y password. Responde el usuario, sin sessionToken. Una contraseña errónea responde como POST /login y cuenta en los mismos límites; una cuenta con segundo factor responde 401 (210).",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          return json(await facade().verifyPassword(await readJson(req), ip(ctx)));
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/login/mfa",
      _openapi: {
        summary: "Completa un inicio de sesión con segundo factor",
        description:
          "{mfaToken, code | recoveryCode | webauthn}: el mfaToken de la respuesta 401 (código 210) de POST /login (o de POST /users con authData) y el código de la app de autenticación, uno de recuperación o, con engineAuth.passkeys, una passkey (webauthn: {ceremony, response}, con las opciones de POST /login/mfa/webauthn/options). Responde como POST /login. Un código erróneo responde 400 (210) y se puede reintentar con el mismo mfaToken; uno caducado, usado o agotado (5 intentos), 400 (101).",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          const body = await readJson(req);
          let passkeys = false;
          if (body.webauthn !== undefined && body.webauthn !== null) {
            const ids = identities();
            if (!ids) {
              throw new ParseError(
                P.OTHER_CAUSE,
                "Passkeys are not configured on this server (engineAuth.passkeys).",
                501,
              );
            }
            await ids.requirePasskeys();
            passkeys = true;
          }
          return json(
            await facade().logInMfa(body, ip(ctx), ctx.installationId, { passkeys }),
          );
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/login/mfa/webauthn/options",
      _openapi: {
        summary: "Opciones de WebAuthn para una passkey como segundo factor",
        description:
          "{mfaToken}: el de la respuesta 401 (código 210). Responde {ceremony, options}: options va a navigator.credentials.get() y su respuesta, con ceremony, a POST /login/mfa como webauthn. Sin engineAuth.passkeys, o si engine-auth no ofrece passkeys, 501.",
        tags: ["User Management"],
      },
      handler: withIdentities(identities, async (ids, req, ctx) => {
        await ids.requirePasskeys();
        return json(await facade().mfaWebauthnOptions(await readJson(req), ip(ctx)));
      }),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/login/passkey/options",
      _openapi: {
        summary: "Opciones de WebAuthn para iniciar sesión con una passkey",
        description:
          "Sin cuerpo. Responde {ceremony, options} para navigator.credentials.get(): siempre la misma forma (credencial detectable), sin nombrar ninguna cuenta. El ceremony vale 5 minutos y un solo uso. Sin engineAuth.passkeys, o si engine-auth no ofrece passkeys, 501.",
        tags: ["User Management"],
      },
      handler: withIdentities(identities, async (ids, _req, ctx) => {
        await ids.requirePasskeys();
        return json(await facade().passkeyLoginOptions(ip(ctx)));
      }),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/login/passkey",
      _openapi: {
        summary: "Inicia sesión con una passkey, sin contraseña",
        description:
          "{ceremony, response}: el ceremony de POST /login/passkey/options y la respuesta de navigator.credentials.get() (su toJSON()). Responde como POST /login; la sesión cuenta como segundo factor si hubo verificación de usuario (amr con hwk y user). Una passkey que no vale (también sin verificación de usuario) responde 404 (101) sea cual sea la razón; un ceremony caducado o usado, 400 (142) con reason: ceremony_expired.",
        tags: ["User Management"],
      },
      handler: withIdentities(identities, async (ids, req, ctx) => {
        await ids.requirePasskeys();
        return json(
          await facade().logInPasskey(await readJson(req), ip(ctx), ctx.installationId),
        );
      }),
    },
    ...["/login", "/verifyPassword"].map((path) => ({
      // Credentials in a URL end up in access logs and browser history (OWASP). Parse SDKs use POST.
      access: "public" as const,
      method: "GET" as const,
      path,
      readOnly: false,
      _openapi: {
        summary: "Rechazado",
        description: `Las credenciales van con POST ${path}.`,
        tags: ["User Management"],
      },
      handler: async () =>
        json({
          code: P.OTHER_CAUSE,
          error: `Use POST ${path}: credentials are never accepted in the URL.`,
        }, 405),
    })),
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/logout",
      _openapi: {
        summary: "Cierra la sesión",
        description: "Cierra también la sesión de engine-auth.",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          await facade().logOut(tokenOf(req, ctx));
          return json({});
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      access: "public" as const,
      method: "GET" as const,
      path: "/users/me",
      readOnly: false,
      _openapi: { summary: "Usuario actual", tags: ["User Management"] },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          return json(await facade().me(tokenOf(req, ctx)));
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      access: "public" as const,
      method: "GET" as const,
      path: "/sessions/me",
      readOnly: false,
      _openapi: { summary: "Sesión actual (Parse Server)", tags: ["User Management"] },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          return json(await facade().currentSession(tokenOf(req, ctx)));
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/requestPasswordReset",
      _openapi: {
        summary: "Pide el correo para restablecer la contraseña",
        description:
          "Responde {} exista o no la cuenta. Sin las cuentas configuradas (engineAuth.accountSocket, email, accountLinks), 501.",
      },
      // Zen.Cloud.beforePasswordResetRequest runs first (key `_User`): a trigger that throws refuses the request.
      handler: withAccount(
        account,
        async (flows, req, ctx) =>
          json(await requestPasswordReset(flows, await readJson(req), limitIp(ctx))),
      ),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/account/resetPassword",
      _openapi: {
        summary: "Restablece la contraseña con el código del correo",
        description: "{email, token, password}. Cierra todas las sesiones de la cuenta.",
      },
      handler: withAccount(
        account,
        async (flows, req, ctx) =>
          json(await flows.resetPassword(await readJson(req), limitIp(ctx))),
      ),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/verificationEmailRequest",
      _openapi: {
        summary: "Pide de nuevo el correo de verificación",
        description: "Responde {} exista o no la cuenta.",
      },
      handler: withAccount(
        account,
        async (flows, req, ctx) =>
          json(await flows.requestVerification(await readJson(req), limitIp(ctx))),
      ),
    },
    {
      // Public, so a sign-up form can ask before sending. It says only whether the name is valid and free, never who
      // has it; limited per client IP (and refused when clients cannot be told apart).
      access: "public" as const,
      method: "POST" as const,
      path: "/account/username/check",
      _openapi: {
        summary: "Comprueba si un nombre de usuario es válido y está libre",
        description:
          "{username}. Responde {available, username}: si está libre y la forma en que se guardaría (RFC 8265). Un nombre no válido responde 400 (142) con reason: username_length, username_character o username_mixed_script. 30 por minuto por IP. Sin engineAuth.accountSocket, 501.",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        const l = lookup();
        if (!l) {
          return json({
            code: P.OTHER_CAUSE,
            error: "Username checks are not configured on this server (engineAuth.accountSocket).",
          }, 501);
        }
        try {
          return json(await l.checkUsername(await readJson(req), limitIp(ctx)));
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/account/verifyEmail",
      _openapi: {
        summary: "Verifica el correo con el código del enlace",
        description: "{email, token}.",
      },
      handler: withAccount(
        account,
        async (flows, req, ctx) => json(await flows.verifyEmail(await readJson(req), limitIp(ctx))),
      ),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/account/password",
      _openapi: {
        summary: "Cambia la contraseña del usuario de la sesión",
        description: "{currentPassword, password}. Mantiene esta sesión y cierra las demás.",
      },
      handler: withAccount(account, async (flows, req, ctx) => {
        const token = tokenOf(req, ctx);
        const me = await facade().sessionUser(token);
        return json(
          await flows.changePassword(me.userId, await readJson(req), { token, sid: me.sid }),
        );
      }),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/account/email",
      _openapi: {
        summary: "Cambia el correo del usuario de la sesión",
        description:
          "{email, currentPassword}. El nuevo queda sin verificar y recibe el enlace; el anterior, un aviso.",
      },
      handler: withAccount(account, async (flows, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx));
        return json(await flows.changeEmail(me.userId, await readJson(req), limitIp(ctx)));
      }),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/account/username",
      _openapi: {
        summary: "Cambia el nombre de usuario del usuario de la sesión",
        description: "{username}.",
      },
      handler: withAccount(account, async (flows, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx));
        return json(await flows.changeUsername(me.userId, await readJson(req)));
      }),
    },
    {
      // A full Parse session only: a session limited to a micro-app is refused (session-scope.ts and the facade).
      access: "user" as const,
      method: "GET" as const,
      path: "/account/mfa",
      readOnly: false,
      _openapi: {
        summary: "Estado del segundo factor del usuario de la sesión",
        description:
          "{available, totp, pending, recoveryLeft} de engine-auth, más sessionMfa (esta sesión pasó un segundo factor) y required (la política lo exige a este usuario).",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          return json(await facade().mfaStatus(tokenOf(req, ctx), ip(ctx)));
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      // A full Parse session only: a session limited to a micro-app is refused (session-scope.ts and the facade).
      access: "user" as const,
      method: "POST" as const,
      path: "/account/mfa/totp/enroll",
      _openapi: {
        summary: "Empieza a activar el segundo factor (TOTP)",
        description:
          "Responde {secret, otpauthUri} para la app de autenticación. No vale hasta confirmarlo con su primer código.",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          return json(await facade().mfaEnroll(tokenOf(req, ctx), ip(ctx)));
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      // A full Parse session only: a session limited to a micro-app is refused (session-scope.ts and the facade).
      access: "user" as const,
      method: "POST" as const,
      path: "/account/mfa/totp/confirm",
      _openapi: {
        summary: "Confirma el segundo factor con el primer código",
        description:
          "{code}. Responde {recoveryCodes}: 10 códigos de recuperación que se muestran solo esta vez. Esta sesión no pasa a tener segundo factor: hay que iniciar sesión otra vez.",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          return json(await facade().mfaConfirm(tokenOf(req, ctx), await readJson(req), ip(ctx)));
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      // A full Parse session only: a session limited to a micro-app is refused (session-scope.ts and the facade).
      access: "user" as const,
      method: "POST" as const,
      path: "/account/mfa/recovery",
      _openapi: {
        summary: "Genera códigos de recuperación nuevos",
        description:
          "{code | recoveryCode}. Responde {recoveryCodes}; los anteriores dejan de valer.",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          return json(await facade().mfaRecovery(tokenOf(req, ctx), await readJson(req), ip(ctx)));
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      // A full Parse session only: a session limited to a micro-app is refused (session-scope.ts and the facade).
      access: "user" as const,
      method: "POST" as const,
      path: "/account/mfa/disable",
      _openapi: {
        summary: "Desactiva el segundo factor",
        description:
          "{code | recoveryCode}. Responde {disabled}. Un usuario al que la política se lo exige recibe 403 (119).",
        tags: ["User Management"],
      },
      handler: async (req: Request, ctx: Ctx) => {
        try {
          return json(await facade().mfaDisable(tokenOf(req, ctx), await readJson(req), ip(ctx)));
        } catch (e) {
          return fail(e);
        }
      },
    },
    {
      // A full Parse session only (sessionUser refuses bearers and sessions limited to a micro-app); the user id is the
      // session's, so only the caller's own identities are listed.
      access: "user" as const,
      method: "GET" as const,
      path: "/account/socials",
      readOnly: false,
      _openapi: {
        summary: "Proveedores de inicio de sesión vinculados a la cuenta",
        description:
          "Responde {results: [{provider, id, email, linked, createdAt}]}: las identidades de proveedores (Google, Apple, GitHub…) de la cuenta en engine-auth. id es el authData.<proveedor>.id de Parse. Se vinculan con PUT /users/<su id> y authData. Sin engineAuth.social, 501.",
        tags: ["User Management"],
      },
      handler: withIdentities(identities, async (ids, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx));
        return json(await ids.socials(me.userId));
      }),
    },
    {
      access: "user" as const,
      method: "GET" as const,
      path: "/account/passkeys",
      readOnly: false,
      _openapi: {
        summary: "Passkeys de la cuenta",
        description:
          "Responde {results: [{id, credentialId, name, transports, aaguid, backupEligible, backupState, createdAt, lastUsedAt}]}, la más antigua primero. Sin engineAuth.passkeys, 501.",
        tags: ["User Management"],
      },
      handler: withIdentities(identities, async (ids, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx));
        return json(await ids.list(me.userId));
      }),
    },
    {
      access: "user" as const,
      method: "POST" as const,
      path: "/account/passkeys/register/options",
      _openapi: {
        summary: "Empieza a registrar una passkey",
        description:
          "Responde {ceremony, options}: options va a navigator.credentials.create() y su respuesta, con ceremony, a POST /account/passkeys/register/verify. 5 minutos, un solo uso. Pide un inicio de sesión reciente (engineAuth.reauthWindowSeconds, 600 s por defecto): si no, 403 (210) con reason: reauth_required. Sin engineAuth.passkeys, 501.",
        tags: ["User Management"],
      },
      handler: withIdentities(identities, async (ids, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx), { recent: true });
        return json(await ids.registerOptions(me.userId));
      }),
    },
    {
      access: "user" as const,
      method: "POST" as const,
      path: "/account/passkeys/register/verify",
      _openapi: {
        summary: "Termina de registrar una passkey",
        description:
          "{ceremony, response, name?}: response es el toJSON() de la credencial creada. Responde {passkey}. Un ceremony caducado o usado responde 400 (142) con reason: ceremony_expired. Pide un inicio de sesión reciente, como las opciones, y avisa por correo a la cuenta si los correos de cuenta están encendidos.",
        tags: ["User Management"],
      },
      handler: withIdentities(identities, async (ids, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx), { recent: true });
        return json(await ids.registerVerify(me.userId, await readJson(req)));
      }),
    },
    {
      // The passkey must be the caller's own: engine-auth answers not_found otherwise (404, 101).
      access: "user" as const,
      method: "PUT" as const,
      path: "/account/passkeys/:id",
      _openapi: {
        summary: "Cambia el nombre de una passkey",
        description:
          "{name}: de 1 a 64 caracteres. id es el de la passkey o su credentialId. Una que no es de la cuenta responde 404 (101).",
        tags: ["User Management"],
      },
      handler: withIdentities(identities, async (ids, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx));
        return json(await ids.rename(me.userId, ctx.params?.id, await readJson(req)));
      }),
    },
    {
      access: "user" as const,
      method: "DELETE" as const,
      path: "/account/passkeys/:id",
      _openapi: {
        summary: "Borra una passkey",
        description:
          "id es el de la passkey o su credentialId. La única forma de entrar en la cuenta no se borra: 403 (119). Una que no es de la cuenta responde 404 (101).",
        tags: ["User Management"],
      },
      handler: withIdentities(identities, async (ids, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx));
        return json(await ids.remove(me.userId, ctx.params?.id));
      }),
    },
    {
      // A full Parse session only (sessionUser refuses bearers and sessions limited to a micro-app); the user id is
      // the session's, so only the caller's own sessions are listed.
      access: "user" as const,
      method: "GET" as const,
      path: "/account/sessions",
      readOnly: false,
      _openapi: {
        summary: "Sesiones abiertas del usuario de la sesión",
        description:
          "Responde {results: [{sid, current, clientId, provider, amr, parentSid, createdAt, lastSeenAt, expiresAt, objectId?, device?, installationId?, app?}]}: las sesiones vivas de la cuenta en engine-auth, de cualquier cliente, la más reciente primero; current marca esta. objectId es la _Session de este Zenith, si la hay; device, el navegador y el sistema desde los que se inició ({browser?, system?}), si se reconocen. Sin engineAuth.accountSocket, 501.",
        tags: ["User Management"],
      },
      handler: withSessions(sessions, async (s, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx));
        return json(await s.list(me.userId, me.sid));
      }),
    },
    {
      // Declared before /account/sessions/:sid so `revoke-others` is never taken for a sid.
      access: "user" as const,
      method: "POST" as const,
      path: "/account/sessions/revoke-others",
      _openapi: {
        summary: "Cierra las demás sesiones del usuario de la sesión",
        description:
          "Cierra en engine-auth todas las sesiones de la cuenta menos esta (y las traspasadas desde esta), y sus _Session aquí. Responde {revoked}: cuántas sesiones de engine-auth se cerraron.",
        tags: ["User Management"],
      },
      handler: withSessions(sessions, async (s, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx));
        return json(await s.revokeOthers(me.userId, me.sid));
      }),
    },
    {
      // The sid must be a live session of the caller's own account: engine-auth answers not_found otherwise (101).
      access: "user" as const,
      method: "DELETE" as const,
      path: "/account/sessions/:sid",
      _openapi: {
        summary: "Cierra una sesión del usuario de la sesión",
        description:
          "Cierra en engine-auth la sesión sid de la cuenta y las traspasadas desde ella, y sus _Session aquí. Responde {revoked}. Un sid que no es una sesión viva de la cuenta responde 404 (101), exista o no.",
        tags: ["User Management"],
      },
      handler: withSessions(sessions, async (s, req, ctx) => {
        const me = await facade().sessionUser(tokenOf(req, ctx));
        return json(await s.revoke(me.userId, ctx.params?.sid));
      }),
    },
    {
      access: "master" as const,
      method: "POST" as const,
      path: "/account/users",
      _openapi: {
        summary: "Crea la cuenta de otra persona y le manda el enlace para su contraseña (master)",
        description:
          "Con {email} y, opcional, {username}, aunque el registro esté cerrado. Nadie más ve la contraseña ni el enlace, que vale una vez y como mucho 7 días. Responde 201 con la cuenta e invited: false si el correo no pudo salir (se repite con /invite). Un correo con cuenta, 203; un nombre cogido, 202. Sin los correos de cuenta, 501.",
        tags: ["User Management"],
      },
      handler: withAdmin(
        admin,
        async (a, req) => json(await a.create(await readJson(req)), 201),
      ),
    },
    {
      access: "master" as const,
      method: "GET" as const,
      path: "/account/users/:objectId",
      readOnly: true,
      _openapi: {
        summary: "La cuenta de un usuario en engine-auth (master)",
        description:
          "Lo que su _User no sabe: disabled (bloqueada), provider (con qué se creó) y verifyBy (hasta cuándo tiene para confirmar el correo). 404 (101) si no hay cuenta.",
        tags: ["User Management"],
      },
      handler: withAdmin(admin, async (a, _req, id) => json(await a.view(id))),
    },
    {
      access: "master" as const,
      method: "PUT" as const,
      path: "/account/users/:objectId",
      _openapi: {
        summary: "Bloquea o desbloquea una cuenta (master)",
        description:
          "Con {disabled}. Bloqueada, no entra de ninguna forma, se cierran sus sesiones y se revocan las claves de sus dispositivos. Desbloquearla no abre ninguna sesión ni devuelve esas claves.",
        tags: ["User Management"],
      },
      handler: withAdmin(
        admin,
        async (a, req, id) => json(await a.change(id, await readJson(req))),
      ),
    },
    {
      access: "master" as const,
      method: "DELETE" as const,
      path: "/account/users/:objectId",
      _openapi: {
        summary: "Borra una cuenta (master)",
        description:
          "La de engine-auth y lo que Zenith guarda de ella: su _User (con sus triggers), sesiones, instalaciones, claves de dispositivo, membresías e invitaciones pendientes. Los demás objetos suyos se quedan. No se puede deshacer; si falla a medias, repetirla la termina.",
        tags: ["User Management"],
      },
      handler: withAdmin(admin, async (a, _req, id) => json(await a.remove(id))),
    },
    {
      access: "master" as const,
      method: "POST" as const,
      path: "/account/users/:objectId/invite",
      _openapi: {
        summary: "Manda otra vez el enlace para elegir la contraseña (master)",
        description:
          "Mientras no haya confirmado su correo; después, 409 (ya puede pedirla al entrar). Como mucho 3 por hora y dirección.",
        tags: ["User Management"],
      },
      handler: withAdmin(admin, async (a, _req, id) => json(await a.invite(id))),
    },
    {
      access: "master" as const,
      method: "GET" as const,
      path: "/account/users/:objectId/sessions",
      readOnly: true,
      _openapi: {
        summary: "Sesiones abiertas de un usuario (master)",
        description:
          "Como GET /account/sessions para el usuario objectId, sin marcar ninguna como actual. Sin engineAuth.accountSocket, 501.",
        tags: ["User Management"],
      },
      handler: withSessions(
        sessions,
        async (s, _req, ctx) => json(await s.list(String(ctx.params?.objectId ?? ""))),
      ),
    },
    {
      access: "master" as const,
      method: "POST" as const,
      path: "/account/users/:objectId/sessions/revoke",
      _openapi: {
        summary: "Cierra todas las sesiones de un usuario (master)",
        description:
          "Cierra en engine-auth todas las sesiones del usuario objectId y sus _Session aquí. Responde {revoked}.",
        tags: ["User Management"],
      },
      handler: withSessions(
        sessions,
        async (s, _req, ctx) => json(await s.revokeOthers(String(ctx.params?.objectId ?? ""))),
      ),
    },
    {
      access: "master" as const,
      method: "DELETE" as const,
      path: "/account/users/:objectId/sessions/:sid",
      _openapi: {
        summary: "Cierra una sesión de un usuario (master)",
        description:
          "Cierra en engine-auth la sesión sid del usuario objectId y las traspasadas desde ella, y sus _Session aquí. Responde {revoked}; 404 (101) si no es una sesión viva de ese usuario.",
        tags: ["User Management"],
      },
      handler: withSessions(
        sessions,
        async (s, _req, ctx) =>
          json(await s.revoke(String(ctx.params?.objectId ?? ""), ctx.params?.sid)),
      ),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/account/handoff",
      _openapi: {
        summary: "Pide un código de un solo uso para pasar la sesión a otra web",
        description:
          "Con la sesión de Parse y {codeChallenge} (S256 del codeVerifier de la web que recibe) y, opcional, {app}: una micro-app declarada, a la que queda limitada la sesión nueva (desconocida, 142). Responde {code, expiresIn}: 60 s, un solo uso, ligado al usuario, a esta sesión y al reto. Una sesión limitada a una app recibe 403 (119). Sin engineAuth.handoff, 501.",
      },
      handler: withHandoff(
        handoff,
        async (h, req, ctx) => json(await h.issue(tokenOf(req, ctx), await readJson(req))),
      ),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/account/handoff/redeem",
      _openapi: {
        summary: "Canjea un código de traspaso por una sesión nueva",
        description:
          "{code, codeVerifier}. Responde como POST /login (el usuario y un sessionToken nuevo; con sessionApp si el código nombraba una app). Un código erróneo, caducado o usado, o un codeVerifier que no corresponde, responde 101.",
      },
      handler: withHandoff(
        handoff,
        async (h, req, ctx) =>
          json(await h.redeem(await readJson(req), limitIp(ctx), ctx.installationId)),
      ),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/device/code",
      _openapi: {
        summary: "Pide un código para autorizar un dispositivo (RFC 8628)",
        description:
          "Sin sesión. {app, name, platform}: la micro-app (una de engineAuth.deviceAuthorization.apps, o cualquiera declarada), el nombre del dispositivo (1 a 64 caracteres) y su plataforma (1 a 32). Responde {device_code, user_code, verification_uri, verification_uri_complete, expires_in, interval}. 10 por minuto e IP. Sin engineAuth.deviceAuthorization, 501.",
        tags: ["Device Authorization"],
      },
      handler: withDevice(
        device,
        async (d, req, ctx) =>
          json(await d.code(await readJson(req), limitIp(ctx), String(ctx.appId ?? ""))),
      ),
    },
    {
      access: "public" as const,
      method: "POST" as const,
      path: "/device/token",
      _openapi: {
        summary: "Recoge la clave de dispositivo (RFC 8628)",
        description:
          "Sin sesión. {device_code} en JSON o en formulario, con grant_type urn:ietf:params:oauth:grant-type:device_code opcional. Aprobado: {apiKey, keyId, tenantId, app, expiresAt, scopes}, una sola vez. Si no, 400 con {code, error, error_description}: authorization_pending (124), slow_down (155, con interval: 5 s más), access_denied (119), expired_token (101), invalid_request o unsupported_grant_type (142). 120 por minuto e IP.",
        tags: ["Device Authorization"],
      },
      handler: withDevice(
        device,
        async (d, req, ctx) =>
          json(await d.token(await readGrant(req), limitIp(ctx), String(ctx.appId ?? ""))),
      ),
    },
    {
      access: "user" as const,
      method: "GET" as const,
      path: "/device/verify",
      readOnly: false,
      _openapi: {
        summary: "Muestra qué dispositivo pide acceso",
        description:
          "Con la sesión de Parse y ?user_code= (mayúsculas o minúsculas, con o sin guion). Responde {app, name, platform, requestedFrom, createdAt, expiresAt}: requestedFrom es la dirección que pidió el código, para que la página la muestre. Un código desconocido, caducado o ya usado, 101. 20 por minuto y usuario, y 100 códigos fallidos por minuto entre todos los usuarios (después, 429 hasta que pasa el minuto). No acepta API keys.",
        tags: ["Device Authorization"],
      },
      handler: withDevice(
        device,
        async (d, req, ctx) =>
          json(
            await d.verify(tokenOf(req, ctx), new URL(req.url).searchParams.get("user_code")),
          ),
      ),
    },
    {
      access: "user" as const,
      method: "POST" as const,
      path: "/device/approve",
      _openapi: {
        summary: "Aprueba un dispositivo",
        description:
          "Con la sesión de Parse de un inicio reciente (engineAuth.reauthWindowSeconds; si no, 403, 210, reason: reauth_required). {user_code, tenantId, scopes?, projects?, environments?, expiresInDays?}: un cliente del que eres miembro (si no, 119); scopes dentro de las funciones de la micro-app (por defecto todas); projects y environments van a metadata.device de la clave. La clave se crea en la siguiente consulta del dispositivo. Pasa las políticas de keys y el tope de la licencia. Código desconocido, caducado o usado, 101.",
        tags: ["Device Authorization"],
      },
      handler: withDevice(
        device,
        async (d, req, ctx) =>
          json(
            await d.approve(
              tokenOf(req, ctx),
              await readJson(req),
              String(ctx.appId ?? ""),
              ctx.clientIp,
            ),
          ),
      ),
    },
    {
      access: "user" as const,
      method: "POST" as const,
      path: "/device/deny",
      _openapi: {
        summary: "Rechaza un dispositivo",
        description:
          "Con la sesión de Parse. {user_code}: la siguiente consulta del dispositivo responde access_denied. Código desconocido, caducado o usado, 101.",
        tags: ["Device Authorization"],
      },
      handler: withDevice(
        device,
        async (d, req, ctx) =>
          json(await d.deny(tokenOf(req, ctx), await readJson(req), ctx.clientIp)),
      ),
    },
    {
      access: "user" as const,
      method: "GET" as const,
      path: "/account/device-keys",
      readOnly: false,
      _openapi: {
        summary: "Lista mis claves de dispositivo",
        description:
          "Con la sesión de Parse. Las claves de dispositivo no revocadas del usuario, de todos sus clientes: {results: [{keyId, name, platform, tenantId, app, scopes, projects, environments, createdAt, lastUsedAt, expiresAt}]}. Nunca la clave ni su hash.",
        tags: ["Device Authorization"],
      },
      handler: withDevice(
        device,
        async (d, req, ctx) => json(await d.listKeys(tokenOf(req, ctx), String(ctx.appId ?? ""))),
      ),
    },
    {
      access: "user" as const,
      method: "DELETE" as const,
      path: "/account/device-keys/:keyId",
      _openapi: {
        summary: "Revoca una de mis claves de dispositivo",
        description:
          "Con la sesión de Parse. Efecto inmediato. Una clave que no es tuya, o desconocida, 101.",
        tags: ["Device Authorization"],
      },
      handler: withDevice(
        device,
        async (d, req, ctx) =>
          json(
            await d.revokeKey(
              tokenOf(req, ctx),
              String(ctx.appId ?? ""),
              String(ctx.params?.keyId ?? ""),
            ),
          ),
      ),
    },
  ];

  const secondFactor = object({ code: "string", recoveryCode: "string" });
  const deviceToken = object({ device_code: "string!", grant_type: "string" });
  describeBodies(routes, {
    "POST /users": free("Los campos del perfil", {
      username: "string",
      password: "string",
      email: "string",
      authData: "object Por proveedor: { google: { id_token } }",
    }),
    "POST /login": object({ username: "string", email: "string", password: "string!" }),
    "POST /verifyPassword": object({ username: "string", email: "string", password: "string!" }),
    "POST /login/mfa": object({
      mfaToken: "string!",
      code: "string",
      recoveryCode: "string",
      webauthn: object({ ceremony: "string!", response: "object!" }),
    }),
    "POST /login/mfa/webauthn/options": object({ mfaToken: "string!" }),
    "POST /login/passkey/options": null,
    "POST /login/passkey": object({ ceremony: "string!", response: "object!" }),
    "POST /logout": null,
    "POST /requestPasswordReset": object({ email: "string!" }),
    "POST /verificationEmailRequest": object({ email: "string!" }),
    "POST /account/resetPassword": object({
      email: "string!",
      token: "string!",
      password: "string!",
    }),
    "POST /account/verifyEmail": object({ email: "string!", token: "string!" }),
    "POST /account/username": object({ username: "string!" }),
    "POST /account/username/check": object({ username: "string!" }),
    "POST /account/password": object({ currentPassword: "string!", password: "string!" }),
    "POST /account/email": object({ email: "string!", currentPassword: "string!" }),
    "POST /account/mfa/totp/enroll": null,
    "POST /account/mfa/totp/confirm": object({ code: "string!" }),
    "POST /account/mfa/recovery": secondFactor,
    "POST /account/mfa/disable": secondFactor,
    "POST /account/passkeys/register/options": null,
    "POST /account/passkeys/register/verify": object({
      ceremony: "string!",
      response: "object!",
      name: "string",
    }),
    "PUT /account/passkeys/:id": object({ name: "string!" }),
    "POST /account/sessions/revoke-others": null,
    "POST /account/users/:objectId/sessions/revoke": null,
    "POST /account/users": object({ email: "string!", username: "string" }),
    "PUT /account/users/:objectId": object({ disabled: "boolean!" }),
    "POST /account/users/:objectId/invite": null,
    "POST /account/handoff": object({
      codeChallenge: "string! PKCE",
      codeChallengeMethod: oneOf(["S256"]),
      app: "string",
    }),
    "POST /account/handoff/redeem": object({ code: "string!", codeVerifier: "string!" }),
    "POST /device/code": object({ app: "string!", name: "string!", platform: "string!" }),
    "POST /device/token": {
      required: true,
      content: {
        "application/json": { schema: deviceToken },
        "application/x-www-form-urlencoded": { schema: deviceToken },
      },
    },
    "POST /device/approve": object({
      user_code: "string!",
      tenantId: "string!",
      scopes: "string[]",
      projects: "string[]",
      environments: "string[]",
      expiresInDays: "integer",
    }),
    "POST /device/deny": object({ user_code: "string!" }),
  });

  const user = {
    objectId: "string!",
    username: "string",
    email: "string?",
    emailVerified: "boolean",
    createdAt: "date",
    updatedAt: "date",
  };
  const signedIn = free("El usuario, con los campos de su perfil, y su sesión", {
    ...user,
    sessionToken: "string!",
  });
  const ok = object({ ok: "boolean!" });
  const revoked = object({ revoked: "integer! Cuántas sesiones se cerraron" });
  const ceremony = object({ ceremony: "string!", options: "object! Las opciones de WebAuthn" });
  const recoveryCodes = object({ recoveryCodes: "string[]!" });
  const passkey = object({
    id: "string!",
    credentialId: "string",
    name: "string?",
    transports: "string[]",
    aaguid: "string?",
    backupEligible: "boolean",
    backupState: "boolean",
    createdAt: "date?",
    lastUsedAt: "date?",
  });
  const sessionList = results(object({
    sid: "string!",
    current: "boolean!",
    clientId: "string?",
    provider: "string?",
    amr: "string[]",
    parentSid: "string?",
    createdAt: "date?",
    lastSeenAt: { anyOf: [parseDate, { type: "null" }] },
    expiresAt: parseDate,
    objectId: "string",
    device: object({ browser: "string", system: "string" }),
    installationId: "string",
    app: "string",
  }));
  describeAnswers(routes, {
    "GET /login": { 405: refused },
    "POST /users": { 201: signedIn, 200: signedIn },
    "POST /login": signedIn,
    "GET /verifyPassword": { 405: refused },
    "POST /verifyPassword": free("El usuario, con los campos de su perfil", user),
    "POST /login/mfa": signedIn,
    "POST /login/mfa/webauthn/options": ceremony,
    "POST /login/passkey/options": ceremony,
    "POST /login/passkey": signedIn,
    "POST /logout": empty,
    "GET /users/me": free("El usuario, con los campos de su perfil", {
      ...user,
      sessionToken: "string",
      sessionApp: "string",
      mfaSetupRequired: "boolean",
      roles: "string[]",
      segments: "string[]",
    }),
    "GET /sessions/me": object({
      objectId: "string!",
      sessionToken: "string!",
      user: "object! Un puntero a _User",
      createdWith: object({ action: "string!", authProvider: "string" }),
      restricted: "boolean",
      mfa: "boolean",
      mfaSetupRequired: "boolean",
      expiresAt: parseDate,
      installationId: "string",
      createdAt: "date",
      updatedAt: "date",
    }),
    "POST /requestPasswordReset": empty,
    "POST /verificationEmailRequest": empty,
    "POST /account/resetPassword": ok,
    "POST /account/verifyEmail": ok,
    "POST /account/password": ok,
    "POST /account/username/check": object({ available: "boolean!", username: "string!" }),
    "POST /account/email": object({ email: "string!", emailVerified: "boolean!" }),
    "POST /account/username": object({ username: "string!" }),
    "GET /account/mfa": object({
      available: "boolean!",
      totp: "boolean!",
      pending: "boolean",
      recoveryLeft: "integer",
      sessionMfa: "boolean",
      required: "boolean",
    }),
    "POST /account/mfa/totp/enroll": object({ secret: "string!", otpauthUri: "string!" }),
    "POST /account/mfa/totp/confirm": recoveryCodes,
    "POST /account/mfa/recovery": recoveryCodes,
    "POST /account/mfa/disable": object({ disabled: "boolean!" }),
    "GET /account/socials": results(object({
      provider: "string!",
      id: "string",
      email: "string?",
      linked: "boolean",
      createdAt: "date?",
    })),
    "GET /account/passkeys": results(passkey),
    "POST /account/passkeys/register/options": ceremony,
    "POST /account/passkeys/register/verify": object({ passkey }),
    "PUT /account/passkeys/:id": ok,
    "DELETE /account/passkeys/:id": ok,
    "GET /account/sessions": sessionList,
    "POST /account/sessions/revoke-others": revoked,
    "DELETE /account/sessions/:sid": revoked,
    "GET /account/users/:objectId/sessions": sessionList,
    "POST /account/users": object({ ...ACCOUNT, invited: "boolean!" }),
    "GET /account/users/:objectId": object(ACCOUNT),
    "PUT /account/users/:objectId": object(ACCOUNT),
    "DELETE /account/users/:objectId": object({
      deleted: "boolean!",
      user: "boolean!",
      sessions: "integer!",
      installations: "integer!",
      memberships: "integer!",
      invitations: "integer!",
    }),
    "POST /account/users/:objectId/invite": ok,
    "POST /account/users/:objectId/sessions/revoke": revoked,
    "DELETE /account/users/:objectId/sessions/:sid": revoked,
    "POST /account/handoff": object({ code: "string!", expiresIn: "integer! Segundos" }),
    "POST /account/handoff/redeem": signedIn,
    "POST /device/code": object({
      device_code: "string!",
      user_code: "string!",
      verification_uri: "string!",
      verification_uri_complete: "string!",
      expires_in: "integer! Segundos",
      interval: "integer! Segundos entre consultas a /device/token",
    }),
    "POST /device/token": object({
      apiKey: "string! Solo se devuelve esta vez",
      keyId: "string!",
      tenantId: "string!",
      app: "string!",
      expiresAt: "date!",
      scopes: "string[]!",
    }),
    "GET /device/verify": object({
      app: "string!",
      name: "string!",
      platform: "string!",
      requestedFrom: "string?",
      createdAt: "date!",
      expiresAt: "date!",
    }),
    "POST /device/approve": object({
      approved: "boolean!",
      app: "string!",
      tenantId: "string!",
      scopes: "string[]!",
      expiresInDays: "integer!",
    }),
    "POST /device/deny": object({ denied: "boolean!" }),
    "GET /account/device-keys": results(object({
      keyId: "string!",
      name: "string!",
      platform: "string",
      tenantId: "string!",
      app: "string!",
      scopes: "string[]!",
      projects: "string[]",
      environments: "string[]",
      createdAt: "date",
      lastUsedAt: "date?",
      expiresAt: "date?",
    })),
    "DELETE /account/device-keys/:keyId": object({ revoked: "boolean!" }),
  });
  for (const route of routes) {
    if (!route.path.startsWith("/account/")) continue;
    const handler = route.handler as (req: Request, ctx: Ctx) => Promise<Response>;
    route.handler = async (req: Request, ctx: Ctx) => await withReason(await handler(req, ctx));
  }
  return routes;
}
