/** The admin server through its handler, over real HTTP to a stand-in Zenith that reports what it received. */
import { assert, assertEquals, assertFalse, assertMatch, assertNotEquals } from "@std/assert";
import { createAdmin } from "../../server/app.ts";
import { parseAdminConfig } from "../../server/config.ts";

const TOKENS: Record<string, string> = {
  ana: `r:${"a11ce5e5".repeat(8)}`,
  carmen: `r:${"ca23e115".repeat(8)}`,
  mario: `r:${"3a2105e5".repeat(8)}`,
};
const MFA_TOKEN = "a-second-factor-token-of-zenith";

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}
interface Test {
  call: (path: string, init?: RequestInit & { ip?: string }) => Promise<Response>;
  post: (path: string, body: unknown, init?: RequestInit & { ip?: string }) => Promise<Response>;
  signIn: (app?: string, user?: string) => Promise<{ cookie: string; csrf: string }>;
  seen: Seen[];
  audit: Record<string, unknown>[];
  /** Sessions Zenith no longer takes. */
  over: Set<string>;
  stop: () => Promise<void>;
}

const CSV = `user,password\nana,token=${"0123456789abcdef".repeat(2)}\n`;

async function withServer(fn: (t: Test) => Promise<void>, config: Record<string, unknown> = {}) {
  const seen: Seen[] = [], audit: Record<string, unknown>[] = [];
  const over = new Set<string>();
  // The CAPTCHA answers Zenith takes, each once. It only asks carmen for one.
  const answers = new Set(["one", "two"]);
  const zenith = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    const body = await req.text();
    seen.push({ method: req.method, url: url.pathname + url.search, headers: Object.fromEntries(req.headers), body });
    const token = req.headers.get("x-parse-session-token") ?? "";
    const signedIn = (name: string) =>
      Response.json({ objectId: `id-${name}`, username: name, sessionToken: TOKENS[name] });
    if (url.pathname === "/login") {
      const { username, password } = JSON.parse(body);
      const solved = req.headers.get("zen-captcha-token");
      if (username === "carmen" && !(solved && answers.delete(solved))) {
        const reason = solved ? "rejected" : "missing";
        return Response.json({ code: 450, reason, error: "A CAPTCHA is needed." }, { status: 400 });
      }
      if (password !== "right") return Response.json({ code: 101, error: "Invalid login." }, { status: 404 });
      if (username !== "mario") return signedIn(username);
      return Response.json({ code: 210, error: "MFA", mfaToken: MFA_TOKEN, methods: ["totp", "recovery"] }, {
        status: 401,
      });
    }
    if (url.pathname === "/login/mfa") {
      const { mfaToken, code } = JSON.parse(body);
      if (mfaToken !== MFA_TOKEN) return Response.json({ code: 101, error: "Expired." }, { status: 400 });
      return code === "123456" ? signedIn("mario") : Response.json({ code: 210, error: "Wrong." }, { status: 400 });
    }
    if (url.pathname === "/login/passkey/options") return Response.json({ code: 1, error: "Off." }, { status: 501 });
    if (over.has(token)) {
      // Zenith answers 400 in some routes and 401 in others.
      return Response.json({ code: 209, error: "Invalid session token" }, {
        status: url.pathname === "/users/me" ? 400 : 401,
      });
    }
    // A person's own text, which happens to look like a credential of theirs.
    if (url.pathname.startsWith("/files/")) return new Response(CSV, { headers: { "content-type": "text/csv" } });
    if (url.pathname === "/admin/users") return Response.json({ code: 119, error: "Not allowed." }, { status: 403 });
    return Response.json({ ok: true, sessionToken: token, note: `was ${token}` }, { headers: { "x-internal": "1" } });
  });
  const handler = createAdmin({
    config: parseAdminConfig({
      cookieSessionSecret: "a secret of thirty-two characters",
      apps: ["one", "two"].map((name) => ({
        appId: `app-${name}`,
        appName: name,
        serverURL: `http://127.0.0.1:${(zenith.addr as Deno.NetAddr).port}`,
      })),
      ...config,
      ...(config.apps
        ? {
          apps: (config.apps as Record<string, unknown>[]).map((a) => ({
            ...a,
            serverURL: `http://127.0.0.1:${(zenith.addr as Deno.NetAddr).port}`,
          })),
        }
        : {}),
    }),
    distDir: "/nowhere",
    audit: (line) => audit.push(line),
  });
  const call: Test["call"] = (path, { ip = "127.0.0.1", ...init } = {}) =>
    handler(new Request(`http://localhost:4041${path}`, init), ip);
  const post: Test["post"] = (path, body, init = {}) =>
    call(path, {
      ...init,
      method: "POST",
      headers: { "content-type": "application/json", ...init.headers },
      body: JSON.stringify(body),
    });
  try {
    await fn({
      call,
      post,
      seen,
      audit,
      over,
      stop: () => zenith.shutdown(),
      signIn: async (app = "one", username = "ana") => {
        const res = await post(`/api/apps/${app}/login`, { username, password: "right" });
        assertEquals(res.status, 200);
        const { csrf } = await res.json();
        return { cookie: res.headers.get("set-cookie")!.split(";")[0], csrf };
      },
    });
  } finally {
    await zenith.shutdown();
  }
}

Deno.test("sign-in: the browser gets an encrypted cookie and never the Zenith session", () =>
  withServer(async ({ post, call, audit, seen }) => {
    const res = await post("/api/apps/one/login", { username: "ana", password: "right" });
    // Zenith names the session by the browser that opened it, and not by this server.
    assertEquals(seen.at(-1)!.headers["user-agent"], navigator.userAgent);
    const text = await res.text(), cookie = res.headers.get("set-cookie")!;
    assertEquals(res.status, 200);
    assertFalse((text + cookie).includes(TOKENS.ana));
    assertMatch(cookie, /HttpOnly; SameSite=Strict/);
    const again = await call("/api/apps/one/session", { headers: { cookie: cookie.split(";")[0] } });
    assertEquals((await again.json()).username, "ana");
    assertEquals(audit[0]["event.outcome"], "success");
    assertFalse(JSON.stringify(audit).includes(TOKENS.ana));
  }));

Deno.test("sign-in: a wrong password is told, counted, and stopped after five", () =>
  withServer(async ({ post, seen }) => {
    for (let i = 0; i < 5; i++) {
      const res = await post("/api/apps/one/login", { username: "ana", password: "wrong" });
      assertEquals([res.status, (await res.json()).reason], [400, "bad_credentials"]);
    }
    const res = await post("/api/apps/one/login", { username: "ana", password: "right" });
    assertEquals(res.status, 429);
    assert(Number(res.headers.get("retry-after")) > 0);
    assertEquals(seen.length, 5);
    await res.body?.cancel();
    const other = await post("/api/apps/one/login", { username: "ana", password: "right" }, { ip: "127.0.0.2" });
    assertEquals(other.status, 200);
    await other.body?.cancel();
  }));

Deno.test("second factor: its token travels sealed, only for its app, and a wrong code can be tried again", () =>
  withServer(async ({ post }) => {
    const first = await post("/api/apps/one/login", { username: "mario", password: "right" });
    const text = await first.text();
    assertEquals(first.status, 401);
    assertEquals(first.headers.get("set-cookie"), null);
    assertFalse(text.includes(MFA_TOKEN));
    const { ticket, methods, reason } = JSON.parse(text);
    assertEquals([reason, methods], ["mfa_required", ["totp", "recovery"]]);
    const wrong = await post("/api/apps/one/login/mfa", { ticket, code: "000000" });
    assertEquals((await wrong.json()).reason, "bad_otp");
    const elsewhere = await post("/api/apps/two/login/mfa", { ticket, code: "123456" });
    assertEquals((await elsewhere.json()).reason, "expired");
    const forged = await post("/api/apps/one/login/mfa", { ticket: MFA_TOKEN, code: "123456" });
    assertEquals((await forged.json()).reason, "expired");
    const good = await post("/api/apps/one/login/mfa", { ticket, code: "123456" });
    assertEquals((await good.json()).username, "mario");
  }));

Deno.test("passkeys: a Zenith without them says so instead of failing", () =>
  withServer(async ({ call, post, seen }) => {
    for (let i = 0; i < 3; i++) assertEquals(await (await call("/api/apps/one/login")).json(), { passkeys: false });
    assertEquals(seen.length, 1);
    const res = await post("/api/apps/one/login/passkey/options", {});
    assertEquals([res.status, (await res.json()).reason], [400, "not_offered"]);
  }));

Deno.test("proxy: a file reaches the person byte by byte", () =>
  withServer(async ({ call, signIn }) => {
    const { cookie } = await signIn();
    const res = await call("/api/apps/one/z/files/f1/people.csv", { headers: { cookie } });
    assertEquals([res.status, await res.text()], [200, CSV]);
  }));

Deno.test("proxy: goes as the person, with their address, and without the browser's own credentials", () =>
  withServer(async ({ call, signIn, seen }) => {
    const { cookie } = await signIn();
    const res = await call("/api/apps/one/z/admin/me?x=1", {
      headers: {
        cookie,
        "x-parse-master-key": "m",
        "x-parse-session-token": "r:other",
        "zen-internal-token": "t",
        "x-forwarded-for": "6.6.6.6",
      },
    });
    const text = await res.text();
    assertEquals(res.status, 200);
    assertFalse(text.includes(TOKENS.ana), "no answer carries the session");
    assertEquals(res.headers.get("x-internal"), null);
    const { url, headers } = seen.at(-1)!;
    assertEquals(url, "/admin/me?x=1");
    assertEquals(headers["x-parse-session-token"], TOKENS.ana);
    assertEquals(headers["x-forwarded-for"], "127.0.0.1");
    for (const name of ["cookie", "x-parse-master-key", "zen-internal-token"]) assertEquals(headers[name], undefined);
  }, { allowInsecureHTTP: true }));

Deno.test("proxy: Zenith's refusal reaches the person as it is", () =>
  withServer(async ({ call, signIn }) => {
    const { cookie } = await signIn();
    const res = await call("/api/apps/one/z/admin/users", { headers: { cookie } });
    assertEquals([res.status, (await res.json()).code], [403, 119]);
  }));

Deno.test("proxy: only the routes of the screens, whatever the method or the spelling", () =>
  withServer(async ({ call, signIn, seen }) => {
    const { cookie, csrf } = await signIn();
    const before = seen.length;
    const headers = { cookie, "x-dashboard-csrf": csrf };
    for (
      const [method, path] of [
        ["GET", "/login"],
        ["POST", "/login"],
        ["POST", "/logout"],
        ["POST", "/account/handoff"],
        ["GET", "/sessions/me"],
        ["GET", "/classes/_User"],
        ["GET", "/tenants"],
        ["DELETE", "/admin/me"],
        ["PATCH", "/admin/me"],
        ["POST", "/shell/run"],
        ["GET", "/admin/me/../../tenants"],
        ["GET", "/admin/%2e%2e/tenants"],
        ["GET", "/admin%2fme"],
        ["GET", "//admin/me"],
        ["GET", "/admin/me/"],
      ]
    ) {
      const res = await call(`/api/apps/one/z${path}`, { method, headers });
      assert([400, 403, 404].includes(res.status), `${method} ${path}: ${res.status}`);
      await res.body?.cancel();
    }
    assertEquals(seen.length, before);
  }));

Deno.test("a change needs the page's token and origin", () =>
  withServer(async ({ call, signIn, seen, audit }) => {
    const { cookie, csrf } = await signIn();
    const change = (headers: Record<string, string>) =>
      call("/api/apps/one/z/zen/notifications/read-all", { method: "POST", headers: { cookie, ...headers } });
    const before = seen.length;
    assertEquals((await change({})).status, 403);
    assertEquals((await change({ "x-dashboard-csrf": "x" })).status, 403);
    assertEquals((await change({ "x-dashboard-csrf": csrf, origin: "https://other.test" })).status, 403);
    assertEquals((await change({ "x-dashboard-csrf": csrf, "sec-fetch-site": "cross-site" })).status, 403);
    assertEquals(seen.length, before);
    const res = await change({ "x-dashboard-csrf": csrf });
    assertEquals(res.status, 200);
    await res.body?.cancel();
    assertEquals(audit.at(-1)!["user.id"], "id-ana");
    const cross = await call("/api/apps/one/login", { method: "POST", headers: { origin: "https://other.test" } });
    assertEquals(cross.status, 403);
  }));

Deno.test("a session is of one app: its cookie opens no other, not even renamed", () =>
  withServer(async ({ call, signIn }) => {
    const one = await signIn("one"), two = await signIn("two");
    assertNotEquals(one.cookie.split("=")[0], two.cookie.split("=")[0]);
    assertEquals((await call("/api/apps/two/session", { headers: { cookie: one.cookie } })).status, 401);
    const renamed = `${two.cookie.split("=")[0]}=${one.cookie.split("=")[1]}`;
    assertEquals((await call("/api/apps/two/session", { headers: { cookie: renamed } })).status, 401);
    assertEquals((await call("/api/apps/one/session")).status, 401);
  }));

Deno.test("signing out closes the session here and in Zenith, and a kept cookie is worth nothing", () =>
  withServer(async ({ call, signIn, seen, stop }) => {
    const { cookie, csrf } = await signIn();
    const headers = { cookie, "x-dashboard-csrf": csrf };
    const res = await call("/api/apps/one/logout", { method: "POST", headers });
    assertEquals(await res.json(), { closedInZenith: true });
    assertMatch(res.headers.get("set-cookie")!, /Max-Age=0/);
    assertEquals([seen.at(-1)!.url, seen.at(-1)!.headers["x-parse-session-token"]], ["/logout", TOKENS.ana]);
    assertEquals((await call("/api/apps/one/session", { headers })).status, 401);
    // With Zenith down it still ends here, and says that Zenith does not know.
    const again = await signIn();
    await stop();
    const down = await call("/api/apps/one/logout", {
      method: "POST",
      headers: { cookie: again.cookie, "x-dashboard-csrf": again.csrf },
    });
    assertEquals(await down.json(), { closedInZenith: false });
    assertEquals((await call("/api/apps/one/session", { headers: { cookie: again.cookie } })).status, 401);
  }));

Deno.test("a session closed in Zenith signs out of the dashboard", () =>
  withServer(async ({ call, signIn, over }) => {
    const { cookie } = await signIn();
    over.add(TOKENS.ana);
    for (const path of ["/users/me", "/admin/me"]) {
      const res = await call(`/api/apps/one/z${path}`, { headers: { cookie } });
      assertEquals([res.status, (await res.json()).reason], [401, "signed_out"]);
      assertMatch(res.headers.get("set-cookie")!, /Max-Age=0/);
    }
  }));

Deno.test("Zenith down: a clear answer, not an internal error", () =>
  withServer(async ({ post, stop }) => {
    await stop();
    const res = await post("/api/apps/one/login", { username: "ana", password: "right" });
    assertEquals([res.status, (await res.json()).reason], [502, "unreachable"]);
  }));

Deno.test("the list of apps says no address nor id of Zenith", () =>
  withServer(async ({ call }) => {
    assertEquals(await (await call("/api/apps")).json(), {
      apps: [{ slug: "one", appName: "one", production: false }, { slug: "two", appName: "two", production: false }],
    });
  }));

Deno.test("plain HTTP from another machine is refused, and HTTPS marks the cookie", async () => {
  await withServer(async ({ call }) => {
    assertEquals((await call("/", { ip: "10.0.0.9" })).status, 403);
  });
  await withServer(async ({ post, seen }) => {
    const res = await post("/api/apps/one/login", { username: "ana", password: "right" }, {
      ip: "10.0.0.1",
      headers: { "x-forwarded-proto": "https", "x-forwarded-for": "6.6.6.6, 203.0.113.7" },
    });
    assertMatch(res.headers.get("set-cookie")!, /; Secure/);
    assertEquals(seen.at(-1)!.headers["x-forwarded-for"], "203.0.113.7");
    await res.body?.cancel();
  }, { trustProxy: true });
});

const CAPTCHA = { provider: "hcaptcha", siteKey: "10000000-ffff-ffff-ffff-000000000001" };
const withCaptcha = (captcha?: unknown) => ({ apps: [{ appId: "app-one", appName: "one", captcha }] });

Deno.test("captcha: the sign-in takes the widget's answer to Zenith, and each one serves once", () =>
  withServer(async ({ post, seen, audit }) => {
    const enter = async (body: Record<string, unknown>) => {
      const res = await post("/api/apps/one/login", { username: "carmen", password: "right", ...body });
      const { reason, captcha } = await res.json();
      return [res.status, reason, captcha];
    };
    assertEquals(await enter({}), [400, "captcha", "missing"]);
    assertEquals(await enter({ captcha: "one", password: "bad" }), [400, "bad_credentials", undefined]);
    assertEquals(await enter({ captcha: "one" }), [400, "captcha", "rejected"]);
    assertEquals(await enter({ captcha: "two" }), [200, undefined, undefined]);
    assertEquals(seen.at(-1)!.headers["zen-captcha-token"], "two");
    assertFalse(seen.at(-1)!.body.includes("two"));
    assertFalse(JSON.stringify(audit).includes("two"));
  }, withCaptcha(CAPTCHA)));

Deno.test("captcha: an attempt without it counts, and the limit holds before Zenith is asked", () =>
  withServer(async ({ post, seen }) => {
    const enter = (captcha?: string) => post("/api/apps/one/login", { username: "carmen", password: "right", captcha });
    for (let i = 0; i < 5; i++) assertEquals((await (await enter()).json()).captcha, "missing");
    const res = await enter("one");
    assertEquals([res.status, (await res.json()).reason], [429, "rate_limited"]);
    assertEquals(seen.length, 5);
  }, withCaptcha(CAPTCHA)));

Deno.test("captcha: only its frame opens to the provider, and only in an app that has it", async () => {
  await withServer(async ({ call }) => {
    const frame = await call("/api/apps/one/captcha?theme=dark&lang=es");
    const policy = frame.headers.get("content-security-policy")!;
    assertEquals(frame.status, 200);
    assertMatch(policy, /script-src 'nonce-[^']+' https:\/\/hcaptcha\.com/);
    assertMatch(policy, /frame-ancestors 'self'/);
    assertMatch(await frame.text(), /lang="es"/);
    // Any other answer keeps the policy of the page.
    const other = await call("/api/apps");
    const page = other.headers.get("content-security-policy")!;
    await other.body?.cancel();
    assertFalse(page.includes("hcaptcha"));
    assertMatch(page, /frame-ancestors 'none'/);
    assertFalse(/frame-src 'none'/.test(page));
    const post = await call("/api/apps/one/captcha", { method: "POST" });
    assertEquals(post.status, 401);
    await post.body?.cancel();
  }, withCaptcha(CAPTCHA));
  await withServer(async ({ call, post }) => {
    const frame = await call("/api/apps/one/captcha");
    assertEquals(frame.status, 401);
    await frame.body?.cancel();
    const res = await post("/api/apps/one/login", { username: "carmen", password: "right" });
    assertEquals((await res.json()).captcha, "not_configured");
  });
});
