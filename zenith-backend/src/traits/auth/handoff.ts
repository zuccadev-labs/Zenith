/**
 * @module @zenith/traits/auth/handoff
 *
 * Session handoff between webs of the same user on different origins, without a token in a URL:
 *
 * 1. The web where the user is signed in calls `POST /account/handoff` with its Parse session and gets `{code}`:
 *    32 random bytes (base64url), valid 60 s, single use, bound to the user and to the issuing session.
 * 2. It passes the code to the other web (a form POST, `postMessage`, a fragment the other page reads and drops).
 * 3. The other web calls `POST /account/handoff/redeem {code}` and gets a **new** Parse session for the same user:
 *    its own engine-auth session, so logging out of one web does not log out the other.
 *
 * Zenith keeps only the SHA-256 of the code (`_SessionHandoff`), never logs it, and answers a wrong, expired, reused
 * or orphaned code (the issuing session ended) with the same error. Redemptions are limited per client IP.
 *
 * The new session is minted by engine-auth for an already authenticated user ({@link SessionMinter}): engine-auth
 * keeps one refresh token per session and rotates it, so two Parse sessions cannot share one. Until the operator
 * turns it on (`engineAuth.handoff`, which needs an engine-auth that offers `account/session-issue`), both routes
 * answer 501.
 */
import { randomBytes, sha256Hex, toBase64Url } from "../../core/crypto.ts";
import { Limiter } from "./account-flows.ts";
import { type AuthCrud, P, ParseError } from "./engine-auth.ts";

/** OAuth tokens engine-auth issues: the same shape `/api/login` answers. */
export interface MintedTokens {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expires_in: number;
}

/**
 * What engine-auth must offer for a handoff: a new session (a new refresh token family) for an account that is
 * already signed in elsewhere, without its password. Over the local account socket it is `account/session-issue`
 * (account-client.ts); it must refuse a disabled account and a `parentSid` that is no longer active.
 */
export interface SessionMinter {
  issueSession(p: {
    /** The engine-auth subject (`_User.objectId`). */
    userId: string;
    /** The first-party client the session belongs to (`engineAuth.clientId`). */
    clientId: string;
    /** Resource indicators for the access tokens (`engineAuth.audience`). */
    audience: string[];
    /** The engine-auth session the handoff started from, when Zenith knows it. */
    parentSid?: string;
  }): Promise<MintedTokens>;
}

/** The facade operations a handoff needs (implemented by `EngineAuthFacade`). */
export interface HandoffSessions {
  /** The user, engine-auth session and handle hash behind a Parse session handle; throws 209 for anything else. */
  sessionOwner(token: string): Promise<{ userId: string; sid?: string; tokenHash: string }>;
  /** Whether the session of `tokenHash` still exists, belongs to `userId` and has not expired. */
  sessionAlive(tokenHash: string, userId: string): Promise<boolean>;
  /** A new Parse session for `userId` minted by engine-auth: the profile plus `sessionToken`, as `/login`. */
  mintSession(
    userId: string,
    parentSid: string | undefined,
    minter: SessionMinter,
    installationId?: string,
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
  /** Codes a user may ask for per minute. Default 10. */
  readonly issuePerUserPerMinute?: number;
  readonly now?: () => number;
  readonly log?: (msg: string) => void;
}

const HANDOFFS = "_SessionHandoff";
const MAX_TTL_MS = 60_000;
const CODE = /^[A-Za-z0-9_-]{43}$/;

/** The one answer to any code that does not give a session: it does not say why. */
const refused = () => new ParseError(P.OBJECT_NOT_FOUND, "Invalid or expired handoff code.", 400);
const limited = () =>
  new ParseError(P.REQUEST_LIMIT_EXCEEDED, "Too many requests; try again later.", 429);

type HandoffDoc = {
  objectId: string;
  codeHash: string;
  sub: string;
  sid?: string;
  sessionHash: string;
  expiresAt: number;
  used: boolean;
};

export class SessionHandoff {
  readonly #o: HandoffOptions & { ttlMs: number; now: () => number; log: (m: string) => void };
  readonly #redeemByIp: Limiter;
  readonly #issueByUser: Limiter;

  constructor(o: HandoffOptions) {
    const now = o.now ?? (() => Date.now());
    this.#o = {
      ...o,
      ttlMs: Math.min(Math.max(o.ttlMs ?? MAX_TTL_MS, 1_000), MAX_TTL_MS),
      now,
      log: o.log ?? console.warn,
    };
    this.#redeemByIp = new Limiter(o.redeemPerIpPerMinute ?? 10, 60_000, now);
    this.#issueByUser = new Limiter(o.issuePerUserPerMinute ?? 10, 60_000, now);
  }

  /** `POST /account/handoff`: a one-time code for the user of the Parse session `token`. */
  async issue(token: string): Promise<{ code: string; expiresIn: number }> {
    const me = await this.#o.sessions.sessionOwner(token);
    if (!this.#issueByUser.take(me.userId)) throw limited();
    await this.#sweep();
    const code = toBase64Url(randomBytes(32));
    await this.#o.db.insert(HANDOFFS, {
      codeHash: await sha256Hex(code),
      sub: me.userId,
      ...(me.sid ? { sid: me.sid } : {}),
      sessionHash: me.tokenHash,
      expiresAt: this.#o.now() + this.#o.ttlMs,
      used: false,
    });
    return { code, expiresIn: Math.floor(this.#o.ttlMs / 1000) };
  }

  /**
   * `POST /account/handoff/redeem {code}`: a new Parse session for the code's user. The code is spent before
   * engine-auth is asked, so two redemptions at once never both succeed; if engine-auth fails, the user asks for a
   * new code.
   */
  async redeem(
    body: Record<string, unknown>,
    ip: string,
    installationId?: string,
  ): Promise<Record<string, unknown>> {
    if (!this.#redeemByIp.take(ip)) throw limited();
    const code = typeof body.code === "string" ? body.code : "";
    if (!CODE.test(code)) throw refused();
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
    // Bound to the issuing session: if it ended (logout, password change), the code is worthless.
    if (!(await this.#o.sessions.sessionAlive(doc.sessionHash, doc.sub))) throw refused();
    return await this.#o.sessions.mintSession(doc.sub, doc.sid, this.#o.minter, installationId);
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
