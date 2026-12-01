import { Zenith } from "../core/Zenith.js";
import { RESTController } from "../rest/RESTController.js";
import { ZenithObject } from "./ZenithObject.js";
import { ZenithError, ZenithErrorCode } from "../core/ZenithError.js";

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
    const res = await RESTController.request("POST", "/login", { username, password });
    const user = new ZenithUser(res);
    await user._saveCurrentUser();
    return user;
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
   * Today the server answers 501: email verification belongs to engine-auth (docs/development/10-lo-que-falta.md).
   */
  public static async requestEmailVerification(email: string): Promise<void> {
    await RESTController.request("POST", "/verificationEmailRequest", { email });
  }

  /**
   * @deprecated The Zenith server does not support it: there is no `/verifyEmail` route, and the
   * link in the verification email belongs to engine-auth, not to the client. It rejects at once
   * with `ZenithError` code `COMMAND_UNAVAILABLE` (108) and sends nothing. Kept so existing code
   * keeps compiling.
   */
  public static async verifyEmail(_token: string): Promise<void> {
    throw new ZenithError(
      ZenithErrorCode.COMMAND_UNAVAILABLE,
      "ZenithUser.verifyEmail is not supported by the Zenith server: email verification belongs to engine-auth.",
    );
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
