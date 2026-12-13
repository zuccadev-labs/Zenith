import { Zenith } from "../core/Zenith.js";
import { RESTController } from "../rest/RESTController.js";
import { ZenithObject } from "./ZenithObject.js";
import { ZenithError, ZenithErrorCode, ZenithMfaRequiredError } from "../core/ZenithError.js";

/** The second factor of a step that needs one: the authenticator's `code` or a `recoveryCode`. */
export type ZenithMfaFactor = { code: string; recoveryCode?: never } | { recoveryCode: string; code?: never };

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

  /** Write-only. Never returned from backend. */
  public set password(val: string) { this.set("password", val); }

  // ─── Registration ─────────────────────────────────────────────────────────

  public async signUp(): Promise<this> {
    const res = await RESTController.request("POST", "/users", this.toJSON());
    // The password is sent once and never kept: before, it stayed in the attributes and was written in
    // plain text to localStorage with the current user.
    this._forget("password");
    this.set(res);
    await this._saveCurrentUser();
    return this;
  }

  // ─── Authentication ───────────────────────────────────────────────────────

  /**
   * Logs in with username and password. Returns the authenticated user.
   */
  public static async logIn(username: string, password: string): Promise<ZenithUser> {
    // POST: the server answers 405 to GET /login, and credentials must not travel in a URL.
    let res: any;
    try {
      res = await RESTController.request("POST", "/login", { username, password });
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
   * the authenticator's `code` or a `recoveryCode`. Returns the signed-in user, kept as the current user like
   * {@link ZenithUser.logIn}. A wrong code rejects with code 210 (try again with the same token); an expired or spent
   * token, or 5 wrong codes, with code 101 (start again with `logIn`).
   */
  public static async logInWithMfa(mfaToken: string, factor: ZenithMfaFactor): Promise<ZenithUser> {
    const res = await RESTController.request("POST", "/login/mfa", { mfaToken, ...ZenithUser._factor(factor) });
    const user = new ZenithUser(res);
    await user._saveCurrentUser();
    return user;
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

  private static _factor(factor: ZenithMfaFactor): { code: string } | { recoveryCode: string } {
    if (factor && typeof factor.recoveryCode === "string" && factor.recoveryCode) return { recoveryCode: factor.recoveryCode };
    if (factor && typeof factor.code === "string" && factor.code) return { code: factor.code };
    throw new ZenithError(ZenithErrorCode.VALIDATION_ERROR, "Pass the authenticator's code or a recovery code.");
  }

  // Local memory cache for the current user
  private static _currentUser: ZenithUser | null = null;

  /**
   * Internal method to persist the current user and their session token locally.
   */
  private async _saveCurrentUser(): Promise<void> {
    ZenithUser._currentUser = this;
    if (this.sessionToken) {
      await Zenith.setSessionTokenAsync(this.sessionToken);
    }
    const { ZenithStorage } = await import('../core/StorageController.js');
    const { password: _password, ...stored } = this.toJSON();
    await ZenithStorage.setItem(`Zenith/${Zenith.getConfig().appId}/currentUser`, JSON.stringify(stored));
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
   * If found, caches it in memory. Does NOT make a network request.
   */
  public static async currentAsync(): Promise<ZenithUser | null> {
    if (ZenithUser._currentUser) return ZenithUser._currentUser;
    
    const { ZenithStorage } = await import('../core/StorageController.js');
    const stored = await ZenithStorage.getItem(`Zenith/${Zenith.getConfig().appId}/currentUser`);
    if (stored) {
      try {
        const data = JSON.parse(stored);
        ZenithUser._currentUser = new ZenithUser(data);
        return ZenithUser._currentUser;
      } catch (e) {
        // Corrupted storage
        await ZenithStorage.removeItem(`Zenith/${Zenith.getConfig().appId}/currentUser`);
      }
    }
    return null;
  }

  /**
   * Fetches the user from the server using the current session token to validate it,
   * updates the local cache, and returns it.
   */
  public static async fetchCurrent(): Promise<ZenithUser | null> {
    const token = Zenith.sessionToken;
    if (!token) return null;
    try {
      const res = await RESTController.request("GET", "/users/me");
      const user = new ZenithUser(res);
      await user._saveCurrentUser();
      return user;
    } catch (e) {
      await ZenithUser.logOut();
      return null;
    }
  }

  /**
   * Authenticates as a user by their session token directly.
   * Useful for server-side authentication flows.
   */
  public static async become(sessionToken: string): Promise<ZenithUser> {
    const res = await RESTController.request("GET", "/users/me", undefined, { sessionToken });
    const user = new ZenithUser(res);
    user.set("sessionToken", sessionToken);
    await user._saveCurrentUser();
    return user;
  }

  /**
   * Logs out the current user and clears the local session and storage.
   */
  public static async logOut(): Promise<void> {
    try {
      await RESTController.request("POST", "/logout");
    } catch(e) {
      // Ignore network errors on logout
    } finally {
      ZenithUser._currentUser = null;
      await Zenith.setSessionTokenAsync(undefined);
      const { ZenithStorage } = await import('../core/StorageController.js');
      await ZenithStorage.removeItem(`Zenith/${Zenith.getConfig().appId}/currentUser`);
    }
  }

  // ─── Password Management ──────────────────────────────────────────────────

  /**
   * Sends a password reset email to the given address.
   * Silent success even if email doesn't exist (prevents enumeration).
   */
  public static async requestPasswordReset(email: string): Promise<void> {
    await RESTController.request("POST", "/requestPasswordReset", { email });
  }

  /**
   * Asks the server to send the verification email again (`POST /verificationEmailRequest`).
   * Silent success whatever the address. The server answers 501 until its account e-mails are configured.
   */
  public static async requestEmailVerification(email: string): Promise<void> {
    await RESTController.request("POST", "/verificationEmailRequest", { email });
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
      me.set("emailVerified", true);
      await me._saveCurrentUser();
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

  /** Changes the signed-in user's username (`POST /account/username`). */
  public static async changeUsername(username: string): Promise<{ username: string }> {
    const res = await RESTController.request("POST", "/account/username", { username });
    await ZenithUser._updateCurrent({ username: res.username });
    return res;
  }

  /** Keeps the cached current user in step with a change the server confirmed. */
  private static async _updateCurrent(fields: Record<string, any>): Promise<void> {
    const me = ZenithUser._currentUser;
    if (!me) return;
    me.set(fields);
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
   * always pass it. An unknown app rejects with code 142.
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

  // ─── OAuth / Third-party Auth ─────────────────────────────────────────────

  /**
   * @deprecated The Zenith server does not support it: sign-up through engine-auth does not accept
   * Parse `authData`, so the request would always fail (400, code 201). It rejects at once with
   * `ZenithError` code `COMMAND_UNAVAILABLE` (108) and sends nothing. Kept so existing code keeps
   * compiling.
   */
  public static async linkWith(
    provider: string,
    _authData: Record<string, any>
  ): Promise<ZenithUser> {
    throw new ZenithError(
      ZenithErrorCode.COMMAND_UNAVAILABLE,
      `ZenithUser.linkWith("${provider}") is not supported by the Zenith server: engine-auth sign-up does not accept authData.`,
    );
  }
}

/** base64url without padding (RFC 4648 §5), as PKCE uses. */
function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
