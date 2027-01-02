/**
 * @module @zenith/traits/auth/account-flows
 *
 * The account flows engine-auth's OAuth endpoints do not cover, on top of its local account API (account-client.ts):
 *
 * - **Password reset**: `requestPasswordReset(email)` mails a link with a one-time code; `resetPassword` redeems it
 *   with the new password. engine-auth keeps only the code's hash, expires it (15 min), counts wrong attempts and
 *   ends every session of the account on success; Zenith ends its `_Session` rows too.
 * - **E-mail verification**: `requestVerification(email)` mails a link; `verifyEmail` redeems it and sets
 *   `_User.emailVerified`.
 * - **Changing the sign-in data** of the signed-in user: password (the current one is required; every other session
 *   ends), e-mail (the current password is required; the new one starts unverified and gets a verification mail, the
 *   old one a notice) and username.
 *
 * Never reveals whether an address has an account: requests answer the same either way. Requests are limited per
 * address and per client IP here, on top of engine-auth's one code a minute. Codes are 32 random bytes; they travel
 * only in the mailed link.
 */
import { limitAddressOf } from "../../core/net.ts";
import type { EmailAdapter } from "../../adapters/email/types.ts";
import { randomBytes, sha256Hex, toBase64Url } from "../../core/crypto.ts";
import type { RateLimitStore } from "../../security/rate-limit-store.ts";
import { type AccountApi, AccountApiError, type AccountView } from "./account-client.ts";
import {
  type AuthCrud,
  breachedPassword,
  P,
  ParseError,
  USERNAME_REFUSALS,
  usernameRefusal,
} from "./engine-auth.ts";

const USERS = "_User";
/** How long the link of an account somebody else made lasts: what engine-auth takes at most. */
const INVITE_MS = 7 * 86_400_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Where the mailed links point: the app's pages, with `{token}` and `{email}` filled in (URL-encoded). */
export interface AccountLinks {
  /** e.g. `https://www.zucca.dev/_/acceso/restablecer?token={token}&email={email}` */
  readonly resetPassword: string;
  /** e.g. `https://www.zucca.dev/_/acceso/verificar?token={token}&email={email}` */
  readonly verifyEmail: string;
}

export interface AccountFlowsOptions {
  readonly api: AccountApi;
  readonly db: AuthCrud;
  readonly mail: EmailAdapter;
  readonly links: AccountLinks;
  /** Shown in the mails. */
  readonly appName: string;
  /** engine-auth does not check it when a reset code sets the password: Zenith does. Default 15, as its own. */
  readonly passwordMinLength?: number;
  /** Ends the user's Zenith sessions (`_Session`), but `keepToken`'s. */
  readonly endSessions: (userId: string, keepToken?: string) => Promise<void>;
  readonly now?: () => number;
  /** Where the attempts of every replica count. Without it, each replica counts its own. */
  readonly limits?: SharedLimits;
  readonly log?: (msg: string) => void;
}

/** The store of the ratelimit piece, asked on each attempt: the boot sets it after these classes are made. */
export type SharedLimits = () => RateLimitStore | undefined;

/**
 * Attempts per key: a sliding window in this process and, when the ratelimit piece counts in MongoDB, a fixed window
 * shared by every replica too. While MongoDB does not answer, only the first one limits. The keys are addresses,
 * e-mails and user ids: the shared store gets their hash.
 */
export class Limiter {
  #hits = new Map<string, number[]>();
  constructor(
    readonly name: string,
    readonly max: number,
    readonly windowMs: number,
    readonly now: () => number,
    readonly shared?: SharedLimits,
  ) {}

  async #of(key: string): Promise<{ store: RateLimitStore; id: string } | null> {
    const store = this.shared?.();
    if (!store || store.kind === "memory") return null;
    return { store, id: `try:${this.name}:${(await sha256Hex(key)).slice(0, 32)}` };
  }

  /** Whether `key` has used up the window, without counting. */
  async full(key: string): Promise<boolean> {
    const t = this.now();
    if ((this.#hits.get(key) ?? []).filter((x) => t - x < this.windowMs).length >= this.max) {
      return true;
    }
    const s = await this.#of(key);
    return !!s && await s.store.peek(s.id, this.windowMs, t) >= this.max;
  }
  /** Counts one; false when over the limit. */
  async take(key: string): Promise<boolean> {
    const t = this.now();
    if (!this.#takeHere(key, t)) return false;
    const s = await this.#of(key);
    return !s || await s.store.hit(s.id, this.windowMs, t) <= this.max;
  }
  #takeHere(key: string, t: number): boolean {
    const recent = (this.#hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.max) {
      this.#hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.#hits.set(key, recent);
    if (this.#hits.size > 10_000) {
      for (const [k, v] of this.#hits) {
        if (!v.some((x) => t - x < this.windowMs)) this.#hits.delete(k);
      }
    }
    return true;
  }
}

const limited = () =>
  new ParseError(P.REQUEST_LIMIT_EXCEEDED, "Too many requests; try again later.", 429);

export class AccountFlows {
  readonly #o: AccountFlowsOptions & {
    passwordMinLength: number;
    now: () => number;
    log: (m: string) => void;
  };
  // Mails per address and per IP; redemptions per address and per IP (codes also count wrong tries in engine-auth).
  readonly #mailByEmail: Limiter;
  readonly #mailByIp: Limiter;
  readonly #redeemByEmail: Limiter;
  readonly #redeemByIp: Limiter;
  readonly #changeByUser: Limiter;

  constructor(o: AccountFlowsOptions) {
    const now = o.now ?? (() => Date.now());
    this.#o = {
      ...o,
      passwordMinLength: o.passwordMinLength ?? 15,
      now,
      log: o.log ?? console.warn,
    };
    this.#mailByEmail = new Limiter("mail-email", 3, 60 * 60_000, now, o.limits);
    this.#mailByIp = new Limiter("mail-ip", 10, 60 * 60_000, now, o.limits);
    this.#redeemByEmail = new Limiter("redeem-email", 10, 15 * 60_000, now, o.limits);
    this.#redeemByIp = new Limiter("redeem-ip", 30, 15 * 60_000, now, o.limits);
    this.#changeByUser = new Limiter("account-change", 10, 15 * 60_000, now, o.limits);
  }

  /** Parse `POST /requestPasswordReset {email}`: the same `{}` whether the address has an account or not. */
  async requestPasswordReset(
    body: Record<string, unknown>,
    ip: string,
  ): Promise<Record<string, never>> {
    const email = emailOf(body.email);
    await this.#mailCode(email, ip, "reset");
    return {};
  }

  /** `POST /account/resetPassword {email, token, password}`: the code of the mailed link and the new password. */
  async resetPassword(body: Record<string, unknown>, ip: string): Promise<{ ok: true }> {
    const email = emailOf(body.email);
    const code = this.#code(body.token);
    const password = this.#password(body.password);
    await this.#redeemLimit(email, ip);
    const account = await this.#call(() =>
      this.#o.api.codeRedeem({ email, purpose: "reset", code, password })
    );
    // engine-auth ended its sessions (the refresh tokens): end Zenith's handles too, and the address is proven.
    await this.#o.endSessions(account.id);
    await this.#setProfile(account.id, { emailVerified: true });
    return { ok: true };
  }

  /** Parse `POST /verificationEmailRequest {email}`: the same `{}` whatever the address. */
  async requestVerification(
    body: Record<string, unknown>,
    ip: string,
  ): Promise<Record<string, never>> {
    const email = emailOf(body.email);
    await this.#mailCode(email, ip, "verify");
    return {};
  }

  /** `POST /account/verifyEmail {email, token}`. */
  async verifyEmail(body: Record<string, unknown>, ip: string): Promise<{ ok: true }> {
    const email = emailOf(body.email);
    const code = this.#code(body.token);
    await this.#redeemLimit(email, ip);
    const account = await this.#call(() =>
      this.#o.api.codeRedeem({ email, purpose: "verify", code })
    );
    await this.#setProfile(account.id, { emailVerified: true });
    return { ok: true };
  }

  /**
   * `POST /account/password {currentPassword, password}`: keeps the caller's session (its handle here, its
   * engine-auth session `keepSid` there) and ends the others.
   */
  async changePassword(
    userId: string,
    body: Record<string, unknown>,
    keep: { token: string; sid?: string },
  ): Promise<{ ok: true }> {
    if (!await this.#changeByUser.take(userId)) throw limited();
    const current = this.#required(body.currentPassword, "currentPassword");
    const password = this.#password(body.password);
    if (password === current) {
      throw new ParseError(
        P.VALIDATION_ERROR,
        "The new password must differ from the current one.",
        400,
        "password_unchanged",
      );
    }
    await this.#call(() =>
      this.#o.api.setPassword({
        userId,
        current,
        password,
        ...(keep.sid ? { keepSid: keep.sid } : {}),
      })
    );
    await this.#o.endSessions(userId, keep.token);
    const profile = await this.#o.db.findOne(USERS, { where: { objectId: userId } });
    const email = typeof profile?.email === "string" ? profile.email : undefined;
    if (email) {
      await this.#notice(
        email,
        "Tu contraseña ha cambiado",
        "La contraseña de tu cuenta acaba de cambiar.",
      );
    }
    return { ok: true };
  }

  /**
   * `POST /account/email {email, currentPassword}`: the new address starts unverified and gets a verification link;
   * the old one gets a notice, so a taken-over session cannot move the account away silently.
   */
  async changeEmail(userId: string, body: Record<string, unknown>, ip: string) {
    if (!await this.#changeByUser.take(userId)) throw limited();
    const email = emailOf(body.email);
    const current = this.#required(body.currentPassword, "currentPassword");
    // The current password proves it is the owner, not just someone holding a session.
    await this.#call(() => this.#o.api.checkPassword({ userId, password: current }));
    // The old address as a value, read before anything changes (a cached profile object would change with it).
    const before = await this.#o.db.findOne(USERS, { where: { objectId: userId } });
    const old = typeof before?.email === "string" ? before.email : undefined;
    const account = await this.#call(() => this.#o.api.update({ userId, email }));
    await this.#setProfile(userId, { email, emailVerified: false });
    await this.#mailCode(email, ip, "verify", true);
    if (old && old !== email) {
      await this.#notice(
        old,
        "El correo de tu cuenta ha cambiado",
        `El correo de tu cuenta ha pasado a ser ${email}. Si no has sido tú, responde a este mensaje.`,
      );
    }
    return { email: account.email ?? email, emailVerified: false };
  }

  /**
   * `POST /account/username {username}`. engine-auth (0.1.14+: RFC 8265 PRECIS, 3 to 64 letters, marks, digits, `.`,
   * `_` or `-`, one alphabet) decides whether the name is valid; the profile keeps the form it stored.
   */
  async changeUsername(userId: string, body: Record<string, unknown>) {
    if (!await this.#changeByUser.take(userId)) throw limited();
    const username = typeof body.username === "string" ? body.username.trim() : "";
    if (!username) throw new ParseError(P.USERNAME_MISSING, "username is required.");
    // Only a bound on what is sent: 64 code points can take up to 4 bytes each, and NFC may grow a name a little.
    if (username.length > 512) throw usernameRefusal("username_length");
    const account = await this.#call(() => this.#o.api.update({ userId, username }));
    const stored = account.username ?? username;
    await this.#setProfile(userId, { username: stored });
    return { username: stored };
  }

  /**
   * Mails whoever got an account made for them the link to set their password: one use, for a week or until engine-auth
   * deletes the account for not confirming its address (`verifyBy`), whichever comes first.
   */
  async invite(account: AccountView): Promise<void> {
    const email = emailOf(account.email);
    if (!await this.#mailByEmail.take(`invite:${email}`)) throw limited();
    const code = toBase64Url(randomBytes(32));
    const now = this.#o.now();
    const until = Math.min(
      now + INVITE_MS,
      account.verifyBy ? Date.parse(account.verifyBy) || Infinity : Infinity,
    );
    const ttlS = Math.max(60, Math.floor((until - now) / 1000));
    const { issued } = await this.#call(() =>
      this.#o.api.codeIssue({ email, purpose: "reset", code, ttlS })
    );
    if (!issued) throw accountError(new AccountApiError("account_disabled", ""), this.#o.log);
    const link = this.#link("reset", code, email);
    const day = new Date(until).toISOString().slice(0, 16).replace("T", " ");
    try {
      await this.#o.mail.sendMail({
        to: email,
        subject: `${this.#o.appName}: tienes una cuenta`,
        text:
          `Te han creado una cuenta en ${this.#o.appName} con este correo.\n\nElige tu contraseña aquí: ${link}\n\n` +
          `El enlace vale una vez, hasta el ${day} (UTC). Si no esperabas este mensaje, no hagas nada.`,
      });
    } catch (e) {
      this.#o.log(`[account] invitation mail failed: ${(e as Error)?.message ?? e}`);
      throw notSent();
    }
  }

  #link(purpose: "reset" | "verify", code: string, email: string): string {
    return (purpose === "reset" ? this.#o.links.resetPassword : this.#o.links.verifyEmail)
      .replaceAll("{token}", encodeURIComponent(code))
      .replaceAll("{email}", encodeURIComponent(email));
  }

  // ── helpers ───────────────────────────────────────────────────────────────

  async #mailCode(email: string, ip: string, purpose: "reset" | "verify", own = false) {
    if (
      !await this.#mailByIp.take(limitAddressOf(ip)) ||
      !await this.#mailByEmail.take(`${purpose}:${email}`)
    ) {
      throw limited();
    }
    const code = toBase64Url(randomBytes(32));
    let issued: { issued: boolean; user?: AccountView };
    try {
      issued = await this.#o.api.codeIssue({ email, purpose, code });
    } catch (e) {
      // engine-auth's one-code-a-minute: answer as if sent (the previous mail is still valid), never reveal more.
      if (e instanceof AccountApiError && e.code === "rate_limited") return;
      throw accountError(e, this.#o.log);
    }
    if (!issued.issued) return; // no such account (or disabled): the same answer, no mail
    if (purpose === "verify" && issued.user?.emailVerified && issued.user.email === email) return;
    const link = this.#link(purpose, code, email);
    const user = { username: issued.user?.username ?? email, email };
    try {
      if (purpose === "reset") {
        await this.#o.mail.sendPasswordResetEmail({ appName: this.#o.appName, link, user });
      } else {
        await this.#o.mail.sendVerificationEmail({ appName: this.#o.appName, link, user });
      }
    } catch (e) {
      // The code is stored but the mail failed: the caller can ask again after a minute. Never log the link.
      this.#o.log(`[account] ${purpose} mail failed: ${(e as Error)?.message ?? e}`);
      // Only an address with an account gets this far: an error for anybody who asks would tell which ones have one.
      if (own) throw notSent();
    }
  }

  /**
   * Tells the account's e-mail that a new way in was added (a provider linked, a passkey registered), so a taken-over
   * session cannot add its own silently. Best effort: a failed mail is logged, never an error.
   */
  async notifyNewWayIn(userId: string, what: string): Promise<void> {
    const profile = await this.#o.db.findOne(USERS, { where: { objectId: userId } });
    const email = typeof profile?.email === "string" ? profile.email : undefined;
    if (!email) return;
    await this.#notice(
      email,
      "Nueva forma de entrar en tu cuenta",
      `Se ha añadido a tu cuenta ${what}. Si no has sido tú, cambia tu contraseña y revisa tus sesiones.`,
    );
  }

  async #notice(to: string, subject: string, text: string) {
    try {
      await this.#o.mail.sendMail({ to, subject: `${this.#o.appName}: ${subject}`, text });
    } catch (e) {
      this.#o.log(`[account] notice mail failed: ${(e as Error)?.message ?? e}`);
    }
  }

  async #redeemLimit(email: string, ip: string) {
    if (
      !await this.#redeemByIp.take(limitAddressOf(ip)) || !await this.#redeemByEmail.take(email)
    ) throw limited();
  }

  async #setProfile(userId: string, fields: Record<string, unknown>) {
    const profile = await this.#o.db.findOne(USERS, { where: { objectId: userId } });
    if (profile) await this.#o.db.update(USERS, userId, fields);
  }

  async #call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw accountError(e, this.#o.log);
    }
  }

  #code(v: unknown): string {
    if (typeof v !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(v)) {
      throw new ParseError(
        P.VALIDATION_ERROR,
        "The link is wrong or has expired; ask for a new one.",
        400,
        "link_invalid",
      );
    }
    return v;
  }

  #password(v: unknown): string {
    if (typeof v !== "string" || !v) {
      throw new ParseError(P.PASSWORD_MISSING, "password is required.");
    }
    if ([...v].length < this.#o.passwordMinLength) {
      throw new ParseError(
        P.VALIDATION_ERROR,
        `The password needs at least ${this.#o.passwordMinLength} characters.`,
        400,
        "weak_password",
      );
    }
    if (v.length > 1024) {
      throw new ParseError(
        P.VALIDATION_ERROR,
        "The password is too long.",
        400,
        "password_too_long",
      );
    }
    return v;
  }

  #required(v: unknown, name: string): string {
    if (typeof v !== "string" || !v) {
      throw new ParseError(P.VALIDATION_ERROR, `${name} is required.`);
    }
    return v;
  }
}

/** engine-auth's refusal as a Parse error. */
export function accountError(e: unknown, log: (msg: string) => void): ParseError {
  if (e instanceof ParseError) return e;
  if (!(e instanceof AccountApiError)) return e as ParseError;
  if (USERNAME_REFUSALS.has(e.code) || e.code === "identifier_not_allowed") {
    return usernameRefusal(e.code, e.message);
  }
  switch (e.code) {
    case "bad_code":
      return new ParseError(
        P.VALIDATION_ERROR,
        "The link is wrong or has expired; ask for a new one.",
        400,
        "link_invalid",
      );
    case "invalid_credentials":
      return new ParseError(
        P.OBJECT_NOT_FOUND,
        "The current password is wrong.",
        400,
        "wrong_password",
      );
    case "not_found":
      return new ParseError(P.OBJECT_NOT_FOUND, "Account not found.", 404);
    case "email_taken":
      return new ParseError(P.EMAIL_TAKEN, "Account already exists for this email address.");
    case "username_taken":
      return new ParseError(P.USERNAME_TAKEN, "Account already exists for this username.");
    case "email_required":
      return new ParseError(P.EMAIL_MISSING, e.message);
    case "weak_password":
      if (/\(breached\)/.test(e.message)) return breachedPassword();
      return new ParseError(P.VALIDATION_ERROR, e.message, 400, "weak_password");
    case "bad_args":
    case "invalid_request":
      return new ParseError(P.VALIDATION_ERROR, e.message);
    case "rate_limited":
      return limited();
    case "account_disabled":
    case "unauthorized":
      return new ParseError(
        P.OBJECT_NOT_FOUND,
        "This account is disabled or does not exist.",
        400,
        "account_disabled",
      );
    case "not_applicable":
      return new ParseError(P.OPERATION_FORBIDDEN, e.message, 403, "not_applicable");
    // An anonymous account (Zenith accepts none): what a bad session token gets.
    case "anonymous_account":
      return new ParseError(P.INVALID_SESSION_TOKEN, "Invalid session token.", 400);
    case "unavailable":
      log(`[account] engine-auth account API unavailable: ${e.message}`);
      return new ParseError(P.CONNECTION_FAILED, "Accounts are not available right now.", 503);
    default:
      log(`[account] engine-auth refused (${e.code}): ${e.message}`);
      return new ParseError(P.INTERNAL_SERVER_ERROR, "The account could not be changed.", 500);
  }
}

/** An address, trimmed and in lower case; throws the Parse error of a bad one. */
export function emailOf(v: unknown): string {
  const email = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!email) throw new ParseError(P.EMAIL_MISSING, "you must provide an email");
  if (email.length > 254 || !EMAIL.test(email)) {
    throw new ParseError(P.INVALID_EMAIL_ADDRESS, "Invalid email address format.");
  }
  return email;
}

const notSent = () =>
  new ParseError(
    P.INTERNAL_SERVER_ERROR,
    "The e-mail could not be sent; try again later.",
    503,
    "email_not_sent",
  );
