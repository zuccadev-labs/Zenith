/**
 * @module @zenith/traits/auth/account-identities
 *
 * An account's other ways in, kept by engine-auth (0.2.3, its account socket):
 *
 * - **Social identities** (`engineAuth.social`, `auth_oidc` 1.1.0): Parse's `authData` maps to engine-auth's social
 *   providers. `POST /users` with `authData.<provider>` signs in or up (engine-auth.ts, `/api/login/social`);
 *   `PUT /users/:objectId` with it links the identity to the caller's own account and `authData.<provider> = null`
 *   unlinks it (`account/link-social`, `account/unlink-social`); `GET /account/socials` lists them. The `authData` key
 *   is the engine-auth provider id, and only the ids listed in `engineAuth.social.providers` are taken.
 * - **Passkeys** (`engineAuth.passkeys`, `auth_webauthn` 1.0.1): the signed-in user registers, lists, renames and
 *   deletes them (`account/passkey-*`). The WebAuthn ceremonies run in the browser (`navigator.credentials`); Zenith
 *   only carries the options and the answer.
 *
 * The user id always comes from the caller's own Parse session, never from the request. Each operation first asks
 * engine-auth's `engine/status` (cached 60 s) whether it offers what is needed, and answers 501 when it does not.
 */
import {
  AccountApiError,
  type EngineCapabilities,
  type IdentitiesApi,
  type PasskeyCeremony,
  type PasskeyView,
  type SocialIdentity,
  socialProviderOf,
} from "./account-client.ts";
import { Limiter } from "./account-flows.ts";
import { engineRefusal, P, ParseError, passkeyAssertion } from "./engine-auth.ts";

/** An engine-auth provider id, as `engineAuth.social.providers` and the `authData` keys name it. */
const PROVIDER_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A passkey's id (a UUID) or its WebAuthn credential id (base64url). */
const PASSKEY_ID = /^[A-Za-z0-9_-]{1,512}$/;
/** Tokens a provider's SDK hands out: bounded, so a body cannot carry megabytes into engine-auth. */
const TOKEN_MAX = 16 * 1024;
/** At most this many providers in one `authData`. */
const AUTHDATA_MAX = 8;

const looksLikeJwt = (t: string) => t.split(".").length === 3;

/** `engineAuth.social.providers`, checked: a bad value throws, so the boot stops. */
export function socialProviderList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const list = (value as { providers?: unknown })?.providers;
  if (typeof value !== "object" || Array.isArray(value) || !Array.isArray(list)) {
    throw new Error("engineAuth.social must be { providers: [<engine-auth provider id>, …] }.");
  }
  if (list.length > 32) throw new Error("engineAuth.social.providers: at most 32.");
  for (const p of list) {
    if (typeof p !== "string" || !PROVIDER_ID.test(p) || p === "anonymous") {
      throw new Error(
        `engineAuth.social.providers: ${
          JSON.stringify(p)
        } is not a provider id (letters, digits, _ or -; never anonymous).`,
      );
    }
  }
  return [...new Set(list as string[])];
}

export interface AccountIdentitiesOptions {
  readonly api: IdentitiesApi;
  /** engine-auth's `engine/status`, cached: what it offers. */
  readonly capabilities: EngineCapabilities;
  /** `engineAuth.social.providers`; empty or absent: social sign-in off. */
  readonly social?: readonly string[];
  /** `engineAuth.passkeys`. */
  readonly passkeys?: boolean;
  readonly now?: () => number;
  readonly log?: (msg: string) => void;
}

/** One proof of an identity at its provider, from Parse's `authData.<provider>`, as engine-auth takes it. */
export interface SocialLogin {
  provider: string;
  proof: Record<string, string>;
  /** Parse's `authData.<provider>.id`, when sent: it must be the identity's subject. */
  id?: string;
}

const notConfigured = (what: string, setting: string) =>
  new ParseError(P.OTHER_CAUSE, `${what} are not configured on this server (${setting}).`, 501);

const unsupported = () =>
  new ParseError(P.UNSUPPORTED_SERVICE, "This authentication method is unsupported.", 400);

const invalidAuthData = (provider: string, why: string) =>
  new ParseError(P.OBJECT_NOT_FOUND, `Invalid authData.${provider}: ${why}`, 404);

const iso = (s: number | null | undefined) =>
  typeof s === "number" && s > 0 ? new Date(s * 1000).toISOString() : null;
const date = (s: number | null | undefined) => {
  const v = iso(s);
  return v ? { __type: "Date" as const, iso: v } : null;
};

export class AccountIdentities {
  readonly #o: AccountIdentitiesOptions & { log: (m: string) => void };
  readonly #social: ReadonlySet<string>;
  readonly #changes: Limiter;

  constructor(o: AccountIdentitiesOptions) {
    this.#o = { ...o, log: o.log ?? ((m) => console.warn(`[engine-auth] ${m}`)) };
    this.#social = new Set(o.social ?? []);
    this.#changes = new Limiter(30, 15 * 60_000, o.now ?? (() => Date.now()));
  }

  get socialEnabled(): boolean {
    return this.#social.size > 0;
  }

  get passkeysEnabled(): boolean {
    return this.#o.passkeys === true;
  }

  // ── Social ──────────────────────────────────────────────────────────────────

  /**
   * The provider and proof of a sign-in with `authData`: exactly one provider, one of `engineAuth.social.providers`
   * (else 252), that engine-auth has (else 501).
   */
  async socialLogin(authData: unknown): Promise<SocialLogin> {
    const entries = this.#authData(authData);
    const live = entries.filter(([, v]) => v !== null);
    if (live.length !== 1 || entries.length !== 1) {
      throw new ParseError(
        P.VALIDATION_ERROR,
        "Sign in with one provider at a time: authData takes a single key.",
        400,
      );
    }
    const [provider, data] = live[0];
    await this.#requireSocial(provider);
    return { provider, ...proofOf(provider, data!) };
  }

  /**
   * Fails unless Parse's `authData.<provider>.id` (when sent) is the identity engine-auth signed `userId` in with: a
   * Parse client checks that the account it got is the one it asked for.
   */
  async checkSubject(userId: string, provider: string, id: string | undefined): Promise<void> {
    if (id === undefined) return;
    const { identities } = await this.#call(() => this.#o.api.socials({ userId }));
    const mine = (identities ?? []).find((i) => i.provider === provider);
    if (!mine || String(mine.subject) !== id) {
      throw invalidAuthData(provider, "its id is not the provider's id for this token.");
    }
  }

  /**
   * `PUT /users/:objectId` with `authData`, for the caller's own account: each `<provider>: {…token}` links that
   * identity (`account/link-social`), each `<provider>: null` unlinks it (`account/unlink-social`).
   */
  async applyAuthData(userId: string, authData: unknown): Promise<void> {
    const entries = this.#authData(authData);
    for (const [provider] of entries) await this.#requireSocial(provider);
    const plan = entries.map(([provider, data]) =>
      data === null ? { provider, unlink: true as const } : { provider, ...proofOf(provider, data) }
    );
    if (!this.#changes.take(userId)) throw limited();
    for (const step of plan) {
      if ("unlink" in step) {
        await this.#call(() => this.#o.api.unlinkSocial({ userId, provider: step.provider }));
        continue;
      }
      const { identity } = await this.#call(() =>
        this.#o.api.linkSocial({ userId, provider: step.provider, ...step.proof })
      );
      if (step.id !== undefined && identity && String(identity.subject) !== step.id) {
        // engine-auth linked what the token proves, not what the client said: undo it and refuse.
        await this.#call(() => this.#o.api.unlinkSocial({ userId, provider: step.provider }));
        throw invalidAuthData(step.provider, "its id is not the provider's id for this token.");
      }
    }
  }

  /** `GET /account/socials`: `{results: [{provider, id, email, linked, createdAt}]}`. */
  async socials(userId: string): Promise<{ results: Record<string, unknown>[] }> {
    if (!this.socialEnabled) throw notConfigured("Social sign-in providers", "engineAuth.social");
    await this.#requireCapability(
      "oidc",
      "social providers (its `providers` of type oidc or oauth2)",
    );
    const { identities } = await this.#call(() => this.#o.api.socials({ userId }));
    return {
      results: (Array.isArray(identities) ? identities : []).map((i: SocialIdentity) => ({
        provider: i.provider,
        id: String(i.subject),
        email: i.email ?? null,
        linked: i.linked === true,
        createdAt: iso(i.createdAt),
      })),
    };
  }

  // ── Passkeys ────────────────────────────────────────────────────────────────

  /** 501 unless `engineAuth.passkeys` is on and engine-auth offers passkeys. */
  async requirePasskeys(): Promise<void> {
    if (!this.passkeysEnabled) throw notConfigured("Passkeys", "engineAuth.passkeys");
    await this.#requireCapability(
      "passkeys",
      "passkeys (its `webauthn` block, engine-auth 0.2.1+)",
    );
  }

  /** `POST /account/passkeys/register/options`: `{ceremony, options}` for `navigator.credentials.create()`. */
  async registerOptions(userId: string): Promise<PasskeyCeremony> {
    await this.requirePasskeys();
    if (!this.#changes.take(userId)) throw limited();
    const r = await this.#call(() => this.#o.api.passkeyRegisterOptions({ userId }));
    return { ceremony: r.ceremony, options: r.options };
  }

  /** `POST /account/passkeys/register/verify {ceremony, response, name?}`: `{passkey}`. */
  async registerVerify(
    userId: string,
    body: Record<string, unknown>,
  ): Promise<{ passkey: Record<string, unknown> }> {
    await this.requirePasskeys();
    const a = passkeyAssertion(body);
    const name = this.#name(body.name, false);
    const r = await this.#call(() =>
      this.#o.api.passkeyRegisterVerify({
        userId,
        ceremony: a.ceremony,
        response: a.response,
        ...(name ? { name } : {}),
      })
    );
    return { passkey: passkeyOut(r.passkey) };
  }

  /** `GET /account/passkeys`: `{results}`, oldest first. */
  async list(userId: string): Promise<{ results: Record<string, unknown>[] }> {
    await this.requirePasskeys();
    const r = await this.#call(() => this.#o.api.passkeys({ userId }));
    return { results: (Array.isArray(r?.passkeys) ? r.passkeys : []).map(passkeyOut) };
  }

  /** `PUT /account/passkeys/:id {name}`. A passkey that is not the caller's is 404 (101). */
  async rename(userId: string, id: unknown, body: Record<string, unknown>): Promise<{ ok: true }> {
    await this.requirePasskeys();
    const pid = this.#passkeyId(id);
    const name = this.#name(body.name, true)!;
    if (!this.#changes.take(userId)) throw limited();
    await this.#call(() => this.#o.api.passkeyRename({ userId, id: pid, name }));
    return { ok: true };
  }

  /** `DELETE /account/passkeys/:id`. The last way into the account is refused (119). */
  async remove(userId: string, id: unknown): Promise<{ ok: true }> {
    await this.requirePasskeys();
    const pid = this.#passkeyId(id);
    if (!this.#changes.take(userId)) throw limited();
    await this.#call(() => this.#o.api.passkeyDelete({ userId, id: pid }));
    return { ok: true };
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────

  /** The `[provider, data|null]` pairs of `authData`; anonymous is 252, an unknown provider 252. */
  #authData(authData: unknown): [string, Record<string, unknown> | null][] {
    if (!authData || typeof authData !== "object" || Array.isArray(authData)) {
      throw new ParseError(P.VALIDATION_ERROR, "authData must be an object.", 400);
    }
    const entries = Object.entries(authData as Record<string, unknown>);
    if (!entries.length || entries.length > AUTHDATA_MAX) {
      throw new ParseError(
        P.VALIDATION_ERROR,
        `authData takes 1 to ${AUTHDATA_MAX} providers.`,
        400,
      );
    }
    return entries.map(([provider, data]) => {
      if (provider === "anonymous") {
        throw new ParseError(
          P.UNSUPPORTED_SERVICE,
          "Anonymous users are not supported: sign up with an e-mail and a password.",
          400,
        );
      }
      if (!this.#social.has(provider)) throw unsupported();
      if (data !== null && (typeof data !== "object" || Array.isArray(data))) {
        throw invalidAuthData(provider, "it must be an object (or null to unlink).");
      }
      return [provider, data as Record<string, unknown> | null];
    });
  }

  /** 501 when engine-auth has no social provider `provider` (or no social sign-in at all). */
  async #requireSocial(provider: string): Promise<void> {
    if (!this.socialEnabled) throw unsupported();
    const status = await this.#o.capabilities.status();
    if (!status || !Array.isArray(status.capabilities)) return; // unknown: engine-auth answers for itself
    if (!socialProviderOf(status, provider)) {
      this.#o.log(
        `engineAuth.social names ${
          JSON.stringify(provider)
        } but engine-auth has no oidc or oauth2 provider with that id`,
      );
      throw new ParseError(
        P.OTHER_CAUSE,
        `The sign-in provider ${provider} is not configured in engine-auth.`,
        501,
      );
    }
  }

  async #requireCapability(cap: string, what: string): Promise<void> {
    const status = await this.#o.capabilities.status();
    if (!status || !Array.isArray(status.capabilities)) return;
    if (!status.capabilities.includes(cap)) {
      this.#o.log(`engine-auth offers no ${what}`);
      throw new ParseError(P.OTHER_CAUSE, `engine-auth on this server offers no ${what}.`, 501);
    }
  }

  #passkeyId(v: unknown): string {
    if (typeof v !== "string" || !PASSKEY_ID.test(v)) {
      throw new ParseError(P.VALIDATION_ERROR, "Not a passkey id.", 400);
    }
    return v;
  }

  /** A passkey's name: 1 to 64 characters once trimmed; `required` for a rename. */
  #name(v: unknown, required: boolean): string | undefined {
    if (v === undefined || v === null || v === "") {
      if (!required) return undefined;
    } else if (typeof v === "string" && v.trim() && v.trim().length <= 64) {
      return v.trim();
    }
    throw new ParseError(P.VALIDATION_ERROR, "A passkey's name has 1 to 64 characters.", 400);
  }

  async #call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof ParseError) throw e;
      if (e instanceof AccountApiError) {
        if (e.code === "unavailable") {
          this.#o.log(`engine-auth account API unavailable: ${e.message}`);
        }
        throw engineRefusal(e.code, e.message);
      }
      this.#o.log(`identities: ${(e as Error)?.message ?? e}`);
      throw new ParseError(P.INTERNAL_SERVER_ERROR, "Internal server error.", 500);
    }
  }
}

/**
 * engine-auth's proof of an identity from Parse's `authData.<provider>`: `id_token` (Google) or `token` (Apple) as
 * `idToken`, `access_token` (GitHub, any oauth2) as `accessToken`, or `code` (with `redirect_uri` and
 * `code_verifier`); `nonce` with it. Parse's `id` is kept apart, to check it after.
 */
export function proofOf(
  provider: string,
  data: Record<string, unknown>,
): { proof: Record<string, string>; id?: string } {
  const str = (k: string, max = TOKEN_MAX) => {
    const v = data[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string" || !v || v.length > max) {
      throw invalidAuthData(provider, `${k} must be a non-empty string.`);
    }
    return v;
  };
  const proof: Record<string, string> = {};
  const idToken = str("id_token") ?? str("idToken");
  const token = str("token");
  const accessToken = str("access_token") ?? str("accessToken");
  const code = str("code", 2048);
  if (idToken) proof.idToken = idToken;
  else if (token) proof[looksLikeJwt(token) ? "idToken" : "accessToken"] = token;
  else if (accessToken) proof.accessToken = accessToken;
  else if (code) {
    proof.code = code;
    const redirectUri = str("redirect_uri", 2048) ?? str("redirectUri", 2048);
    const codeVerifier = str("code_verifier", 256) ?? str("codeVerifier", 256);
    if (redirectUri) proof.redirectUri = redirectUri;
    if (codeVerifier) proof.codeVerifier = codeVerifier;
  } else {
    throw invalidAuthData(provider, "send the provider's id_token, token, access_token or code.");
  }
  const nonce = str("nonce", 512);
  if (nonce) proof.nonce = nonce;
  const rawId = data.id;
  let id: string | undefined;
  if (rawId !== undefined && rawId !== null) {
    if ((typeof rawId !== "string" && typeof rawId !== "number") || String(rawId).length > 256) {
      throw invalidAuthData(provider, "id must be a string.");
    }
    id = String(rawId);
  }
  return { proof, ...(id !== undefined ? { id } : {}) };
}

/** A passkey for a client: Zenith's dates, never the public key (engine-auth does not send it). */
function passkeyOut(p: PasskeyView): Record<string, unknown> {
  return {
    id: p.id,
    credentialId: p.credentialId,
    name: p.name,
    transports: Array.isArray(p.transports) ? p.transports : [],
    aaguid: p.aaguid ?? null,
    backupEligible: p.backupEligible === true,
    backupState: p.backupState === true,
    createdAt: iso(p.createdAt),
    lastUsedAt: date(p.lastUsedAt),
  };
}

const limited = () =>
  new ParseError(P.REQUEST_LIMIT_EXCEEDED, "Too many requests; try again later.", 429);
