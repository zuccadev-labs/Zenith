/** The dashboard server through its handler, over real HTTP to a stand-in Zenith that reports what it received. */
import { assert, assertEquals, assertMatch, assertNotEquals } from "@std/assert";
import { generateKeyPairSync } from "node:crypto";
import { verifyInternalToken } from "../../../zenith-backend/src/security/internal-token.ts";
import { createDashboard } from "../../server/app.ts";
import { parseConfig } from "../../server/config.ts";
import { hashPassword } from "../../server/passwords.ts";
import { totpAt } from "../../server/totp.ts";

const MASTER = "master-key-that-must-never-travel";
const TOKEN = "r:session-token-that-must-never-travel";
const SEALED = `v1.${"x".repeat(80)}`;
const MFA = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const PASS = await hashPassword("a long password");

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

async function withServer(
  fn: (t: {
    call: (path: string, init?: RequestInit & { ip?: string }) => Promise<Response>;
    signIn: (user?: string, extra?: Record<string, unknown>) => Promise<{ cookie: string; csrf: string }>;
    seen: Seen[];
    audit: Record<string, unknown>[];
  }) => Promise<void>,
  over: Record<string, unknown> = {},
  appOver: Record<string, unknown> = {},
) {
  const seen: Seen[] = [];
  const zenith = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    const headers = Object.fromEntries(req.headers);
    const body = await req.text();
    seen.push({ method: req.method, url: url.pathname + url.search, headers, body });
    if (url.pathname === "/login") {
      const { password } = JSON.parse(body);
      if (password !== "zenith password") return Response.json({ code: 101, error: "Invalid login." }, { status: 404 });
      return Response.json({ objectId: "u1", username: "ana", sessionToken: TOKEN });
    }
    if (url.pathname === "/classes/_Session") {
      return Response.json({
        results: [{
          objectId: "s1",
          sessionToken: TOKEN,
          refresh: SEALED,
          access: "public",
          nested: { sessionToken: TOKEN },
        }],
      });
    }
    if (url.pathname === "/away") return Response.redirect("https://example.test/", 302);
    if (url.pathname === "/files/x.html") {
      return new Response("<script>1</script>", { headers: { "content-type": "text/html", "set-cookie": "a=b" } });
    }
    return Response.json({ results: [], ok: true }, { headers: { "x-internal": "1" } });
  });
  const base = `http://127.0.0.1:${(zenith.addr as Deno.NetAddr).port}`;
  const audit: Record<string, unknown>[] = [];
  const handler = createDashboard({
    config: parseConfig({
      host: "127.0.0.1",
      cookieSessionSecret: "x".repeat(40),
      apps: [
        { appId: "a", appName: "shop", serverURL: base, masterKey: MASTER, ...appOver },
        { appId: "b", appName: "other", serverURL: base, masterKey: MASTER },
      ],
      users: [
        { user: "admin", pass: PASS },
        { user: "viewer", pass: PASS, readOnly: true },
        { user: "partial", pass: PASS, apps: [{ appId: "a", readOnly: true }] },
        { user: "careful", pass: PASS, mfa: MFA },
      ],
      ...over,
    }),
    distDir: "/nonexistent",
    audit: (l) => audit.push(l),
  });
  const call = async (path: string, init: RequestInit & { ip?: string } = {}) => {
    const { ip = "127.0.0.1", ...rest } = init;
    const res = await handler(new Request(`http://localhost:4040${path}`, rest), ip);
    // Whatever is asked, the credentials stay on the server.
    const wire = JSON.stringify([...res.headers]) + await res.clone().text();
    assert(!wire.includes(MASTER) && !wire.includes(TOKEN), `a credential left the server: ${path}`);
    return res;
  };
  const signIn = async (user = "admin", extra = {}) => {
    const res = await call("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ user, pass: "a long password", ...extra }),
    });
    assertEquals(res.status, 200, await res.clone().text());
    return { cookie: res.headers.get("set-cookie")!.split(";")[0], csrf: (await res.json()).csrf };
  };
  try {
    await fn({ call, signIn, seen, audit });
  } finally {
    await zenith.shutdown();
  }
}

const json = (s: { cookie: string; csrf: string }) => ({
  cookie: s.cookie,
  "x-dashboard-csrf": s.csrf,
  "content-type": "application/json",
});

Deno.test("app: nothing under /api answers without a session", () =>
  withServer(async ({ call, seen }) => {
    for (const path of ["/api/session", "/api/apps/shop/z/classes/Todo", "/api/apps/shop/as-user"]) {
      assertEquals((await call(path)).status, 401, path);
    }
    assertEquals((await call("/api/session", { headers: { cookie: "zenith_dashboard=abc" } })).status, 401);
    assertEquals(seen.length, 0);
  }));

Deno.test("app: the session cookie is HttpOnly, SameSite=Strict, and Secure over HTTPS", () =>
  withServer(async ({ call }) => {
    const res = await call("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.9" },
      body: JSON.stringify({ user: "admin", pass: "a long password" }),
    });
    const cookie = res.headers.get("set-cookie")!;
    for (const part of ["HttpOnly", "SameSite=Strict", "Secure", "Max-Age=600"]) assertMatch(cookie, RegExp(part));
    assertMatch(res.headers.get("content-security-policy")!, /style-src 'self';/);
    assertMatch(res.headers.get("strict-transport-security")!, /max-age/);
  }, { trustProxy: true, cookieSessionMaxAge: 600 }));

Deno.test("app: wrong passwords and unknown users answer alike and are limited", () =>
  withServer(async ({ call }) => {
    const attempt = (user: string, pass = "wrong", ip = "127.0.0.1") =>
      call("/api/login", {
        method: "POST",
        ip,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ user, pass }),
      });
    const [a, b] = [await attempt("admin"), await attempt("nobody")];
    assertEquals([a.status, await a.text()], [b.status, await b.text()]);
    for (let i = 0; i < 4; i++) await attempt("admin");
    const limited = await attempt("admin", "a long password");
    assertEquals(limited.status, 429);
    assert(Number(limited.headers.get("retry-after")) > 0);
    // From another address the real user still gets in.
    assertEquals((await attempt("admin", "a long password", "127.0.0.2")).status, 200);
  }));

Deno.test("app: the second factor is asked for, checked, and works once", () =>
  withServer(async ({ call }) => {
    const attempt = async (otp?: string) => {
      const res = await call("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ user: "careful", pass: "a long password", otp }),
      });
      return [res.status, (await res.json()).reason];
    };
    const code = await totpAt(MFA, Math.floor(Date.now() / 30_000));
    assertEquals(await attempt(), [401, "mfa_required"]);
    assertEquals(await attempt(code === "000000" ? "111111" : "000000"), [401, "bad_otp"]);
    assertEquals(await attempt(code), [200, undefined]);
    assertEquals(await attempt(code), [401, "bad_otp"]);
  }));

Deno.test("app: a write needs the CSRF token of its session and our own origin", () =>
  withServer(async ({ call, signIn, seen }) => {
    const s = await signIn(), other = await signIn();
    const write = (headers: Record<string, string>) =>
      call("/api/apps/shop/z/classes/Todo", { method: "POST", headers, body: "{}" });
    const good = json(s);
    assertEquals((await write({ cookie: s.cookie })).status, 403);
    assertEquals((await write({ ...good, "x-dashboard-csrf": other.csrf })).status, 403);
    assertEquals((await write({ ...good, origin: "https://evil.example" })).status, 403);
    assertEquals((await write({ ...good, "sec-fetch-site": "cross-site" })).status, 403);
    assertEquals(seen.length, 0);
    assertEquals((await write({ ...good, origin: "http://localhost:4040" })).status, 200);
  }));

Deno.test("app: the master key is added here, and the browser's own headers do not pass", () =>
  withServer(async ({ call, signIn, seen, audit }) => {
    const s = await signIn();
    const res = await call("/api/apps/shop/z/classes/Todo?limit=2", {
      method: "PUT",
      headers: { ...json(s), "x-forwarded-for": "1.2.3.4", "x-parse-session-token": "mine", authorization: "Bearer x" },
      body: '{"a":1}',
    });
    assertEquals(res.headers.get("x-internal"), null);
    const [got] = seen;
    assertEquals([got.method, got.url, got.body], ["PUT", "/classes/Todo?limit=2", '{"a":1}']);
    assertEquals(got.headers["x-parse-master-key"], MASTER);
    for (const h of ["cookie", "x-forwarded-for", "x-parse-session-token", "authorization", "x-dashboard-csrf"]) {
      assertEquals(got.headers[h], undefined, h);
    }
    const line = audit.at(-1)!;
    assertEquals([line["user.name"], line["url.path"]], ["admin", "/classes/Todo"]);
  }, { allowInsecureHTTP: true }));

Deno.test("app: with a signing key every request carries its own short internal token", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  await withServer(
    async ({ call, signIn, seen }) => {
      const s = await signIn();
      for (let i = 0; i < 2; i++) await call("/api/apps/shop/z/schemas", { headers: { cookie: s.cookie } });
      const tokens = seen.map((r) => r.headers["zen-internal-token"]);
      assertNotEquals(tokens[0], tokens[1]);
      const checked = verifyInternalToken(tokens[0], publicKey, { appId: "a" });
      assert(checked.ok);
      assertEquals(checked.claims.sub, "dashboard:admin");
      assert(checked.claims.exp - checked.claims.iat <= 300);
      assertEquals(seen[0].headers["x-parse-master-key"], undefined);
    },
    {},
    { internalTokenKey: privateKey },
  );
});

Deno.test("app: a read-only user reads, and every kind of write is refused here", () =>
  withServer(async ({ call, signIn, seen }) => {
    for (const user of ["viewer", "partial"]) {
      const s = await signIn(user);
      const at = (path: string, method = "GET") =>
        call(`/api/apps/shop/z${path}`, { method, headers: json(s), body: method === "GET" ? undefined : "{}" });
      assertEquals((await at("/classes/Todo")).status, 200);
      const before = seen.length;
      for (
        const [method, path] of [
          ["POST", "/classes/Todo"],
          ["PUT", "/classes/Todo/1"],
          ["DELETE", "/classes/Todo/1"],
          ["DELETE", "/purge/Todo"],
          ["POST", "/batch"],
          ["POST", "/graphql"],
          ["GET", "/graphql"],
          ["POST", "/functions/x"],
          ["PUT", "/schemas/Todo"],
          ["PUT", "/config"],
          ["POST", "/push"],
          ["GET", "/unknown/route"],
        ]
      ) assertEquals((await at(path, method)).status, 403, `${method} ${path}`);
      assertEquals(seen.length, before);
    }
  }));

Deno.test("app: a user sees and reaches only its own apps", () =>
  withServer(async ({ call, signIn }) => {
    const s = await signIn("partial");
    const { apps } = await (await call("/api/session", { headers: { cookie: s.cookie } })).json();
    assertEquals(apps.map((a: { slug: string }) => a.slug), ["shop"]);
    assertEquals((await call("/api/apps/other/z/classes/Todo", { headers: { cookie: s.cookie } })).status, 404);
  }));

Deno.test("app: commands, sign-in routes and disguised paths never reach Zenith", () =>
  withServer(async ({ call, signIn, seen }) => {
    const s = await signIn();
    for (
      const path of [
        "/shell/exec",
        "/runner/execute",
        "/login",
        "/session/refresh",
        "/classes/%2e%2e%2fshell/exec",
        "/classes//Todo",
        "/classes/a%5cb",
        "/%73hell/exec",
      ]
    ) {
      const res = await call(`/api/apps/shop/z${path}`, { method: "POST", headers: json(s), body: "{}" });
      assert([400, 403].includes(res.status), `${path}: ${res.status}`);
    }
    assertEquals(seen.length, 0);
  }));

Deno.test("app: preventSchemaEdits and preventDataExport are enforced here", () =>
  withServer(
    async ({ call, signIn }) => {
      const s = await signIn();
      const at = async (path: string, method: string) =>
        (await call(`/api/apps/shop/z${path}`, { method, headers: json(s), body: method === "GET" ? undefined : "{}" }))
          .status;
      assertEquals(await at("/schemas/Todo", "PUT"), 403);
      assertEquals(await at("/zen/csv/export/Todo", "GET"), 403);
      assertEquals(await at("/schemas", "GET"), 200);
    },
    {},
    { preventSchemaEdits: true, preventDataExport: true },
  ));

Deno.test("app: browsing as a user sends its session and no master, and never falls back to master", () =>
  withServer(async ({ call, signIn, seen }) => {
    const s = await signIn();
    const start = (password: string) =>
      call("/api/apps/shop/as-user", {
        method: "POST",
        headers: json(s),
        body: JSON.stringify({ username: "ana", password }),
      });
    assertEquals((await start("bad")).status, 400);
    const res = await start("zenith password");
    assertEquals(await res.json(), { app: "shop", username: "ana", objectId: "u1" });
    assert(seen.every((r) => !r.headers["x-parse-master-key"]));
    const as = res.headers.get("set-cookie")!.split(";")[0];
    const read = (cookie: string, app = "shop") =>
      call(`/api/apps/${app}/z/classes/Todo`, { headers: { cookie, "x-dashboard-as-user": "1" } });
    assertEquals((await read(`${s.cookie}; ${as}`)).status, 200);
    assertEquals(seen.at(-1)!.headers["x-parse-session-token"], TOKEN);
    assertEquals(seen.at(-1)!.headers["x-parse-master-key"], undefined);
    const count = seen.length;
    assertEquals((await read(s.cookie)).status, 409);
    assertEquals((await read(`${s.cookie}; ${as}`, "other")).status, 409);
    // The cookie of another dashboard session does not serve this one.
    assertEquals((await read(`${(await signIn()).cookie}; ${as}`)).status, 409);
    assertEquals(seen.length, count);
  }));

Deno.test("app: session tokens are taken out of Zenith's answers", () =>
  withServer(async ({ call, signIn }) => {
    const s = await signIn();
    const res = await call("/api/apps/shop/z/classes/_Session", { headers: { cookie: s.cookie } });
    assertEquals(await res.json(), { results: [{ objectId: "s1", access: "public", nested: {} }] });
  }));

Deno.test("app: a document from Zenith is inert, its cookies stay out and redirects are not followed", () =>
  withServer(async ({ call, signIn }) => {
    const s = await signIn();
    const doc = await call("/api/apps/shop/z/files/x.html", { headers: { cookie: s.cookie } });
    assertMatch(doc.headers.get("content-security-policy")!, /sandbox/);
    assertEquals(doc.headers.get("set-cookie"), null);
    assertEquals((await call("/api/apps/shop/z/away", { headers: { cookie: s.cookie } })).status, 502);
  }));

Deno.test("app: signing out ends the session even if its cookie was copied", () =>
  withServer(async ({ call, signIn }) => {
    const s = await signIn();
    assertEquals((await call("/api/logout", { method: "POST", headers: json(s) })).status, 200);
    assertEquals((await call("/api/session", { headers: { cookie: s.cookie } })).status, 401);
  }));

Deno.test("app: without users only this machine gets in, by its own name", () =>
  withServer(async ({ call }) => {
    assertEquals((await call("/api/session")).status, 200);
    assertEquals((await call("/api/session", { ip: "203.0.113.9" })).status, 403);
    assertEquals((await call("/api/session", { headers: { "x-forwarded-for": "203.0.113.9" } })).status, 403);
  }, { users: [] }));

Deno.test("app: plain HTTP from another machine is refused", () =>
  withServer(async ({ call }) => {
    assertEquals((await call("/api/session", { ip: "203.0.113.9" })).status, 403);
  }));

Deno.test("app: under mountPath, only that path answers and the cookie is limited to it", () =>
  withServer(async ({ call }) => {
    assertEquals((await call("/api/session")).status, 404);
    const res = await call("/panel/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ user: "admin", pass: "a long password" }),
    });
    assertMatch(res.headers.get("set-cookie")!, /Path=\/panel;/);
  }, { mountPath: "/panel" }));
