/**
 * @module @zenith/traits/auth/account-sessions
 *
 * A user's sessions, as engine-auth keeps them (engine-auth 0.1.13+, `account/sessions`, `account/session-revoke` and
 * `account/sessions-revoke` on its account socket):
 *
 * - **The signed-in user** lists their live sessions (every client: this Zenith, other webs, agents), ends one, or
 *   ends all but the current one. The user id always comes from the caller's own Parse session, never from the
 *   request, so nobody reaches another account's sessions; engine-auth answers `not_found` for a `sid` that is not a
 *   live session of that account, and Zenith answers 101 (404) the same as for one that does not exist.
 * - **The master key** (and `/admin` with `users:read`/`users:manage`) does the same for any user id.
 *
 * Ending a session in engine-auth ends at once its refresh tokens and every session handed off from it. Zenith also
 * deletes its own `_Session` rows of the sessions that ended (the ones listed before and not after), so their
 * handles stop at once on this instance and within the 5 s cache on the others, instead of at the next refresh.
 */
import { type AuthCrud, P, ParseError } from "./engine-auth.ts";
import {
  AccountApiError,
  type EngineSession,
  isAnonymousAmr,
  type SessionsApi,
} from "./account-client.ts";
import type { Device } from "../../core/device.ts";
import { Limiter, type SharedLimits } from "./account-flows.ts";

const SESSIONS = "_Session";
/** engine-auth session ids (`eas_<hex>`, UUIDs) and Zenith/engine-auth user ids. */
const ID = /^[A-Za-z0-9_-]{1,128}$/;

export interface AccountSessionsOptions {
  readonly api: SessionsApi;
  readonly db: Pick<AuthCrud, "find">;
  /** Deletes the Zenith sessions (`_Session`) of `userId` whose engine-auth `sid` is in `sids`; how many. */
  readonly dropSessions: (userId: string, sids: ReadonlySet<string>) => Promise<number>;
  readonly now?: () => number;
  /** Where the attempts of every replica count (account-flows.ts). */
  readonly limits?: SharedLimits;
  readonly log?: (msg: string) => void;
}

/** One session in a Parse-style answer: engine-auth's fields, plus the Zenith `_Session` behind it, if any. */
export interface SessionView {
  sid: string;
  current: boolean;
  clientId: string | null;
  provider: string | null;
  amr: string[];
  parentSid: string | null;
  createdAt: string | null;
  lastSeenAt: { __type: "Date"; iso: string } | null;
  expiresAt: { __type: "Date"; iso: string } | null;
  /** The Zenith `_Session` objectId, when the session belongs to this Zenith. */
  objectId?: string;
  /** The browser and system the sign-in came from, as its client said it. */
  device?: Device;
  installationId?: string;
  /** The micro-app the Zenith session is limited to. */
  app?: string;
}

const iso = (s: number | null | undefined) =>
  typeof s === "number" && s > 0 ? new Date(s * 1000).toISOString() : null;
const date = (s: number | null | undefined) => {
  const v = iso(s);
  return v ? { __type: "Date" as const, iso: v } : null;
};

export class AccountSessions {
  readonly #o: AccountSessionsOptions & { log: (m: string) => void };
  readonly #revokeByUser: Limiter;

  constructor(o: AccountSessionsOptions) {
    this.#o = { ...o, log: o.log ?? ((m) => console.warn(`[engine-auth] ${m}`)) };
    this.#revokeByUser = new Limiter(
      "session-revoke",
      30,
      15 * 60_000,
      o.now ?? (() => Date.now()),
      o.limits,
    );
  }

  /** `{results: [...]}`, newest first, the caller's own session marked `current` (`currentSid`). */
  async list(userId: string, currentSid?: string): Promise<{ results: SessionView[] }> {
    this.#id(userId, "userId");
    const live = await this.#live(userId, currentSid);
    const zenith = new Map<string, Record<string, unknown>>();
    for (const d of await this.#o.db.find(SESSIONS, { where: { sub: userId }, limit: 1000 })) {
      if (typeof d.sid === "string" && d.sid) zenith.set(d.sid, d);
    }
    return {
      results: live.map((s) => {
        const z = zenith.get(s.id);
        return {
          sid: s.id,
          current: s.current === true,
          clientId: s.clientId ?? null,
          provider: s.provider ?? null,
          amr: Array.isArray(s.amr) ? s.amr.map(String) : [],
          parentSid: s.parentSid ?? null,
          createdAt: iso(s.createdAt),
          lastSeenAt: date(s.lastSeenAt),
          expiresAt: date(s.expiresAt),
          ...(z && typeof z.objectId === "string" ? { objectId: z.objectId } : {}),
          ...(z?.device ? { device: z.device as Device } : {}),
          ...(z && typeof z.installationId === "string"
            ? { installationId: z.installationId }
            : {}),
          ...(z && typeof z.app === "string" && z.app ? { app: z.app } : {}),
        };
      }),
    };
  }

  /** Ends `sid` of `userId` and what was handed off from it. `{revoked}`: how many engine-auth sessions ended. */
  async revoke(userId: string, sid: unknown): Promise<{ revoked: number }> {
    this.#id(userId, "userId");
    const id = this.#id(sid, "sid");
    if (!await this.#revokeByUser.take(userId)) throw limited();
    return await this.#ending(
      userId,
      () => this.#call(() => this.#o.api.revokeSession({ userId, sid: id })),
      id,
    );
  }

  /**
   * Ends every session of `userId` but `keepSid` and what was handed off from it (all of them without `keepSid`).
   * `{revoked}`: how many engine-auth sessions ended.
   */
  async revokeOthers(userId: string, keepSid?: string): Promise<{ revoked: number }> {
    this.#id(userId, "userId");
    if (keepSid !== undefined) this.#id(keepSid, "keepSid");
    if (!await this.#revokeByUser.take(userId)) throw limited();
    return await this.#ending(
      userId,
      () =>
        this.#call(() =>
          this.#o.api.revokeOtherSessions({ userId, ...(keepSid ? { keepSid } : {}) })
        ),
    );
  }

  /** Runs `end`, then drops the Zenith sessions of what it ended: the sids live before and not after (and `sid`). */
  async #ending(
    userId: string,
    end: () => Promise<{ revoked: number }>,
    sid?: string,
  ): Promise<{ revoked: number }> {
    const before = new Set((await this.#live(userId)).map((s) => s.id));
    const r = await end();
    const gone = new Set(before);
    try {
      for (const s of await this.#live(userId)) gone.delete(s.id);
    } catch (e) {
      // The sessions did end; without the second list only the one asked for is known to be gone. The rest of the
      // Zenith handles stop at their next refresh.
      this.#o.log(`session list after a revocation failed: ${(e as Error)?.message ?? e}`);
      gone.clear();
    }
    if (sid) gone.add(sid);
    if (gone.size) await this.#o.dropSessions(userId, gone);
    return { revoked: typeof r?.revoked === "number" ? r.revoked : 0 };
  }

  async #live(userId: string, currentSid?: string): Promise<EngineSession[]> {
    const r = await this.#call(() =>
      this.#o.api.listSessions({ userId, ...(currentSid ? { currentSid } : {}) })
    );
    // A session of an anonymous sign-in (`amr` with `anon`) is not one Zenith accepts: it is left out of the list.
    return (Array.isArray(r?.sessions) ? r.sessions : []).filter((s) =>
      typeof s?.id === "string" && s.id && !isAnonymousAmr(s.amr)
    );
  }

  #id(v: unknown, name: string): string {
    if (typeof v !== "string" || !ID.test(v)) {
      throw new ParseError(P.VALIDATION_ERROR, `${name} is not a valid id.`);
    }
    return v;
  }

  async #call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw this.#parse(e);
    }
  }

  /** engine-auth's refusal as a Parse error. */
  #parse(e: unknown): ParseError {
    if (e instanceof ParseError) return e;
    if (!(e instanceof AccountApiError)) {
      this.#o.log(`sessions: ${(e as Error)?.message ?? e}`);
      return new ParseError(P.INTERNAL_SERVER_ERROR, "The sessions could not be read.", 500);
    }
    switch (e.code) {
      case "not_found":
        return new ParseError(P.OBJECT_NOT_FOUND, "Session not found.", 404, "session_not_found");
      // An anonymous account (Zenith accepts none): what a bad session token gets.
      case "anonymous_account":
        return new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
      case "bad_args":
        return new ParseError(P.VALIDATION_ERROR, e.message);
      case "unknown_operation":
        this.#o.log(
          "the engine-auth behind accountSocket has no session list (needs 0.1.13 or later)",
        );
        return new ParseError(
          P.OTHER_CAUSE,
          "Session management needs engine-auth 0.1.13 or later.",
          501,
        );
      case "unavailable":
        this.#o.log(`engine-auth account API unavailable: ${e.message}`);
        return new ParseError(P.CONNECTION_FAILED, "Sessions are not available right now.", 503);
      default:
        this.#o.log(`engine-auth refused (${e.code}): ${e.message}`);
        return new ParseError(P.INTERNAL_SERVER_ERROR, "The sessions could not be changed.", 500);
    }
  }
}

const limited = () =>
  new ParseError(P.REQUEST_LIMIT_EXCEEDED, "Too many requests; try again later.", 429);
