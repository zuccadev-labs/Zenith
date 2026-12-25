/**
 * @module @zenith/security/master-audit
 *
 * One ECS line (`event.dataset: "zenith.master"`) for each network request granted master access: by the static
 * master key (`master_key.used`), by a `Zen-Internal-Token` (`internal_token.used`) or by an API key with scope `*`
 * (`api_key.used`). A static master key presented and refused writes `master_key.refused`, limited per reason by
 * {@link MasterRefusalLimiter}; what the limit drops is counted in a `master_key.refused_suppressed` line. The
 * operator who opens the HTTP window (`ZENITH_MASTER_KEY_HTTP=on`) can check afterwards what used it:
 * `grep zenith.master` on the logs.
 *
 * Only the request's method, its path (never the query string), the client address and, for a token, its public
 * claims (`iss`, `sub`, `jti`), or for a key its public id, are written: never a credential, a header or a body.
 * Internal calls (Cloud Code with master, jobs) never pass through the HTTP pipeline and are not logged.
 */
import { uncaptured } from "../observability/console-capture.ts";

/** Why a static master key presented over HTTP was refused. */
export type MasterRefusal = "http_off" | "proxy_headers" | "not_loopback" | "wrong_value";

/** Where the request came from, as the pipeline resolved it. */
export interface MasterAuditRequest {
  method: string;
  /** The URL path, without the query string. */
  path: string;
  clientIp: string;
  clientIpSource?: string;
  appId?: string;
}

/** The public claims of an accepted `Zen-Internal-Token`. */
export interface InternalGrant {
  iss?: unknown;
  sub?: unknown;
  jti?: unknown;
  readonly?: unknown;
}

/** Refusal lines allowed per reason and window: a flood of wrong keys must not fill the disk. */
export const MASTER_REFUSALS_PER_WINDOW = 10;
/** The window, one minute. */
export const MASTER_REFUSAL_WINDOW_MS = 60_000;
/** The longest `url.path` and `client.ip` written; longer values are cut. */
export const MASTER_AUDIT_FIELD_MAX = 256;

const REFUSALS: readonly MasterRefusal[] = [
  "http_off",
  "proxy_headers",
  "not_loopback",
  "wrong_value",
];

/**
 * At most `limit` lines per `windowMs` (a monotonic clock: `performance.now()`, so a wall clock stepped back by
 * NTP never reopens or stalls a window). What is dropped is counted until {@link AuditWindow.drain} takes it.
 */
export class AuditWindow {
  #start = -Infinity;
  #used = 0;
  #dropped = 0;
  constructor(
    private readonly limit = MASTER_REFUSALS_PER_WINDOW,
    private readonly windowMs = MASTER_REFUSAL_WINDOW_MS,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Whether this line may be written; a dropped one is counted. */
  take(): boolean {
    const t = this.now();
    if (t - this.#start >= this.windowMs) {
      this.#start = t;
      this.#used = 0;
    }
    if (this.#used >= this.limit) {
      this.#dropped++;
      return false;
    }
    this.#used++;
    return true;
  }

  /** Once the window in which lines were dropped has closed, how many were (and the count starts again); else 0. */
  drain(): number {
    if (this.#dropped === 0 || this.now() - this.#start < this.windowMs) return 0;
    const n = this.#dropped;
    this.#dropped = 0;
    return n;
  }
}

/**
 * One {@link AuditWindow} per refusal reason, so routine noise from the Internet (`not_loopback`,
 * `proxy_headers`) never uses up the lines of a wrong key typed on the server itself (`wrong_value`,
 * `http_off`).
 */
export class MasterRefusalLimiter {
  readonly #windows: Map<MasterRefusal, AuditWindow>;
  constructor(
    limit = MASTER_REFUSALS_PER_WINDOW,
    windowMs = MASTER_REFUSAL_WINDOW_MS,
    now: () => number = () => performance.now(),
  ) {
    this.#windows = new Map(REFUSALS.map((r) => [r, new AuditWindow(limit, windowMs, now)]));
  }

  take(reason: MasterRefusal): boolean {
    return this.#windows.get(reason)!.take();
  }

  /** The dropped lines of every closed window, by reason; empty when none. */
  drain(): Partial<Record<MasterRefusal, number>> {
    const out: Partial<Record<MasterRefusal, number>> = {};
    for (const [reason, w] of this.#windows) {
      const n = w.drain();
      if (n) out[reason] = n;
    }
    return out;
  }
}

const cut = (v: string, max = MASTER_AUDIT_FIELD_MAX): string =>
  v.length > max ? v.slice(0, max) : v;

const publicClaim = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v.slice(0, 128) : undefined;

function requestFields(r: MasterAuditRequest): Record<string, unknown> {
  return {
    "http.request.method": cut(r.method, 16),
    "url.path": cut(r.path),
    "client.ip": cut(r.clientIp),
    ...(r.clientIpSource ? { "zenith.client_ip_source": r.clientIpSource } : {}),
    ...(r.appId ? { "zenith.app_id": r.appId } : {}),
  };
}

const describe = (r: MasterAuditRequest) =>
  `${cut(r.method, 16)} ${cut(r.path)} from ${cut(r.clientIp)}`;

function line(
  action: string,
  outcome: "success" | "failure",
  fields: Record<string, unknown>,
  message: string,
): string {
  return JSON.stringify({
    "@timestamp": new Date().toISOString(),
    "log.level": outcome === "success" ? "info" : "warn",
    "event.kind": "event",
    "event.category": "authentication",
    "event.action": action,
    "event.dataset": "zenith.master",
    "event.outcome": outcome,
    ...fields,
    "message": message,
  });
}

/** To the console only: a panel that reads the log every few seconds would fill it with its own requests. */
const print = (text: string): void => uncaptured(() => console.log(text));
const printWarning = (text: string): void => uncaptured(() => console.warn(text));

/** A request granted master access by the static master key. */
export function auditMasterKeyUsed(r: MasterAuditRequest, readOnly = false): void {
  print(
    line(
      "master_key.used",
      "success",
      { ...requestFields(r), ...(readOnly ? { "zenith.read_only": true } : {}) },
      `${readOnly ? "Read-only master key" : "Master key"} used: ${describe(r)}`,
    ),
  );
}

/** A request granted master access by a `Zen-Internal-Token`: its public claims, never the token. */
export function auditInternalGrantUsed(r: MasterAuditRequest, grant: InternalGrant): void {
  const issuer = publicClaim(grant.iss);
  const subject = publicClaim(grant.sub);
  const grantId = publicClaim(grant.jti);
  print(
    line(
      "internal_token.used",
      "success",
      {
        ...requestFields(r),
        ...(issuer ? { "zenith.internal.iss": issuer } : {}),
        ...(subject ? { "zenith.internal.sub": subject } : {}),
        ...(grantId ? { "zenith.internal.jti": grantId } : {}),
        ...(grant.readonly !== undefined && grant.readonly !== false
          ? { "zenith.read_only": true }
          : {}),
      },
      `Zen-Internal-Token used${
        subject ? ` by ${subject}` : ""
      }: ${r.method} ${r.path} from ${r.clientIp}`,
    ),
  );
}

/** A request granted master access by an API key with scope `*`: the key's public id, never its secret. */
export function auditScopedGrantUsed(
  r: MasterAuditRequest,
  grant: { id: string; env?: string },
): void {
  const grantId = cut(grant.id, 128);
  print(
    line(
      "api_key.used",
      "success",
      {
        ...requestFields(r),
        "key.id": grantId,
        ...(grant.env ? { "key.env": cut(grant.env, 16) } : {}),
      },
      `API key ${grantId} (scope *) used: ${describe(r)}`,
    ),
  );
}

/** A static master key presented and refused; written only when `limiter` has room for its reason. */
export function auditMasterKeyRefused(
  r: MasterAuditRequest,
  reason: MasterRefusal,
  limiter: MasterRefusalLimiter,
): void {
  if (!limiter.take(reason)) return;
  printWarning(
    line(
      "master_key.refused",
      "failure",
      { ...requestFields(r), "reason": reason },
      `Master key refused (${reason}): ${describe(r)}`,
    ),
  );
}

/**
 * How many refusal lines were dropped in windows that have closed since the last call, by reason: one
 * `master_key.refused_suppressed` line, or nothing. Called on every request, so a flood that stops is still
 * counted by the next request of any kind; with no request after it (the process stops), the count is lost.
 */
export function auditSuppressedRefusals(limiter: MasterRefusalLimiter): void {
  const dropped = limiter.drain();
  const reasons = Object.keys(dropped);
  if (!reasons.length) return;
  const total = Object.values(dropped).reduce((a, n) => a + (n ?? 0), 0);
  printWarning(
    line(
      "master_key.refused_suppressed",
      "failure",
      { "zenith.suppressed": dropped },
      `Master key refusals not logged in the last window: ${total} (${
        reasons.map((k) => `${k}=${dropped[k as MasterRefusal]}`).join(", ")
      })`,
    ),
  );
}
