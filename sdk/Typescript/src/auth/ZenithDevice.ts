/**
 * The device flow (RFC 8628) and device keys: a CLI, a laptop or a phone gets a key of its own (`dk_live_…`) that a
 * person approves in a signed-in page. The device never sees the person's password or session.
 *
 * Device side: `requestDeviceCode` → show `user_code` and `verification_uri` → `pollDeviceToken` →
 * `Zenith.useDeviceKey(apiKey)`. Signed-in side: `verifyDeviceCode`, `approveDevice` (needs a recent sign-in) or
 * `denyDevice`; `listDeviceKeys` and `revokeDeviceKey` manage the person's keys.
 */
import { RESTController } from "../rest/RESTController.js";
import {
  ZenithDeviceFlowError,
  type ZenithDeviceFlowErrorKind,
  ZenithError,
  ZenithErrorCode,
} from "../core/ZenithError.js";

/** `POST /device/code`: what the device shows and how it polls. Field names as RFC 8628 gives them. */
export interface ZenithDeviceCode {
  /** Secret: keep it in memory for `pollDeviceToken`; never show or log it. */
  device_code: string;
  /** What the person types, `BCDF-GHJK`. */
  user_code: string;
  verification_uri: string;
  /** `verification_uri` with the code in it, for a QR code. */
  verification_uri_complete: string;
  /** Seconds the code is valid. */
  expires_in: number;
  /** Seconds between polls. */
  interval: number;
}

/** The device key `pollDeviceToken` returns, once. */
export interface ZenithDeviceKeyGrant {
  /** `dk_live_…`: keep it in the device's secret store and pass it to `Zenith.useDeviceKey()`. Never log it. */
  apiKey: string;
  keyId: string;
  tenantId: string;
  app: string;
  /** ISO 8601. */
  expiresAt: string;
  scopes: string[];
}

/** `GET /device/verify`: what asks for access, for the approval page. */
export interface ZenithDeviceRequest {
  app: string;
  name: string;
  platform: string;
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601. */
  expiresAt: string;
}

/** One of the signed-in person's device keys (`GET /account/device-keys`). Never the key itself. */
export interface ZenithDeviceKeyInfo {
  keyId: string;
  name: string;
  platform: string;
  tenantId: string;
  app: string;
  scopes: string[];
  projects?: string[];
  environments?: string[];
  createdAt?: string;
  lastUsedAt?: string | null;
  expiresAt?: string;
}

/** What `approveDevice` grants. */
export interface ZenithDeviceApproval {
  /** The code the device shows, in either case, with or without the dash. */
  userCode: string;
  /** The customer the device works for; the person must be a member. */
  tenantId: string;
  /** Within the micro-app's functions (`functions:invoke:…`); all of them when left out. */
  scopes?: string[];
  /** 1 to 50 ids, or `["*"]`; saved in the key's `metadata.device` for the micro-app to read. */
  projects?: string[];
  environments?: string[];
  /** 1 to the server's `maxKeyTtlDays`; the server's `keyTtlDays` when left out. */
  expiresInDays?: number;
}

export interface PollDeviceTokenOptions {
  /** Seconds between polls; the `interval` of the code by default. */
  interval?: number;
  /** Seconds before giving up; the `expires_in` of the code by default. */
  expiresIn?: number;
  /** Stops polling: rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Called after each answer that says to keep waiting, with the interval in use. */
  onPending?: (info: { interval: number }) => void;
  /** How to wait (tests, custom schedulers). `setTimeout` by default. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const ENDING: ReadonlySet<string> = new Set([
  "access_denied",
  "expired_token",
  "invalid_request",
  "unsupported_grant_type",
]);

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The device's first step (`POST /device/code`, no session): asks for a code for the micro-app `app`. `name` (1 to 64
 * characters) and `platform` (1 to 32) say what asks, on the approval page.
 */
export async function requestDeviceCode(
  input: { app: string; name: string; platform: string },
): Promise<ZenithDeviceCode> {
  return await RESTController.request("POST", "/device/code", {
    app: input.app,
    name: input.name,
    platform: input.platform,
  }, { anonymous: true });
}

/**
 * Polls `POST /device/token` until the person decides: every `interval` seconds, 5 more after each `slow_down`.
 * Resolves with the device key, which the server hands out once. Rejects with {@link ZenithDeviceFlowError} when
 * the person denies it (`access_denied`) or the code is unknown, used or expired (`expired_token`, also when
 * `expiresIn` runs out here), and with the signal's reason when aborted.
 */
export async function pollDeviceToken(
  code: Pick<ZenithDeviceCode, "device_code"> & Partial<Pick<ZenithDeviceCode, "interval" | "expires_in">>,
  options: PollDeviceTokenOptions = {},
): Promise<ZenithDeviceKeyGrant> {
  const sleep = options.sleep ?? wait;
  let interval = Math.max(0, options.interval ?? code.interval ?? 5);
  const lifetime = options.expiresIn ?? code.expires_in ?? 600;
  const deadline = Date.now() + lifetime * 1000;
  for (;;) {
    await sleep(interval * 1000, options.signal);
    if (options.signal?.aborted) throw options.signal.reason;
    if (Date.now() > deadline) {
      throw new ZenithDeviceFlowError(ZenithErrorCode.OBJECT_NOT_FOUND, "expired_token", "The device code expired.");
    }
    try {
      return await RESTController.request("POST", "/device/token", { device_code: code.device_code }, {
        anonymous: true,
      });
    } catch (e) {
      if (!(e instanceof ZenithError)) throw e;
      // The server sends the RFC 8628 name as `error`, which is the message here.
      const kind = e.message;
      if (kind === "authorization_pending") {
        options.onPending?.({ interval });
        continue;
      }
      if (kind === "slow_down" || e.code === ZenithErrorCode.REQUEST_LIMIT_EXCEEDED) {
        const told = Number(e.data?.interval);
        interval = Math.max(interval + 5, Number.isFinite(told) ? told : 0);
        options.onPending?.({ interval });
        continue;
      }
      if (ENDING.has(kind)) {
        const description = typeof e.data?.error_description === "string" ? e.data.error_description : kind;
        throw new ZenithDeviceFlowError(e.code, kind as ZenithDeviceFlowErrorKind, description);
      }
      throw e;
    }
  }
}

/** Signed in: what the code asks for (`GET /device/verify`). An unknown, expired or decided code is code 101. */
export async function verifyDeviceCode(userCode: string): Promise<ZenithDeviceRequest> {
  return await RESTController.request("GET", "/device/verify", { user_code: userCode });
}

/**
 * Signed in: approves the device (`POST /device/approve`); the key is minted at the device's next poll. Needs a
 * recent sign-in: an older session rejects with `ZenithReauthRequiredError` (wrap the call in
 * `ZenithUser.withRecentAuth`). Not a member of `tenantId`, or scopes outside the micro-app, is code 119.
 */
export async function approveDevice(
  approval: ZenithDeviceApproval,
): Promise<{ approved: true; app: string; tenantId: string; scopes: string[]; expiresInDays: number }> {
  const { userCode, ...rest } = approval;
  const body: Record<string, unknown> = { user_code: userCode };
  for (const [k, v] of Object.entries(rest)) if (v !== undefined) body[k] = v;
  return await RESTController.request("POST", "/device/approve", body);
}

/** Signed in: denies the device (`POST /device/deny`); its next poll gets `access_denied`. */
export async function denyDevice(userCode: string): Promise<{ denied: true }> {
  return await RESTController.request("POST", "/device/deny", { user_code: userCode });
}

/** Signed in: the person's device keys that are not revoked, every customer (`GET /account/device-keys`). */
export async function listDeviceKeys(): Promise<ZenithDeviceKeyInfo[]> {
  const res = await RESTController.request("GET", "/account/device-keys");
  return Array.isArray(res?.results) ? res.results : [];
}

/** Signed in: revokes one of the person's device keys at once (`DELETE /account/device-keys/:keyId`). */
export async function revokeDeviceKey(keyId: string): Promise<void> {
  await RESTController.request("DELETE", `/account/device-keys/${encodeURIComponent(keyId)}`);
}
