/**
 * @module @zenith/traits/auth/account-lookup
 *
 * What Zenith reads from engine-auth's account socket about user names (engine-auth 0.1.14+):
 *
 * - **Checking a name before signing up** (`POST /account/username/check {username}`, public): engine-auth's
 *   `account/username-check` without a user id. A valid name answers `{available, username}` (`username` is the form
 *   engine-auth would store, RFC 8265 PRECIS); an invalid one, 400 with code 142 and its `reason`. Nothing else about
 *   an account is ever said. Limited per client IP, like the other unauthenticated account routes.
 * - **The username prompt** after `zen parse import`: an account imported with a name engine-auth does not accept has
 *   none, and engine-auth marks it `usernameRequired` with a `usernameSuggestion`. Zenith adds both to the answers of
 *   `POST /login`, `POST /login/mfa` and `GET /users/me` so the app asks the user to choose one
 *   (`POST /account/username`). A failure to read the view only leaves the hint out.
 */
import { P, ParseError, usernameRefusal } from "./engine-auth.ts";
import { AccountApiError, type AccountLookupApi } from "./account-client.ts";
import { Limiter } from "./account-flows.ts";

export interface AccountLookupOptions {
  readonly api: AccountLookupApi;
  readonly now?: () => number;
  readonly log?: (msg: string) => void;
}

/** The username prompt of an imported account; empty when there is nothing to ask. */
export type UsernameHint = { usernameRequired?: true; usernameSuggestion?: string };

export class AccountLookup {
  readonly #api: AccountLookupApi;
  readonly #log: (m: string) => void;
  readonly #checkByIp: Limiter;

  constructor(o: AccountLookupOptions) {
    this.#api = o.api;
    this.#log = o.log ?? ((m) => console.warn(`[engine-auth] ${m}`));
    this.#checkByIp = new Limiter(30, 60_000, o.now ?? (() => Date.now()));
  }

  /** `POST /account/username/check {username}`: `{available, username}`, or 400 (142) with `reason` for an invalid name. */
  async checkUsername(
    body: Record<string, unknown>,
    ip: string,
  ): Promise<{ available: boolean; username: string }> {
    if (!this.#checkByIp.take(ip)) {
      throw new ParseError(P.REQUEST_LIMIT_EXCEEDED, "Too many requests; try again later.", 429);
    }
    const raw = typeof body.username === "string" ? body.username : "";
    if (!raw.trim()) throw new ParseError(P.USERNAME_MISSING, "username is required.");
    if (raw.length > 512) throw usernameRefusal("username_length");
    let r;
    try {
      r = await this.#api.checkUsername({ username: raw });
    } catch (e) {
      if (e instanceof AccountApiError && e.code === "unknown_operation") {
        this.#log(
          "the engine-auth behind accountSocket has no username-check (needs 0.1.14 or later)",
        );
        throw new ParseError(
          P.OTHER_CAUSE,
          "Checking a username needs engine-auth 0.1.14 or later.",
          501,
        );
      }
      this.#log(`username check failed: ${(e as Error)?.message ?? e}`);
      throw new ParseError(P.CONNECTION_FAILED, "Usernames cannot be checked right now.", 503);
    }
    if (!r?.ok) throw usernameRefusal(r?.error ?? "username_character", r?.message);
    return { available: r.available === true, username: r.username };
  }

  /** `usernameRequired` and `usernameSuggestion` of `userId`'s account, or `{}` (also when engine-auth fails). */
  async usernameHint(userId: string): Promise<UsernameHint> {
    try {
      const v = await this.#api.accountView({ userId });
      if (v?.usernameRequired !== true) return {};
      return {
        usernameRequired: true,
        ...(typeof v.usernameSuggestion === "string" && v.usernameSuggestion
          ? { usernameSuggestion: v.usernameSuggestion }
          : {}),
      };
    } catch (e) {
      this.#log(`account view of ${userId} failed: ${(e as Error)?.message ?? e}`);
      return {};
    }
  }
}
