/**
 * @module @zenith/core/inbound
 *
 * Inbound routes of a micro-app (ADR-022): requests another service sends on a customer's behalf, such as a
 * GitHub, GitLab or Gitea webhook. They carry no Zenith credential; the route proves who they belong to itself,
 * from the request (a signature over the raw body checked with the secret of the customer's integration), and the
 * router then treats the request as that customer's:
 *
 * 1. The body is read up to the route's limit and kept as received (`req.rawBody`).
 * 2. `tenantFrom(req, ctx)` verifies the request and answers the customer it belongs to, or null. Null answers
 *    401 (code 209) and nothing is metered. The caller's own credentials (session, API key, master key) are
 *    dropped on these routes: only what `tenantFrom` verified counts.
 * 3. The gates run with that customer: the tenant gate refuses a suspended or unknown customer, the licenses gate
 *    requires a license in force of the route's `app`, metering counts the request and applies its quotas.
 * 4. Without a license in force (or without the licenses piece) the route answers 403 (code 119) and the handler
 *    does not run.
 */
import type { ZenithRequestContext } from "./types.ts";

/** A request with the body as it arrived: the bytes a signature covers. */
export type RequestWithRawBody = Request & { readonly rawBody: Uint8Array };

/** What `tenantFrom` answers for a verified request. */
export interface InboundIdentity {
  /** The customer the request belongs to. */
  tenantId: string;
  /** Anything the handler needs from the verification (the integration record), as `ctx.inbound.context`. */
  context?: Record<string, unknown>;
}

/** The inbound side of a route: its micro-app and how it verifies and attributes a request. */
export interface InboundSpec {
  /** The micro-app whose license the customer needs (`Zen.Apps.define`). */
  app: string;
  /**
   * Verifies the request and answers its customer, or null when it does not verify. It must take the customer
   * from something it verified (an integration found by an id and whose secret signs the body), never from an
   * unauthenticated header or field.
   */
  tenantFrom: (
    req: RequestWithRawBody,
    // deno-lint-ignore no-explicit-any
    ctx: any,
  ) =>
    | Promise<string | InboundIdentity | null | undefined>
    | string
    | InboundIdentity
    | null
    | undefined;
}

const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** The identity `tenantFrom` answered, or null when it is not a usable one. */
export function inboundIdentity(answer: unknown): InboundIdentity | null {
  if (typeof answer === "string") return TENANT_ID.test(answer) ? { tenantId: answer } : null;
  if (!answer || typeof answer !== "object") return null;
  const a = answer as Record<string, unknown>;
  if (typeof a.tenantId !== "string" || !TENANT_ID.test(a.tenantId)) return null;
  const context = a.context;
  if (
    context !== undefined && (!context || typeof context !== "object" || Array.isArray(context))
  ) {
    return null;
  }
  return {
    tenantId: a.tenantId,
    ...(context ? { context: context as Record<string, unknown> } : {}),
  };
}

/**
 * `req` with `rawBody`: the body's bytes, exactly as received. The router's body limit (body-limit.ts) already
 * leaves them there, so this only reads a body that limit did not read. The request keeps a body of its own, so the
 * handler can still call `req.json()` or `req.text()`. A request that already has it is returned as is.
 */
export async function withRawBody(req: Request): Promise<RequestWithRawBody> {
  if ((req as Partial<RequestWithRawBody>).rawBody instanceof Uint8Array) {
    return req as RequestWithRawBody;
  }
  if (!req.body || req.method === "GET" || req.method === "HEAD") {
    Object.defineProperty(req, "rawBody", { value: new Uint8Array(0), enumerable: false });
    return req as RequestWithRawBody;
  }
  const raw = new Uint8Array(await req.arrayBuffer());
  // `new Request` copies the bytes it is given, so `rawBody` and the body never share a buffer.
  const copy = new Request(req.url, {
    method: req.method,
    headers: req.headers,
    body: raw as BodyInit,
    signal: req.signal,
  });
  // Properties the server put on the request (`__socketAddr`) carry over, as in body-limit.ts.
  for (const key of Object.keys(req)) {
    (copy as unknown as Record<string, unknown>)[key] =
      (req as unknown as Record<string, unknown>)[key];
  }
  Object.defineProperty(copy, "rawBody", { value: raw, enumerable: false });
  return copy as RequestWithRawBody;
}

/** A second request with the same body and `rawBody`, so verifying it leaves the original unread. */
export function cloneWithRawBody(req: RequestWithRawBody): RequestWithRawBody {
  const copy = req.clone();
  for (const key of Object.keys(req)) {
    (copy as unknown as Record<string, unknown>)[key] =
      (req as unknown as Record<string, unknown>)[key];
  }
  Object.defineProperty(copy, "rawBody", { value: req.rawBody, enumerable: false });
  return copy as RequestWithRawBody;
}

/** The credentials an inbound route ignores: only what `tenantFrom` verified counts. */
export const INBOUND_DROPPED_CONTEXT: readonly (keyof ZenithRequestContext | string)[] = [
  "auth",
  "apiKey",
  "apiKeyRejected",
  "masterKey",
  "sessionToken",
  "principal",
  "tenantId",
  "requestedTenantId",
  "user",
];
