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
import { Limiter, type SharedLimits } from "./account-flows.ts";
import { engineRefusal, P, ParseError, passkeyAssertion } from "./engine-auth.ts";

/** An engine-auth provider id, as `engineAuth.social.providers` and the `authData` keys name it. */
const PROVIDER_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A passkey's id (a UUID) or its WebAuthn credential id (base64url). */
const PASSKEY_ID = /^[A-Za-z0-9_-]{1,512}$/;
/** Tokens a provider's SDK hands out: bounded, so a body cannot carry megabytes into engine-auth. */
const TOKEN_MAX = 16 * 1024;
/** At most this many providers in one `authData`. */
const AUTHDATA_MAX = 8;

/** Three non-empty base64url segments: the shape of a signed JWT (engine-auth checks the rest). */
const looksLikeJwt = (t: string) => /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(t);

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
  /** After a provider is linked or a passkey registered: the account e-mail's notice (`what` is in Spanish). */
  readonly notify?: (userId: string, what: string) => Promise<void>;
  readonly now?: () => number;
  /** Where the attempts of every replica count (account-flows.ts). */
  readonly limits?: SharedLimits;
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
  new ParseError(P.OBJECT_NOT_FOUND, `Invalid authData.${provider}: ${why}`, 404, "bad_token");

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
    this.#changes = new Limiter(
      "identity-change",
      30,
      15 * 60_000,
      o.now ?? (() => Date.now()),
      o.limits,
    );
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
    return { provider, ...proofOf(provider, data!, await this.#providerOf(provider)) };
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
    const plan = await this.planAuthData(authData);
    if (!await this.#changes.take(userId)) throw limited();
    // What was linked before this request: an id mismatch undoes only a link this request made.
    const before = plan.some((s) => !("unlink" in s))
      ? (await this.#call(() => this.#o.api.socials({ userId }))).identities ?? []
      : [];
    for (const step of plan) {
      if ("unlink" in step) {
        await this.#call(() => this.#o.api.unlinkSocial({ userId, provider: step.provider }));
        continue;
      }
      const { identity } = await this.#call(() =>
        this.#o.api.linkSocial({ userId, provider: step.provider, ...step.proof })
      );
      const subject = identity ? String(identity.subject) : undefined;
      const had = before.some((i) =>
        i.provider === step.provider && (subject === undefined || String(i.subject) === subject)
      );
      if (step.id !== undefined && subject !== undefined && subject !== step.id) {
        // engine-auth linked what the token proves, not what the client said: refuse, and undo the link only if
        // this request made it (an identity linked before stays linked).
        if (!had) {
          await this.#call(() => this.#o.api.unlinkSocial({ userId, provider: step.provider }));
        }
        throw invalidAuthData(step.provider, "its id is not the provider's id for this token.");
      }
      if (!had) await this.#notify(userId, `el inicio de sesión con ${step.provider}`);
    }
  }

  /**
   * The steps of an `authData` write, checked (providers on and in engine-auth, each proof well formed) without
   * changing anything.
   */
  async planAuthData(
    authData: unknown,
  ): Promise<
    ({ provider: string; unlink: true } | ({ provider: string } & ReturnType<typeof proofOf>))[]
  > {
    const entries = this.#authData(authData);
    for (const [provider] of entries) await this.#requireSocial(provider);
    const plan:
      ({ provider: string; unlink: true } | ({ provider: string } & ReturnType<typeof proofOf>))[] =
        [];
    for (const [provider, data] of entries) {
      plan.push(
        data === null
          ? { provider, unlink: true as const }
          : { provider, ...proofOf(provider, data, await this.#providerOf(provider)) },
      );
    }
    return plan;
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
    if (!await this.#changes.take(userId)) throw limited();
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
    await this.#notify(userId, `una llave de acceso (${r.passkey?.name ?? "passkey"})`);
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
    if (!await this.#changes.take(userId)) throw limited();
    await this.#call(() => this.#o.api.passkeyRename({ userId, id: pid, name }));
    return { ok: true };
  }

  /** `DELETE /account/passkeys/:id`. The last way into the account is refused (119). */
  async remove(userId: string, id: unknown): Promise<{ ok: true }> {
    await this.requirePasskeys();
    const pid = this.#passkeyId(id);
    if (!await this.#changes.take(userId)) throw limited();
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

  /**
   * What engine/status says of `provider`: its type (`oidc`, `oauth2`) and, from engine-auth 0.3.1, the proofs it
   * `accepts`; `undefined` when engine/status does not say.
   */
  async #providerOf(provider: string): Promise<ProviderInfo | undefined> {
    const status = await this.#o.capabilities.status();
    return status ? socialProviderOf(status, provider) : undefined;
  }

  /** The account e-mail's notice of a new way in; never fails the request. */
  async #notify(userId: string, what: string): Promise<void> {
    if (!this.#o.notify) return;
    try {
      await this.#o.notify(userId, what);
    } catch (e) {
      this.#o.log(`notice of a new way in failed: ${(e as Error)?.message ?? e}`);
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
    throw new ParseError(
      P.VALIDATION_ERROR,
      "A passkey's name has 1 to 64 characters.",
      400,
      "name_invalid",
    );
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

/** What engine/status says of a social provider: its type and the proofs it accepts (engine-auth 0.3.1+). */
export interface ProviderInfo {
  readonly type?: string;
  readonly accepts?: readonly string[];
}

/**
 * engine-auth's proof of an identity from Parse's `authData.<provider>`: an ID token (`id_token` for Google, `token`
 * for Apple; it must be a JWT) as `idToken`, an authorization `code` (with `redirect_uri` and `code_verifier`), or an
 * `access_token` (Parse's GitHub shape) as `accessToken`; `nonce` with it. Parse's `id` is kept apart, to check it
 * after.
 *
 * An access token is taken only when engine/status says the provider `accepts` `"accessToken"` (engine-auth 0.3.1+,
 * an oauth2 provider with `tokenCheck`, which asks the provider whether the token was issued to this app). Otherwise
 * (an OpenID Connect provider, an oauth2 one without `tokenCheck`, an older engine-auth or a status that cannot be
 * read) it is refused before engine-auth is asked: a token issued to any other app would sign in.
 */
export function proofOf(
  provider: string,
  data: Record<string, unknown>,
  info?: ProviderInfo,
): { proof: Record<string, string>; id?: string } {
  const type = info?.type;
  const str = (k: string, max = TOKEN_MAX) => {
    const v = data[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string" || !v || v.length > max) {
      throw invalidAuthData(provider, `${k} must be a non-empty string.`);
    }
    return v;
  };
  const proof: Record<string, string> = {};
  const accessToken = str("access_token") ?? str("accessToken");
  if (accessToken !== undefined && !(info?.accepts ?? []).includes("accessToken")) {
    throw invalidAuthData(
      provider,
      type === "oidc"
        ? "send its id_token (or token) or an authorization code, not an access token."
        : "send an authorization code (code, with redirect_uri and code_verifier), not an access token.",
    );
  }
  const idToken = str("id_token") ?? str("idToken") ?? str("token");
  const code = str("code", 2048);
  if (accessToken !== undefined && (idToken !== undefined || code !== undefined)) {
    throw invalidAuthData(provider, "send one proof: an access token or an authorization code.");
  }
  if (idToken && !looksLikeJwt(idToken)) {
    throw invalidAuthData(provider, "its id_token (or token) must be a JWT.");
  }
  if (idToken && type === "oauth2") {
    throw invalidAuthData(
      provider,
      "an oauth2 provider takes an authorization code, not an ID token.",
    );
  }
  if (idToken) proof.idToken = idToken;
  else if (code) {
    proof.code = code;
    const redirectUri = str("redirect_uri", 2048) ?? str("redirectUri", 2048);
    const codeVerifier = str("code_verifier", 256) ?? str("codeVerifier", 256);
    if (redirectUri) proof.redirectUri = redirectUri;
    if (codeVerifier) proof.codeVerifier = codeVerifier;
  } else if (accessToken) {
    proof.accessToken = accessToken;
  } else {
    throw invalidAuthData(
      provider,
      "send the provider's id_token (or token) or an authorization code.",
    );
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
