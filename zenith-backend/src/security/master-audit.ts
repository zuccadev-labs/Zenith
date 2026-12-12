/**
 * @module @zenith/security/master-audit
 *
 * One ECS line (`event.dataset: "zenith.master"`) for each network request granted master access by the static
 * master key (`master_key.used`) or by a `Zen-Internal-Token` (`internal_token.used`), and for each static master
 * key presented and refused (`master_key.refused`, limited by {@link AuditWindow}). The operator who opens the
 * HTTP window (`ZENITH_MASTER_KEY_HTTP=on`) can check afterwards what used it: `grep zenith.master` on the logs.
 *
 * Only the request's method, its path (never the query string), the client address and, for a token, its public
 * claims (`iss`, `sub`, `jti`) are written: never a credential, a header or a body. Internal calls (Cloud Code
 * with master, jobs) never pass through the HTTP pipeline and are not logged.
 */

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
}

/** Refusal lines allowed per window: a flood of wrong keys must not fill the disk. */
export const MASTER_REFUSALS_PER_WINDOW = 10;
/** The window, one minute. */
export const MASTER_REFUSAL_WINDOW_MS = 60_000;

/**
 * At most `limit` lines per `windowMs`. What is dropped is counted, and the first line of the next window carries
 * the count (`zenith.suppressed`), so a flood still shows in the logs as a number.
 */
export class AuditWindow {
  #start = -Infinity;
  #used = 0;
  #dropped = 0;
  constructor(
    private readonly limit = MASTER_REFUSALS_PER_WINDOW,
    private readonly windowMs = MASTER_REFUSAL_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  /** `null` to drop this line; otherwise how many lines were dropped before it. */
  take(): { suppressed: number } | null {
    const t = this.now();
    if (t - this.#start >= this.windowMs) {
      this.#start = t;
      this.#used = 0;
    }
    if (this.#used >= this.limit) {
      this.#dropped++;
      return null;
    }
    this.#used++;
    const suppressed = this.#dropped;
    this.#dropped = 0;
    return { suppressed };
  }
}

const publicClaim = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v.slice(0, 128) : undefined;

function requestFields(r: MasterAuditRequest): Record<string, unknown> {
  return {
    "http.request.method": r.method,
    "url.path": r.path,
    "client.ip": r.clientIp,
    ...(r.clientIpSource ? { "zenith.client_ip_source": r.clientIpSource } : {}),
    ...(r.appId ? { "zenith.app_id": r.appId } : {}),
  };
}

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

/** A request granted master access by the static master key. */
export function auditMasterKeyUsed(r: MasterAuditRequest): void {
  console.log(
    line(
      "master_key.used",
      "success",
      requestFields(r),
      `Master key used: ${r.method} ${r.path} from ${r.clientIp}`,
    ),
  );
}

/** A request granted master access by a `Zen-Internal-Token`: its public claims, never the token. */
export function auditInternalGrantUsed(r: MasterAuditRequest, grant: InternalGrant): void {
  const issuer = publicClaim(grant.iss);
  const subject = publicClaim(grant.sub);
  const grantId = publicClaim(grant.jti);
  console.log(
    line(
      "internal_token.used",
      "success",
      {
        ...requestFields(r),
        ...(issuer ? { "zenith.internal.iss": issuer } : {}),
        ...(subject ? { "zenith.internal.sub": subject } : {}),
        ...(grantId ? { "zenith.internal.jti": grantId } : {}),
      },
      `Zen-Internal-Token used${
        subject ? ` by ${subject}` : ""
      }: ${r.method} ${r.path} from ${r.clientIp}`,
    ),
  );
}

/** A static master key presented and refused; written only when `window` lets it through. */
export function auditMasterKeyRefused(
  r: MasterAuditRequest,
  reason: MasterRefusal,
  window: AuditWindow,
): void {
  const slot = window.take();
  if (!slot) return;
  console.warn(
    line(
      "master_key.refused",
      "failure",
      {
        ...requestFields(r),
        "reason": reason,
        ...(slot.suppressed ? { "zenith.suppressed": slot.suppressed } : {}),
      },
      `Master key refused (${reason}): ${r.method} ${r.path} from ${r.clientIp}`,
    ),
  );
}
