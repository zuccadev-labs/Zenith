/**
 * @module @zenith/traits/auth/account-admin
 *
 * Other people's accounts, for whoever runs the app (`/account/users…`, master only, and `/admin/users…` with the
 * permission `accounts:manage`), on engine-auth's local account API:
 *
 * - **Create**: an account with a random password nobody knows, and a mailed link (one use, a week at most) with
 *   which its owner sets their own. Whoever creates it never sees a password nor the link.
 * - **Block**: engine-auth refuses its sign-in, whichever way, and ends its sessions; Zenith ends its own and revokes
 *   the keys its devices hold. Unblocking opens nothing by itself: the person signs in again.
 * - **Delete**: the account in engine-auth and what Zenith keeps of it ({@link forgetAccount}). It cannot be undone.
 *   Every step can be repeated, so one that failed halfway is finished by asking again.
 */
import type { AccountApi, AccountView } from "./account-client.ts";
import { accountError, type AccountFlows, emailOf } from "./account-flows.ts";
import { P, ParseError } from "./engine-auth.ts";
import type { PurgeCleanup } from "./purge-sync.ts";
import { randomBytes, toBase64Url } from "../../core/crypto.ts";

/** engine-auth's account administration (its local socket). */
export interface AccountAdminApi extends Pick<AccountApi, "codeIssue"> {
  accountView(p: { userId: string }): Promise<AccountView>;
  /** Creates a local account, whatever the sign-up mode (`account/signup`). */
  createAccount(p: { email: string; username?: string; password: string }): Promise<AccountView>;
  /** Disabling it ends its sessions (`account/set-disabled`). */
  setDisabled(p: { userId: string; disabled: boolean }): Promise<AccountView>;
  deleteAccount(p: { userId: string }): Promise<{ deleted: boolean }>;
}

/** Options of {@link AccountAdmin}. */
export interface AccountAdminOptions {
  readonly api: AccountAdminApi;
  /** The account mails; null while they are not configured (creating an account needs them). */
  readonly flows: () => Pick<AccountFlows, "invite"> | null;
  /** Creates the `_User` profile of a new account. */
  readonly createProfile: (userId: string, seed: Record<string, unknown>) => Promise<unknown>;
  /** Ends the user's Zenith sessions. */
  readonly endSessions: (userId: string) => Promise<unknown>;
  /** Revokes the keys the user's devices hold; how many. */
  readonly revokeKeys: (userId: string, reason: string) => Promise<number>;
  /** Deletes what Zenith keeps of the account. */
  readonly forget: (userId: string, keepProfile?: boolean) => Promise<PurgeCleanup>;
  readonly log?: (msg: string) => void;
}

const told = (a: AccountView) => ({
  objectId: a.id,
  email: a.email ?? null,
  emailVerified: a.emailVerified === true,
  username: a.username ?? null,
  disabled: a.disabled === true,
  provider: a.provider ?? null,
  verifyBy: a.verifyBy ?? null,
});

export class AccountAdmin {
  readonly #o: AccountAdminOptions;
  readonly #log: (msg: string) => void;
  constructor(o: AccountAdminOptions) {
    this.#o = o;
    this.#log = o.log ?? console.warn;
  }

  /** The account as engine-auth has it: what `_User` does not know (`disabled`, `provider`, `verifyBy`). */
  async view(userId: string) {
    return told(await this.#call(() => this.#o.api.accountView({ userId })));
  }

  /** `{email, username?}` → the account, and `invited`: whether the mail with the link left. */
  async create(body: Record<string, unknown>) {
    const flows = this.#mails();
    const email = emailOf(body.email);
    if (body.username !== undefined && typeof body.username !== "string") {
      throw new ParseError(P.VALIDATION_ERROR, "username must be a string.");
    }
    const username = body.username?.trim();
    const account = await this.#call(() =>
      this.#o.api.createAccount({
        email,
        ...(username ? { username } : {}),
        password: toBase64Url(randomBytes(48)),
      })
    );
    await this.#o.createProfile(account.id, {
      username: account.username ?? email,
      email,
      emailVerified: false,
    });
    let invited = true;
    try {
      await flows.invite(account);
    } catch (e) {
      // The account is there and the mail can be asked for again.
      this.#log(`[account] invitation mail not sent: ${(e as Error)?.message ?? e}`);
      invited = false;
    }
    return { ...told(account), invited };
  }

  /** Mails the link again. Only while the address is not confirmed: later, there is the forgotten password. */
  async invite(userId: string) {
    const flows = this.#mails();
    const account = await this.#call(() => this.#o.api.accountView({ userId }));
    if (account.emailVerified || account.disabled) {
      throw new ParseError(
        P.OPERATION_FORBIDDEN,
        account.disabled
          ? "The account is blocked."
          : "This person already confirmed the address: they can ask for a new password when signing in.",
        409,
        account.disabled ? "account_disabled" : "already_confirmed",
      );
    }
    await flows.invite(account);
    return { ok: true };
  }

  /** `{disabled}`: blocks the account, or opens it again. */
  async change(userId: string, body: Record<string, unknown>) {
    const disabled = body.disabled;
    if (typeof disabled !== "boolean") {
      throw new ParseError(P.VALIDATION_ERROR, "disabled must be true or false.");
    }
    const account = await this.#call(() => this.#o.api.setDisabled({ userId, disabled }));
    if (disabled) {
      await this.#o.endSessions(userId);
      await this.#o.revokeKeys(userId, "account blocked");
    }
    return told(account);
  }

  async remove(userId: string) {
    // First engine-auth's: with only the profile gone, signing in would make it again.
    const { deleted } = await this.#call(() => this.#o.api.deleteAccount({ userId }));
    await this.#o.revokeKeys(userId, "account deleted");
    const cleaned = await this.#o.forget(userId);
    if (!deleted && !cleaned.user) throw notFound();
    return { deleted: true, ...cleaned };
  }

  /** {@link remove} for whoever is deleting the `_User` itself (`DELETE /classes/_User/:objectId`). */
  async removeLogin(userId: string): Promise<void> {
    try {
      await this.#call(() => this.#o.api.deleteAccount({ userId }));
    } catch (e) {
      // Already gone, as when a deletion that stopped half way is repeated: what hangs from it goes all the same.
      if (!(e instanceof ParseError && e.status === 404)) throw e;
    }
    await this.#o.revokeKeys(userId, "account deleted");
    await this.#o.forget(userId, true);
  }

  #mails() {
    const flows = this.#o.flows();
    if (flows) return flows;
    throw new ParseError(
      P.OTHER_CAUSE,
      "Creating accounts needs the account mails (email, accountLinks).",
      501,
      "mail_not_configured",
    );
  }

  async #call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw accountError(e, this.#log);
    }
  }
}

const notFound = () => new ParseError(P.OBJECT_NOT_FOUND, "Account not found.", 404);
