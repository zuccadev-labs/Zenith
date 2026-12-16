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
 * signed in (`account/session-issue`); listing and ending a user's sessions (`account/sessions`,
 * `account/session-revoke`, `account/sessions-revoke`, engine-auth 0.1.13+); reading the account view and checking a
 * user name (`account/user`, `account/username-check`, engine-auth 0.1.14+). It never starts engine-auth: an
 * unreachable socket is `unavailable`.
 */
import type { MintedTokens, SessionMinter } from "./handoff.ts";

/** A refusal of engine-auth (`bad_code`, `rate_limited`, `email_taken`…) or `unavailable`. */
export class AccountApiError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AccountApiError";
  }
}

/**
 * Zenith never accepts an anonymous account, whatever engine-auth's `anonymous.enabled` says (engine-auth 0.1.17+ can
 * create them; every token of one carries `amr` with `anon`, and its account view `kind: "anonymous"`).
 */
export const ANONYMOUS_AMR = "anon";

/** Whether an `amr` claim (or an engine-auth session's `amr`) marks an anonymous sign-in. */
export function isAnonymousAmr(amr: unknown): boolean {
  return Array.isArray(amr) && amr.some((x) => x === ANONYMOUS_AMR);
}

/** Whether an engine-auth account view is an anonymous account (`kind: "anonymous"`). */
export function isAnonymousAccount(view: unknown): boolean {
  return !!view && typeof view === "object" && (view as { kind?: unknown }).kind === "anonymous";
}

/** The refusal of an anonymous account that reached Zenith: `anonymous_account`, as engine-auth names it. */
export function anonymousAccountError(): AccountApiError {
  return new AccountApiError(
    "anonymous_account",
    "engine-auth answered with an anonymous account; Zenith does not accept them.",
  );
}

/** `view`, or the refusal when it is an anonymous account. */
export function acceptedView<T>(view: T): T {
  if (isAnonymousAccount(view)) throw anonymousAccountError();
  return view;
}

/** An account as engine-auth shows it (never a password hash). */
export interface AccountView {
  id: string;
  /** engine-auth 0.1.17+: `regular`, or `anonymous`, which Zenith refuses ({@link acceptedView}). */
  kind?: string;
  email?: string | null;
  emailVerified?: boolean;
  username?: string | null;
  disabled?: boolean;
  provider?: string;
  /**
   * engine-auth 0.1.14+: an account imported with a user name engine-auth does not accept (RFC 8265 PRECIS) has none
   * and must choose one; `usernameSuggestion` is a valid, free name close to the old one, when there is one.
   */
  usernameRequired?: boolean;
  usernameSuggestion?: string | null;
  /**
   * engine-auth 0.1.15+ (`emailVerification.mode: grace`): until when (RFC 3339, UTC) a new account has to confirm its
   * e-mail before engine-auth deletes it. Absent once confirmed, for imported accounts and in the other modes.
   */
  verifyBy?: string | null;
}

/** What `account/username-check` answers (engine-auth 0.1.14+): the stored form and whether it is free, or why not. */
export type UsernameCheck =
  | { ok: true; username: string; available: boolean }
  | { ok: false; error: string; message?: string };

/** engine-auth's account view and user-name check (engine-auth 0.1.14+). */
export interface AccountLookupApi {
  /** The account as engine-auth shows it (`account/user`). */
  accountView(p: { userId: string }): Promise<AccountView>;
  /** Whether `username` is valid and free (`account/username-check`, never with a `userId` from Zenith). */
  checkUsername(p: { username: string }): Promise<UsernameCheck>;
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
 * `_User` profile with the same objectId. engine-auth 0.1.13 also takes the `username` and a `passwordHash` in a
 * scheme it can verify (PHC, or Parse Server's bcrypt `$2a$`/`$2b$`/`$2y$`, rehashed with Argon2id at the first
 * sign-in). Without a hash the account gets a password with the reset flow (`/account/resetPassword`).
 */
export interface ImportedAccount {
  id: string;
  email?: string;
  emailVerified?: boolean;
  disabled?: boolean;
  /** Unix seconds. */
  createdAt?: number;
  /** engine-auth 0.1.13+: one it does not accept comes back as a `bad_username` warning and is left out. */
  username?: string;
  /** engine-auth 0.1.13+: a scheme it cannot verify comes back as an `unsupported_hash` warning. Never logged. */
  passwordHash?: string;
}

/** Something an account was imported without (engine-auth 0.1.13+): `unsupported_hash`, `bad_username`. */
export interface AccountImportWarning {
  id: string;
  reason: string;
  message?: string;
  /** engine-auth 0.1.14+, with `bad_username`: a valid, free name close to the old one, if any. */
  suggestion?: string | null;
}

/**
 * What `account/import` answers: ids created, ids already there, the ones refused (`email_taken`,
 * `username_taken`…) and, from engine-auth 0.1.13, what an account came without (`warnings`).
 */
export interface AccountImportResult {
  imported: string[];
  existing: string[];
  conflicts: { id: string; reason: string; message?: string }[];
  warnings?: AccountImportWarning[];
}

/** A live session of an account as engine-auth lists it (`account/sessions`, engine-auth 0.1.13+). Times in Unix s. */
export interface EngineSession {
  id: string;
  clientId?: string | null;
  provider?: string | null;
  amr?: string[] | null;
  createdAt?: number | null;
  lastSeenAt?: number | null;
  expiresAt?: number | null;
  parentSid?: string | null;
  current?: boolean;
}

/**
 * A user's own sessions in engine-auth (engine-auth 0.1.13+). The socket trusts its caller: Zenith passes only the
 * signed-in user's id, or the master key's choice. A `sid` that is not a live session of `userId` is `not_found`.
 */
export interface SessionsApi {
  /** The live sessions of `userId`; `current` marks `currentSid`. */
  listSessions(p: { userId: string; currentSid?: string }): Promise<{ sessions: EngineSession[] }>;
  /** Ends `sid` and every session handed off from it; how many ended. */
  revokeSession(p: { userId: string; sid: string }): Promise<{ revoked: number }>;
  /** Ends every session of `userId` but `keepSid` (and what was handed off from it); how many ended. */
  revokeOtherSessions(p: { userId: string; keepSid?: string }): Promise<{ revoked: number }>;
}

/** An account engine-auth deleted (`account/purged-since`, engine-auth 0.1.15+). `purgedAt` in Unix seconds. */
export interface PurgedAccount {
  id: string;
  purgedAt: number;
  reason: string;
}

/** Where the next page of `account/purged-since` starts: after `after` at `since`, or later. */
export interface PurgedCursor {
  since: number;
  after: string;
}

/**
 * The accounts engine-auth deleted on its own (engine-auth 0.1.15+: `emailVerification.mode: grace`, an e-mail not
 * confirmed in time), oldest first, kept 30 days. `next` is `null` at the end of the list.
 */
export interface PurgedApi {
  purgedSince(
    p: { since: number; after?: string; limit?: number },
  ): Promise<{ accounts: PurgedAccount[]; next: PurgedCursor | null }>;
}

/**
 * What engine-auth's `engine/status` answers. engine-auth 0.2.0 adds `features` (the libraries it loaded) and
 * `capabilities`: what its configuration turns on (`tokens`, `passwords`, `totp`, `ldap`, `oidc`).
 */
export interface EngineAuthStatus {
  running?: boolean;
  version?: string;
  features?: { id: string; version: string }[];
  capabilities?: string[];
}

/**
 * What this app's `engineAuth` asks of engine-auth that its `engine/status` says it lacks: the MFA policy needs `totp`,
 * a `provider` other than `local` needs `ldap`. Empty when nothing is missing, and for an engine-auth before 0.2.0,
 * which does not report `capabilities`.
 */
export function missingCapabilities(
  cfg: { mfa?: { enabled?: boolean }; provider?: string },
  status: EngineAuthStatus,
): string[] {
  if (!Array.isArray(status?.capabilities)) return [];
  const has = new Set(status.capabilities);
  const out: string[] = [];
  if (cfg.mfa?.enabled === true && !has.has("totp")) {
    out.push("engineAuth.mfa is on but engine-auth offers no totp (turn on its `mfa.totp`)");
  }
  if (cfg.provider && cfg.provider !== "local" && !has.has("ldap")) {
    out.push(
      `engineAuth.provider is ${
        JSON.stringify(cfg.provider)
      } but engine-auth offers no ldap (configure that provider)`,
    );
  }
  return out;
}

/**
 * Reads `engine/status` once at boot and logs what engine-auth runs, and a warning for each thing this app's
 * `engineAuth` asks that it lacks ({@link missingCapabilities}). Never throws: an engine-auth that does not answer yet
 * is a warning, not a failed boot. Returns the warnings.
 */
export async function reportEngineAuthStatus(
  api: { engineStatus(): Promise<EngineAuthStatus> },
  cfg: { mfa?: { enabled?: boolean }; provider?: string },
  log: { info: (m: string) => void; warn: (m: string) => void } = {
    info: (m) => console.log(`[ZenithBoot] ${m}`),
    warn: (m) => console.warn(`[ZenithBoot] ⚠️ ${m}`),
  },
): Promise<string[]> {
  let status: EngineAuthStatus;
  try {
    status = await api.engineStatus();
  } catch (e) {
    log.warn(`engine-auth engine/status did not answer: ${e instanceof Error ? e.message : e}`);
    return [];
  }
  if (Array.isArray(status?.features)) {
    log.info(
      `engine-auth ${status.version ?? "?"}: features ${
        status.features.map((f) => `${f.id} ${f.version}`).join(", ")
      }; capabilities ${(status.capabilities ?? []).join(", ")}`,
    );
  }
  const missing = missingCapabilities(cfg, status);
  for (const m of missing) log.warn(m);
  return missing;
}

/**
 * {@link AccountApi} over the socket; also the handoff's {@link SessionMinter} (`account/session-issue`), the
 * {@link SessionsApi} of the session routes and the {@link PurgedApi} of the purge sync.
 */
export class AccountSocketClient
  implements AccountApi, SessionMinter, SessionsApi, AccountLookupApi, PurgedApi {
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

  async codeIssue(
    p: { email: string; purpose: "reset" | "verify"; code: string; ttlS?: number },
  ): Promise<{
    issued: boolean;
    user?: AccountView;
  }> {
    const r = await this.call<{ issued: boolean; user?: AccountView }>("account/code-issue", p);
    if (r?.user) acceptedView(r.user);
    return r;
  }
  async codeRedeem(
    p: { email: string; purpose: "reset" | "verify"; code: string; password?: string },
  ): Promise<AccountView> {
    return acceptedView(await this.call<AccountView>("account/code-redeem", p));
  }
  /** engine-auth 0.1.5 answers `{user, currentChecked, keptSession, allSessionsRevoked, revokedSessions}`. */
  async setPassword(
    p: { userId: string; current: string; password: string; keepSid?: string },
  ): Promise<AccountView> {
    return acceptedView((await this.call<{ user: AccountView }>("account/set-password", p)).user);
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
   * Creates accounts with the ids given (`account/import`); idempotent: an id already there counts as `existing`
   * (and keeps what it had: no username or hash is written over it). Used by `zen parse import` to give each `_User`
   * copied from Parse Server its account.
   */
  importAccounts(users: ImportedAccount[]): Promise<AccountImportResult> {
    return this.call<AccountImportResult>("account/import", { users });
  }
  async accountView(p: { userId: string }): Promise<AccountView> {
    return acceptedView(await this.call<AccountView>("account/user", p));
  }
  checkUsername(p: { username: string }): Promise<UsernameCheck> {
    return this.call<UsernameCheck>("account/username-check", { username: p.username });
  }
  purgedSince(
    p: { since: number; after?: string; limit?: number },
  ): Promise<{ accounts: PurgedAccount[]; next: PurgedCursor | null }> {
    return this.call("account/purged-since", p);
  }
  listSessions(
    p: { userId: string; currentSid?: string },
  ): Promise<{ sessions: EngineSession[] }> {
    return this.call<{ sessions: EngineSession[] }>("account/sessions", p);
  }
  revokeSession(p: { userId: string; sid: string }): Promise<{ revoked: number }> {
    return this.call<{ revoked: number }>("account/session-revoke", p);
  }
  revokeOtherSessions(p: { userId: string; keepSid?: string }): Promise<{ revoked: number }> {
    return this.call<{ revoked: number }>("account/sessions-revoke", p);
  }
  /** engine-auth 0.1.5 answers `{user, emailChanged, usernameChanged}`. */
  /** engine-auth's `engine/status`: its version and, from 0.2.0, its `features` and `capabilities`. */
  engineStatus(): Promise<EngineAuthStatus> {
    return this.call<EngineAuthStatus>("engine/status", {});
  }
  async update(p: { userId: string; email?: string; username?: string }): Promise<AccountView> {
    return acceptedView((await this.call<{ user: AccountView }>("account/update", p)).user);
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
