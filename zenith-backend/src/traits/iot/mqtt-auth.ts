/**
 * MQTT credentials of the IoT devices, as EMQX 5+ asks for them over HTTP.
 *
 * - Authentication (`POST /iot/mqtt/auth`): EMQX sends `{username, password, clientid}`; the username is the
 *   `deviceId` and the password its device token. The token is compared, in constant time, against the
 *   SHA-256 stored in `deviceTokenHash` (a 256-bit random token: a fast hash is enough, as for API keys).
 * - Authorization (`POST /iot/mqtt/acl`): a device may only publish to and subscribe to its own topics, the
 *   ones `sdk/arduino` uses:
 *     PUB zenith/telemetry/{namespace}/{deviceId}, zenith/status/…, zenith/alerts/…
 *     SUB zenith/commands/{namespace}/{deviceId}
 *
 * Both answer 200 with `{"result": "allow" | "deny" | "ignore"}` (EMQX's HTTP contract). `ignore` is for a
 * username that is not a device: EMQX then tries its next authenticator/authorizer (service accounts in its
 * built-in database). Both require the shared secret of the `Zen-MQTT-Secret` header
 * (`ZENITH_IOT_MQTT_SECRET`); in production, without it configured, the routes answer 503.
 *
 * @module
 */
import { randomHex, sha256Hex, timingSafeEqualString } from "../../core/crypto.ts";

/** Header with the shared secret EMQX sends on every call. */
export const MQTT_SECRET_HEADER = "Zen-MQTT-Secret";
/** Environment variable holding that secret. */
export const MQTT_SECRET_ENV = "ZENITH_IOT_MQTT_SECRET";

/** What EMQX does with the answer. */
export type MqttResult = "allow" | "deny" | "ignore";

/** A new device token (64 hex characters, 256 bits) and the hash that is stored. */
export async function newDeviceToken(): Promise<{ token: string; hash: string }> {
  const token = randomHex(32);
  return { token, hash: await sha256Hex(token) };
}

// Compared against when the device is unknown or has no token, so the answer takes the same time.
const NO_HASH = "0".repeat(64);

/** Whether `token` is the one whose SHA-256 is `storedHash`, in constant time. */
export async function verifyDeviceToken(
  token: string,
  storedHash: string | undefined,
): Promise<boolean> {
  const ok = await timingSafeEqualString(await sha256Hex(token), storedHash ?? NO_HASH);
  return ok && storedHash !== undefined;
}

// A topic level: not empty, no wildcards, no NUL.
const isLevel = (s: string) =>
  s.length > 0 && !s.includes("+") && !s.includes("#") && !s.includes("\0");
const PUBLISH_KINDS = new Set(["telemetry", "status", "alerts"]);

/**
 * Topic authorization of a device: publish to its telemetry, status and alerts topics, subscribe to its
 * commands topic, under any single-level namespace. Anything else, and any wildcard, is denied.
 */
export function deviceMayAccess(deviceId: string, action: string, topic: string): boolean {
  if (!isLevel(deviceId) || deviceId.includes("/")) return false;
  const levels = topic.split("/");
  if (levels.length !== 4 || !levels.every(isLevel)) return false;
  const [root, kind, , owner] = levels;
  if (root !== "zenith" || owner !== deviceId) return false;
  if (action === "publish") return PUBLISH_KINDS.has(kind);
  if (action === "subscribe") return kind === "commands";
  return false;
}

/**
 * Failed authentications per device in a sliding window. Past `max` failures within `windowMs` the device is
 * denied without checking its token, which stops guessing through the broker. Per replica, in memory, and
 * bounded: when full, the oldest entry is dropped.
 */
export class FailureLimiter {
  private readonly failures = new Map<string, number[]>();

  constructor(
    private readonly max = 10,
    private readonly windowMs = 60_000,
    private readonly maxKeys = 10_000,
  ) {}

  /** Whether `key` has used up its failures. */
  blocked(key: string, now = Date.now()): boolean {
    const recent = this.recent(key, now);
    return recent.length >= this.max;
  }

  /** Records a failure of `key`. */
  fail(key: string, now = Date.now()): void {
    const recent = this.recent(key, now);
    recent.push(now);
    this.failures.delete(key);
    this.failures.set(key, recent);
    if (this.failures.size > this.maxKeys) {
      const oldest = this.failures.keys().next().value;
      if (oldest !== undefined) this.failures.delete(oldest);
    }
  }

  /** Forgets the failures of `key` (after a success). */
  reset(key: string): void {
    this.failures.delete(key);
  }

  private recent(key: string, now: number): number[] {
    const list = (this.failures.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.failures.set(key, list);
    else this.failures.delete(key);
    return list;
  }
}

/** The fields EMQX sends, from a JSON or form-encoded body. */
export async function readMqttRequest(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") ?? "";
  const out: Record<string, string> = {};
  try {
    if (type.includes("application/x-www-form-urlencoded")) {
      for (const [k, v] of new URLSearchParams(await req.text())) out[k] = v;
    } else {
      const body = await req.json();
      if (body && typeof body === "object") {
        for (const [k, v] of Object.entries(body)) if (typeof v === "string") out[k] = v;
      }
    }
  } catch { /* an unreadable body has no credentials: the caller denies */ }
  return out;
}

/** The result in EMQX's format. */
export function mqttAnswer(result: MqttResult): Response {
  const body = result === "allow" ? { result, is_superuser: false } : { result };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

let warnedNoSecret = false;

const isProduction = () =>
  Deno.env.get("ZENITH_MODE") === "production" || Deno.args.includes("--mode=production");

/**
 * Checks the shared secret. Returns the error response to send, or `null` when the call may go on. In
 * production, a missing `ZENITH_IOT_MQTT_SECRET` turns the routes off (503); in development they work
 * without it, with a warning.
 */
export async function checkMqttSecret(
  req: Request,
  secret: string | undefined = Deno.env.get(MQTT_SECRET_ENV),
  warn: (m: string) => void = console.warn,
): Promise<Response | null> {
  const json = (status: number, error: string) =>
    new Response(JSON.stringify({ code: 119, error }), {
      status,
      headers: { "content-type": "application/json" },
    });
  if (!secret) {
    if (isProduction()) {
      return json(503, `MQTT device authentication is off: set ${MQTT_SECRET_ENV}.`);
    }
    if (!warnedNoSecret) {
      warnedNoSecret = true;
      warn(
        `[ZenithIoT] ${MQTT_SECRET_ENV} is not set: /iot/mqtt/* accepts calls without a secret (development only).`,
      );
    }
    return null;
  }
  const given = req.headers.get(MQTT_SECRET_HEADER) ?? "";
  if (!(await timingSafeEqualString(given, secret))) return json(401, "Invalid MQTT secret.");
  return null;
}
