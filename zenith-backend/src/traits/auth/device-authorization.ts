/**
 * @module @zenith/traits/auth/device-authorization
 *
 * The device authorization grant (RFC 8628) for people's devices: a CLI, a laptop or a phone gets a key of its own
 * (`dk_…`, a device key) without ever seeing its owner's password or session.
 *
 * 1. The device calls `POST /device/code {app, name, platform}` and gets `{device_code, user_code,
 *    verification_uri, verification_uri_complete, expires_in, interval}`. It shows the user code (`XXXX-XXXX`) and the
 *    page, and polls `POST /device/token {device_code}` every `interval` seconds.
 * 2. The person opens the page (the panel), signed in, which reads `GET /device/verify?user_code=…` to show what asks
 *    and then calls `POST /device/approve {user_code, tenantId, scopes?, projects?, environments?, expiresInDays?}`
 *    with a recent sign-in (absent `projects`/`environments` are stored as `["*"]`, all) (`engineAuth.reauthWindowSeconds`), or `POST /device/deny {user_code}`.
 * 3. The next poll after the approval mints the device key and answers it once; the request is then deleted.
 *
 * Zenith keeps only the SHA-256 of both codes (`_DeviceAuthorization`), never logs them, answers an unknown, expired
 * or used user code with the same 101 and limits every route (per address, or per user for the signed-in ones). The
 * key belongs to the approver (`ownerId`), one customer and one micro-app; its scopes are that app's functions at most
 * and pass the customer's key policies and cap (tenant.trait.ts, deviceKeys). Off until
 * `engineAuth.deviceAuthorization` is set: every route answers 501.
 */
import { limitAddressOf } from "../../core/net.ts";
import { randomBytes, randomString, sha256Hex, toBase64Url } from "../../core/crypto.ts";
import { MICRO_APPS } from "../../core/micro-apps.ts";
import { audit } from "../../security/api-keys/audit.ts";
import { DEVICE_KEY_MAX_DAYS } from "../../security/api-keys/manager.ts";
import type { ApiKeyRecord } from "../../security/api-keys/types.ts";
import type { DeviceKeyDraft } from "../tenant/tenant.trait.ts";
import { Limiter, type SharedLimits } from "./account-flows.ts";
import { type AuthCrud, P, ParseError } from "./engine-auth.ts";

/** `engineAuth.deviceAuthorization`. */
export interface DeviceAuthorizationConfig {
  /** The page where a person approves a device (`https://…`): the panel. */
  readonly verificationUri: string;
  /** Micro-apps a device may ask for; all declared ones by default. */
  readonly apps?: string[];
  /** How long a request waits for its approval, in seconds: 60 to 1800, default 600. */
  readonly codeTtlSeconds?: number;
  /** Seconds a device waits between polls: 1 to 60, default 5. */
  readonly intervalSeconds?: number;
  /** A device key's life when the approval says none, in days: default 90 (or `maxKeyTtlDays` if lower). */
  readonly keyTtlDays?: number;
  /** The longest life an approval may give a device key, in days: 1 to 365, default 365. */
  readonly maxKeyTtlDays?: number;
}

/** {@link DeviceAuthorizationConfig} checked, with its defaults. */
export interface DeviceAuthorizationSettings {
  readonly verificationUri: string;
  readonly apps?: readonly string[];
  readonly codeTtlSeconds: number;
  readonly intervalSeconds: number;
  readonly keyTtlDays: number;
  readonly maxKeyTtlDays: number;
}

const APP_ID = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const intIn = (v: unknown, min: number, max: number) =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** Checks `engineAuth.deviceAuthorization`; throws on a bad value, so the boot stops. */
export function deviceAuthorizationSettings(raw: unknown): DeviceAuthorizationSettings {
  const name = "engineAuth.deviceAuthorization";
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${name} must be an object with verificationUri.`);
  }
  const c = raw as Record<string, unknown>;
  let uri: URL | null = null;
  try {
    uri = typeof c.verificationUri === "string" ? new URL(c.verificationUri) : null;
  } catch (_e) {
    uri = null;
  }
  if (!uri || uri.protocol !== "https:" || uri.username || uri.password || uri.hash) {
    throw new Error(`${name}.verificationUri must be an https URL (the panel's approval page).`);
  }
  if (
    c.apps !== undefined &&
    (!Array.isArray(c.apps) || c.apps.some((a) => typeof a !== "string" || !APP_ID.test(a)))
  ) {
    throw new Error(`${name}.apps must be a list of micro-app ids.`);
  }
  const field = (k: string, min: number, max: number, def: number): number => {
    const v = c[k];
    if (v === undefined) return def;
    if (!intIn(v, min, max)) {
      throw new Error(`${name}.${k} must be an integer from ${min} to ${max}.`);
    }
    return v as number;
  };
  const maxKeyTtlDays = field("maxKeyTtlDays", 1, DEVICE_KEY_MAX_DAYS, DEVICE_KEY_MAX_DAYS);
  return {
    verificationUri: uri.toString(),
    ...(c.apps ? { apps: [...(c.apps as string[])] } : {}),
    codeTtlSeconds: field("codeTtlSeconds", 60, 1800, 600),
    intervalSeconds: field("intervalSeconds", 1, 60, 5),
    keyTtlDays: field("keyTtlDays", 1, maxKeyTtlDays, Math.min(90, maxKeyTtlDays)),
    maxKeyTtlDays,
  };
}

/** The user code's alphabet: consonants without vowels nor look-alikes (RFC 8628 §6.1). */
export const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const USER_CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;
const DEVICE_CODE = /^[A-Za-z0-9_-]{43}$/;
/** The RFC 8628 grant type of `POST /device/token`. */
export const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/** A user code as typed (`bcdf-ghjk`, `BCDFGHJK`): uppercase, without dashes or spaces; null if it is not one. */
export function normalizeUserCode(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 32) return null;
  const c = raw.toUpperCase().replace(/[-\s]/g, "");
  return USER_CODE.test(c) ? c : null;
}

/** `BCDFGHJK` as it is shown: `BCDF-GHJK`. */
const shown = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

/** What the flow needs from the tenant piece (tenant.trait.ts, deviceKeys). Refusals carry `status` and `code`. */
export interface DeviceKeyIssuer {
  check(
    appId: string,
    tenantId: string,
    draft: DeviceKeyDraft,
    userId: string,
  ): Promise<{ scopes: string[]; metadata: Record<string, unknown> }>;
  mint(
    appId: string,
    tenantId: string,
    draft: DeviceKeyDraft,
    userId: string,
  ): Promise<{ key: string; record: Omit<ApiKeyRecord, "hash"> }>;
  listOwned(appId: string, userId: string): Promise<Omit<ApiKeyRecord, "hash">[]>;
  revokeOwned(
    appId: string,
    userId: string,
    keyId: string,
    reason: string,
  ): Promise<Omit<ApiKeyRecord, "hash">>;
}

/** The facade operation the flow needs: the user of a Parse session, with `recent` its sign-in's age checked. */
export interface DeviceSessions {
  sessionUser(token: string, opts?: { recent?: boolean }): Promise<{ userId: string }>;
}

export interface DeviceAuthorizationOptions {
  readonly db: AuthCrud;
  readonly sessions: DeviceSessions;
  /** The tenant piece's device keys; null while it is not composed (the routes then answer 503). */
  readonly keys: () => DeviceKeyIssuer | null;
  readonly settings: DeviceAuthorizationSettings;
  /** `POST /device/code` per client address per minute. Default 10. */
  readonly codesPerIpPerMinute?: number;
  /** `POST /device/token` per client address per minute. Default 120 (several devices behind one address). */
  readonly pollsPerIpPerMinute?: number;
  /** `/device/verify`, `/device/approve` and `/device/deny` per user per minute. Default 20. */
  readonly lookupsPerUserPerMinute?: number;
  /**
   * Unknown or expired user codes per minute across every user. Default 100. Past it, every lookup answers 429
   * until the minute passes: guessing codes with many accounts is bounded as well, not only per account.
   */
  readonly failedLookupsPerMinute?: number;
  readonly now?: () => number;
  /** Where the attempts of every replica count (account-flows.ts). */
  readonly limits?: SharedLimits;
  readonly log?: (msg: string) => void;
}

const REQUESTS = "_DeviceAuthorization";

type RequestDoc = {
  objectId: string;
  deviceCodeHash: string;
  userCodeHash: string;
  appId: string;
  app: string;
  name: string;
  platform: string;
  status: "pending" | "approved" | "denied" | "issuing";
  requestedAt: number;
  expiresAt: number;
  interval: number;
  lastPollAt: number;
  /** The address `POST /device/code` came from, shown on the approval page. */
  requestedFrom?: string;
  approvedBy?: string;
  tenantId?: string;
  scopes?: string[];
  projects?: string[];
  environments?: string[];
  expiresInDays?: number;
};

/** A device's own name: 1 to 64 characters, no control characters. */
// deno-lint-ignore no-control-regex
const DEVICE_NAME = /^[^\x00-\x1f\x7f]{1,64}$/u;
const PLATFORM = /^[A-Za-z0-9._ -]{1,32}$/;
const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const KEY_ID = /^[A-Za-z0-9]{8}$/;
/** A project or environment slug the approver picks. */
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const limited = () =>
  new ParseError(P.REQUEST_LIMIT_EXCEEDED, "Too many requests; try again later.", 429);
const invalid = (msg: string) => new ParseError(P.VALIDATION_ERROR, msg, 400);
/** The one answer to a user code that cannot be used: unknown, expired, approved or denied. */
const unknownCode = () => new ParseError(P.OBJECT_NOT_FOUND, "Invalid or expired code.", 404);

/**
 * An RFC 8628 §3.5 error of `POST /device/token`: 400 with Parse's `code`, the RFC's `error` and
 * `error_description`.
 */
function grantError(
  error:
    | "authorization_pending"
    | "slow_down"
    | "access_denied"
    | "expired_token"
    | "invalid_request"
    | "unsupported_grant_type",
  description: string,
  extra: Record<string, unknown> = {},
): ParseError {
  const code = error === "authorization_pending"
    ? 124 // TIMEOUT: not ready yet, ask again after `interval`
    : error === "slow_down"
    ? P.REQUEST_LIMIT_EXCEEDED
    : error === "access_denied"
    ? P.OPERATION_FORBIDDEN
    : error === "expired_token"
    ? P.OBJECT_NOT_FOUND
    : P.VALIDATION_ERROR;
  const e = new ParseError(code, error, 400);
  e.extra = { error_description: description, ...extra };
  return e;
}

/** A refusal of the tenant piece (`{status, code, message}`) as a ParseError; anything else is rethrown. */
function keyRefusal(e: unknown): ParseError {
  const err = e as { status?: number; code?: number; message?: string };
  if (typeof err?.status === "number" && typeof err.code === "number") {
    return new ParseError(err.code, err.message ?? "Refused.", err.status);
  }
  throw e;
}

/** "Every project" or "every environment" in a device key's metadata. */
export const ALL = "*";

/**
 * The projects or environments a device key may touch, from an approval body: absent means all (`["*"]`); otherwise
 * 1 to 50 slugs, or `["*"]` alone. An empty list, or `*` mixed with names, is refused (142). Fail closed: the key
 * always carries both lists, and a consumer reads a missing list as nothing.
 */
export function deviceLabels(v: unknown, field: string): string[] {
  if (v === undefined || v === null) return [ALL];
  if (
    !Array.isArray(v) || v.length < 1 || v.length > 50 ||
    v.some((x) => typeof x !== "string" || (x !== ALL && !SLUG.test(x)))
  ) {
    throw invalid(
      `${field}: 1 to 50 slugs (letters, digits, ., _ and -, up to 128), or ["*"] for all.`,
    );
  }
  const list = [...new Set(v as string[])];
  if (list.includes(ALL) && list.length > 1) {
    throw invalid(`${field}: "*" means all and cannot be mixed with names.`);
  }
  return list;
}

/** A device key as its owner sees it: never the secret nor its hash. */
export function deviceKeyView(k: Omit<ApiKeyRecord, "hash">): Record<string, unknown> {
  const meta = (k.metadata?.device ?? {}) as { projects?: unknown; environments?: unknown };
  return {
    keyId: k.id,
    name: k.device?.name ?? k.name,
    platform: k.device?.platform ?? null,
    tenantId: k.tenantId ?? null,
    app: k.app ?? null,
    scopes: [...k.scopes],
    // A missing list means nothing (fail closed); `["*"]` means all.
    projects: Array.isArray(meta.projects) ? meta.projects : [],
    environments: Array.isArray(meta.environments) ? meta.environments : [],
    createdAt: k.createdAt,
    lastUsedAt: k.lastUsedAt ?? null,
    expiresAt: k.expiresAt ?? null,
  };
}

export class DeviceAuthorization {
  readonly #o: DeviceAuthorizationOptions & { now: () => number; log: (m: string) => void };
  readonly #codeByIp: Limiter;
  readonly #pollByIp: Limiter;
  readonly #byUser: Limiter;
  readonly #failedLookups: Limiter;

  constructor(o: DeviceAuthorizationOptions) {
    const now = o.now ?? (() => Date.now());
    this.#o = { ...o, now, log: o.log ?? console.warn };
    this.#codeByIp = new Limiter(
      "device-code-ip",
      o.codesPerIpPerMinute ?? 10,
      60_000,
      now,
      o.limits,
    );
    this.#pollByIp = new Limiter(
      "device-poll-ip",
      o.pollsPerIpPerMinute ?? 120,
      60_000,
      now,
      o.limits,
    );
    this.#byUser = new Limiter(
      "device-user",
      o.lookupsPerUserPerMinute ?? 20,
      60_000,
      now,
      o.limits,
    );
    this.#failedLookups = new Limiter(
      "device-unknown",
      o.failedLookupsPerMinute ?? 100,
      60_000,
      now,
      o.limits,
    );
  }

  get settings(): DeviceAuthorizationSettings {
    return this.#o.settings;
  }

  /** Whether devices may ask for `app`: a declared micro-app, in `apps` when the setting lists them. */
  #offered(app: string): boolean {
    const list = this.#o.settings.apps;
    return MICRO_APPS.has(app) && (!list || list.includes(app));
  }

  #keys(): DeviceKeyIssuer {
    const k = this.#o.keys();
    if (!k) {
      throw new ParseError(
        P.INTERNAL_SERVER_ERROR,
        "Device keys need the tenant piece and API keys on this server.",
        503,
      );
    }
    return k;
  }

  /** `POST /device/code {app, name, platform}`: a new request (RFC 8628 §3.2). `ip` is the limit's address. */
  async code(
    body: Record<string, unknown>,
    ip: string,
    appId: string,
  ): Promise<Record<string, unknown>> {
    if (!await this.#codeByIp.take(limitAddressOf(ip))) throw limited();
    const app = body.app;
    if (typeof app !== "string" || !this.#offered(app)) {
      throw invalid("app: a micro-app this server offers to devices.");
    }
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!DEVICE_NAME.test(name)) throw invalid("name: 1 to 64 characters, no control characters.");
    const platform = typeof body.platform === "string" ? body.platform.trim() : "";
    if (!PLATFORM.test(platform)) {
      throw invalid("platform: 1 to 32 letters, digits, ., _, - or spaces.");
    }
    await this.#sweep();
    const s = this.#o.settings;
    const deviceCode = toBase64Url(randomBytes(32));
    const userCode = randomString(8, USER_CODE_ALPHABET);
    const now = this.#o.now();
    await this.#o.db.insert(REQUESTS, {
      deviceCodeHash: await sha256Hex(deviceCode),
      userCodeHash: await sha256Hex(userCode),
      appId,
      app,
      name,
      platform,
      status: "pending",
      requestedAt: now,
      expiresAt: now + s.codeTtlSeconds * 1000,
      interval: s.intervalSeconds,
      lastPollAt: 0,
      ...(ip ? { requestedFrom: ip } : {}),
    });
    const complete = new URL(s.verificationUri);
    complete.searchParams.set("user_code", shown(userCode));
    return {
      device_code: deviceCode,
      user_code: shown(userCode),
      verification_uri: s.verificationUri,
      verification_uri_complete: complete.toString(),
      expires_in: s.codeTtlSeconds,
      interval: s.intervalSeconds,
    };
  }

  /**
   * `POST /device/token {device_code}` (JSON or a form, `grant_type` optional but, when sent, the RFC's): pending,
   * slow down, denied, expired, or the device key, once (RFC 8628 §3.4, §3.5).
   */
  async token(
    body: Record<string, unknown>,
    ip: string,
    appId: string,
  ): Promise<Record<string, unknown>> {
    if (!await this.#pollByIp.take(limitAddressOf(ip))) throw limited();
    if (body.grant_type !== undefined && body.grant_type !== DEVICE_CODE_GRANT) {
      throw grantError("unsupported_grant_type", `grant_type must be ${DEVICE_CODE_GRANT}.`);
    }
    const deviceCode = body.device_code;
    if (typeof deviceCode !== "string" || !DEVICE_CODE.test(deviceCode)) {
      throw grantError("invalid_request", "device_code is required.");
    }
    const gone = () => grantError("expired_token", "This device code is unknown, used or expired.");
    const deviceCodeHash = await sha256Hex(deviceCode);
    const doc = (await this.#o.db.findOne(REQUESTS, { where: { deviceCodeHash } })) as
      | RequestDoc
      | null;
    if (!doc || doc.appId !== appId) throw gone();
    const now = this.#o.now();
    if (doc.expiresAt <= now) {
      await this.#drop(doc.objectId);
      throw gone();
    }
    if (doc.status === "denied") {
      await this.#drop(doc.objectId);
      throw grantError("access_denied", "The request was denied.");
    }
    if (doc.status === "pending") {
      const interval = typeof doc.interval === "number" ? doc.interval : 5;
      if (doc.lastPollAt && now - doc.lastPollAt < interval * 1000) {
        // RFC 8628 §3.5: every later poll waits 5 seconds more.
        const next = Math.min(interval + 5, 300);
        await this.#o.db.update(REQUESTS, doc.objectId, { interval: next, lastPollAt: now });
        throw grantError("slow_down", `Poll every ${next} seconds.`, { interval: next });
      }
      await this.#o.db.update(REQUESTS, doc.objectId, { lastPollAt: now });
      throw grantError("authorization_pending", "Waiting for the person to approve the device.");
    }
    if (doc.status !== "approved" || !doc.tenantId || !doc.approvedBy) throw gone();
    // Single delivery: only the poll that moves the request out of `approved` mints the key.
    const won = await this.#o.db.updateIf?.(
      REQUESTS,
      doc.objectId,
      { deviceCodeHash, status: "approved" },
      { status: "issuing" },
    );
    if (!won) throw gone();
    try {
      const days = doc.expiresInDays ?? this.#o.settings.keyTtlDays;
      const minted = await this.#keys().mint(appId, doc.tenantId, {
        app: doc.app,
        name: doc.name,
        platform: doc.platform,
        scopes: doc.scopes,
        // Always both lists (fail closed); a request approved without them is read as nothing, never as all.
        projects: doc.projects ?? [],
        environments: doc.environments ?? [],
        expiresAt: new Date(now + days * 86_400_000).toISOString(),
      }, doc.approvedBy).catch((e) => {
        throw keyRefusal(e);
      });
      await audit.created(minted.record, `user:${doc.approvedBy}`).catch(() => {});
      return {
        apiKey: minted.key,
        keyId: minted.record.id,
        tenantId: doc.tenantId,
        app: doc.app,
        expiresAt: minted.record.expiresAt,
        scopes: [...minted.record.scopes],
      };
    } catch (e) {
      if (e instanceof ParseError && e.status < 500) {
        throw grantError("access_denied", `The device key could not be issued: ${e.message}`);
      }
      throw e;
    } finally {
      await this.#drop(doc.objectId);
    }
  }

  /**
   * The pending, unexpired request of a user code, or the uniform 101. Each miss counts toward the global limit of
   * failed lookups; once it is reached, every lookup answers 429 for the rest of the minute.
   */
  async #pending(rawCode: unknown): Promise<RequestDoc> {
    if (await this.#failedLookups.full("*")) throw limited();
    const miss = async () => {
      if (!await this.#failedLookups.take("*")) {
        this.#o.log("[device] too many unknown user codes this minute; lookups paused");
      }
      return unknownCode();
    };
    const code = normalizeUserCode(rawCode);
    if (!code) throw await miss();
    const doc = (await this.#o.db.findOne(REQUESTS, {
      where: { userCodeHash: await sha256Hex(code), status: "pending" },
    })) as RequestDoc | null;
    if (!doc || doc.expiresAt <= this.#o.now()) throw await miss();
    return doc;
  }

  /**
   * `GET /device/verify?user_code=…`: what asks, for the approval page. A device code can be sent to someone else
   * (device-code phishing, RFC 8628 §5.4): the page should show all of this, the address too, and ask the person to
   * approve only a device they are holding and a code they asked for themselves.
   */
  async verify(token: string, userCode: unknown): Promise<Record<string, unknown>> {
    const me = await this.#o.sessions.sessionUser(token);
    if (!await this.#byUser.take(me.userId)) throw limited();
    const doc = await this.#pending(userCode);
    return {
      app: doc.app,
      name: doc.name,
      platform: doc.platform,
      requestedFrom: doc.requestedFrom ?? null,
      createdAt: new Date(doc.requestedAt).toISOString(),
      expiresAt: new Date(doc.expiresAt).toISOString(),
    };
  }

  /**
   * `POST /device/approve {user_code, tenantId, scopes?, projects?, environments?, expiresInDays?}`: a recent sign-in
   * of a member of `tenantId`. Checks every rule of the key now (the tenant piece) and records the choices; the key
   * is minted at the device's next poll.
   */
  async approve(
    token: string,
    body: Record<string, unknown>,
    appId: string,
    clientIp?: string,
  ): Promise<Record<string, unknown>> {
    // Like adding a way into the account: a stolen session must not be able to approve a device of its own.
    const me = await this.#o.sessions.sessionUser(token, { recent: true });
    if (!await this.#byUser.take(me.userId)) throw limited();
    const doc = await this.#pending(body.user_code);
    const tenantId = body.tenantId;
    if (typeof tenantId !== "string" || !TENANT_ID.test(tenantId)) {
      throw invalid("tenantId: the customer the device works for.");
    }
    if (!this.#offered(doc.app)) {
      throw new ParseError(P.OPERATION_FORBIDDEN, "This micro-app is not offered to devices.", 403);
    }
    const s = this.#o.settings;
    const expiresInDays = body.expiresInDays ?? s.keyTtlDays;
    if (!intIn(expiresInDays, 1, s.maxKeyTtlDays)) {
      throw invalid(`expiresInDays: an integer from 1 to ${s.maxKeyTtlDays}.`);
    }
    const projects = deviceLabels(body.projects, "projects");
    const environments = deviceLabels(body.environments, "environments");
    const { scopes } = await this.#keys().check(appId, tenantId, {
      app: doc.app,
      name: doc.name,
      platform: doc.platform,
      scopes: body.scopes,
      projects,
      environments,
      expiresAt: new Date(this.#o.now() + (expiresInDays as number) * 86_400_000).toISOString(),
    }, me.userId).catch((e) => {
      throw keyRefusal(e);
    });
    const won = await this.#o.db.updateIf?.(REQUESTS, doc.objectId, { status: "pending" }, {
      status: "approved",
      approvedBy: me.userId,
      approvedAt: this.#o.now(),
      tenantId,
      scopes,
      projects,
      environments,
      expiresInDays,
    });
    if (!won) throw unknownCode();
    await audit.device("approved", {
      actor: `user:${me.userId}`,
      app: doc.app,
      tenantId,
      scopes,
      ...(clientIp ? { clientIp } : {}),
    }).catch(() => {});
    return { approved: true, app: doc.app, tenantId, scopes, expiresInDays };
  }

  /** `POST /device/deny {user_code}`: the device's next poll answers `access_denied`. */
  async deny(
    token: string,
    body: Record<string, unknown>,
    clientIp?: string,
  ): Promise<Record<string, unknown>> {
    const me = await this.#o.sessions.sessionUser(token);
    if (!await this.#byUser.take(me.userId)) throw limited();
    const doc = await this.#pending(body.user_code);
    const won = await this.#o.db.updateIf?.(REQUESTS, doc.objectId, { status: "pending" }, {
      status: "denied",
      deniedBy: me.userId,
    });
    if (!won) throw unknownCode();
    await audit.device("denied", {
      actor: `user:${me.userId}`,
      app: doc.app,
      ...(clientIp ? { clientIp } : {}),
    }).catch(() => {});
    return { denied: true };
  }

  /** `GET /account/device-keys`: the person's device keys that are not revoked, every customer. */
  async listKeys(token: string, appId: string): Promise<{ results: Record<string, unknown>[] }> {
    const me = await this.#o.sessions.sessionUser(token);
    const keys = await this.#keys().listOwned(appId, me.userId);
    return { results: keys.filter((k) => !k.revokedAt).map(deviceKeyView) };
  }

  /** `DELETE /account/device-keys/:keyId`: revokes one of the person's own device keys; anyone else's is 101. */
  async revokeKey(token: string, appId: string, keyId: string): Promise<{ revoked: true }> {
    const me = await this.#o.sessions.sessionUser(token);
    if (!KEY_ID.test(keyId)) throw new ParseError(P.OBJECT_NOT_FOUND, "Key not found.", 404);
    const record = await this.#keys().revokeOwned(appId, me.userId, keyId, "revoked by owner")
      .catch((e) => {
        throw keyRefusal(e);
      });
    await audit.revoked(record, `user:${me.userId}`, "revoked by owner").catch(() => {});
    return { revoked: true };
  }

  async #drop(objectId: string) {
    await this.#o.db.delete(REQUESTS, objectId).catch((e) =>
      this.#o.log(`[device] could not delete a request: ${(e as Error)?.message ?? e}`)
    );
  }

  /** Deletes a page of expired requests (they are useless; the table stays small). */
  async #sweep() {
    try {
      const old = await this.#o.db.find(REQUESTS, {
        where: { expiresAt: { $lt: this.#o.now() } },
        limit: 100,
      });
      for (const d of old) await this.#o.db.delete(REQUESTS, String(d.objectId));
    } catch (e) {
      this.#o.log(`[device] sweep failed: ${(e as Error)?.message ?? e}`);
    }
  }
}
