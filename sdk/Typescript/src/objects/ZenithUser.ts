import { Zenith } from "../core/Zenith.js";
import { type CaptchaOptions, RESTController } from "../rest/RESTController.js";
import { ZenithObject } from "./ZenithObject.js";
import {
  ZenithError,
  ZenithErrorCode,
  ZenithMfaRequiredError,
  ZenithReauthRequiredError,
} from "../core/ZenithError.js";
import { validateUsername } from "../core/username.js";

/** Only the CAPTCHA answer: these calls ignored any other option before, and still do. */
const captcha = (o: CaptchaOptions | undefined): CaptchaOptions =>
  o?.captchaToken ? { captchaToken: o.captchaToken } : {};

/** The second factor of a step that needs one: the authenticator's `code` or a `recoveryCode`. */
export type ZenithMfaFactor = { code: string; recoveryCode?: never } | { recoveryCode: string; code?: never };

/**
 * A passkey's answer to a ceremony: what `navigator.credentials.create()` or `.get()` returned, as JSON
 * (`PublicKeyCredential.toJSON()`, or the same fields base64url-encoded), with the ceremony the options came with.
 */
export interface ZenithPasskeyAssertion {
  /** The `ceremony` of the options the server gave. Single use, a few minutes. */
  ceremony: string;
  /** The credential as JSON: `id`, `rawId`, `type` and `response`. */
  response: Record<string, any>;
}

/** The second factor of a sign-in (`logInWithMfa`): a code, a recovery code or a passkey (`mfaPasskeyOptions`). */
export type ZenithMfaLoginFactor = ZenithMfaFactor | { webauthn: ZenithPasskeyAssertion; code?: never; recoveryCode?: never };

/** Options for `navigator.credentials.create()` or `.get()`, with the ceremony to send back. */
export interface ZenithPasskeyOptions {
  ceremony: string;
  /** WebAuthn's options, binary fields in base64url (`PublicKeyCredential.parseCreationOptionsFromJSON()`…). */
  options: Record<string, any>;
}

/** One passkey of the signed-in user (`ZenithUser.passkeys()`). */
export interface ZenithPasskey {
  /** Pass it to {@link ZenithUser.renamePasskey} and {@link ZenithUser.deletePasskey}. */
  id: string;
  credentialId: string;
  name: string;
  aaguid?: string;
  transports?: string[];
  backupEligible?: boolean;
  backupState?: boolean;
  /** ISO 8601. */
  createdAt: string | null;
  lastUsedAt: { __type: "Date"; iso: string } | null;
}

/** One sign-in provider linked to the signed-in user (`ZenithUser.socials()`). */
export interface ZenithSocialIdentity {
  /** The `authData` key: `google`, `apple`, `github`… */
  provider: string;
  /** The provider's user id (Parse's `authData.<provider>.id`). */
  id: string;
  email: string | null;
  /** Linked by the user (`true`) or brought by an import or a first sign-in (`false`). */
  linked: boolean;
  /** ISO 8601. */
  createdAt: string | null;
}

/** `ZenithUser.mfaStatus()`. */
export interface ZenithMfaStatus {
  /** The server offers two-factor sign-in to this account. */
  available: boolean;
  /** It is on. */
  totp: boolean;
  /** An enrolment waits for its first code (`confirmTotp`). */
  pending: boolean;
  /** Recovery codes still unused. */
  recoveryLeft: number;
  /** This session's sign-in passed a second factor. */
  sessionMfa: boolean;
  /** The server's policy requires it of this user. */
  required: boolean;
}

/** The session the SDK is using, from `GET /sessions/me`. */
export interface ZenithCurrentSession {
  /** The `_Session` row, if the server has one. */
  objectId: string | null;
  /** When the session stops working: sign in again then. Null if the server gave none. */
  expiresAt: Date | null;
  /** Limited to a micro-app, or held back by the MFA policy until a second factor. */
  restricted: boolean;
  /** Signed in with a second factor. */
  mfa: boolean;
  createdWith: unknown;
  installationId: string | null;
}

/** One session of the signed-in user's account (`ZenithUser.sessions()`), from any client of the server's sign-in. */
export interface ZenithSessionInfo {
  /** The session's id: pass it to {@link ZenithUser.revokeSession}. */
  sid: string;
  /** This is the session the SDK is using. */
  current: boolean;
  clientId: string | null;
  provider: string | null;
  /** How the sign-in was made (`pwd`, `otp`, `handoff`…). */
  amr: string[];
  /** The session it was handed off from, if any. */
  parentSid: string | null;
  /** ISO 8601. */
  createdAt: string | null;
  lastSeenAt: { __type: "Date"; iso: string } | null;
  expiresAt: { __type: "Date"; iso: string } | null;
  /** The server's `_Session` behind it, when it belongs to this server. */
  objectId?: string;
  /** Where the sign-in came from, as its browser or app said it: `{browser: "Firefox", system: "Windows"}`. */
  device?: { browser?: string; system?: string };
  installationId?: string;
  /** The micro-app the session is limited to. */
  app?: string;
}

/**
 * @class ZenithUser
 * Full parity with Parse.User. Manages auth, sessions, OAuth linking.
 *
 * @example
 * const user = new ZenithUser();
 * user.set("username", "alice");
 * user.set("password", "Str0ng!Pass");
 * user.set("email", "alice@example.com");
 * await user.signUp();
 */
export class ZenithUser extends ZenithObject {
  constructor(attributes?: Record<string, any>) {
    super("_User", attributes);
  }

  // ─── Field Accessors ──────────────────────────────────────────────────────

  public get username(): string { return this.get("username"); }
  public set username(val: string) { this.set("username", val); }

  public get email(): string { return this.get("email"); }
  public set email(val: string) { this.set("email", val); }

  public get sessionToken(): string | undefined { return this.get("sessionToken"); }

  /**
   * The micro-app this user's session is limited to, when it came from a handoff that named one
   * ({@link ZenithUser.handoff} with `app`): the server refuses that session anywhere else (403, code 119).
   * `undefined` for a full session.
   */
  public get sessionApp(): string | undefined { return this.get("sessionApp") || undefined; }

  /**
   * The server requires two-factor sign-in of this user and this session did not pass it: until the user turns it on
   * ({@link ZenithUser.enrollTotp}, {@link ZenithUser.confirmTotp}) and signs in again, every other route answers
   * 403 with code 210 (`MFA_REQUIRED`).
   */
  public get mfaSetupRequired(): boolean { return this.get("mfaSetupRequired") === true; }

  /**
   * The account came from Parse Server (`zen parse import`) with a username the server does not accept, and has
   * none: ask the user to choose one ({@link ZenithUser.changeUsername}), offering {@link usernameSuggestion}.
   */
  public get usernameRequired(): boolean { return this.get("usernameRequired") === true; }
  /** A valid, free username close to the old one, when {@link usernameRequired}. */
  public get usernameSuggestion(): string | undefined {
    const v = this.get("usernameSuggestion");
    return typeof v === "string" && v ? v : undefined;
  }

  /** Whether the account confirmed its e-mail (engine-auth's answer on sign-up, log-in and `/users/me`). */
  public get emailVerified(): boolean { return this.get("emailVerified") === true; }

  /**
   * Until when a new account has to confirm its e-mail before the server deletes it (engine-auth's grace mode), for
   * a countdown; `undefined` once confirmed or when the server sets no deadline.
   */
  public get verifyBy(): Date | undefined {
    const v = this.get("verifyBy");
    const iso = typeof v === "string" ? v : v instanceof Date ? v.toISOString() : v?.iso;
    const d = typeof iso === "string" ? new Date(iso) : undefined;
    return d && !isNaN(d.getTime()) ? d : undefined;
  }

  /** Write-only. Never returned from backend. */
  public set password(val: string) { this.set("password", val); }

  // ─── Registration ─────────────────────────────────────────────────────────

  /** Creates the account. `captchaToken`: the widget's answer, when the server asks for one (code 450). */
  public async signUp(options: CaptchaOptions = {}): Promise<this> {
    const res = await RESTController.request("POST", "/users", this.toJSON(), captcha(options));
    // The password is sent once and never kept: before, it stayed in the attributes and was written in
    // plain text to localStorage with the current user.
    this._forget("password");
    this._hydrate(res);
    this._settled();
    await this._saveCurrentUser();
    return this;
  }

  // ─── Authentication ───────────────────────────────────────────────────────

  /**
   * Logs in with username and password. Returns the authenticated user.
   */
  public static async logIn(username: string, password: string, options: CaptchaOptions = {}): Promise<ZenithUser> {
    // POST: the server answers 405 to GET /login, and credentials must not travel in a URL.
    return await ZenithUser._signIn("/login", { username, password }, options);
  }

  /**
   * Signs in, or signs up, with a provider the server takes (Parse's `logInWith`): `POST /users` with
   * `authData: {[provider]: authData}`. `authData` is the provider's proof, as Parse names it: Google
   * `{id, id_token, nonce}`, Apple `{id, token, nonce}`, GitHub `{id, code, redirect_uri, code_verifier}` (the OAuth
   * authorization code; access tokens are refused). The server checks it with the
   * provider (through engine-auth) and returns the user; `created` is `true` for a new account. An account with
   * two-factor sign-in throws {@link ZenithMfaRequiredError}, finished with {@link ZenithUser.logInWithMfa}.
   * A provider the server does not take is code 252; a proof the provider refuses, code 101.
   */
  public static async logInWith(
    provider: string,
    authData: Record<string, any>,
    options: CaptchaOptions = {},
  ): Promise<ZenithUser> {
    return await ZenithUser._signIn("/users", { authData: { [provider]: authData } }, options);
  }

  /** `POST` a sign-in, keeping the user as the current one; a second factor owed throws ZenithMfaRequiredError. */
  private static async _signIn(
    path: string,
    body: Record<string, any>,
    options: CaptchaOptions = {},
  ): Promise<ZenithUser> {
    let res: any;
    try {
      res = await RESTController.request("POST", path, body, captcha(options));
    } catch (e) {
      // An account with two-factor sign-in: the server waits for the second step (logInWithMfa).
      if (e instanceof ZenithError && e.code === ZenithErrorCode.MFA_REQUIRED && typeof e.data?.mfaToken === "string") {
        throw new ZenithMfaRequiredError(e.message, e.data as { mfaToken: string });
      }
      throw e;
    }
    const user = new ZenithUser(res);
    await user._saveCurrentUser();
    return user;
  }

  /**
   * The second step of a sign-in that threw {@link ZenithMfaRequiredError} (`POST /login/mfa`): its `mfaToken` and
   * the authenticator's `code`, a `recoveryCode` or a passkey (`{webauthn}`, after {@link ZenithUser.mfaPasskeyOptions}
   * when `methods` has `webauthn`). Returns the signed-in user, kept as the current user like {@link ZenithUser.logIn}.
   * A wrong code rejects with code 210 (try again with the same token); an expired or spent token, or 5 wrong codes,
   * with code 101 (start again with `logIn`).
   */
  public static async logInWithMfa(mfaToken: string, factor: ZenithMfaLoginFactor): Promise<ZenithUser> {
    const proof = factor && "webauthn" in factor && factor.webauthn
      ? { webauthn: ZenithUser._assertion(factor.webauthn) }
      : ZenithUser._factor(factor as ZenithMfaFactor);
    const res = await RESTController.request("POST", "/login/mfa", { mfaToken, ...proof });
    const user = new ZenithUser(res);
    await user._saveCurrentUser();
    return user;
  }

  // ─── Passkeys ─────────────────────────────────────────────────────────────
  //
  // Sign-in without a password: passkeyLoginOptions() → navigator.credentials.get({publicKey: options}) →
  // logInWithPasskey({ceremony, response}). A passkey as the second step: logIn() throws ZenithMfaRequiredError with
  // `webauthn` in `methods` → mfaPasskeyOptions(mfaToken) → navigator.credentials.get() → logInWithMfa(mfaToken,
  // {webauthn: {ceremony, response}}). Adding one (signed in): passkeyRegisterOptions() →
  // navigator.credentials.create({publicKey: options}) → registerPasskey({ceremony, response}, name). The server
  // answers 501 when it has no passkeys configured.

  /**
   * Options for a passkey sign-in (`POST /login/passkey/options`). They name no account: the browser offers the
   * passkeys it has for the site.
   */
  public static async passkeyLoginOptions(): Promise<ZenithPasskeyOptions> {
    return await RESTController.request("POST", "/login/passkey/options", {});
  }

  /**
   * Signs in with a passkey (`POST /login/passkey`): the ceremony of {@link ZenithUser.passkeyLoginOptions} and
   * the browser's answer. It counts as a second factor. Any refused passkey is code 101; an expired or spent
   * ceremony, code 142 (ask for new options).
   */
  public static async logInWithPasskey(assertion: ZenithPasskeyAssertion): Promise<ZenithUser> {
    return await ZenithUser._signIn("/login/passkey", ZenithUser._assertion(assertion));
  }

  /** Options for the passkey of a sign-in's second step (`POST /login/mfa/webauthn/options`). */
  public static async mfaPasskeyOptions(mfaToken: string): Promise<ZenithPasskeyOptions> {
    return await RESTController.request("POST", "/login/mfa/webauthn/options", { mfaToken });
  }

  /** The signed-in user's passkeys (`GET /account/passkeys`). */
  public static async passkeys(): Promise<ZenithPasskey[]> {
    const res = await RESTController.request("GET", "/account/passkeys");
    return Array.isArray(res?.results) ? res.results : [];
  }

  /**
   * Options to add a passkey to the signed-in user (`POST /account/passkeys/register/options`). Like
   * {@link ZenithUser.registerPasskey}, it needs a recent sign-in: an older session gets code 210 with
   * `reason: "reauth_required"`.
   */
  public static async passkeyRegisterOptions(): Promise<ZenithPasskeyOptions> {
    return await RESTController.request("POST", "/account/passkeys/register/options", {});
  }

  /** Adds the passkey the browser created (`POST /account/passkeys/register/verify`), with an optional name. */
  public static async registerPasskey(assertion: ZenithPasskeyAssertion, name?: string): Promise<ZenithPasskey> {
    const res = await RESTController.request("POST", "/account/passkeys/register/verify", {
      ...ZenithUser._assertion(assertion),
      ...(name ? { name } : {}),
    });
    return res?.passkey;
  }

  /** Renames one of the signed-in user's passkeys (`PUT /account/passkeys/:id`), 1 to 64 characters. */
  public static async renamePasskey(id: string, name: string): Promise<void> {
    await RESTController.request("PUT", `/account/passkeys/${encodeURIComponent(id)}`, { name });
  }

  /**
   * Deletes one of the signed-in user's passkeys (`DELETE /account/passkeys/:id`). The account's only way in is
   * refused with code 119.
   */
  public static async deletePasskey(id: string): Promise<void> {
    await RESTController.request("DELETE", `/account/passkeys/${encodeURIComponent(id)}`);
  }

  private static _assertion(a: ZenithPasskeyAssertion): ZenithPasskeyAssertion {
    if (!a || typeof a.ceremony !== "string" || !a.ceremony || !a.response || typeof a.response !== "object") {
      throw new ZenithError(ZenithErrorCode.VALIDATION_ERROR, "Pass the options' ceremony and the passkey's response.");
    }
    return { ceremony: a.ceremony, response: a.response };
  }

  // ─── Two-factor sign-in (TOTP) of the signed-in user ──────────────────────

  /** Whether two-factor sign-in is on for the signed-in user, and whether the server requires it (`GET /account/mfa`). */
  public static async mfaStatus(): Promise<ZenithMfaStatus> {
    return await RESTController.request("GET", "/account/mfa");
  }

  /**
   * Starts turning on two-factor sign-in (`POST /account/mfa/totp/enroll`): show `otpauthUri` as a QR code (or
   * `secret` to type in) for the authenticator app, then call {@link ZenithUser.confirmTotp} with its first code.
   */
  public static async enrollTotp(): Promise<{ secret: string; otpauthUri: string }> {
    return await RESTController.request("POST", "/account/mfa/totp/enroll", {});
  }

  /**
   * Confirms it with the app's first code (`POST /account/mfa/totp/confirm`). Returns 10 recovery codes: show them
   * once and ask the user to keep them. This session does not count as signed in with a second factor: sign in again
   * if the server requires it ({@link ZenithUser.mfaSetupRequired}).
   */
  public static async confirmTotp(code: string): Promise<{ recoveryCodes: string[] }> {
    return await RESTController.request("POST", "/account/mfa/totp/confirm", { code });
  }

  /** New recovery codes (`POST /account/mfa/recovery`); the old ones stop working. Needs a current code. */
  public static async regenerateRecoveryCodes(factor: ZenithMfaFactor): Promise<{ recoveryCodes: string[] }> {
    return await RESTController.request("POST", "/account/mfa/recovery", ZenithUser._factor(factor));
  }

  /**
   * Turns two-factor sign-in off (`POST /account/mfa/disable`). Needs a current code or a recovery code. A user the
   * server requires it of gets code 119.
   */
  public static async disableMfa(factor: ZenithMfaFactor): Promise<{ disabled: boolean }> {
    return await RESTController.request("POST", "/account/mfa/disable", ZenithUser._factor(factor));
  }

  // ─── Sessions of the signed-in user ───────────────────────────────────────

  /**
   * The live sessions of the signed-in user's account, newest first, the current one marked (`GET /account/sessions`).
   * The server answers 501 when it has no session management configured.
   */
  public static async sessions(): Promise<ZenithSessionInfo[]> {
    const res = await RESTController.request("GET", "/account/sessions");
    return Array.isArray(res?.results) ? res.results : [];
  }

  /**
   * Ends one session of the signed-in user and those handed off from it (`DELETE /account/sessions/:sid`). A `sid`
   * that is not one of the account's live sessions is code 101. Ending the current one signs this client out on the
   * server: call {@link ZenithUser.logOut} too.
   */
  public static async revokeSession(sid: string): Promise<{ revoked: number }> {
    return await RESTController.request("DELETE", `/account/sessions/${encodeURIComponent(sid)}`);
  }

  /** Ends every other session of the signed-in user, keeping this one (`POST /account/sessions/revoke-others`). */
  public static async revokeOtherSessions(): Promise<{ revoked: number }> {
    return await RESTController.request("POST", "/account/sessions/revoke-others", {});
  }

  private static _factor(factor: ZenithMfaFactor): { code: string } | { recoveryCode: string } {
    if (factor && typeof factor.recoveryCode === "string" && factor.recoveryCode) return { recoveryCode: factor.recoveryCode };
    if (factor && typeof factor.code === "string" && factor.code) return { code: factor.code };
    throw new ZenithError(ZenithErrorCode.VALIDATION_ERROR, "Pass the authenticator's code or a recovery code.");
  }

  // Local memory cache for the current user
  private static _currentUser: ZenithUser | null = null;

  static {
    // The session changed under this tab (a 209, its expiry, another tab): the cached user no longer holds, and
    // currentAsync() reads storage again.
    Zenith.onSessionChange((reason) => {
      if (reason !== "signin") ZenithUser._currentUser = null;
    });
  }

  /**
   * Internal method to persist the current user and their session token locally.
   */
  private async _saveCurrentUser(): Promise<void> {
    ZenithUser._currentUser = this;
    const { ZenithStorage } = await import('../core/StorageController.js');
    const { password: _password, sessionToken: _token, ...stored } = this.toJSON();
    // The user first: other tabs that hear of the new token read it at once.
    await ZenithStorage.setItem(Zenith.userKey(), JSON.stringify(stored));
    if (this.sessionToken) {
      await Zenith.setSessionTokenAsync(this.sessionToken);
    }
  }

  /**
   * Synchronously returns the currently cached user from memory.
   * Note: This may be null on first load until currentAsync() or initialize hydration completes.
   */
  public static current(): ZenithUser | null {
    return ZenithUser._currentUser;
  }

  /**
   * Asynchronously retrieves the current user from the StorageController.
   * If found, caches it in memory. Does NOT make a network request: check it with fetchCurrent().
   * A stored user without a stored session token is stale and is dropped.
   */
  public static async currentAsync(): Promise<ZenithUser | null> {
    if (ZenithUser._currentUser) return ZenithUser._currentUser;

    const { ZenithStorage } = await import('../core/StorageController.js');
    // A cookie session has no stored token: after a reload it renews one from its cookie.
    const token = Zenith.usesCookieSession
      ? await Zenith.ensureSession()
      : Zenith.sessionToken ?? (await ZenithStorage.getItem(Zenith.tokenKey())) ?? undefined;
    const stored = await ZenithStorage.getItem(Zenith.userKey());
    if (!stored) return null;
    // Without a connection a cookie session cannot renew its token: the user is still signed in.
    if (!token && !(Zenith.usesCookieSession && await (await Zenith.cookieSession()).maybeActive())) {
      await ZenithStorage.removeItem(Zenith.userKey());
      return null;
    }
    try {
      const user = new ZenithUser(JSON.parse(stored));
      if (token) user._hydrate({ sessionToken: token });
      if (token && !Zenith.sessionToken) Zenith.getContext().sessionToken = token;
      ZenithUser._currentUser = user;
      return user;
    } catch {
      // Corrupted storage
      await ZenithStorage.removeItem(Zenith.userKey());
      return null;
    }
  }

  /**
   * Fetches the user from the server using the current session token to validate it,
   * updates the local cache, and returns it.
   * Returns null when there is no session or the server ended it (209: the SDK has already dropped it). Any other
   * failure (offline, a 5xx) throws and keeps the session.
   */
  public static async fetchCurrent(): Promise<ZenithUser | null> {
    const token = Zenith.sessionToken;
    if (!token) return null;
    try {
      const res = await RESTController.request("GET", "/users/me");
      const user = new ZenithUser(res);
      user._hydrate({ sessionToken: token });
      await user._saveCurrentUser();
      return user;
    } catch (e) {
      if (e instanceof ZenithError && e.code === ZenithErrorCode.INVALID_SESSION_TOKEN) return null;
      throw e;
    }
  }

  /**
   * The session the SDK is using, from `GET /sessions/me`: when it expires, whether it is restricted, how it was
   * made. Null when there is no session or the server ended it (209). Never returns the token.
   */
  public static async currentSession(): Promise<ZenithCurrentSession | null> {
    if (!Zenith.sessionToken) return null;
    try {
      const res = await RESTController.request("GET", "/sessions/me");
      const iso = res?.expiresAt?.iso ?? res?.expiresAt;
      const expiresAt = typeof iso === "string" && !isNaN(new Date(iso).getTime()) ? new Date(iso) : null;
      return {
        objectId: typeof res?.objectId === "string" ? res.objectId : null,
        expiresAt,
        restricted: res?.restricted === true,
        mfa: res?.mfa === true,
        createdWith: res?.createdWith ?? null,
        installationId: typeof res?.installationId === "string" ? res.installationId : null,
      };
    } catch (e) {
      if (e instanceof ZenithError && e.code === ZenithErrorCode.INVALID_SESSION_TOKEN) return null;
      throw e;
    }
  }

  /**
   * Authenticates as a user by their session token directly.
   * Useful for server-side authentication flows.
   */
  public static async become(sessionToken: string): Promise<ZenithUser> {
    const res = await RESTController.request("GET", "/users/me", undefined, { sessionToken });
    const user = new ZenithUser(res);
    user._hydrate({ sessionToken });
    await user._saveCurrentUser();
    return user;
  }

  /**
   * Logs out the current user and clears the local session and storage, in every tab of the app.
   */
  public static async logOut(): Promise<void> {
    try {
      // A cookie session ends with its cookie (POST /session/logout), which also removes it.
      if (Zenith.usesCookieSession) await (await Zenith.cookieSession()).logOut();
      else if (Zenith.sessionToken) await RESTController.request("POST", "/logout");
    } catch(e) {
      // Ignore network errors on logout
    } finally {
      ZenithUser._currentUser = null;
      await Zenith.endSession("signout");
    }
  }

  /**
   * Runs `action`; if the server answers that it needs a recent sign-in ({@link ZenithReauthRequiredError}: code 210,
   * `reason: "reauth_required"`, from an account route or a Cloud Code function that calls
   * `Zen.Auth.requireRecentAuth`), calls `reauthenticate` (sign the user in again: password, passkey or second
   * factor) and runs `action` once more with the new session. Any other error, or a second refusal, is thrown.
   *
   * @example
   * await ZenithUser.withRecentAuth(
   *   () => ZenithCloud.run("approveProdRun", { runId }),
   *   () => askPasswordAndLogIn(),
   * );
   */
  public static async withRecentAuth<T>(
    action: () => Promise<T>,
    reauthenticate: (error: ZenithReauthRequiredError) => Promise<unknown>,
  ): Promise<T> {
    try {
      return await action();
    } catch (e) {
      if (!(e instanceof ZenithReauthRequiredError)) throw e;
      await reauthenticate(e);
      return await action();
    }
  }

  // ─── Password Management ──────────────────────────────────────────────────

  /**
   * Sends a password reset email to the given address.
   * Silent success even if email doesn't exist (prevents enumeration).
   */
  public static async requestPasswordReset(email: string, options: CaptchaOptions = {}): Promise<void> {
    await RESTController.request("POST", "/requestPasswordReset", { email }, captcha(options));
  }

  /**
   * Asks the server to send the verification email again (`POST /verificationEmailRequest`).
   * Silent success whatever the address. The server answers 501 until its account e-mails are configured.
   */
  public static async requestEmailVerification(email: string, options: CaptchaOptions = {}): Promise<void> {
    await RESTController.request("POST", "/verificationEmailRequest", { email }, captcha(options));
  }

  /**
   * Sets a new password with the code of the reset link (`POST /account/resetPassword`). The page the link
   * opens reads `token` and `email` from its URL. Every session of the account ends, this device's too.
   */
  public static async resetPassword(email: string, token: string, password: string): Promise<void> {
    await RESTController.request("POST", "/account/resetPassword", { email, token, password });
  }

  /**
   * Verifies the e-mail with the code of the verification link (`POST /account/verifyEmail`).
   * The one-argument form (a token without the e-mail) is not supported: it rejects at once with
   * `ZenithError` code `COMMAND_UNAVAILABLE` (108) and sends nothing.
   */
  public static async verifyEmail(email: string, token: string): Promise<void>;
  /** @deprecated The server needs the e-mail too: use `verifyEmail(email, token)`. */
  public static async verifyEmail(token: string): Promise<void>;
  public static async verifyEmail(email: string, token?: string): Promise<void> {
    if (token === undefined) {
      throw new ZenithError(
        ZenithErrorCode.COMMAND_UNAVAILABLE,
        "ZenithUser.verifyEmail(token) is not supported by the Zenith server: call verifyEmail(email, token).",
      );
    }
    await RESTController.request("POST", "/account/verifyEmail", { email, token });
    const me = ZenithUser._currentUser;
    if (me && me.email === email.trim().toLowerCase()) {
      me._forget("verifyBy"); // confirmed: no deadline any more
      await ZenithUser._updateCurrent({ emailVerified: true });
    }
  }

  /**
   * Changes the signed-in user's password (`POST /account/password`). This session stays; every other
   * session of the account ends.
   */
  public static async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await RESTController.request("POST", "/account/password", { currentPassword, password: newPassword });
  }

  /**
   * Changes the signed-in user's e-mail (`POST /account/email`); the current password proves it is the owner.
   * The new address starts unverified and gets a verification link; the old one gets a notice.
   */
  public static async changeEmail(
    email: string,
    currentPassword: string,
  ): Promise<{ email: string; emailVerified: boolean }> {
    const res = await RESTController.request("POST", "/account/email", { email, currentPassword });
    await ZenithUser._updateCurrent({ email: res.email, emailVerified: res.emailVerified });
    return res;
  }

  /** Changes the signed-in user's username (`POST /account/username`); it also ends {@link usernameRequired}. */
  public static async changeUsername(username: string): Promise<{ username: string }> {
    const res = await RESTController.request("POST", "/account/username", { username });
    await ZenithUser._updateCurrent({ username: res.username, usernameRequired: undefined, usernameSuggestion: undefined });
    return res;
  }

  /**
   * Whether a username is free, before signing up (`POST /account/username/check`, no session needed). A name that
   * {@link validateUsername} already refuses is not sent: it rejects with code 142 and `data.reason`, as the server
   * does. `username` is the form the server would store. The server limits it to 30 checks a minute per address.
   */
  public static async checkUsername(username: string): Promise<{ available: boolean; username: string }> {
    const local = validateUsername(username);
    if (!local.ok) {
      throw new ZenithError(ZenithErrorCode.VALIDATION_ERROR, `Invalid username (${local.error}).`, { reason: local.error });
    }
    return await RESTController.request("POST", "/account/username/check", { username: local.display });
  }

  /** Keeps the cached current user in step with a change the server confirmed. */
  private static async _updateCurrent(fields: Record<string, any>): Promise<void> {
    const me = ZenithUser._currentUser;
    if (!me) return;
    for (const key in fields) me._forget(key);
    me._hydrate(fields);
    await me._saveCurrentUser();
  }

  // ─── Session handoff between webs ─────────────────────────────────────────

  /**
   * The receiving web's first step: a `codeVerifier` it keeps (32 random bytes, base64url) and its S256
   * `codeChallenge`, which it sends to the web where the user is signed in. Only the holder of the verifier can
   * redeem the code issued for that challenge, so nobody can sign this web into their own account (login CSRF).
   */
  public static async createHandoffVerifier(): Promise<{ codeVerifier: string; codeChallenge: string }> {
    const codeVerifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
    return { codeVerifier, codeChallenge: base64Url(new Uint8Array(digest)) };
  }

  /**
   * On the web where the user is signed in: a one-time code for the receiving web that sent `codeChallenge`
   * (`POST /account/handoff`), valid 60 s, single use. Only answer requests from origins you trust (check
   * `event.origin`), and send the code back only to that origin with the request's `state`. Never put it in a URL
   * the server logs.
   *
   * Pass `app` (the id of a micro-app declared on the server) when the receiving web is that app: the session it
   * gets is limited to the app's functions and routes and cannot hand off again. A panel that opens micro-apps should
   * always pass it. An unknown app rejects with code 142. Such a session may also use LiveQuery, but only for the
   * classes the app declares (`Zen.Apps.define({ classes })`); any other class answers 119.
   *
   * From a cookie session (`persist: "cookie"`), the session the code gives is tied to it: it ends when this one
   * ends (log out, revocation, expiry). From a token session it stays independent.
   */
  public static async handoff(
    codeChallenge: string,
    options: { app?: string } = {},
  ): Promise<{ code: string; expiresIn: number }> {
    return await RESTController.request("POST", "/account/handoff", {
      codeChallenge,
      codeChallengeMethod: "S256",
      ...(options.app !== undefined ? { app: options.app } : {}),
    });
  }

  /**
   * On the receiving web: redeems a code it asked for, with the verifier from
   * {@link ZenithUser.createHandoffVerifier} (`POST /account/handoff/redeem`). A new session of its own for the same
   * user, kept as the current user like {@link ZenithUser.logIn}. Redeem only codes that answer your own request:
   * check the message's origin and your `state` first. If the code named a micro-app, the user's
   * {@link ZenithUser.sessionApp} says which.
   */
  public static async redeemHandoff(code: string, codeVerifier: string): Promise<ZenithUser> {
    const res = await RESTController.request("POST", "/account/handoff/redeem", { code, codeVerifier });
    const user = new ZenithUser(res);
    await user._saveCurrentUser();
    return user;
  }

  // ─── Sign-in providers (Parse's authData) ─────────────────────────────────

  /**
   * Links a provider to the signed-in user (Parse's `linkWith`): `PUT /users/<id>` with
   * `authData: {[provider]: authData}`, the same proof {@link ZenithUser.logInWith} takes. The user can then sign in
   * with it. An identity already linked to another account is code 208. It needs a recent sign-in (10 minutes by
   * default): an older session gets code 210 with `reason: "reauth_required"`; sign in again and retry. Returns the
   * current user.
   */
  public static async linkWith(provider: string, authData: Record<string, any>): Promise<ZenithUser> {
    return await ZenithUser._writeAuthData(provider, authData);
  }

  /**
   * Unlinks a provider from the signed-in user (Parse's `_unlinkFrom`): `authData: {[provider]: null}`. The account's
   * only way in is refused with code 119.
   */
  public static async unlinkFrom(provider: string): Promise<ZenithUser> {
    return await ZenithUser._writeAuthData(provider, null);
  }

  /** The providers linked to the signed-in user (`GET /account/socials`). */
  public static async socials(): Promise<ZenithSocialIdentity[]> {
    const res = await RESTController.request("GET", "/account/socials");
    return Array.isArray(res?.results) ? res.results : [];
  }

  private static async _writeAuthData(provider: string, authData: Record<string, any> | null): Promise<ZenithUser> {
    const me = ZenithUser._currentUser ?? await ZenithUser.currentAsync();
    const id = me?.id ?? me?.get("objectId");
    if (!me || !id) {
      throw new ZenithError(ZenithErrorCode.INVALID_SESSION_TOKEN, "Sign in before linking a provider.");
    }
    await RESTController.request("PUT", `/users/${encodeURIComponent(id)}`, { authData: { [provider]: authData } });
    return me;
  }
}

/** base64url without padding (RFC 4648 §5), as PKCE uses. */
function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
