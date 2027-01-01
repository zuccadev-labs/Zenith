/**
 * @module @zenith/traits/auth/handoff
 *
 * Session handoff between webs of the same user on different origins, without a token in a URL:
 *
 * 1. The receiving web makes a `codeVerifier` (32+ random bytes, base64url), keeps it, and sends its S256
 *    `codeChallenge` to the web where the user is signed in (with a `state` of its own).
 * 2. That web calls `POST /account/handoff {codeChallenge}` with its Parse session and gets `{code}`: 32 random
 *    bytes (base64url), valid 60 s, single use, bound to the user, the issuing session and the challenge.
 * 3. It passes the code back (`postMessage` to the requesting origin, a form POST, a URL fragment).
 * 4. The receiving web calls `POST /account/handoff/redeem {code, codeVerifier}` and gets a **new** Parse session
 *    for the same user: its own engine-auth session, so logging out of one web does not log out the other. The
 *    exception is a code issued from a cookie session (cookie-session.ts): the new session is tied to it, never
 *    outlives it and ends when it ends (logout, revocation, a reused cookie, expiry), so a short access handle bound
 *    to a browser key never turns into a free-standing long-lived session.
 *
 * The challenge is mandatory (PKCE, RFC 7636, S256 only). Without it a code is a pure bearer: anyone can mint one for
 * their own account and get a victim's receiving web to redeem it (login CSRF), and a code that leaks on the way is
 * enough to sign in. With it, only the web that holds the verifier can redeem the code it asked for.
 *
 * Zenith keeps only the SHA-256 of the code (`_SessionHandoff`), never logs it, and answers a wrong, expired, reused
 * or orphaned code (the issuing session ended) or a wrong verifier with the same error. Every redemption attempt
 * spends the code. Redemptions are limited per client IP.
 *
 * A code may name a micro-app (`app`, one declared with `Zen.Apps.define`): the session it is redeemed into is then
 * limited to that app (`_Session.app`, session-scope.ts): its functions and routes and its own session, nothing
 * else, and never a new handoff. A panel that opens a micro-app should always name it; `engineAuth.handoffRequireApp`
 * makes that mandatory.
 *
 * The new session is minted by engine-auth for an already authenticated user ({@link SessionMinter}): engine-auth
 * keeps one refresh token per session and rotates it, so two Parse sessions cannot share one. engine-auth checks the
 * parent session (`parentSid`) and the account state, so a session without an engine-auth session id cannot hand
 * off. Until the operator turns it on (`engineAuth.handoff`, which needs an engine-auth that offers
 * `account/session-issue`), both routes answer 501.
 */
import { limitAddressOf } from "../../core/net.ts";
import {
  randomBytes,
  sha256,
  sha256Hex,
  timingSafeEqualString,
  toBase64Url,
} from "../../core/crypto.ts";
import { MICRO_APPS } from "../../core/micro-apps.ts";
import { Limiter, type SharedLimits } from "./account-flows.ts";
import { type AuthCrud, P, ParseError } from "./engine-auth.ts";

/**
 * OAuth tokens engine-auth issues: exactly what `/api/login` answers (`id_token` only when the scope has `openid`).
 * A handoff's access token carries `sub = userId` and `amr: ["handoff"]`.
 */
export interface MintedTokens {
  /** The OAuth access token. */
  readonly access_token: string;
  /** The refresh token of the new session. */
  readonly refresh_token: string;
  /** Lifetime of the access token, in seconds. */
  readonly expires_in: number;
  /** Token type (`Bearer`). */
  readonly token_type?: string;
  /** Granted scope, space-separated. */
  readonly scope?: string;
  /** OpenID Connect ID token, when the scope has `openid`. */
  readonly id_token?: string;
}

/**
 * What engine-auth must offer for a handoff: a new session (a new refresh token family) for an account that is
 * already signed in elsewhere, without its password: `account/session-issue` on the local account socket
 * (account-client.ts), in engine-auth 0.1.6 and later. It checks the client as `/api/login` does (`invalid_client`,
 * `unauthorized_client`, `invalid_target`) and refuses a disabled account (`account_disabled`), an unknown one
 * (`unauthorized`), a `parentSid` that is not an active session of `userId` (`invalid_grant`) and bad arguments
 * (`bad_args`). The parent is only checked (and its groups copied): ending it does not end the new session; disabling
 * the account, a password change (but `keepSid`) or a reset ends both.
 */
export interface SessionMinter {
  /** Mints a new session for `userId` handed off from `parentSid` (`account/session-issue`). */
  issueSession(p: {
    /** The engine-auth subject (`_User.objectId`). */
    userId: string;
    /** The first-party client the session belongs to (`engineAuth.clientId`). */
    clientId: string;
    /** Resource indicators for the access tokens (`engineAuth.audience`); empty means the client's first one. */
    audience: string[];
    /** The engine-auth session the handoff started from: engine-auth checks it is still active and `userId`'s. */
    parentSid: string;
  }): Promise<MintedTokens>;
}

/** The facade operations a handoff needs (implemented by `EngineAuthFacade`). */
export interface HandoffSessions {
  /** The user, engine-auth session and handle hash behind a Parse session handle; throws 209 for anything else. */
  sessionOwner(token: string): Promise<{ userId: string; sid?: string; tokenHash: string }>;
  /** Whether the session of `tokenHash` still exists, belongs to `userId` and has not expired. */
  sessionAlive(tokenHash: string, userId: string): Promise<boolean>;
  /**
   * A new Parse session for `userId` minted by engine-auth: the profile plus `sessionToken`, as `/login`. With
   * `app`, the session is limited to that micro-app (session-scope.ts) and the answer carries `sessionApp`.
   */
  mintSession(
    userId: string,
    parentSid: string,
    minter: SessionMinter,
    installationId?: string,
    app?: string,
    /** The handle hash of the session that issued the code: the new session inherits its second factor. */
    parentHash?: string,
  ): Promise<Record<string, unknown>>;
}

export interface HandoffOptions {
  readonly db: AuthCrud;
  readonly sessions: HandoffSessions;
  readonly minter: SessionMinter;
  /** How long a code lives, in ms. Default and maximum 60 s. */
  readonly ttlMs?: number;
  /** Redemptions per client IP per minute. Default 10. */
  readonly redeemPerIpPerMinute?: number;
  /** Refuse a code that names no micro-app (`engineAuth.handoffRequireApp`). Default false. */
  readonly requireApp?: boolean;
  /** Codes a user may ask for per minute. Default 10. */
  readonly issuePerUserPerMinute?: number;
  readonly now?: () => number;
  /** Where the attempts of every replica count (account-flows.ts). */
  readonly limits?: SharedLimits;
  readonly log?: (msg: string) => void;
  /** Zenith's audit line for each handoff (engine-auth logs `sign-in kind=handoff` but keeps no audit table). */
  readonly audit?: (msg: string) => void;
}

const HANDOFFS = "_SessionHandoff";
const MAX_TTL_MS = 60_000;
const CODE = /^[A-Za-z0-9_-]{43}$/;
/** base64url of a SHA-256 digest. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** RFC 7636 §4.1: 43 to 128 unreserved characters. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

/** The one answer to any code that does not give a session: it does not say why. */
const refused = () =>
  new ParseError(P.OBJECT_NOT_FOUND, "Invalid or expired handoff code.", 400, "handoff_invalid");
const limited = () =>
  new ParseError(P.REQUEST_LIMIT_EXCEEDED, "Too many requests; try again later.", 429);

/** The S256 challenge of a verifier: base64url(SHA-256(verifier)), as RFC 7636 §4.2. */
export async function handoffChallenge(verifier: string): Promise<string> {
  return toBase64Url(await sha256(verifier));
}

type HandoffDoc = {
  objectId: string;
  codeHash: string;
  codeChallenge: string;
  sub: string;
  sid: string;
  sessionHash: string;
  expiresAt: number;
  used: boolean;
  /** The micro-app the redeemed session is limited to. */
  app?: string;
};

export class SessionHandoff {
  readonly #o: HandoffOptions & {
    ttlMs: number;
    now: () => number;
    log: (m: string) => void;
    audit: (m: string) => void;
  };
  readonly #redeemByIp: Limiter;
  readonly #issueByUser: Limiter;

  constructor(o: HandoffOptions) {
    const now = o.now ?? (() => Date.now());
    this.#o = {
      ...o,
      ttlMs: Math.min(Math.max(o.ttlMs ?? MAX_TTL_MS, 1_000), MAX_TTL_MS),
      now,
      log: o.log ?? console.warn,
      audit: o.audit ?? console.info,
    };
    this.#redeemByIp = new Limiter(
      "handoff-ip",
      o.redeemPerIpPerMinute ?? 10,
      60_000,
      now,
      o.limits,
    );
    this.#issueByUser = new Limiter(
      "handoff-user",
      o.issuePerUserPerMinute ?? 10,
      60_000,
      now,
      o.limits,
    );
  }

  /**
   * `POST /account/handoff {codeChallenge, codeChallengeMethod?, app?}`: a one-time code for the user of the Parse
   * session `token`, redeemable only with the verifier of `codeChallenge`. With `app` (a declared micro-app), the
   * session it gives is limited to that app. A session that is itself limited to an app cannot ask (403, 119).
   */
  async issue(
    token: string,
    body: Record<string, unknown> = {},
  ): Promise<{ code: string; expiresIn: number }> {
    const me = await this.#o.sessions.sessionOwner(token);
    const method = body.codeChallengeMethod ?? "S256";
    const challenge = typeof body.codeChallenge === "string" ? body.codeChallenge : "";
    if (method !== "S256" || !CHALLENGE.test(challenge)) {
      throw new ParseError(
        P.VALIDATION_ERROR,
        "codeChallenge is required: the base64url SHA-256 (S256) of the receiving web's codeVerifier.",
        400,
      );
    }
    const app = body.app;
    if (app !== undefined && (typeof app !== "string" || !MICRO_APPS.has(app))) {
      throw new ParseError(P.VALIDATION_ERROR, "app: a declared micro-app.", 400);
    }
    if (app === undefined && this.#o.requireApp) {
      throw new ParseError(
        P.VALIDATION_ERROR,
        "app is required: name the micro-app the handed-off session is for.",
        400,
      );
    }
    // engine-auth checks the parent session when it mints the new one: without its id it cannot.
    if (!me.sid) {
      throw new ParseError(
        P.OPERATION_FORBIDDEN,
        "This session cannot hand off (it has no engine-auth session); sign in again.",
        403,
        "reauth_required",
      );
    }
    if (!await this.#issueByUser.take(me.userId)) throw limited();
    await this.#sweep();
    const code = toBase64Url(randomBytes(32));
    await this.#o.db.insert(HANDOFFS, {
      codeHash: await sha256Hex(code),
      codeChallenge: challenge,
      sub: me.userId,
      sid: me.sid,
      sessionHash: me.tokenHash,
      expiresAt: this.#o.now() + this.#o.ttlMs,
      used: false,
      ...(typeof app === "string" ? { app } : {}),
    });
    return { code, expiresIn: Math.floor(this.#o.ttlMs / 1000) };
  }

  /**
   * `POST /account/handoff/redeem {code, codeVerifier}`: a new Parse session for the code's user. The code is spent
   * before anything else is checked, so two redemptions at once never both succeed and a wrong verifier gets one
   * try; if engine-auth fails, the user asks for a new code. `ip` is the address the limit counts by.
   */
  async redeem(
    body: Record<string, unknown>,
    ip: string,
    installationId?: string,
  ): Promise<Record<string, unknown>> {
    if (!await this.#redeemByIp.take(limitAddressOf(ip))) throw limited();
    const code = typeof body.code === "string" ? body.code : "";
    const verifier = typeof body.codeVerifier === "string" ? body.codeVerifier : "";
    if (!CODE.test(code) || !VERIFIER.test(verifier)) throw refused();
    const codeHash = await sha256Hex(code);
    const doc = (await this.#o.db.findOne(HANDOFFS, { where: { codeHash } })) as
      | HandoffDoc
      | null;
    if (!doc) throw refused();
    // Single use: only the request that flips `used` goes on.
    const won = await this.#o.db.updateIf?.(
      HANDOFFS,
      doc.objectId,
      { codeHash, used: false },
      { used: true },
    );
    if (!won) throw refused();
    await this.#o.db.delete(HANDOFFS, doc.objectId).catch((e) =>
      this.#o.log(`[handoff] could not delete a spent code: ${(e as Error)?.message ?? e}`)
    );
    if (doc.expiresAt <= this.#o.now()) throw refused();
    // Only the web that made the challenge holds the verifier (login CSRF, a leaked code).
    if (
      typeof doc.codeChallenge !== "string" ||
      !(await timingSafeEqualString(await handoffChallenge(verifier), doc.codeChallenge))
    ) {
      throw refused();
    }
    if (!doc.sid) throw refused();
    // Bound to the issuing session: if it ended (logout, password change), the code is worthless.
    if (!(await this.#o.sessions.sessionAlive(doc.sessionHash, doc.sub))) throw refused();
    const app = typeof doc.app === "string" && doc.app ? doc.app : undefined;
    const session = await this.#o.sessions.mintSession(
      doc.sub,
      doc.sid,
      this.#o.minter,
      installationId,
      app,
      doc.sessionHash,
    );
    // Who, from which session and address, for which app: never the code, the verifier or a token.
    this.#o.audit(
      `[handoff] audit: session handed off user=${doc.sub} parentSid=${doc.sid} ip=${ip}${
        app ? ` app=${app}` : ""
      }`,
    );
    return session;
  }

  /** Deletes a page of expired codes (they are useless; the table stays small). */
  async #sweep() {
    try {
      const old = await this.#o.db.find(HANDOFFS, {
        where: { expiresAt: { $lt: this.#o.now() } },
        limit: 100,
      });
      for (const d of old) await this.#o.db.delete(HANDOFFS, String(d.objectId));
    } catch (e) {
      this.#o.log(`[handoff] sweep failed: ${(e as Error)?.message ?? e}`);
    }
  }
}
