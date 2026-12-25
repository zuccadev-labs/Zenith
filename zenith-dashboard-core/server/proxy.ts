/** The way from the dashboard to Zenith: adds the credential on this side and takes every token out of the answer. */
import { signInternalToken } from "../../zenith-backend/src/security/internal-token.ts";
import { ConfigError, type DashboardApp } from "./config.ts";

/** Headers of the browser's request that Zenith needs. Any other (cookies, credentials, proxy headers) stays here. */
const FORWARD = ["accept", "content-type", "if-none-match", "if-modified-since", "range"];
/** Headers of Zenith's answer the browser may see. */
const RETURN = [
  "accept-ranges",
  "content-disposition",
  "content-range",
  "content-type",
  "etag",
  "last-modified",
  "retry-after",
];

/** Life of each `Zen-Internal-Token`: one request, plus the clock difference between the two machines. */
const TOKEN_SECONDS = 60;

export type Credential =
  | { kind: "none" }
  | { kind: "session"; token: string }
  | { kind: "master"; user: string; readOnly: boolean };

/** Loads `internalTokenKeyFile` and checks each signing key once, at start. */
export async function loadKeys(apps: DashboardApp[]): Promise<void> {
  for (const app of apps) {
    if (app.internalTokenKeyFile) {
      app.internalTokenKey = await Deno.readTextFile(app.internalTokenKeyFile).catch(() => {
        throw new ConfigError(`${app.appName}: internalTokenKeyFile cannot be read.`);
      });
    }
    if (!app.internalTokenKey) continue;
    try {
      signInternalToken(app.internalTokenKey, { sub: "dashboard", appId: app.appId });
    } catch {
      throw new ConfigError(`${app.appName}: internalTokenKey is not an RSA private key in PEM.`);
    }
  }
}

export function credentialHeaders(app: DashboardApp, c: Credential): Record<string, string> {
  if (c.kind === "session") return { "X-Parse-Session-Token": c.token };
  if (c.kind === "none") return {};
  if (c.readOnly && app.readOnlyMasterKey) return { "X-Parse-Master-Key": app.readOnlyMasterKey };
  if (app.internalTokenKey) {
    return {
      "Zen-Internal-Token": signInternalToken(app.internalTokenKey, {
        sub: `dashboard:${c.user}`,
        appId: app.appId,
        ttlSec: TOKEN_SECONDS,
      }),
    };
  }
  return { "X-Parse-Master-Key": app.masterKey! };
}

/** Zenith did not answer: down, a wrong serverURL or too slow. */
export class UnreachableError extends Error {}

/** Calls Zenith. A redirect is never followed: the credential would go with it. */
export async function callZenith(
  app: DashboardApp,
  path: string,
  credential: Credential,
  init: { method?: string; headers?: Headers; body?: BodyInit | null; signal?: AbortSignal } = {},
): Promise<Response> {
  const headers = new Headers();
  for (const name of FORWARD) {
    const value = init.headers?.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("X-Parse-Application-Id", app.appId);
  for (const [k, v] of Object.entries(credentialHeaders(app, credential))) headers.set(k, v);
  try {
    return await fetch(app.serverURL + path, {
      method: init.method ?? "GET",
      headers,
      body: init.body ?? undefined,
      signal: init.signal,
      redirect: "manual",
    });
  } catch (e) {
    throw new UnreachableError("Zenith cannot be reached", { cause: e });
  }
}

/** Fields of Zenith's records that hold a live credential, or the material to forge one, and how each is told. */
const SECRETS: Record<string, (value: string) => boolean> = {
  sessionToken: () => true,
  _session_token: () => true,
  // `_Session`: engine-auth's tokens, sealed, and the digest of ours. The words are common: only that shape goes.
  access: (v) => /^v\d+\.[\w-]{40,}$/.test(v),
  refresh: (v) => /^v\d+\.[\w-]{40,}$/.test(v),
  tokenHash: (v) => /^[0-9a-f]{64}$/.test(v),
};
const MAY_HOLD = /"(sessionToken|_session_token|access|refresh|tokenHash)"/;

/** The same value without credentials; `changed` says whether there was any. */
export function withoutTokens(value: unknown): { value: unknown; changed: boolean } {
  let changed = false;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(
      Object.entries(v).flatMap(([k, x]) => {
        // A schema describes the field `sessionToken` with an object: only text is a token.
        if (typeof x === "string" && Object.hasOwn(SECRETS, k) && SECRETS[k](x)) {
          changed = true;
          return [];
        }
        return [[k, walk(x)]];
      }),
    );
  };
  return { value: walk(value), changed };
}

/** Zenith's answer, ready for the browser. Its headers are chosen one by one and any document in it is inert. */
export async function answer(upstream: Response): Promise<Response> {
  const headers = new Headers({
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; sandbox",
    "x-content-type-options": "nosniff",
  });
  for (const name of RETURN) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (upstream.status >= 300 && upstream.status < 400 && upstream.status !== 304) {
    await upstream.body?.cancel();
    return Response.json({ code: 1, error: "Zenith answered with a redirect: check serverURL." }, { status: 502 });
  }
  // This session is the dashboard's: a 401 of Zenith is about its credential, not about the user's sign-in.
  const status = upstream.status === 401 ? 502 : upstream.status;
  if (/\bjson\b/.test(headers.get("content-type") ?? "") && upstream.status !== 304) {
    const text = await upstream.text();
    if (!MAY_HOLD.test(text)) return new Response(text, { status, headers });
    try {
      const clean = withoutTokens(JSON.parse(text));
      return new Response(clean.changed ? JSON.stringify(clean.value) : text, { status, headers });
    } catch {
      return Response.json({ code: 1, error: "Zenith did not answer with JSON." }, { status: 502 });
    }
  }
  return new Response(upstream.body, { status, headers });
}
