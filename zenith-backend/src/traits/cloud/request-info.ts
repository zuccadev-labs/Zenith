/**
 * What Cloud Code learns about the HTTP request behind a function or a trigger, as in Parse Server: `ip`,
 * `installationId`, `headers` and the client's `context`. The headers go without credentials (Parse hands them all).
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";

/** Headers that prove who somebody is: never handed to Cloud Code, where they end in a log or in a webhook. */
const CREDENTIAL =
  /^(proxy-)?authorization$|^cookie|^x-(api-key|auth-token|access-token)$|^cf-access-|^(zen|x-parse)-.*(key|token|secret|proof)$/;

/** The headers of a request without its credentials, with lower-case names. */
export const safeHeaders = (headers: Headers): Record<string, string> =>
  Object.fromEntries([...headers].filter(([name]) => !CREDENTIAL.test(name)));

/**
 * The context an operation starts with: a copy, so its triggers share it and no other operation of the request does.
 * It has no prototype, so a `__proto__` a client sent is a key as any other.
 */
export const clientContext = (sent?: unknown): Record<string, unknown> =>
  Object.assign(Object.create(null), sent);

/** The client's context: `X-Parse-Cloud-Context`, a JSON object (107 otherwise). */
function sentContext(req: Request): Record<string, unknown> | undefined {
  const raw = req.headers.get("Zen-Cloud-Context") ?? req.headers.get("X-Parse-Cloud-Context");
  if (!raw) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch { /* refused below */ }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ZenithError(ZenithErrorCode.INVALID_JSON, "Invalid object for context.", 400);
  }
  return value as Record<string, unknown>;
}

/** What a request tells Cloud Code. */
export interface RequestInfo {
  ip?: string;
  installationId?: string;
  headers: Record<string, string>;
  context?: Record<string, unknown>;
}

export const requestInfo = (
  req: Request,
  ctx?: { clientIp?: string; installationId?: string },
): RequestInfo => ({
  ip: ctx?.clientIp,
  installationId: ctx?.installationId,
  headers: safeHeaders(req.headers),
  context: sentContext(req),
});
