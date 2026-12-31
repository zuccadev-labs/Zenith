/**
 * The business dashboard's server: people sign in with their Zenith account, and every request goes to Zenith as them.
 *
 * | Route | What it does |
 * |---|---|
 * | `GET /api/apps` | The apps of the configuration: name and address in the dashboard |
 * | `GET /api/apps/:app/session` | Who is signed in to that app |
 * | `GET /api/apps/:app/login` | Whether this Zenith takes passkeys |
 * | `GET /api/apps/:app/captcha` | The frame with the CAPTCHA of the sign-in, if the app has one |
 * | `POST /api/apps/:app/login`, `/login/mfa`, `/login/mfa/options` | Password and second factor |
 * | `POST /api/apps/:app/login/passkey/options`, `/login/passkey` | Passkey |
 * | `POST /api/apps/:app/logout` | Closes the session, also in Zenith |
 * | `/api/apps/:app/z/*` | Zenith, with the person's session added here |
 *
 * The session token stays in an encrypted HttpOnly cookie, one per app. The browser never gets it, nor any other of
 * Zenith's: {@link answer} takes them out, and the half-done sign-in of a second factor travels sealed.
 */
import { proxyPath } from "../../zenith-dashboard-core/server/access.ts";
import type { DashboardHandler } from "../../zenith-dashboard-core/server/app.ts";
import { captchaHeader, captchaPage, captchaRefusal } from "../../zenith-dashboard-core/server/captcha.ts";
import { appSlug, type DashboardApp } from "../../zenith-dashboard-core/server/config.ts";
import { type Client, clientOf, fail, readJson, sameOrigin } from "../../zenith-dashboard-core/server/http.ts";
import { safeEqual } from "../../zenith-dashboard-core/server/passwords.ts";
import { answer, callZenith, type Credential, UnreachableError } from "../../zenith-dashboard-core/server/proxy.ts";
import { FailureLimiter } from "../../zenith-dashboard-core/server/rate-limit.ts";
import { Revoked } from "../../zenith-dashboard-core/server/revoked.ts";
import {
  cookieHeader,
  DEFAULT_SESSION_SECONDS,
  readCookie,
  Sealer,
} from "../../zenith-dashboard-core/server/session.ts";
import { fileResponse, indexPage, securityHeaders } from "../../zenith-dashboard-core/server/static.ts";
import { allowed } from "./access.ts";
import type { AdminConfig } from "./config.ts";

/** A person's session in one app. Only this server can read it. */
interface Session {
  /** Random id: what logout revokes and what the CSRF token is derived from. */
  sid: string;
  app: string;
  /** Zenith's session token. */
  token: string;
  userId: string;
  username: string;
  exp: number;
}

/** A sign-in that waits for its second factor. Sealed: the browser keeps it without being able to use it elsewhere. */
interface Ticket {
  app: string;
  mfaToken: string;
  exp: number;
}
const TICKET_SECONDS = 10 * 60;
const PASSKEYS_MS = 5 * 60_000;

export interface AdminOptions {
  config: AdminConfig;
  /** The built front end. */
  distDir: string;
  /** Each line of the audit log; by default, one JSON line on stdout. */
  audit?: (line: Record<string, unknown>) => void;
}

/** What Zenith's "invalid" (101) means in each step. */
const WHEN_INVALID: Record<string, string> = {
  "dashboard.login": "bad_credentials",
  "dashboard.login.passkey": "bad_passkey",
  "dashboard.login.mfa": "expired",
};

const publicApp = (app: DashboardApp) => ({
  slug: appSlug(app),
  appName: app.appName,
  production: !!app.production,
  iconName: app.iconName,
});

const isRead = (method: string): boolean => method === "GET" || method === "HEAD";

export function createAdmin({ config, distDir, audit }: AdminOptions): DashboardHandler {
  if (!config.cookieSessionSecret) {
    console.warn("[dashboard] No cookieSessionSecret: everyone signs in again when this process restarts.");
  }
  const sealer = new Sealer(config.cookieSessionSecret ?? crypto.randomUUID() + crypto.randomUUID());
  const log = audit ?? ((line) => console.log(JSON.stringify({ "@timestamp": new Date().toISOString(), ...line })));
  const byAddress = new FailureLimiter(20);
  const byPair = new FailureLimiter(5);
  const revoked = new Revoked(config.revokedFile);
  const cookiePath = config.mountPath || "/";
  const lifetime = config.cookieSessionMaxAge || DEFAULT_SESSION_SECONDS;

  /** One cookie per app, so signing in to one does not sign out of another. The name says nothing of the app. */
  const cookieName = async (slug: string) => `zenith_admin_${(await sealer.digest("cookie", slug)).slice(0, 12)}`;

  const dropCookie = async (res: Response, slug: string, client: Client): Promise<Response> => {
    res.headers.append(
      "set-cookie",
      cookieHeader(await cookieName(slug), "", { path: cookiePath, secure: client.https, maxAge: 0 }),
    );
    return res;
  };

  const sessionOf = async (req: Request, slug: string): Promise<Session | null> => {
    const session = await sealer.open<Session>("admin", readCookie(req, await cookieName(slug)));
    return session?.app === slug && !revoked.has(session.sid) ? session : null;
  };

  const describe = async (s: Session): Promise<Response> =>
    Response.json({ userId: s.userId, username: s.username, csrf: await sealer.digest("csrf", s.sid) }, {
      headers: { "cache-control": "no-store" },
    });

  const post = (
    app: DashboardApp,
    path: string,
    body: unknown,
    client: Client,
    credential: Credential,
    headers: Record<string, string> = {},
  ) =>
    callZenith(app, path, credential, {
      method: "POST",
      headers: new Headers({ "content-type": "application/json", "user-agent": client.agent, ...headers }),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
      clientIp: client.ip,
    });

  /** What Zenith answered to a step of the sign-in: a session, a second factor to pass, or why not. */
  const settle = async (upstream: Response, app: DashboardApp, client: Client, event: Record<string, unknown>) => {
    const slug = appSlug(app);
    const data = await upstream.json().catch(() => null) as Record<string, unknown> | null;
    if (upstream.ok && typeof data?.sessionToken === "string") {
      const session: Session = {
        sid: crypto.randomUUID(),
        app: slug,
        token: data.sessionToken,
        userId: String(data.objectId),
        username: String(data.username ?? data.objectId),
        exp: Math.floor(Date.now() / 1000) + lifetime,
      };
      log({ ...event, "event.outcome": "success", "user.id": session.userId });
      byAddress.clear(client.ip);
      const res = await describe(session);
      res.headers.append(
        "set-cookie",
        cookieHeader(await cookieName(slug), await sealer.seal("admin", session), {
          path: cookiePath,
          secure: client.https,
          maxAge: config.cookieSessionMaxAge || undefined,
        }),
      );
      return res;
    }
    if (typeof data?.mfaToken === "string") {
      const ticket: Ticket = {
        app: slug,
        mfaToken: data.mfaToken,
        exp: Math.floor(Date.now() / 1000) + TICKET_SECONDS,
      };
      return fail(401, "A second factor is required.", {
        reason: "mfa_required",
        ticket: await sealer.seal("ticket", ticket),
        methods: Array.isArray(data.methods) ? data.methods.filter((m) => typeof m === "string") : [],
      });
    }
    log({ ...event, "event.outcome": "failure", "zenith.code": data?.code });
    const asked = captchaRefusal(data, app.captcha);
    if (asked) return asked;
    if (upstream.status === 429) {
      const retryAfter = Number(upstream.headers.get("retry-after")) || 60;
      return fail(429, "Too many attempts.", { reason: "rate_limited", retryAfter });
    }
    const reason = upstream.status === 501
      ? "not_offered"
      : data?.code === 210
      ? "bad_otp"
      : data?.code === 142
      ? "expired"
      : data?.code === 101
      ? WHEN_INVALID[String(event["event.action"])]
      : "zenith";
    return fail(
      upstream.status >= 500 && reason === "zenith" ? 502 : 400,
      typeof data?.error === "string" ? data.error : "Zenith refused the sign-in.",
      { reason, code: data?.code },
    );
  };

  const passkeys = new Map<string, { yes: boolean; until: number }>();
  /** Asked now and then, not once per visit: each question opens a ceremony in Zenith. */
  const takesPasskeys = async (app: DashboardApp, client: Client): Promise<boolean> => {
    const known = passkeys.get(app.appId);
    if (known && known.until > Date.now()) return known.yes;
    const upstream = await post(app, "/login/passkey/options", {}, client, { kind: "none" });
    await upstream.body?.cancel();
    // Only an answer about passkeys is kept: too many requests or a failure says nothing of them.
    if (upstream.ok || upstream.status === 501 || upstream.status === 404) {
      passkeys.set(app.appId, { yes: upstream.ok, until: Date.now() + PASSKEYS_MS });
    }
    return upstream.ok;
  };

  /** Everything of the sign-in, before there is a session. */
  const signIn = async (req: Request, step: string, app: DashboardApp, client: Client): Promise<Response> => {
    if (!sameOrigin(req, config.trustProxy)) return fail(403, "Cross-site request refused.");
    const slug = appSlug(app);
    const body = await readJson(req, 64 * 1024);
    if (!body) return fail(400, "A JSON object is required.");
    const { username, password } = body;
    const named = step === "/login";
    if (
      named &&
      (typeof username !== "string" || typeof password !== "string" || !username || !password ||
        username.length > 256 || password.length > 1024)
    ) return fail(400, "username and password are required.");

    // Zenith has its own limits per account; these also hold when it does not know the person's address.
    const pair = `${client.ip}\0${slug}\0${username}`;
    const wait = Math.max(byAddress.retryAfter(client.ip), named ? byPair.retryAfter(pair) : 0);
    if (wait) {
      return fail(429, "Too many attempts.", { reason: "rate_limited", retryAfter: wait }, {
        "retry-after": String(wait),
      });
    }
    const options = step.endsWith("/options");
    if (!options) byAddress.hit(client.ip);
    const none: Credential = { kind: "none" };
    const event = { "client.ip": client.ip, "zenith.app": app.appId };

    if (named) {
      byPair.hit(pair);
      const res = await settle(
        await post(app, "/login", { username, password }, client, none, captchaHeader(body.captcha)),
        app,
        client,
        { ...event, "event.action": "dashboard.login" },
      );
      if (res.ok) byPair.clear(pair);
      return res;
    }
    if (step === "/login/passkey") {
      const { ceremony, response } = body;
      return await settle(await post(app, "/login/passkey", { ceremony, response }, client, none), app, client, {
        ...event,
        "event.action": "dashboard.login.passkey",
      });
    }
    if (step === "/login/passkey/options") {
      const upstream = await post(app, "/login/passkey/options", {}, client, none);
      if (upstream.ok) return await answer(upstream);
      await upstream.body?.cancel();
      return fail(400, "Zenith does not offer passkeys.", { reason: "not_offered" });
    }
    const ticket = await sealer.open<Ticket>("ticket", typeof body.ticket === "string" ? body.ticket : undefined);
    if (ticket?.app !== slug) return fail(400, "This sign-in took too long.", { reason: "expired" });
    const { mfaToken } = ticket;
    if (options) {
      const upstream = await post(app, "/login/mfa/webauthn/options", { mfaToken }, client, none);
      if (upstream.ok) return await answer(upstream);
      return await settle(upstream, app, client, { ...event, "event.action": "dashboard.login.mfa" });
    }
    const { code, recoveryCode, webauthn } = body;
    return await settle(
      await post(app, "/login/mfa", { mfaToken, code, recoveryCode, webauthn }, client, none),
      app,
      client,
      { ...event, "event.action": "dashboard.login.mfa" },
    );
  };

  /** Whether Zenith says that the session itself is over (209), and not only that this may not be done. */
  const isOver = async (upstream: Response): Promise<boolean> =>
    (upstream.status === 400 || upstream.status === 401) &&
    (await upstream.clone().json().catch(() => null))?.code === 209;

  const api = async (req: Request, path: string, client: Client): Promise<Response> => {
    if (path === "/api/apps" && isRead(req.method)) {
      return Response.json({ apps: config.apps.map(publicApp) }, { headers: { "cache-control": "no-store" } });
    }
    const route = path.match(/^\/api\/apps\/([^/]+)(\/.+)$/);
    let slug = "";
    try {
      slug = decodeURIComponent(route?.[1] ?? "");
    } catch {
      // Not found below.
    }
    const app = config.apps.find((a) => appSlug(a) === slug);
    if (!route || !app) return fail(404, "Not found.");
    const rest = route[2];
    if (rest === "/login" && isRead(req.method)) return Response.json({ passkeys: await takesPasskeys(app, client) });
    if (rest === "/captcha" && isRead(req.method) && app.captcha) {
      return captchaPage(app.captcha, new URL(req.url).searchParams);
    }
    const steps = ["/login", "/login/mfa", "/login/mfa/options", "/login/passkey", "/login/passkey/options"];
    if (steps.includes(rest)) {
      return req.method === "POST" ? await signIn(req, rest, app, client) : fail(405, "Method not allowed.");
    }

    const session = await sessionOf(req, slug);
    if (!session) return fail(401, "Sign in first.", { reason: "signed_out" });
    if (rest === "/session" && isRead(req.method)) return await describe(session);
    // Another site cannot set this header nor read the token, and its Origin is not ours.
    if (
      !isRead(req.method) &&
      !(sameOrigin(req, config.trustProxy) &&
        await safeEqual(req.headers.get("x-dashboard-csrf") ?? "", await sealer.digest("csrf", session.sid)))
    ) return fail(403, "Cross-site request refused.");
    const credential: Credential = { kind: "session", token: session.token };

    if (rest === "/logout" && req.method === "POST") {
      // Here first: the session is over for this dashboard even when Zenith cannot be told.
      await revoked.add(session.sid, session.exp);
      const out = await post(app, "/logout", {}, client, credential).catch(() => null);
      await out?.body?.cancel();
      return await dropCookie(Response.json({ closedInZenith: !!out?.ok }), slug, client);
    }

    if (!rest.startsWith("/z/")) return fail(404, "Not found.");
    const raw = rest.slice(2);
    const segments = proxyPath(raw);
    if (!segments) return fail(400, "Invalid path.");
    if (!allowed(req.method, segments)) {
      return fail(403, "This route is not available from the dashboard.", { reason: "dashboard" });
    }
    const upstream = await callZenith(app, raw + new URL(req.url).search, credential, {
      method: req.method,
      headers: req.headers,
      body: isRead(req.method) ? null : req.body,
      signal: req.signal,
      clientIp: client.ip,
    });
    if (!isRead(req.method)) {
      log({
        "event.action": "dashboard.write",
        "event.outcome": upstream.ok ? "success" : "failure",
        "client.ip": client.ip,
        "user.id": session.userId,
        "zenith.app": app.appId,
        "http.request.method": req.method,
        "url.path": raw,
      });
    }
    if (await isOver(upstream)) {
      await upstream.body?.cancel();
      return await dropCookie(fail(401, "The session has ended.", { reason: "signed_out" }), slug, client);
    }
    return await answer(upstream, segments[0] === "files");
  };

  const route = async (req: Request, client: Client): Promise<Response> => {
    const url = new URL(req.url);
    if (!client.https && !client.local && !config.allowInsecureHTTP) {
      return fail(403, "The dashboard needs HTTPS: set sslKey and sslCert, or trustProxy behind an HTTPS proxy.");
    }
    if (config.mountPath && url.pathname !== config.mountPath && !url.pathname.startsWith(`${config.mountPath}/`)) {
      return fail(404, "Not found.");
    }
    const path = url.pathname.slice(config.mountPath.length) || "/";
    if (path === "/healthz") return Response.json({ status: "ok" });
    if (path.startsWith("/api/")) return await api(req, path, client);
    if (!isRead(req.method)) return fail(405, "Method not allowed.");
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
    return (path !== "/index.html" && await fileResponse(distDir, path, "max-age=3600")) ||
      await indexPage(distDir, config.mountPath);
  };

  return async (req, address) => {
    const client = clientOf(req, address, config.trustProxy);
    let res: Response;
    try {
      res = await route(req, client);
    } catch (e) {
      if (req.signal.aborted) return new Response(null, { status: 499 });
      const down = e instanceof UnreachableError;
      console.error("[dashboard]", down ? "Zenith cannot be reached" : (e as Error)?.stack ?? e);
      res = down
        ? fail(502, "Zenith cannot be reached: check serverURL and that it is running.", { reason: "unreachable" })
        : fail(500, "Internal error.");
    }
    securityHeaders(res.headers, client.https);
    // Passkeys need it, and only for this page.
    res.headers.set(
      "permissions-policy",
      `${res.headers.get("permissions-policy")}, publickey-credentials-get=(self), publickey-credentials-create=(self)`,
    );
    return res;
  };
}
