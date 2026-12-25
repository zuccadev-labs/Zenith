/** The way from the dashboard to Zenith: adds the credential on this side and takes every token out of the answer. */
import { signInternalToken } from "../../zenith-backend/src/security/internal-token.ts";
import { ConfigError, type DashboardApp, isKey, isLoopbackHost, type Key } from "./config.ts";

/** Headers of the browser's request that Zenith needs (it names a session by its browser). Any other (cookies, credentials, proxy headers) stays here. */
const FORWARD = [
  "accept",
  "content-type",
  "if-none-match",
  "if-modified-since",
  "range",
  "user-agent",
  "zen-captcha-token",
];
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

/** There is no read-only access to give: a read-only user gets nothing rather than more than it should. */
export class ReadOnlyError extends Error {}

/** Whether each app's Zenith limits a read-only credential. Only a yes is kept, and not for long: engines change. */
const honoured = new WeakMap<DashboardApp, { answer: Promise<boolean>; until: number }>();
const HONOURED_MS = 5 * 60_000;

/**
 * Asks now and then for the engine's log, which read-only access never opens. An engine that does not know the `readonly` claim
 * would answer it, as it would everything else.
 */
export function honoursReadOnly(app: DashboardApp): Promise<boolean> {
  const known = honoured.get(app);
  if (known && known.until > Date.now()) return known.answer;
  const asked = (async () => {
    const res = await send(app, "/zen/logs?limit=1", { kind: "master", user: "check", readOnly: true }, {
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status !== 403) {
      await res.body?.cancel();
      return false;
    }
    return (await res.json().catch(() => null))?.code === 119;
  })();
  const entry = { answer: asked, until: Date.now() + HONOURED_MS };
  honoured.set(app, entry);
  const forget = () => {
    if (honoured.get(app) === entry) honoured.delete(app);
  };
  asked.then((yes) => yes || forget(), forget);
  return asked;
}

/** A key's function failed: the message says which one, never why, as the reason may carry a secret. */
export class KeyError extends Error {}

const keys = new WeakMap<Exclude<Key, string>, { value: Promise<string>; until: number }>();
/** An app's key, asked again of its function when `masterKeyTtl` is over. A failure is not kept. */
export function keyOf(app: DashboardApp, name: "masterKey" | "readOnlyMasterKey"): Promise<string> {
  const given = app[name]!;
  if (typeof given === "string") return Promise.resolve(given);
  const known = keys.get(given);
  if (known && known.until > Date.now()) return known.value;
  const value = (async () => {
    const said = await Promise.resolve().then(given).catch(() => undefined);
    const answer = typeof said === "string" ? said.trim() : "";
    // Anything else fails as a header, and that error would write the key in the log.
    if (!isKey(answer)) {
      throw new KeyError(`${app.appName}: the function of ${name} gave no key.`);
    }
    return answer;
  })();
  const entry = { value, until: app.masterKeyTtl ? Date.now() + app.masterKeyTtl * 1000 : Infinity };
  keys.set(given, entry);
  value.catch(() => keys.get(given) === entry && keys.delete(given));
  return value;
}

/** The credential, and with master access who is behind it: Zenith keeps the name in `createdBy` and its audit log. */
export async function credentialHeaders(app: DashboardApp, c: Credential): Promise<Record<string, string>> {
  const who: Record<string, string> = c.kind === "master" ? { "Zen-Operator": encodeURIComponent(c.user) } : {};
  return { ...await accessHeaders(app, c), ...who };
}

async function accessHeaders(app: DashboardApp, c: Credential): Promise<Record<string, string>> {
  if (c.kind === "session") return { "X-Parse-Session-Token": c.token };
  if (c.kind === "none") return {};
  // Zenith takes any master key only from its own machine.
  if (c.readOnly && app.readOnlyMasterKey && isLoopbackHost(new URL(app.serverURL).hostname)) {
    const key = await keyOf(app, "readOnlyMasterKey");
    if (app.masterKey && typeof app.readOnlyMasterKey === "function" && key === await keyOf(app, "masterKey")) {
      throw new ReadOnlyError(`${app.appName}: readOnlyMasterKey is the master key.`);
    }
    return { "X-Parse-Master-Key": key };
  }
  if (app.internalTokenKey) {
    return {
      "Zen-Internal-Token": signInternalToken(app.internalTokenKey, {
        sub: `dashboard:${c.user}`,
        appId: app.appId,
        ttlSec: TOKEN_SECONDS,
        ...(c.readOnly ? { readonly: true } : {}),
      }),
    };
  }
  if (c.readOnly) throw new ReadOnlyError(`${app.appName}: no read-only credential.`);
  return { "X-Parse-Master-Key": await keyOf(app, "masterKey") };
}

/** Zenith did not answer: down, a wrong serverURL or too slow. */
export class UnreachableError extends Error {}

interface Init {
  method?: string;
  headers?: Headers;
  body?: BodyInit | null;
  signal?: AbortSignal;
  /** The person's address, for Zenith's limits and audit: it believes it only from its `trustedProxies`. */
  clientIp?: string;
}

/** Calls Zenith, a read-only user only once its engine has shown that it limits that access. */
export async function callZenith(
  app: DashboardApp,
  path: string,
  credential: Credential,
  init: Init = {},
): Promise<Response> {
  if (credential.kind === "master" && credential.readOnly && !(await honoursReadOnly(app))) {
    throw new ReadOnlyError(`${app.appName}: this Zenith does not limit read-only access.`);
  }
  return await send(app, path, credential, init);
}

/** Calls Zenith. A redirect is never followed: the credential would go with it. */
async function send(app: DashboardApp, path: string, credential: Credential, init: Init): Promise<Response> {
  const headers = new Headers();
  for (const name of FORWARD) {
    const value = init.headers?.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("X-Parse-Application-Id", app.appId);
  for (const [k, v] of Object.entries(await credentialHeaders(app, credential))) headers.set(k, v);
  if (init.clientIp) headers.set("X-Forwarded-For", init.clientIp);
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
  _hashed_password: () => true,
  // `_Session`: engine-auth's tokens, sealed, and the digest of ours. The words are common: only that shape goes.
  access: (v) => /^v\d+\.[\w-]{40,}$/.test(v),
  refresh: (v) => /^v\d+\.[\w-]{40,}$/.test(v),
  tokenHash: (v) => /^[0-9a-f]{64}$/.test(v),
};
const MAY_HOLD = /"(sessionToken|_session_token|_hashed_password|access|refresh|tokenHash)"/;
/** Live credentials told by their shape, under any name: session tokens, sealed ones, JWTs, private keys and
 * password hashes. */
const SHAPES =
  /\br:[0-9a-f]{32,}|\bv\d+\.[\w-]{40,}|\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[^"]*|\$argon2\w*\$[^\s",]+(?:,[^\s",]+)*|\$2[aby]\$\d\d\$[./\w]{53}/g;
const HIDDEN = "[hidden]";
/** Masks every value with the shape of a credential. */
export const masked = (text: string): string => text.replace(SHAPES, HIDDEN);

/** The same for a text that arrives in pieces, line by line: no credential spans two lines. */
function maskLines(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  let rest = "";
  return body.pipeThrough(new TextDecoderStream()).pipeThrough(
    new TransformStream<string, string>({
      transform(chunk, out) {
        rest += chunk;
        const end = rest.lastIndexOf("\n") + 1;
        if (!end) return;
        out.enqueue(masked(rest.slice(0, end)));
        rest = rest.slice(end);
      },
      flush: (out) => out.enqueue(masked(rest)),
    }),
  ).pipeThrough(new TextEncoderStream());
}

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
export async function answer(upstream: Response, file = false): Promise<Response> {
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
    if (!MAY_HOLD.test(text)) return new Response(masked(text), { status, headers });
    try {
      const clean = withoutTokens(JSON.parse(text));
      return new Response(masked(clean.changed ? JSON.stringify(clean.value) : text), { status, headers });
    } catch {
      return Response.json({ code: 1, error: "Zenith did not answer with JSON." }, { status: 502 });
    }
  }
  // Files are the app's own and stay byte by byte; any other text is a report: CSV, NDJSON, metrics, a log.
  const report = !file && /^text\/|\bx-ndjson\b/.test(headers.get("content-type") ?? "");
  return new Response(report && upstream.body ? maskLines(upstream.body) : upstream.body, { status, headers });
}
