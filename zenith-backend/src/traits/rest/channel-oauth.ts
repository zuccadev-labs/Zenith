/**
 * "Connect with Google / Microsoft" for the mail and calendar channels: the consent, the tokens and their renewal.
 *
 * - `start` answers the provider's address, with PKCE. Its `state` is sealed (AES-256-GCM) and carries who asked, so
 *   nothing is stored until the person consents, and another person's session cannot finish it.
 * - `finish` gets the code from the app's own page, with the same person's session, and keeps the tokens encrypted in
 *   the channel (`channel-credentials.ts`).
 * - `access` gives the adapter an access token, never the refresh token, and only for the provider's own servers.
 */
import {
  fromBase64Url,
  randomBytes,
  seal,
  sha256,
  toBase64Url,
  unseal,
} from "../../core/crypto.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import type { ChannelCredentials } from "./channel-credentials.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { accessOf, isOwner, recordFor } from "./owned-records.ts";
import { now } from "../../core/trait-utils.ts";

// deno-lint-ignore no-explicit-any
type Doc = Record<string, any>;
export type OAuthName = "google" | "microsoft";
export type OAuthUse = "mail" | "calendar";

/** An application registered with the provider. */
export interface ChannelOAuthClient {
  clientId: string;
  /** From the environment, as the master key. */
  clientSecret: string;
}

/** `channelOAuth`: the applications users connect their mailbox or calendar with. */
export interface ChannelOAuthConfig {
  /** The pages of your app the provider may send people back to, as registered there. Compared exactly. */
  redirectURIs: string[];
  google?: ChannelOAuthClient;
  /** `tenant`: `common` (default), `organizations`, `consumers` or a directory id. */
  microsoft?: ChannelOAuthClient & { tenant?: string };
}

/** What a channel connected this way keeps as `credentials`, encrypted. */
interface OAuthCredentials {
  oauth: OAuthName;
  refreshToken: string;
  accessToken: string;
  /** Milliseconds since 1970. */
  expiresAt: number;
}

interface Pending {
  user: string;
  oauth: OAuthName;
  use: OAuthUse;
  redirectURI: string;
  verifier: string;
  channelId?: string;
  until: number;
}

/** The account that consented, with its tokens. */
export interface Connected {
  email: string;
  channelId?: string;
  credentials: OAuthCredentials;
  /** Where the channel connects, always the provider's own servers. */
  fields: Doc;
}

const PENDING_MS = 10 * 60_000;
/** A token with less than this left is renewed first. */
const MARGIN_MS = 2 * 60_000;
const TIMEOUT_MS = 15_000;
const STATE = "channel-oauth-state";
const EMAIL = /^[^\s@<>,;:"\\]+@[^\s@<>,;:"\\]+$/;

const PROVIDERS = {
  google: {
    authorize: () => "https://accounts.google.com/o/oauth2/v2/auth",
    token: () => "https://oauth2.googleapis.com/token",
    // Without `consent` Google gives no refresh token the second time.
    ask: { access_type: "offline", prompt: "consent" },
    scopes: {
      mail: ["https://mail.google.com/"],
      calendar: ["https://www.googleapis.com/auth/calendar"],
    } as Partial<Record<OAuthUse, string[]>>,
  },
  microsoft: {
    authorize: (tenant: string) =>
      `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    token: (tenant: string) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    ask: { prompt: "select_account" },
    // Its calendar has no CalDAV.
    scopes: {
      mail: [
        "https://outlook.office.com/IMAP.AccessAsUser.All",
        "https://outlook.office.com/SMTP.Send",
      ],
    } as Partial<Record<OAuthUse, string[]>>,
  },
};
const SIGN_IN: Record<OAuthName, string[]> = {
  google: ["openid", "email"],
  microsoft: ["openid", "email", "profile", "offline_access"],
};

/** The servers of an account. A token goes to no other, whatever the channel says. */
function serversOf(oauth: OAuthName, use: OAuthUse, email: string): Doc {
  if (use === "calendar") {
    return {
      provider: "google",
      url: `https://apidata.googleusercontent.com/caldav/v2/${encodeURIComponent(email)}/events/`,
    };
  }
  return oauth === "google"
    ? {
      provider: "gmail",
      imapHost: "imap.gmail.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.gmail.com",
      smtpPort: 465,
      smtpTls: "implicit",
    }
    : {
      provider: "outlook",
      imapHost: "outlook.office365.com",
      imapPort: 993,
      imapTls: "implicit",
      smtpHost: "smtp.office365.com",
      smtpPort: 587,
      smtpTls: "starttls",
    };
}

const refused = (message: string, reason: string) =>
  new ZenithError(ZenithErrorCode.VALIDATION_ERROR, message, 400, { reason });
const reconnect = () =>
  new ZenithError(
    ZenithErrorCode.VALIDATION_ERROR,
    "The account no longer lets Zenith in: connect it again.",
    400,
    { reason: "reconnect_required" },
  );

export const isOAuth = (credentials: unknown): credentials is OAuthCredentials =>
  !!credentials && typeof credentials === "object" && "oauth" in credentials;

/** Tokens come only from the consent, not from what a client writes. */
export function refuseWrittenOAuth(credentials: unknown): void {
  if (isOAuth(credentials)) {
    throw ZenithErrors.validationFailed("credentials.oauth is written by …/channels/connect.");
  }
}

function checked(config: ChannelOAuthConfig): ChannelOAuthConfig {
  const wrong = (what: string) => new Error(`channelOAuth.${what}`);
  if (!Array.isArray(config.redirectURIs) || !config.redirectURIs.length) {
    throw wrong("redirectURIs: the pages of your app people come back to.");
  }
  for (const uri of config.redirectURIs) {
    const u = URL.canParse(uri) ? new URL(uri) : null;
    const local = u?.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname);
    if (!u || u.hash || (u.protocol !== "https:" && !local)) {
      throw wrong(`redirectURIs: ${uri} must be https (http only on localhost), without #.`);
    }
  }
  if (!config.google && !config.microsoft) throw wrong("google or microsoft is missing.");
  for (const name of ["google", "microsoft"] as const) {
    const c = config[name];
    if (c && !(c.clientId && c.clientSecret)) throw wrong(`${name}: clientId and clientSecret.`);
  }
  if (!/^[\w.-]+$/.test(config.microsoft?.tenant ?? "common")) throw wrong("microsoft.tenant.");
  return config;
}

export interface ChannelOAuth {
  configure(config: ChannelOAuthConfig | undefined): void;
  start(user: string, input: Doc): Promise<{ url: string }>;
  finish(user: string, input: Doc): Promise<Connected>;
  /** `channel` for its adapter, with a token that is still good. `save` keeps renewed credentials. */
  access<T extends Doc>(
    channel: T,
    save: (credentials: OAuthCredentials) => Promise<unknown>,
  ): Promise<T>;
}

export function channelOAuth(use: OAuthUse, secret: () => string): ChannelOAuth {
  let config: ChannelOAuthConfig | undefined;

  const clientOf = (name: unknown) => {
    const oauth = name as OAuthName;
    const client = Object.hasOwn(PROVIDERS, String(name)) ? config?.[oauth] : undefined;
    const scopes = client && PROVIDERS[oauth].scopes[use];
    if (!client || !scopes) {
      throw refused(`provider: this server does not connect a ${use} with it.`, "not_offered");
    }
    const tenant = config?.microsoft?.tenant ?? "common";
    return { oauth, client, scopes, tenant, provider: PROVIDERS[oauth] };
  };

  /** Asks the provider for tokens. Its own words are not repeated: only its error code decides. */
  const tokens = async (name: OAuthName, body: Record<string, string>): Promise<Doc> => {
    const { client, provider, tenant } = clientOf(name);
    let status: number, answer: Doc;
    try {
      const res = await fetch(provider.token(tenant), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        body: new URLSearchParams({
          ...body,
          client_id: client.clientId,
          client_secret: client.clientSecret,
        }),
      });
      status = res.status;
      answer = await res.json();
    } catch {
      throw ZenithErrors.providerFailed(`${name} did not answer: try again.`);
    }
    if (status === 200 && typeof answer?.access_token === "string") return answer;
    if (answer?.error === "invalid_grant") throw reconnect();
    // Only words of ours reach the log.
    const who = name === "google" ? "google" : "microsoft";
    const code = ["invalid_client", "invalid_request", "invalid_scope", "unauthorized_client"]
      .find((c) => c === answer?.error);
    console.error(`[channelOAuth] ${who}: ${code ?? "another error"} (HTTP ${status})`);
    throw ZenithErrors.providerFailed(`${name} did not give the tokens.`);
  };

  const kept = (oauth: OAuthName, answer: Doc, refreshToken: string): OAuthCredentials => ({
    oauth,
    refreshToken,
    accessToken: answer.access_token,
    expiresAt: Date.now() + (Number(answer.expires_in) || 3600) * 1000,
  });

  return {
    configure(next) {
      config = next && checked(next);
    },

    async start(user, input) {
      const { oauth, client, scopes, tenant, provider } = clientOf(input.provider);
      if (!config!.redirectURIs.includes(input.redirectURI)) {
        throw refused(
          "redirectURI is not one of channelOAuth.redirectURIs.",
          "redirect_not_allowed",
        );
      }
      const verifier = toBase64Url(randomBytes(32));
      const pending: Pending = {
        user,
        oauth,
        use,
        redirectURI: input.redirectURI,
        verifier,
        ...(input.channelId ? { channelId: input.channelId } : {}),
        until: Date.now() + PENDING_MS,
      };
      const url = new URL(provider.authorize(tenant));
      url.search = new URLSearchParams({
        client_id: client.clientId,
        response_type: "code",
        redirect_uri: pending.redirectURI,
        scope: [...SIGN_IN[oauth], ...scopes].join(" "),
        state: await seal(secret(), JSON.stringify(pending), STATE),
        code_challenge: toBase64Url(await sha256(verifier)),
        code_challenge_method: "S256",
        ...provider.ask,
      }).toString();
      return { url: url.href };
    },

    async finish(user, input) {
      const p: Pending | null = await unseal(secret(), String(input.state), STATE)
        .then(JSON.parse, () => null);
      // The same words for all: whoever got a state that is not theirs learns nothing.
      if (!p || p.user !== user || p.use !== use || !(p.until > Date.now())) {
        throw refused("The connection was not started here, or it took too long.", "bad_state");
      }
      const { scopes } = clientOf(p.oauth);
      const answer = await tokens(p.oauth, {
        grant_type: "authorization_code",
        code: String(input.code),
        redirect_uri: p.redirectURI,
        code_verifier: p.verifier,
      }).catch((e) => {
        if (e?.extra?.reason !== "reconnect_required") throw e;
        throw refused("The code is not valid, or was already used.", "bad_code");
      });
      // The provider lets people leave a permission out.
      const given = String(answer.scope ?? "").toLowerCase().split(/\s+/);
      if (!scopes.every((s) => given.includes(s.toLowerCase()))) {
        throw refused("The permission that is needed was not given.", "scope_missing");
      }
      if (typeof answer.refresh_token !== "string") {
        throw refused("The provider gave no lasting permission.", "scope_missing");
      }
      // Straight from the provider over TLS: its signature adds nothing (OpenID Connect Core, 3.1.3.7).
      let claims: Doc = {};
      try {
        claims = JSON.parse(
          new TextDecoder().decode(fromBase64Url(String(answer.id_token).split(".")[1])),
        );
      } catch { /* no address below */ }
      const email = p.oauth === "google" ? claims.email : claims.preferred_username ?? claims.email;
      if (typeof email !== "string" || !EMAIL.test(email)) {
        throw ZenithErrors.providerFailed(`${p.oauth} did not say which account it is.`);
      }
      return {
        email,
        ...(p.channelId ? { channelId: p.channelId } : {}),
        credentials: kept(p.oauth, answer, answer.refresh_token),
        fields: serversOf(p.oauth, use, email),
      };
    },

    async access(channel, save) {
      const own = channel.credentials;
      if (!isOAuth(own)) return channel;
      let { accessToken } = own;
      if (!(own.expiresAt > Date.now() + MARGIN_MS)) {
        const answer = await tokens(own.oauth, {
          grant_type: "refresh_token",
          refresh_token: own.refreshToken,
        });
        // Microsoft changes the refresh token each time; Google keeps it.
        await save(kept(own.oauth, answer, answer.refresh_token ?? own.refreshToken));
        accessToken = answer.access_token;
      }
      const { provider: _name, ...servers } = serversOf(own.oauth, use, channel.email);
      return {
        ...channel,
        ...servers,
        hostsTrusted: false,
        credentials: { user: channel.email, accessToken },
      };
    },
  };
}

const NAMES = { type: "enum", values: ["google", "microsoft"] } as const;
/** What a client sends to start, and to finish. */
export const CONNECT_RULES: FieldRules = {
  provider: NAMES,
  redirectURI: { type: "string", max: 2000 },
  channelId: { type: "string", max: 64 },
};
export const CONNECTED_RULES: FieldRules = {
  state: { type: "string", max: 8000 },
  code: { type: "string", max: 4000 },
  name: { type: "string", max: 200 },
  workspaceId: { type: "string", max: 200 },
};

/** The two steps for the channels of `className`: only for the person who signs in, and over their own channels. */
export function channelConnect(on: {
  // deno-lint-ignore no-explicit-any
  db: any;
  className: string;
  oauth: ChannelOAuth;
  credentials: ChannelCredentials;
  /** Creates a channel without credentials, as its route does. */
  create(fields: Doc, ctx: unknown): Promise<Doc>;
}) {
  const { db, className, oauth, credentials } = on;
  const asPerson = async (ctx: unknown) => {
    const a = await accessOf(db, ctx);
    if (!a.caller.user) {
      throw ZenithErrors.forbidden("Only a signed-in person connects an account.");
    }
    return { a, user: a.caller.user.objectId };
  };
  const owned = async (objectId: string, a: Awaited<ReturnType<typeof accessOf>>) => {
    const channel = await recordFor(db, className, objectId, a, "w");
    if (isOwner(channel, a, "createdBy")) return channel;
    throw ZenithErrors.forbidden("Only the owner of a channel may connect it.");
  };
  return {
    async connect(body: Doc, ctx: unknown) {
      const { a, user } = await asPerson(ctx);
      const input = pickFields(body, CONNECT_RULES, ["provider", "redirectURI"]);
      if (input.channelId) await owned(input.channelId, a);
      return await oauth.start(user, input);
    },
    async connected(body: Doc, ctx: unknown) {
      const { a, user } = await asPerson(ctx);
      const { state, code, ...rest } = pickFields(body, CONNECTED_RULES, ["state", "code"]);
      const c = await oauth.finish(user, { state, code });
      const { email, fields } = c;
      let channel = c.channelId ? await owned(c.channelId, a) : await db.findOne(className, {
        email,
        provider: fields.provider,
        "createdBy.objectId": user,
      });
      if (channel && String(channel.email).toLowerCase() !== email.toLowerCase()) {
        throw refused(
          `That is another account: this channel is of ${channel.email}.`,
          "other_account",
        );
      }
      channel ??= await on.create({ name: email, ...rest, ...fields, email }, ctx);
      return await db.update(className, { objectId: channel.objectId }, {
        ...fields,
        email,
        credentials: await credentials.protect(channel.objectId, c.credentials),
        hostsTrusted: false,
        status: "active",
        errorMsg: null,
        updatedAt: now(),
      });
    },
  };
}
