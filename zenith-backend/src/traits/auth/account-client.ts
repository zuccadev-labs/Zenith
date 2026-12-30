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
 * user name (`account/user`, `account/username-check`, engine-auth 0.1.14+); the account's social identities
 * (`account/socials`, `account/link-social`, `account/unlink-social`) and passkeys (`account/passkey-*`, engine-auth
 * 0.2.3). It never starts engine-auth: an unreachable socket is `unavailable`.
 */
import type { MintedTokens, SessionMinter } from "./handoff.ts";

/** A refusal of engine-auth (`bad_code`, `rate_limited`, `email_taken`…) or `unavailable`. */
export class AccountApiError extends Error {
  /**
   * Creates the error.
   *
   * @param code The machine-readable reason (`bad_code`, `unavailable`…).
   * @param message A human-readable description.
   */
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
  /** engine-auth's account id (the `sub` of its tokens and the objectId of the `_User` profile). */
  id: string;
  /** engine-auth 0.1.17+: `regular`, or `anonymous`, which Zenith refuses ({@link acceptedView}). */
  kind?: string;
  /** The account's e-mail, when it has one. */
  email?: string | null;
  /** Whether the e-mail was confirmed. */
  emailVerified?: boolean;
  /** The account's user name, when it has one. */
  username?: string | null;
  /** Whether the account is disabled and cannot sign in. */
  disabled?: boolean;
  /** The provider the account was created with. */
  provider?: string;
  /**
   * engine-auth 0.1.14+: an account imported with a user name engine-auth does not accept (RFC 8265 PRECIS) has none
   * and must choose one; `usernameSuggestion` is a valid, free name close to the old one, when there is one.
   */
  usernameRequired?: boolean;
  /** A valid, free user name close to the old one, when `usernameRequired` is set. */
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
  /** The account id to keep (the objectId of the `_User` profile). */
  id: string;
  /** The account's e-mail. */
  email?: string;
  /** Whether the e-mail is already verified. */
  emailVerified?: boolean;
  /** Whether the account is imported disabled. */
  disabled?: boolean;
  /** Unix seconds. */
  createdAt?: number;
  /** engine-auth 0.1.13+: one it does not accept comes back as a `bad_username` warning and is left out. */
  username?: string;
  /** engine-auth 0.1.13+: a scheme it cannot verify comes back as an `unsupported_hash` warning. Never logged. */
  passwordHash?: string;
  /**
   * engine-auth 0.2.3: Parse's `authData`, only `{<provider>: {id}}` (never a token). Each provider id that names one
   * of its oidc or oauth2 providers links that identity; the rest come back as warnings (`authdata_unknown`,
   * `authdata_invalid`, `identity_taken`).
   */
  authData?: Record<string, { id: string }>;
}

/** Something an account was imported without (engine-auth 0.1.13+): `unsupported_hash`, `bad_username`. */
export interface AccountImportWarning {
  /** The id of the account the warning is about. */
  id: string;
  /** Why: `unsupported_hash`, `bad_username`, `authdata_unknown`… */
  reason: string;
  /** A human-readable description of the warning. */
  message?: string;
  /** engine-auth 0.2.3, with the `authdata_*` and `identity_taken` warnings: the `authData` key. */
  provider?: string;
  /** engine-auth 0.1.14+, with `bad_username`: a valid, free name close to the old one, if any. */
  suggestion?: string | null;
}

/**
 * What `account/import` answers: ids created, ids already there, the ones refused (`email_taken`,
 * `username_taken`…) and, from engine-auth 0.1.13, what an account came without (`warnings`).
 */
export interface AccountImportResult {
  /** Ids of the accounts created. */
  imported: string[];
  /** Ids that already existed and were left as they were. */
  existing: string[];
  /** Accounts refused, with the reason (`email_taken`, `username_taken`…). */
  conflicts: { id: string; reason: string; message?: string }[];
  /** What an account was imported without (engine-auth 0.1.13+). */
  warnings?: AccountImportWarning[];
}

/** A live session of an account as engine-auth lists it (`account/sessions`, engine-auth 0.1.13+). Times in Unix s. */
export interface EngineSession {
  /** The session id (`sid`). */
  id: string;
  /** The OAuth client the session was issued to. */
  clientId?: string | null;
  /** The sign-in provider of the session. */
  provider?: string | null;
  /** Authentication methods of the session (`pwd`, `otp`…). */
  amr?: string[] | null;
  /** When the session started. */
  createdAt?: number | null;
  /** When the session was last used. */
  lastSeenAt?: number | null;
  /** When the session expires. */
  expiresAt?: number | null;
  /** The session it was handed off from, if any. */
  parentSid?: string | null;
  /** Whether it is the caller's current session. */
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

/** A provider identity linked to an account (`account/socials`, engine-auth 0.2.3). `createdAt` in Unix seconds. */
export interface SocialIdentity {
  /** The provider id, as configured in engine-auth. */
  provider: string;
  /** The provider type (`oidc`, `oauth2`). */
  providerType?: string;
  /** The provider's stable id of the user (Parse's `authData.<provider>.id`). */
  subject: string;
  /** The e-mail the provider reported, if any. */
  email?: string | null;
  /** `true` when linked to an existing account; `false` for the identity the account was created (or imported) with. */
  linked?: boolean;
  /** When the identity was linked. */
  createdAt?: number | null;
}

/** What proves an identity at the provider: the token its SDK gave the app, or an authorization `code`. */
export interface SocialProof {
  /** An OpenID Connect ID token from the provider's SDK. */
  idToken?: string;
  /** An OAuth access token, for providers that check it (`tokenCheck`). */
  accessToken?: string;
  /** An authorization code to exchange at the provider. */
  code?: string;
  /** The redirect URI the `code` was issued for. */
  redirectUri?: string;
  /** The PKCE verifier of the `code`. */
  codeVerifier?: string;
  /** The nonce the `idToken` must carry. */
  nonce?: string;
}

/** A passkey of an account as engine-auth shows it (never the public key). Times in Unix seconds. */
export interface PasskeyView {
  /** The passkey's id in engine-auth. */
  id: string;
  /** The WebAuthn credential id. */
  credentialId: string;
  /** The name the user gave it. */
  name: string;
  /** The authenticator's AAGUID. */
  aaguid?: string;
  /** WebAuthn transports the authenticator reported (`usb`, `internal`…). */
  transports?: string[];
  /** Whether the credential may be backed up (synced passkey). */
  backupEligible?: boolean;
  /** Whether the credential is currently backed up. */
  backupState?: boolean;
  /** When the passkey was registered. */
  createdAt?: number | null;
  /** When the passkey was last used to sign in. */
  lastUsedAt?: number | null;
}

/** A WebAuthn ceremony engine-auth started: `options` go to `navigator.credentials`, `ceremony` comes back with it. */
export interface PasskeyCeremony {
  /** The ceremony id to send back with the authenticator's response. */
  ceremony: string;
  /** The WebAuthn options for `navigator.credentials.create()` or `.get()`. */
  options: Record<string, unknown>;
}

/**
 * An account's social identities and passkeys (engine-auth 0.2.3, `auth_oidc` 1.1.0 and `auth_webauthn` 1.0.1). The
 * socket trusts its caller: Zenith passes only the signed-in user's own id.
 */
export interface IdentitiesApi {
  /** The provider identities linked to the account. */
  socials(p: { userId: string }): Promise<{ identities: SocialIdentity[] }>;
  /** Links a provider identity to the account after checking the proof at the provider. */
  linkSocial(
    p: { userId: string; provider: string } & SocialProof,
  ): Promise<{ identity: SocialIdentity }>;
  /** Unlinks the identity of `provider` from the account. */
  unlinkSocial(p: { userId: string; provider: string }): Promise<{ ok: boolean }>;
  /** Starts a passkey registration: the options for `navigator.credentials.create()`. */
  passkeyRegisterOptions(p: { userId: string }): Promise<PasskeyCeremony>;
  /** Finishes a passkey registration with the authenticator's response. */
  passkeyRegisterVerify(
    p: { userId: string; ceremony: string; response: unknown; name?: string },
  ): Promise<{ passkey: PasskeyView }>;
  /** The account's passkeys. */
  passkeys(p: { userId: string }): Promise<{ passkeys: PasskeyView[] }>;
  /** Renames a passkey (`id` or its WebAuthn `credentialId`). */
  passkeyRename(p: { userId: string; id: string; name: string }): Promise<{ ok: boolean }>;
  /** Deletes a passkey (`id` or its WebAuthn `credentialId`). */
  passkeyDelete(p: { userId: string; id: string }): Promise<{ ok: boolean }>;
  /** engine-auth's `engine/status`: version, features, capabilities and providers. */
  engineStatus(): Promise<EngineAuthStatus>;
}

/** An account engine-auth deleted (`account/purged-since`, engine-auth 0.1.15+). `purgedAt` in Unix seconds. */
export interface PurgedAccount {
  /** The id of the deleted account. */
  id: string;
  /** When engine-auth deleted it. */
  purgedAt: number;
  /** Why it was deleted (`unverified_email`…). */
  reason: string;
}

/** Where the next page of `account/purged-since` starts: after `after` at `since`, or later. */
export interface PurgedCursor {
  /** Unix seconds of the last account read. */
  since: number;
  /** Id of the last account read at `since`. */
  after: string;
}

/**
 * The accounts engine-auth deleted on its own (engine-auth 0.1.15+: `emailVerification.mode: grace`, an e-mail not
 * confirmed in time), oldest first, kept 30 days. `next` is `null` at the end of the list.
 */
export interface PurgedApi {
  /** One page of deleted accounts, oldest first, from `since` (and after `after`). */
  purgedSince(
    p: { since: number; after?: string; limit?: number },
  ): Promise<{ accounts: PurgedAccount[]; next: PurgedCursor | null }>;
}

/**
 * What engine-auth's `engine/status` answers. engine-auth 0.2.0 adds `features` (the libraries it loaded) and
 * `capabilities`: what its configuration turns on (`tokens`, `passwords`, `totp`, `ldap`, `oidc`; 0.2.1 `passkeys`).
 * `providers` lists its configured sign-in providers (`{id, label, type}`, `type` `oidc` or `oauth2` for social ones);
 * 0.3.1 adds `accepts`, the proofs each social provider takes: `["idToken", "code"]` for oidc, `["code"]` for oauth2,
 * and `["code", "accessToken"]` for an oauth2 provider with `tokenCheck` (it asks the provider which app the token was
 * issued to).
 */
export interface EngineAuthStatus {
  /** Whether engine-auth reports itself running. */
  running?: boolean;
  /** engine-auth's version. */
  version?: string;
  /** The libraries engine-auth loaded (engine-auth 0.2.0+). */
  features?: { id: string; version: string }[];
  /** What its configuration turns on: `tokens`, `passwords`, `totp`, `ldap`, `oidc`, `passkeys`. */
  capabilities?: string[];
  /** The configured sign-in providers and, from 0.3.1, the proofs each social one accepts. */
  providers?: { id: string; label?: string; type?: string; accepts?: string[] }[];
}

/** The provider types engine-auth signs in with a token from the provider's SDK (`account/login-social`). */
export const SOCIAL_PROVIDER_TYPES: ReadonlySet<string> = new Set(["oidc", "oauth2"]);

/** What of `engineAuth` {@link missingCapabilities} reads. */
export interface CapabilityNeeds {
  mfa?: { enabled?: boolean };
  provider?: string;
  social?: { providers?: readonly string[] };
  passkeys?: boolean;
  cookieSessions?: unknown;
}

/**
 * What this app's `engineAuth` asks of engine-auth that its `engine/status` says it lacks: the MFA policy needs `totp`,
 * a `provider` other than `local` needs `ldap`, `social.providers` needs each one as an oidc or oauth2 provider of
 * engine-auth, and `passkeys` needs `passkeys` (its `webauthn` block). Empty when nothing is missing, and for an
 * engine-auth before 0.2.0, which does not report `capabilities`.
 */
export function missingCapabilities(cfg: CapabilityNeeds, status: EngineAuthStatus): string[] {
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
  for (const p of cfg.social?.providers ?? []) {
    if (!socialProviderOf(status, p)) {
      out.push(
        `engineAuth.social names ${
          JSON.stringify(p)
        } but engine-auth has no oidc or oauth2 provider with that id (add it to its providers)`,
      );
    }
  }
  if (cfg.cookieSessions && !has.has("signatures")) {
    out.push(
      'engineAuth.cookieSessions is on but engine-auth offers no signatures (add its "sign": {} block; engine-auth 0.4.0+)',
    );
  }
  if (cfg.passkeys === true && !has.has("passkeys")) {
    out.push(
      "engineAuth.passkeys is on but engine-auth offers no passkeys (add its `webauthn` block; engine-auth 0.2.1+)",
    );
  }
  return out;
}

/** engine-auth's social provider `id` (an oidc or oauth2 one) in `status`, if it has it. */
export function socialProviderOf(
  status: EngineAuthStatus,
  id: string,
): { id: string; type?: string; accepts?: string[] } | undefined {
  return (Array.isArray(status?.providers) ? status.providers : []).find((p) =>
    p?.id === id && SOCIAL_PROVIDER_TYPES.has(String(p.type))
  );
}

/**
 * engine-auth's `engine/status`, read on demand and kept for `ttlMs` (60 s): the social and passkey routes ask it
 * whether engine-auth offers what they need, so an engine-auth reconfigured (or started) after Zenith is seen within a
 * minute. `null` when it cannot be read: the routes then let engine-auth answer for itself.
 */
export class EngineCapabilities {
  #at = 0;
  #failedAt = -Infinity;
  #status: EngineAuthStatus | null = null;
  constructor(
    readonly api: { engineStatus(): Promise<EngineAuthStatus> },
    readonly ttlMs = 60_000,
    readonly now: () => number = () => Date.now(),
    /** After a failed `engine/status`, how long to answer from what is known without asking again. */
    readonly failureTtlMs = 5_000,
  ) {}

  async status(): Promise<EngineAuthStatus | null> {
    const now = this.now();
    if (this.#status && now - this.#at < this.ttlMs) return this.#status;
    // engine-auth just failed to answer: do not ask on every request while it is down.
    if (now - this.#failedAt < this.failureTtlMs) return this.#status;
    try {
      this.#status = await this.api.engineStatus();
      this.#at = this.now();
    } catch {
      // Keep the last answer, if any.
      this.#failedAt = this.now();
      return this.#status;
    }
    return this.#status;
  }
}

/**
 * Reads `engine/status` once at boot and logs what engine-auth runs, and a warning for each thing this app's
 * `engineAuth` asks that it lacks ({@link missingCapabilities}). Never throws: an engine-auth that does not answer yet
 * is a warning, not a failed boot. Returns the warnings.
 */
export async function reportEngineAuthStatus(
  api: { engineStatus(): Promise<EngineAuthStatus> },
  cfg: CapabilityNeeds,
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
  implements AccountApi, SessionMinter, SessionsApi, AccountLookupApi, PurgedApi, IdentitiesApi {
  #nextId = 1;
  /**
   * A client for engine-auth's account socket; it connects on each call.
   *
   * @param socket Path of engine-auth's account socket.
   * @param timeoutMs How long a call may take before it fails (default 15 s).
   */
  constructor(readonly socket: string, readonly timeoutMs = 15_000) {}

  /**
   * Sends one JSON-RPC call over the socket and returns its `result`.
   *
   * @throws {AccountApiError} `unavailable` when the socket cannot be reached, or engine-auth's
   *   own refusal code.
   */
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

  /**
   * engine-auth 0.4.0's `signatures` capability (syncbin `sign`): checks a signature. A signature of the wrong size or
   * that does not verify is `{valid: false}`; a public key of the wrong size is an error (`bad_args`).
   */
  async signVerify(
    p: { alg: string; pub: string; msg: string; sig: string; ctx: string },
  ): Promise<{ valid: boolean }> {
    const r = await this.call<{ valid?: unknown }>("sign/verify", p);
    return { valid: r?.valid === true };
  }

  /** The `kid` of a public key (`signatures` capability); `bad_args` for a malformed key. */
  async signThumbprint(p: { alg: string; pub: string }): Promise<{ kid: string }> {
    const r = await this.call<{ kid?: unknown }>("sign/thumbprint", p);
    if (typeof r?.kid !== "string" || !r.kid) {
      throw new AccountApiError("error", "engine-auth: no kid");
    }
    return { kid: r.kid };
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
  async createAccount(
    p: { email: string; username?: string; password: string },
  ): Promise<AccountView> {
    return acceptedView(await this.call<AccountView>("account/signup", { ...p, verified: false }));
  }
  async setDisabled(p: { userId: string; disabled: boolean }): Promise<AccountView> {
    return acceptedView(await this.call<AccountView>("account/set-disabled", p));
  }
  deleteAccount(p: { userId: string }): Promise<{ deleted: boolean }> {
    return this.call<{ deleted: boolean }>("account/delete", p);
  }
  checkUsername(p: { username: string }): Promise<UsernameCheck> {
    return this.call<UsernameCheck>("account/username-check", { username: p.username });
  }
  /** One page of the accounts engine-auth deleted (`account/purged-since`). */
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
  /** The account's linked provider identities (`account/socials`). */
  socials(p: { userId: string }): Promise<{ identities: SocialIdentity[] }> {
    return this.call("account/socials", p);
  }
  /** Links a provider identity after checking the proof (`account/link-social`). */
  linkSocial(
    p: { userId: string; provider: string } & SocialProof,
  ): Promise<{ identity: SocialIdentity }> {
    return this.call("account/link-social", { ...p });
  }
  /** Unlinks the identity of `provider` (`account/unlink-social`). */
  unlinkSocial(p: { userId: string; provider: string }): Promise<{ ok: boolean }> {
    return this.call("account/unlink-social", p);
  }
  /** Starts a passkey registration (`account/passkey-register-options`). */
  passkeyRegisterOptions(p: { userId: string }): Promise<PasskeyCeremony> {
    return this.call("account/passkey-register-options", p);
  }
  /** Finishes a passkey registration (`account/passkey-register-verify`). */
  passkeyRegisterVerify(
    p: { userId: string; ceremony: string; response: unknown; name?: string },
  ): Promise<{ passkey: PasskeyView }> {
    return this.call("account/passkey-register-verify", p);
  }
  /** The account's passkeys (`account/passkeys`). */
  passkeys(p: { userId: string }): Promise<{ passkeys: PasskeyView[] }> {
    return this.call("account/passkeys", p);
  }
  /** `id` is the passkey's id or its WebAuthn `credentialId`; engine-auth matches either. */
  passkeyRename(p: { userId: string; id: string; name: string }): Promise<{ ok: boolean }> {
    return this.call("account/passkey-rename", p);
  }
  /** Deletes a passkey by id or `credentialId` (`account/passkey-delete`). */
  passkeyDelete(p: { userId: string; id: string }): Promise<{ ok: boolean }> {
    return this.call("account/passkey-delete", p);
  }
  /** engine-auth's `engine/status`: its version and, from 0.2.0, its `features` and `capabilities`. */
  engineStatus(): Promise<EngineAuthStatus> {
    return this.call<EngineAuthStatus>("engine/status", {});
  }
  /** engine-auth 0.1.5 answers `{user, emailChanged, usernameChanged}`. */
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
