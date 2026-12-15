/**
 * @module @zenith/traits/auth/account-client
 *
 * Client of engine-auth's local account API: line-delimited JSON-RPC 2.0 on a Unix socket (zutool's
 * `apps/engine-auth/src/hubapi.rs`), the API engine-hub uses for its accounts. engine-auth trusts whoever reaches
 * the socket as a first-party backend, so the socket is reachable only by its user and a group (`socketGroup`).
 *
 * Zenith uses it for what the OAuth endpoints do not cover: one-time codes for password reset and e-mail
 * verification (`account/code-issue`, `account/code-redeem`), setting a password (`account/set-password`) and
 * changing the login data (`account/update`); with the session handoff on, minting a session for an account already
 * signed in (`account/session-issue`). It never starts engine-auth: an unreachable socket is `unavailable`.
 */
import type { MintedTokens, SessionMinter } from "./handoff.ts";

/** A refusal of engine-auth (`bad_code`, `rate_limited`, `email_taken`…) or `unavailable`. */
export class AccountApiError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AccountApiError";
  }
}

/** An account as engine-auth shows it (never a password hash). */
export interface AccountView {
  id: string;
  email?: string | null;
  emailVerified?: boolean;
  username?: string | null;
  disabled?: boolean;
  provider?: string;
}

/** The operations the account flows need; a fake implements it in tests. */
export interface AccountApi {
  /** Keeps the hash of `code` for the account of `email` (`issued: false` when there is none: no enumeration). */
  codeIssue(p: {
    email: string;
    purpose: "reset" | "verify";
    code: string;
    ttlS?: number;
  }): Promise<{ issued: boolean; user?: AccountView }>;
  /** Checks the code; `reset` sets `password` and ends every session of the account. Marks the e-mail verified. */
  codeRedeem(p: {
    email: string;
    purpose: "reset" | "verify";
    code: string;
    password?: string;
  }): Promise<AccountView>;
  /** Sets a new password after checking the current one; ends the account's sessions but `keepSid`. */
  setPassword(
    p: { userId: string; current: string; password: string; keepSid?: string },
  ): Promise<AccountView>;
  /** Checks a password without changing anything (counts towards lockout, as a login). */
  checkPassword(p: { userId: string; password: string }): Promise<{ ok: true }>;
  /** Changes the login data; a new e-mail comes back unverified. */
  update(p: { userId: string; email?: string; username?: string }): Promise<AccountView>;
}

/**
 * An account for engine-auth's one-time import (`account/import`): the id is kept, so it stays the `sub` of the
 * `_User` profile with the same objectId. It carries no password hash on purpose: the account gets a password with
 * the reset flow (`/account/resetPassword`).
 */
export interface ImportedAccount {
  id: string;
  email?: string;
  emailVerified?: boolean;
  disabled?: boolean;
  /** Unix seconds. */
  createdAt?: number;
}

/** What `account/import` answers: ids created, ids already there, and the ones refused (`email_taken`…). */
export interface AccountImportResult {
  imported: string[];
  existing: string[];
  conflicts: { id: string; reason: string; message?: string }[];
}

/** {@link AccountApi} over the socket; also the handoff's {@link SessionMinter} (`account/session-issue`). */
export class AccountSocketClient implements AccountApi, SessionMinter {
  #nextId = 1;
  constructor(readonly socket: string, readonly timeoutMs = 15_000) {}

  async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    let conn: Deno.UnixConn;
    try {
      conn = await Deno.connect({ transport: "unix", path: this.socket });
    } catch (e) {
      throw new AccountApiError("unavailable", `engine-auth account API: ${(e as Error).message}`);
    }
    const id = this.#nextId++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const line = new TextEncoder().encode(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
      );
      for (let off = 0; off < line.length;) off += await conn.write(line.subarray(off));
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new AccountApiError("unavailable", `engine-auth: no answer to ${method}`)),
          this.timeoutMs,
        );
      });
      const answer = await Promise.race([readLine(conn), timeout]);
      const v = JSON.parse(answer) as {
        id?: number;
        result?: T;
        error?: { message?: string; data?: { code?: string } };
      };
      if (v.error) {
        throw new AccountApiError(
          v.error.data?.code ?? "error",
          v.error.message ?? "engine-auth refused it.",
        );
      }
      return v.result as T;
    } finally {
      clearTimeout(timer);
      try {
        conn.close();
      } catch { /* closed */ }
    }
  }

  codeIssue(
    p: { email: string; purpose: "reset" | "verify"; code: string; ttlS?: number },
  ): Promise<{
    issued: boolean;
    user?: AccountView;
  }> {
    return this.call<{ issued: boolean; user?: AccountView }>("account/code-issue", p);
  }
  codeRedeem(
    p: { email: string; purpose: "reset" | "verify"; code: string; password?: string },
  ): Promise<AccountView> {
    return this.call<AccountView>("account/code-redeem", p);
  }
  /** engine-auth 0.1.5 answers `{user, currentChecked, keptSession, allSessionsRevoked, revokedSessions}`. */
  async setPassword(
    p: { userId: string; current: string; password: string; keepSid?: string },
  ): Promise<AccountView> {
    return (await this.call<{ user: AccountView }>("account/set-password", p)).user;
  }
  checkPassword(p: { userId: string; password: string }): Promise<{ ok: true }> {
    return this.call<{ ok: true }>("account/check-password", p);
  }
  /**
   * A new session for an account already signed in elsewhere (session handoff, engine-auth 0.1.6+):
   * `{userId, clientId, audience, parentSid}` → `/api/login`'s `{access_token, token_type, expires_in, refresh_token,
   * scope}` (default scope `openid email profile`, so also `id_token`). Zenith calls it only with `engineAuth.handoff`.
   */
  issueSession(
    p: { userId: string; clientId: string; audience: string[]; parentSid: string },
  ): Promise<MintedTokens> {
    return this.call<MintedTokens>("account/session-issue", p);
  }
  /**
   * Creates accounts with the ids given (`account/import`); idempotent: an id already there counts as `existing`.
   * Used by `zen parse import` to give each `_User` copied from Parse Server its account.
   */
  importAccounts(users: ImportedAccount[]): Promise<AccountImportResult> {
    return this.call<AccountImportResult>("account/import", { users });
  }
  /** engine-auth 0.1.5 answers `{user, emailChanged, usernameChanged}`. */
  async update(p: { userId: string; email?: string; username?: string }): Promise<AccountView> {
    return (await this.call<{ user: AccountView }>("account/update", p)).user;
  }
}

/** The first line the server writes (answers are one line each). */
async function readLine(conn: Deno.UnixConn): Promise<string> {
  const buf = new Uint8Array(64 * 1024);
  let text = "";
  for (;;) {
    const n = await conn.read(buf);
    if (n === null) break;
    text += new TextDecoder().decode(buf.subarray(0, n));
    const nl = text.indexOf("\n");
    if (nl >= 0) return text.slice(0, nl);
    if (text.length > 1024 * 1024) {
      throw new AccountApiError("unavailable", "engine-auth: answer too large");
    }
  }
  if (text.trim()) return text;
  throw new AccountApiError("unavailable", "engine-auth closed the connection without answering");
}
