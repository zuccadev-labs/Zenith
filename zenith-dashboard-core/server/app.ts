/**
 * The dashboard server: sign-in, the list of apps and the proxy to Zenith.
 *
 * | Route | What it does |
 * |---|---|
 * | `GET /api/session` | Who is signed in, its CSRF token and its apps |
 * | `POST /api/login`, `POST /api/logout` | Opens and closes the dashboard session |
 * | `POST`, `DELETE /api/apps/:app/as-user` | Browse as a Zenith user, and stop |
 * | `GET`, `PUT /api/apps/:app/settings` | Views, filters and preferences kept in Zenith (`config.className`) |
 * | `/api/apps/:app/z/*` | Zenith, with the credential added here |
 * | `GET /appicons/*` | `iconsFolder` |
 * | Anything else | The front end |
 */
import {
  appsFor,
  appSlug,
  type DashboardApp,
  type DashboardConfig,
  type DashboardUser,
  isLoopbackHost,
  publicApp,
} from "./config.ts";
import { bodyRefusal, hasOperations, proxyPath, refusal } from "./access.ts";
import { hashPassword, safeEqual, verifyPassword } from "./passwords.ts";
import { answer, callZenith, type Credential, KeyError, ReadOnlyError, UnreachableError } from "./proxy.ts";
import { FailureLimiter } from "./rate-limit.ts";
import { Revoked } from "./revoked.ts";
import {
  type BrowseAs,
  cookieHeader,
  credentialStamp,
  DEFAULT_SESSION_SECONDS,
  readCookie,
  Sealer,
  type Session,
} from "./session.ts";
import { MAX_SETTING, readSettings, type SettingsRequest, writeSetting } from "./settings.ts";
import { consoleFile, fileResponse, indexPage, policy, securityHeaders } from "./static.ts";
import { matchTotp } from "./totp.ts";

const SESSION_COOKIE = "zenith_dashboard";
const AS_COOKIE = "zenith_dashboard_as";
/** Longest life of "browse as": the user's own session in Zenith may be longer. */
const AS_SECONDS = 60 * 60;
const MAX_JSON = 16 * 1024;
/** The largest `/batch` or `/graphql` body: Zenith's own limit. */
const MAX_OPERATIONS = 1024 * 1024;
const PROXY_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip", "cf-connecting-ip", "true-client-ip"];

export interface DashboardOptions {
  config: DashboardConfig;
  /** The built front end. */
  distDir: string;
  /** Each line of the audit log; by default, one JSON line on stdout. */
  audit?: (line: Record<string, unknown>) => void;
  /** How a sign-in is held back; a test passes its own. */
  wait?: (ms: number) => Promise<void>;
}

/** Sign-ins held back at the same time: each keeps a connection open. */
const MAX_HELD = 100;
const MAX_HELD_PER_USER = 5;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Client {
  ip: string;
  local: boolean;
  https: boolean;
}

const fail = (status: number, error: string, extra: Record<string, unknown> = {}, headers?: HeadersInit) =>
  Response.json({ error, ...extra }, { status, headers });

async function readJson(req: Request, max = MAX_JSON): Promise<Record<string, unknown> | null> {
  if (!/^application\/json\b/.test(req.headers.get("content-type") ?? "")) return null;
  const reader = req.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  try {
    const value = JSON.parse(await new Blob(chunks as BlobPart[]).text());
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export type DashboardHandler = (req: Request, address: string) => Promise<Response>;

/** Builds the request handler. `address` is the socket's: never a header, unless `trustProxy` is on. */
export function createDashboard({ config, distDir, audit, wait: hold = sleep }: DashboardOptions): DashboardHandler {
  if (!config.cookieSessionSecret) {
    console.warn("[dashboard] No cookieSessionSecret: everyone signs in again when this process restarts.");
  }
  const sealer = new Sealer(
    config.cookieSessionSecret ?? crypto.randomUUID() + crypto.randomUUID(),
  );
  const log = audit ?? ((line) => console.log(JSON.stringify({ "@timestamp": new Date().toISOString(), ...line })));
  const byAddress = new FailureLimiter(20);
  const byPair = new FailureLimiter(5);
  // Per user from anywhere: it only slows down. Refusing would let a stranger lock the real one out.
  const byUser = new FailureLimiter(20);
  const held = new Map<string, number>();
  let heldInAll = 0;
  const revoked = new Revoked(config.revokedFile);
  /** The settings' classes of each Zenith app, whichever entry of `apps` names them: another one may lack `config`. */
  const settingsClasses = new Map<string, string[]>();
  for (const { appId, config: own } of config.apps) {
    if (own) settingsClasses.set(appId, [...(settingsClasses.get(appId) ?? []), own.className]);
  }
  /** The last one-time code step of each user. */
  const usedSteps = new Map<string, number>();
  const cookiePath = config.mountPath || "/";
  // The same work for a user that does not exist, so the answer's time does not tell which ones do.
  const decoy = config.users.length ? hashPassword(crypto.randomUUID()) : null;

  const clientOf = (req: Request, address: string): Client => {
    let ip = address;
    let https = new URL(req.url).protocol === "https:";
    const relayed = PROXY_HEADERS.some((h) => req.headers.has(h));
    if (config.trustProxy) {
      // The last hop is the one the trusted proxy wrote; the ones before it are the client's word.
      ip = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || address;
      https ||= req.headers.get("x-forwarded-proto")?.split(",").at(-1)?.trim() === "https";
    }
    return { ip, https, local: !relayed && /^(127\.|::1$|::ffff:127\.)/.test(address) };
  };

  const sessionOf = async (req: Request): Promise<{ session: Session; user: DashboardUser | null } | null> => {
    if (!config.users.length) {
      // Only reachable from this machine (config.ts, and the Host check below against DNS rebinding).
      return { session: { sid: "local", user: "local", stamp: "", exp: 0 }, user: null };
    }
    const session = await sealer.open<Session>("session", readCookie(req, SESSION_COOKIE));
    if (!session || revoked.has(session.sid)) return null;
    const user = config.users.find((u) => u.user === session.user);
    if (!user || !(await safeEqual(session.stamp, await credentialStamp(sealer, user)))) return null;
    return { session, user };
  };

  /** Another site cannot set this header nor read the token, and its Origin is not ours. */
  const csrfOk = async (req: Request, sid: string): Promise<boolean> =>
    sameOrigin(req) &&
    await safeEqual(req.headers.get("x-dashboard-csrf") ?? "", await sealer.digest("csrf", sid));

  const sameOrigin = (req: Request): boolean => {
    const site = req.headers.get("sec-fetch-site");
    if (site && site !== "same-origin") return false;
    const origin = req.headers.get("origin");
    if (!origin) return true;
    const host = config.trustProxy && req.headers.get("x-forwarded-host") || req.headers.get("host");
    return URL.canParse(origin) && new URL(origin).host === (host ?? new URL(req.url).host);
  };

  const login = async (req: Request, client: Client): Promise<Response> => {
    if (!sameOrigin(req)) return fail(403, "Cross-site request refused.");
    const body = await readJson(req);
    const name = body?.user, pass = body?.pass, otp = body?.otp;
    if (typeof name !== "string" || typeof pass !== "string" || pass.length > 1024 || name.length > 256) {
      return fail(400, "user and pass are required.");
    }
    const pair = `${client.ip}\0${name}`;
    const wait = Math.max(byAddress.retryAfter(client.ip), byPair.retryAfter(pair));
    if (wait) {
      return fail(429, "Too many attempts.", { reason: "rate_limited", retryAfter: wait }, {
        "retry-after": String(wait),
      });
    }
    byAddress.hit(client.ip);
    byPair.hit(pair);
    // Up to 10 seconds, the longer the more attempts there are at this user.
    const pressed = byUser.count(name);
    byUser.hit(name);
    const delay = pressed >= byUser.limit ? Math.min(10_000, 500 * (pressed - byUser.limit + 1)) : 0;
    const waiting = held.get(name) ?? 0;
    // With too many waiting, nobody else waits: the right password still gets in and the rest are told to come back.
    const crowded = delay > 0 && (waiting >= MAX_HELD_PER_USER || heldInAll >= MAX_HELD);
    if (delay && !crowded) {
      held.set(name, waiting + 1);
      heldInAll++;
      try {
        await hold(delay);
      } finally {
        heldInAll--;
        const left = held.get(name)! - 1;
        if (left) held.set(name, left);
        else held.delete(name);
      }
    }
    const wrong = (message: string, reason: string): Response => {
      if (!crowded) return fail(401, message, { reason });
      const retryAfter = Math.ceil(delay / 1000);
      return fail(429, "Too many attempts.", { reason: "rate_limited", retryAfter }, {
        "retry-after": String(retryAfter),
      });
    };
    const user = config.users.find((u) => u.user === name);
    const good = await verifyPassword(pass, user?.pass ?? (await decoy)!);
    const event = { "event.action": "dashboard.login", "client.ip": client.ip, "user.name": user?.user ?? "unknown" };
    if (!user || !good) {
      log({ ...event, "event.outcome": "failure" });
      return wrong("Wrong user or password.", "bad_credentials");
    }
    if (user.mfa) {
      if (typeof otp !== "string" || !otp) {
        return fail(401, "A one-time code is required.", { reason: "mfa_required" });
      }
      const step = await matchTotp(user.mfa, otp, {
        algorithm: user.mfaAlgorithm,
        digits: user.mfaDigits,
        period: user.mfaPeriod,
      });
      if (step === null || step <= (usedSteps.get(user.user) ?? -1)) {
        log({ ...event, "event.outcome": "failure", reason: "otp" });
        return wrong("Wrong one-time code.", "bad_otp");
      }
      usedSteps.set(user.user, step);
    }
    byAddress.clear(client.ip);
    byPair.clear(pair);
    log({ ...event, "event.outcome": "success" });
    const session: Session = {
      sid: crypto.randomUUID(),
      user: user.user,
      stamp: await credentialStamp(sealer, user),
      exp: Math.floor(Date.now() / 1000) + (config.cookieSessionMaxAge || DEFAULT_SESSION_SECONDS),
    };
    const res = await describe(session, user);
    res.headers.append(
      "set-cookie",
      cookieHeader(SESSION_COOKIE, await sealer.seal("session", session), {
        path: cookiePath,
        secure: client.https,
        maxAge: config.cookieSessionMaxAge || undefined,
      }),
    );
    return res;
  };

  const describe = async (session: Session, user: DashboardUser | null, as?: BrowseAs | null) =>
    Response.json({
      user: session.user,
      canSignOut: !!user,
      csrf: await sealer.digest("csrf", session.sid),
      apps: appsFor(config, user).map(({ app, readOnly }) => publicApp(app, readOnly, session.user)),
      browsingAs: as ? { app: as.app, username: as.username, objectId: as.objectId } : null,
    }, { headers: { "cache-control": "no-store" } });

  const browseAs = async (req: Request, sid: string): Promise<BrowseAs | null> => {
    const as = await sealer.open<BrowseAs>("as", readCookie(req, AS_COOKIE));
    return as?.sid === sid ? as : null;
  };

  /** Signs in to Zenith as one of its users, with the user's own password. The master credential plays no part. */
  const startBrowsing = async (req: Request, sid: string, app: DashboardApp, client: Client) => {
    const body = await readJson(req);
    const { username, password, mfaToken, code } = body ?? {};
    const second = typeof mfaToken === "string" && typeof code === "string";
    if (!second && (typeof username !== "string" || typeof password !== "string")) {
      return fail(400, "username and password are required.");
    }
    const upstream = await callZenith(app, second ? "/login/mfa" : "/login", { kind: "none" }, {
      method: "POST",
      headers: new Headers({ "content-type": "application/json" }),
      body: JSON.stringify(second ? { mfaToken, code } : { username, password }),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await upstream.json().catch(() => null);
    if (!upstream.ok || typeof data?.sessionToken !== "string") {
      if (typeof data?.mfaToken === "string") {
        return fail(400, "A one-time code is required.", { reason: "mfa_required", mfaToken: data.mfaToken });
      }
      return fail(400, typeof data?.error === "string" ? data.error : "Zenith refused the sign-in.", {
        reason: "zenith",
        code: data?.code,
      });
    }
    const as: BrowseAs = {
      sid,
      app: appSlug(app),
      token: data.sessionToken,
      username: String(data.username ?? username ?? data.objectId),
      objectId: String(data.objectId),
      exp: Math.floor(Date.now() / 1000) + AS_SECONDS,
    };
    return Response.json({ app: as.app, username: as.username, objectId: as.objectId }, {
      headers: {
        "set-cookie": cookieHeader(AS_COOKIE, await sealer.seal("as", as), {
          path: cookiePath,
          secure: client.https,
          maxAge: AS_SECONDS,
        }),
      },
    });
  };

  const api = async (req: Request, path: string, client: Client): Promise<Response> => {
    if (path === "/api/login" && req.method === "POST") return await login(req, client);
    const who = await sessionOf(req);
    if (!who) return fail(401, "Sign in first.", { reason: "signed_out" });
    const { session, user } = who;
    const read = req.method === "GET" || req.method === "HEAD";
    if (!read && !(await csrfOk(req, session.sid))) return fail(403, "Cross-site request refused.");

    if (path === "/api/session" && req.method === "GET") {
      return await describe(session, user, await browseAs(req, session.sid));
    }
    if (path === "/api/logout" && req.method === "POST") {
      if (user) await revoked.add(session.sid, session.exp);
      const res = Response.json({});
      for (const name of [SESSION_COOKIE, AS_COOKIE]) {
        res.headers.append(
          "set-cookie",
          cookieHeader(name, "", { path: cookiePath, secure: client.https, maxAge: 0 }),
        );
      }
      return res;
    }

    const route = path.match(/^\/api\/apps\/([^/]+)\/(as-user$|settings$|z(?=\/))(.*)$/);
    if (!route) return fail(404, "Not found.");
    let slug: string;
    try {
      slug = decodeURIComponent(route[1]);
    } catch {
      return fail(404, "Not found.");
    }
    const grant = appsFor(config, user).find((a) => appSlug(a.app) === slug);
    if (!grant) return fail(404, "Not found.");
    const { app, readOnly } = grant;
    const as = await browseAs(req, session.sid);

    if (route[2] === "as-user") {
      if (req.method === "POST") return await startBrowsing(req, session.sid, app, client);
      if (req.method !== "DELETE") return fail(405, "Method not allowed.");
      if (as?.app === slug) {
        const out = await callZenith(app, "/logout", { kind: "session", token: as.token }, {
          method: "POST",
          signal: AbortSignal.timeout(10_000),
        }).catch(() => null);
        await out?.body?.cancel();
      }
      return Response.json({}, {
        headers: { "set-cookie": cookieHeader(AS_COOKIE, "", { path: cookiePath, secure: client.https, maxAge: 0 }) },
      });
    }

    if (route[2] === "settings") {
      if (!app.config) return fail(404, "Not found.");
      const asked = {
        app,
        user: session.user,
        readOnly,
        signal: req.signal,
        sign: (text) => sealer.signSetting(text),
      } as SettingsRequest;
      if (req.method === "GET") return await readSettings(asked);
      if (req.method !== "PUT") return fail(405, "Method not allowed.");
      const body = await readJson(req, MAX_SETTING);
      if (!body) return fail(400, "The body must be a JSON object of at most 100 KiB.");
      log({
        "event.action": "dashboard.setting",
        "client.ip": client.ip,
        "user.name": session.user,
        "zenith.app": app.appId,
        "zenith.setting": String(body.key).slice(0, 200),
      });
      return await writeSetting(asked, body);
    }

    const segments = proxyPath(route[3]);
    if (!segments) return fail(400, "Invalid path.");
    const search = new URL(req.url).search;
    const asked = {
      method: req.method,
      path: segments,
      query: new URLSearchParams(search),
      readOnly,
      preventSchemaEdits: app.preventSchemaEdits,
      preventDataExport: app.preventDataExport,
      settingsClasses: settingsClasses.get(app.appId),
    };
    let refused = refusal(asked);
    let body: BodyInit | null = read ? null : req.body;
    if (!refused && hasOperations(req.method, segments)) {
      const operations = await readJson(req, MAX_OPERATIONS);
      if (!operations) return fail(400, "The body must be a JSON object of at most 1 MiB.");
      refused = bodyRefusal(asked, operations);
      // What was checked is what goes, not the bytes that came: both must mean the same to Zenith.
      body = JSON.stringify(operations);
    }
    if (refused) return fail(403, refused, { reason: "dashboard" });

    let credential: Credential = { kind: "master", user: session.user, readOnly };
    if (req.headers.get("x-dashboard-as-user")) {
      // Never fall back to master: a user's view with more than the user's access would be a lie.
      if (as?.app !== slug) return fail(409, "No longer browsing as a user.", { reason: "as_user_ended" });
      credential = { kind: "session", token: as.token };
    }
    if (!read) {
      log({
        "event.action": "dashboard.write",
        "client.ip": client.ip,
        "user.name": session.user,
        "zenith.app": app.appId,
        "http.request.method": req.method,
        "url.path": route[3],
        ...(credential.kind === "session" ? { "zenith.as": as!.objectId } : {}),
      });
    }
    return await answer(
      await callZenith(app, route[3] + search, credential, {
        method: req.method,
        headers: req.headers,
        body,
        signal: req.signal,
      }),
      segments[0] === "files",
    );
  };

  const route = async (req: Request, client: Client): Promise<Response> => {
    const url = new URL(req.url);
    if (!config.users.length && (!client.local || !isLoopbackHost(url.hostname))) {
      return fail(403, "Configure users[] to open the dashboard from another machine.");
    }
    if (!client.https && !client.local && !config.allowInsecureHTTP) {
      return fail(403, "The dashboard needs HTTPS: set sslKey and sslCert, or trustProxy behind an HTTPS proxy.");
    }
    if (config.mountPath) {
      if (url.pathname !== config.mountPath && !url.pathname.startsWith(`${config.mountPath}/`)) {
        return fail(404, "Not found.");
      }
    }
    const path = url.pathname.slice(config.mountPath.length) || "/";
    if (path === "/healthz") return Response.json({ status: "ok" });
    if (path.startsWith("/api/")) return await api(req, path, client);
    if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "Method not allowed.");
    if (path.startsWith("/appicons/")) {
      const icon = config.iconsFolder && await fileResponse(config.iconsFolder, path.slice(10), "max-age=3600");
      if (!icon) return fail(404, "Not found.");
      // An operator's SVG opened on its own runs no script.
      icon.headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      return icon;
    }
    if (path.startsWith("/assets/")) {
      return await fileResponse(distDir, path, "public, max-age=31536000, immutable") ?? fail(404, "Not found.");
    }
    const file = await consoleFile(distDir, path) ||
      (path !== "/index.html" && await fileResponse(distDir, path, "max-age=3600"));
    if (file) return file;
    const page = await indexPage(distDir, config.mountPath);
    // Only whoever is signed in learns the hosts of the apps it sees, and only its page opens to them.
    const who = await sessionOf(req);
    const apps = who ? appsFor(config, who.user) : [];
    const media = apps.flatMap(({ app }) => app.mediaHosts ?? []);
    // A panel's buttons are not for who only looks.
    const actions = apps.flatMap(({ app, readOnly }) => (readOnly ? [] : app.actionHosts ?? []));
    if (media.length || actions.length) page.headers.set("content-security-policy", policy(media, actions));
    return page;
  };

  return async (req, address) => {
    const client = clientOf(req, address);
    let res: Response;
    try {
      res = await route(req, client);
    } catch (e) {
      if (req.signal.aborted) return new Response(null, { status: 499 });
      const down = e instanceof UnreachableError;
      if (e instanceof ReadOnlyError) {
        console.error("[dashboard]", e.message);
        res = fail(502, "This Zenith does not limit read-only access: update it, or check readOnlyMasterKey.", {
          reason: "read_only_unsupported",
        });
        securityHeaders(res.headers, client.https);
        return res;
      }
      if (e instanceof KeyError) {
        console.error("[dashboard]", e.message);
        res = fail(502, "The dashboard could not get this app's key: see its log.", { reason: "no_key" });
        securityHeaders(res.headers, client.https);
        return res;
      }
      console.error("[dashboard]", down ? "Zenith cannot be reached" : (e as Error)?.stack ?? e);
      res = down
        ? fail(502, "Zenith cannot be reached: check serverURL and that it is running.", { reason: "unreachable" })
        : fail(500, "Internal error.");
    }
    securityHeaders(res.headers, client.https);
    return res;
  };
}
