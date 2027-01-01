/** The dashboard server through its handler, over real HTTP to a stand-in Zenith that reports what it received. */
import { assert, assertEquals, assertMatch, assertNotEquals, assertRejects } from "@std/assert";
import { generateKeyPairSync } from "node:crypto";
import { verifyInternalToken } from "../../../zenith-backend/src/security/internal-token.ts";
import { createDashboard } from "../../server/app.ts";
import { parseConfig } from "../../server/config.ts";
import { hashPassword } from "../../server/passwords.ts";
import { CONSOLE_PAGE, consoleFile, securityHeaders } from "../../server/static.ts";
import { totpAt } from "../../server/totp.ts";

const MASTER = "master-key-that-must-never-travel";
const TOKEN = `r:${"5e55107e".repeat(8)}`;
const READ_ONLY = "read-only-key-that-must-never-travel";
const SEALED = `v1.${"x".repeat(80)}`;
const MFA = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const KEYS = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const PASS = await hashPassword("a long password");

const CLOSED = Object.fromEntries(
  ["find", "get", "count", "create", "update", "delete", "addField"].map((op) => [op, {}]),
);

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
    /** The rows of the settings' class, to change them as Cloud Code or a rule could. */
    rows: () => Record<string, unknown>[];
    audit: Record<string, unknown>[];
    waits: number[];
  }) => Promise<void>,
  over: Record<string, unknown> = {},
  appOver: Record<string, unknown> = {},
  { revokedFile, limits = () => true, wait, openSettings, settingsFields, twin, captcha }: {
    revokedFile?: string;
    openSettings?: boolean;
    /** Zenith asks for a CAPTCHA to sign in: the answers it takes, each once. */
    captcha?: Set<string>;
    /** Another entry of the first app, without its options. */
    twin?: boolean;
    /** The class is there, closed, with these fields. */
    settingsFields?: Record<string, { type: string }>;
    limits?: () => boolean;
    wait?: (ms: number) => Promise<void>;
  } = {},
) {
  const seen: Seen[] = [];
  const classes = new Map<string, { clp: unknown; fields?: unknown; rows: Record<string, unknown>[] }>();
  if (openSettings) classes.set("Settings", { clp: { create: { "*": true } }, rows: [] });
  if (settingsFields) classes.set("Settings", { clp: CLOSED, fields: settingsFields, rows: [] });
  const zenith = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    const headers = Object.fromEntries(req.headers);
    const body = await req.text();
    if (url.pathname === "/zen/logs") {
      // An engine older than read-only access answers this as it would to the full master.
      return limits()
        ? Response.json({ code: 119, error: "read-only masterKey isn't allowed…" }, { status: 403 })
        : Response.json({ lines: [] });
    }
    seen.push({ method: req.method, url: url.pathname + url.search, headers, body });
    if (url.pathname === "/login") {
      const { password } = JSON.parse(body);
      const solved = headers["zen-captcha-token"];
      if (captcha && !(solved && captcha.delete(solved))) {
        const reason = solved ? "rejected" : "missing";
        return Response.json({ reason, code: 450, error: "A CAPTCHA is needed." }, { status: 400 });
      }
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
    if (url.pathname === "/aggregate/Todo") {
      return Response.json({ results: [{ objectId: TOKEN, all: [TOKEN, { a: SEALED }], note: `was ${TOKEN}.` }] });
    }
    if (url.pathname === "/schemas/Settings") {
      if (!classes.has("Settings") && req.method === "GET") {
        return Response.json({ code: 103, error: "Class Settings does not exist." }, { status: 400 });
      }
      if (req.method === "POST") {
        const { classLevelPermissions: clp, fields } = JSON.parse(body);
        classes.set("Settings", { clp, fields, rows: [] });
      }
      const { clp, fields } = classes.get("Settings")!;
      return Response.json({ classLevelPermissions: clp, fields });
    }
    if (url.pathname.startsWith("/classes/Settings")) {
      const { rows } = classes.get("Settings")!;
      const id = url.pathname.split("/")[3];
      if (req.method === "POST") rows.push({ objectId: String(rows.length + 1), ...JSON.parse(body) });
      else if (req.method === "DELETE") rows.splice(rows.findIndex((r) => r.objectId === id), 1);
      else if (req.method === "PUT") {
        const row = rows.find((r) => r.objectId === id)!;
        for (const [k, v] of Object.entries(JSON.parse(body))) {
          if ((v as { __op?: string }).__op) delete row[k];
          else row[k] = v;
        }
      } else {
        const where = JSON.parse(url.searchParams.get("where")!);
        const who = where.operator ? [where.operator] : where.$or.map((o: { operator: unknown }) => o.operator);
        const fits = (r: Record<string, unknown>) =>
          who.some((w: unknown) => typeof w === "string" ? r.operator === w : r.operator === undefined) &&
          (!where.key || r.key === where.key);
        return Response.json({ results: rows.filter(fits) });
      }
      return Response.json({ objectId: id });
    }
    if (url.pathname === "/zen/export/Todo") {
      const lines = `{"objectId":"1","note":"${TOKEN}"}\n{"objectId":"2"}\n`;
      return new Response(lines, { headers: { "content-type": "application/x-ndjson" } });
    }
    if (url.pathname === "/zen/csv/export/Todo") {
      const lines = `objectId,note\n1,${TOKEN}\n2,plain`;
      const parts = [lines.slice(0, 30), lines.slice(30, 60), lines.slice(60)].map((p) => new TextEncoder().encode(p));
      return new Response(ReadableStream.from(parts), { headers: { "content-type": "text/csv" } });
    }
    if (url.pathname === "/away") return Response.redirect("https://example.test/", 302);
    if (url.pathname === "/files/x.html") {
      return new Response("<script>1</script>", { headers: { "content-type": "text/html", "set-cookie": "a=b" } });
    }
    return Response.json({ results: [], ok: true }, { headers: { "x-internal": "1" } });
  });
  const base = `http://127.0.0.1:${(zenith.addr as Deno.NetAddr).port}`;
  const audit: Record<string, unknown>[] = [];
  const waits: number[] = [];
  const build = () =>
    createDashboard({
      config: {
        revokedFile,
        ...parseConfig({
          host: "127.0.0.1",
          cookieSessionSecret: "x".repeat(40),
          apps: [
            {
              appId: "a",
              appName: "shop",
              serverURL: base,
              masterKey: MASTER,
              readOnlyMasterKey: READ_ONLY,
              ...appOver,
            },
            ...(twin
              ? [{ appId: "a", appName: "twin", serverURL: base, masterKey: MASTER, readOnlyMasterKey: READ_ONLY }]
              : []),
            { appId: "b", appName: "other", serverURL: base, masterKey: MASTER, readOnlyMasterKey: READ_ONLY },
          ],
          users: [
            { user: "admin", pass: PASS },
            { user: "mate", pass: PASS },
            { user: "viewer", pass: PASS, readOnly: true },
            { user: "partial", pass: PASS, apps: [{ appId: "a", readOnly: true }] },
            { user: "careful", pass: PASS, mfa: MFA },
          ],
          ...over,
        }),
      },
      distDir: "/nonexistent",
      audit: (l) => audit.push(l),
      wait: (ms) => (waits.push(ms), wait?.(ms) ?? Promise.resolve()),
    });
  let handler: ReturnType<typeof build>;
  const call = async (path: string, init: RequestInit & { ip?: string } = {}) => {
    const { ip = "127.0.0.1", ...rest } = init;
    const res = await handler(new Request(`http://localhost:4040${path}`, rest), ip);
    // Whatever is asked, the credentials stay on the server.
    const wire = JSON.stringify([...res.headers]) + await res.clone().text();
    assert([MASTER, TOKEN, READ_ONLY].every((c) => !wire.includes(c)), `a credential left the server: ${path}`);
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
    handler = build();
    await fn({ call, signIn, seen, audit, waits, rows: () => classes.get("Settings")!.rows });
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

Deno.test("app: a used code stays used after a restart when there is a file for it", async () => {
  const folder = await Deno.makeTempDir();
  const revokedFile = `${folder}/dashboard.json.signed-out.json`;
  const step = Math.floor(Date.now() / 30_000);
  const attempt = (otp: string) => {
    let status = 0;
    return withServer(
      async ({ call }) => {
        const res = await call("/api/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ user: "careful", pass: "a long password", otp }),
        });
        await res.body?.cancel();
        status = res.status;
      },
      {},
      {},
      { revokedFile },
    ).then(() => status);
  };
  try {
    assertEquals(await attempt(await totpAt(MFA, step)), 200);
    assertEquals(await attempt(await totpAt(MFA, step)), 401);
    assertEquals(await attempt(await totpAt(MFA, step + 1)), 200, "a later code still gets in");
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
});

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
    assertEquals(got.headers["zen-operator"], "admin", "who asks, for createdBy and the audit log");
    for (const h of ["cookie", "x-forwarded-for", "x-parse-session-token", "authorization", "x-dashboard-csrf"]) {
      assertEquals(got.headers[h], undefined, h);
    }
    const line = audit.at(-1)!;
    assertEquals([line["user.name"], line["url.path"]], ["admin", "/classes/Todo"]);
  }, { allowInsecureHTTP: true }));

Deno.test("app: with a signing key every request carries its own short internal token", async () => {
  await withServer(
    async ({ call, signIn, seen }) => {
      const s = await signIn();
      for (let i = 0; i < 2; i++) await call("/api/apps/shop/z/schemas", { headers: { cookie: s.cookie } });
      const tokens = seen.map((r) => r.headers["zen-internal-token"]);
      assertNotEquals(tokens[0], tokens[1]);
      const checked = verifyInternalToken(tokens[0], KEYS.publicKey, { appId: "a" });
      assert(checked.ok);
      assertEquals(checked.claims.sub, "dashboard:admin");
      assert(checked.claims.exp - checked.claims.iat <= 300);
      assertEquals(seen[0].headers["x-parse-master-key"], undefined);
    },
    {},
    { internalTokenKey: KEYS.privateKey },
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

Deno.test("app: a read-only user never travels with the full master credential", async () => {
  const read = (path: string) => async ({ call, signIn, seen }: Parameters<Parameters<typeof withServer>[0]>[0]) => {
    for (const user of ["viewer", "partial"]) {
      const s = await signIn(user);
      assertEquals((await call(`/api/apps/shop/z${path}`, { headers: { cookie: s.cookie } })).status, 200);
    }
    assertEquals(seen.length, 2);
    for (const { headers } of seen) {
      if (headers["x-parse-master-key"]) assertEquals(headers["x-parse-master-key"], READ_ONLY);
      else {
        const checked = verifyInternalToken(headers["zen-internal-token"], KEYS.publicKey, { appId: "a" });
        assert(checked.ok);
        assertEquals(checked.claims.readonly, true);
      }
    }
  };
  await withServer(read("/aggregate/Todo"));
  // With only the signing key, the token says so.
  await withServer(read("/aggregate/Todo"), {}, {
    masterKey: undefined,
    readOnlyMasterKey: undefined,
    internalTokenKey: KEYS.privateKey,
  });
});

Deno.test("app: a Zenith that does not limit read-only access gives a read-only user nothing", () =>
  withServer(
    async ({ call, signIn, seen }) => {
      const get = async (user: string) =>
        await call("/api/apps/shop/z/classes/Todo", { headers: { cookie: (await signIn(user)).cookie } });
      const res = await get("viewer");
      assertEquals([res.status, (await res.json()).reason], [502, "read_only_unsupported"]);
      assertEquals(seen.length, 0);
      assertEquals((await get("admin")).status, 200);
    },
    {},
    {},
    { limits: () => false },
  ));

Deno.test("app: read-only access has no files, logs, views nor the admin panel", () =>
  withServer(async ({ call, signIn, seen }) => {
    const { cookie } = await signIn("viewer");
    for (
      const path of [
        "/files/a.png",
        "/scriptlog",
        "/zen/api-keys",
        "/zen/cloud-code/files",
        "/zen/cloud-code/file?path=cloud/main.ts",
        "/zen/logs",
        "/zen/logs/stream",
        "/zen/views",
        "/zen/views/x",
        "/admin/me",
      ]
    ) {
      assertEquals((await call(`/api/apps/shop/z${path}`, { headers: { cookie } })).status, 403, path);
    }
    assertEquals(seen.length, 0);
  }));

Deno.test("app: sessions are read as rows only, and nobody filters or sorts by a token", () =>
  withServer(async ({ call, signIn, seen }) => {
    const q = (o: Record<string, unknown>) =>
      new URLSearchParams(Object.entries(o).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
    const like = { sessionToken: { $regex: "^r:5" } };
    const inside = { user: { $inQuery: { className: "_Session", where: like } } };
    for (const user of ["admin", "viewer"]) {
      const s = await signIn(user);
      for (
        const path of [
          `/aggregate/_Session?${q({ $project: { x: "$sessionToken" } })}`,
          `/aggregate/Todo?${q({ pipeline: [{ $lookup: { from: "_Session", as: "s" } }] })}`,
          `/aggregate/Todo?${q({ pipeline: [{ $lookup: { from: "api_keys", as: "s" } }] })}`,
          `/aggregate/Todo?${q({ pipeline: [{ $unionWith: "_AuditKey" }] })}`,
          "/classes/_Session?distinct=user",
          "/zen/csv/export/_Session",
          "/zen/export/_Session",
          `/zen/export/Todo?${q({ where: inside })}`,
          `/classes/_Session?${q({ where: like })}`,
          `/classes/_Session?${q({ where: '{"session\\u0054oken":{"$exists":true}}' })}`,
          `/classes/_Session?${q({ where: { $or: [{ tokenHash: "x" }] } })}`,
          "/classes/_Session?order=-sessionToken",
          "/classes/_Session?keys=user,sessionToken",
          `/classes/Todo?${q({ where: inside })}`,
        ]
      ) assertEquals((await call(`/api/apps/shop/z${path}`, { headers: { cookie: s.cookie } })).status, 403, path);
    }
    const s = await signIn();
    const batch = await call("/api/apps/shop/z/batch", {
      method: "POST",
      headers: json(s),
      body: JSON.stringify({ requests: [{ method: "GET", path: "/classes/_Session", body: { where: like } }] }),
    });
    assertEquals(batch.status, 403);
    assertEquals(seen.length, 0);
    // What the dashboard itself asks for still works.
    const rows = `/classes/_Session?${
      q({ where: { user: { __type: "Pointer", className: "_User", objectId: "u" } } })
    }`;
    assertEquals((await call(`/api/apps/shop/z${rows}`, { headers: { cookie: s.cookie } })).status, 200);
  }));

Deno.test("app: a value with the shape of a token is masked under any name, in arrays and in CSV", () =>
  withServer(async ({ call, signIn }) => {
    const { cookie } = await signIn();
    const get = (path: string) => call(`/api/apps/shop/z${path}`, { headers: { cookie } });
    assertEquals(await (await get("/aggregate/Todo?x=1")).json(), {
      results: [{ objectId: "[hidden]", all: ["[hidden]", { a: "[hidden]" }], note: "was [hidden]." }],
    });
    // The token arrives cut between two pieces.
    assertEquals(await (await get("/zen/csv/export/Todo")).text(), "objectId,note\n1,[hidden]\n2,plain");
    assertEquals(
      await (await get("/zen/export/Todo")).text(),
      '{"objectId":"1","note":"[hidden]"}\n{"objectId":"2"}\n',
    );
  }));

Deno.test("app: Zenith's own classes are not written, neither directly nor inside a batch", () =>
  withServer(
    async ({ call, signIn, seen }) => {
      const s = await signIn();
      const send = async (method: string, path: string, body: unknown = {}) =>
        (await call(`/api/apps/shop/z${path}`, { method, headers: json(s), body: JSON.stringify(body) })).status;
      const inBatch = (method: string, path: string) =>
        send("POST", "/batch", { requests: [{ method, path, body: {} }] });
      for (const name of ["_SCHEMA", "_GlobalConfig", "_Join:users:_Role", "%5FSCHEMA", "_TenantKey", "api_keys"]) {
        assertEquals(await send("POST", `/classes/${name}`), 403, name);
        assertEquals(await send("PUT", `/classes/${name}/x`), 403, name);
        assertEquals(await inBatch("POST", `/classes/${name}`), 403, name);
        assertEquals(await inBatch("DELETE", `/parse/classes/${name}/x`), 403, name);
        assertEquals(await inBatch("GET", `/classes/${name}`), 403, name);
      }
      assertEquals(await inBatch("PUT", "/schemas/Todo"), 403);
      assertEquals(await send("POST", "/batch", { requests: "x" }), 403);
      assertEquals(seen.length, 0);
      assertEquals(await inBatch("POST", "/classes/Todo"), 200);
      assertEquals(JSON.parse(seen[0].body), { requests: [{ method: "POST", path: "/classes/Todo", body: {} }] });
    },
    {},
    { preventSchemaEdits: true },
  ));

Deno.test("app: many failures from many addresses slow a user down and never lock it out", () =>
  withServer(async ({ call, waits }) => {
    const attempt = async (pass: string, ip: string) =>
      (await call("/api/login", {
        method: "POST",
        ip,
        headers: { "content-type": "application/json", "x-forwarded-proto": "https" },
        body: JSON.stringify({ user: "careful", pass, otp: await totpAt(MFA, Math.floor(Date.now() / 30_000)) }),
      })).status;
    for (let i = 0; i < 26; i++) await attempt("wrong", `127.0.1.${i}`);
    assert(waits.length === 6 && waits.every((ms) => ms > 0 && ms <= 10_000), String(waits.length));
    assertEquals(await attempt("a long password", "127.0.0.9"), 200);
  }));

Deno.test("app: few sign-ins wait at once, the rest get a 429, and the right password still gets in", async () => {
  const gate = Promise.withResolvers<void>();
  await withServer(
    async ({ call, waits }) => {
      const attempt = (pass: string, ip: string) =>
        call("/api/login", {
          method: "POST",
          ip,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ user: "admin", pass }),
        });
      for (let i = 0; i < 20; i++) assertEquals((await attempt("wrong", `127.0.1.${i}`)).status, 401);
      const waiting = Array.from({ length: 5 }, (_, i) => attempt("wrong", `127.0.2.${i}`));
      while (waits.length < 5) await new Promise((r) => setTimeout(r, 5));
      const over = await attempt("wrong", "127.0.3.1");
      assertEquals([over.status, waits.length], [429, 5]);
      assert(Number(over.headers.get("retry-after")) > 0);
      assertEquals((await attempt("a long password", "127.0.3.2")).status, 200);
      gate.resolve();
      assertEquals((await Promise.all(waiting)).map((r) => r.status), [401, 401, 401, 401, 401]);
    },
    {},
    {},
    { wait: () => gate.promise },
  );
});

Deno.test("app: an engine that stops limiting read-only access is noticed in minutes", async () => {
  let limits = true;
  await withServer(
    async ({ call, signIn, seen }) => {
      const { cookie } = await signIn("viewer");
      const read = async () => (await call("/api/apps/shop/z/classes/Todo", { headers: { cookie } })).status;
      assertEquals(await read(), 200);
      limits = false;
      const real = Date.now;
      try {
        Date.now = () => real() + 6 * 60_000;
        const before = seen.length;
        assertEquals([await read(), seen.length], [502, before]);
        limits = true;
        assertEquals(await read(), 200);
      } finally {
        Date.now = real;
      }
    },
    {},
    {},
    { limits: () => limits },
  );
});

Deno.test("app: an empty file of signed-out sessions starts, and a broken one does not", async () => {
  const revokedFile = await Deno.makeTempFile();
  const start = () => withServer(async ({ signIn }) => void await signIn(), {}, {}, { revokedFile });
  try {
    await start();
    await Deno.writeTextFile(revokedFile, '{"half');
    await assertRejects(start, Error, "cannot be read");
  } finally {
    await Deno.remove(revokedFile);
  }
});

Deno.test("app: signing out outlives a restart when there is a file for it", async () => {
  const folder = await Deno.makeTempDir();
  const revokedFile = `${folder}/dashboard.json.signed-out.json`;
  let cookie = "";
  try {
    await withServer(
      async ({ call, signIn }) => {
        const s = await signIn();
        cookie = s.cookie;
        assertEquals((await call("/api/logout", { method: "POST", headers: json(s) })).status, 200);
      },
      {},
      {},
      { revokedFile },
    );
    assertEquals((await Deno.stat(revokedFile)).mode! & 0o777, 0o600);
    await withServer(
      async ({ call, signIn }) => {
        assertEquals((await call("/api/session", { headers: { cookie } })).status, 401);
        assertEquals((await call("/api/session", { headers: { cookie: (await signIn()).cookie } })).status, 200);
      },
      {},
      {},
      { revokedFile },
    );
  } finally {
    await Deno.remove(folder, { recursive: true });
  }
});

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
      assertEquals(await at("/zen/export/Todo", "GET"), 403);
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

Deno.test("app: the JavaScript console has an origin of its own, no network, and frames only here", async () => {
  const dist = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(`${dist}/js-console.html`, "<!doctype html>");
    await Deno.writeTextFile(`${dist}/js-console.js`, "1");
    const page = (await consoleFile(dist, CONSOLE_PAGE))!;
    securityHeaders(page.headers, false);
    const csp = page.headers.get("content-security-policy")!;
    assertMatch(csp, /^sandbox allow-scripts; default-src 'none';/);
    assertEquals(/connect-src|allow-same-origin/.test(csp), false);
    assertEquals(page.headers.get("x-frame-options"), "SAMEORIGIN");
    const script = (await consoleFile(dist, "/js-console.js"))!;
    securityHeaders(script.headers, false);
    assertEquals(script.headers.get("cross-origin-resource-policy"), "cross-origin");
    assertEquals(await consoleFile(dist, "/index.html"), null);
    await page.body?.cancel();
    await script.body?.cancel();
  } finally {
    await Deno.remove(dist, { recursive: true });
  }
});

Deno.test("app: only the page of someone signed in opens to the media hosts of the apps it sees", () =>
  withServer(
    async ({ call, signIn }) => {
      const policyOf = async (headers = {}) => (await call("/", { headers })).headers.get("content-security-policy")!;
      assertEquals((await policyOf()).includes("cdn.example"), false);
      const { cookie } = await signIn();
      const csp = await policyOf({ cookie });
      assertMatch(csp, /img-src 'self' data: blob: https:\/\/cdn\.example;/);
      assertMatch(csp, /media-src 'self' blob: https:\/\/cdn\.example;/);
      assertMatch(csp, /connect-src 'self';/);
      assertMatch(csp, /script-src 'self';/);
    },
    {},
    { mediaHosts: ["cdn.example"] },
  ));

const VIEW = { key: "views.view.v1", value: { name: "By status", query: "[]" } };
const settings = (o: { cookie: string; csrf: string }, body?: unknown): RequestInit =>
  body === undefined ? { headers: { cookie: o.cookie } } : {
    method: "PUT",
    headers: { cookie: o.cookie, "x-dashboard-csrf": o.csrf, "content-type": "application/json" },
    body: JSON.stringify(body),
  };

Deno.test("settings: shared by the operators, changed by the ones named, in a class closed to the app's clients", () =>
  withServer(
    async ({ call, signIn, seen, audit }) => {
      const at = "/api/apps/shop/settings";
      const admin = await signIn(), careful = await signIn("viewer");
      const read = async (who: { cookie: string; csrf: string }) => await (await call(at, settings(who))).json();
      assertEquals(await read(careful), { shared: {}, mine: {} });
      assertEquals((await call(at, settings(admin, VIEW))).status, 200);
      const made = JSON.parse(seen.find((s) => s.method === "POST" && s.url === "/schemas/Settings")!.body);
      assert(Object.values(made.classLevelPermissions).every((v) => JSON.stringify(v) === "{}"));
      const row = JSON.parse(seen.find((s) => s.method === "POST" && s.url === "/classes/Settings")!.body);
      assertMatch(row.signature, /^[\w-]{43}$/);
      assertEquals(row, { appId: "a", key: VIEW.key, ACL: {}, object: VIEW.value, signature: row.signature });
      // Everyone reads it; a second save changes the same row, with the field of its new type.
      assertEquals(await (await call(at, settings(careful))).json(), { shared: { [VIEW.key]: VIEW.value }, mine: {} });
      await call(at, settings(admin, { key: VIEW.key, value: [1] }));
      const own = { key: "browser.columns.class.Todo", value: [{ name: "a", visible: true }] };
      await call(at, settings(admin, own));
      assertEquals(await read(admin), {
        shared: { [VIEW.key]: [1] },
        mine: { [own.key]: own.value },
        unsigned: {},
      });
      // What is one operator's own is not the others'.
      assertEquals(await (await call(at, settings(careful))).json(), { shared: { [VIEW.key]: [1] }, mine: {} });
      assertEquals((await call(at, settings(careful, VIEW))).status, 403);
      assertEquals((await call(at, settings({ ...admin, csrf: "x" }, VIEW))).status, 403);
      assertEquals((await call(at, settings(admin, { key: "other", value: 1 }))).status, 400);
      await call(at, settings(admin, { key: VIEW.key, value: null }));
      assertEquals((await (await call(at, settings(admin))).json()).shared, {});
      assert(audit.some((l) => l["event.action"] === "dashboard.setting" && l["zenith.setting"] === VIEW.key));
      assertEquals((await call("/api/apps/other/settings", settings(admin))).status, 404);
    },
    {},
    { config: { className: "Settings", editors: ["admin"] } },
  ));

Deno.test("settings: who is not an editor keeps only its own, and nobody writes the class any other way", () =>
  withServer(
    async ({ call, signIn }) => {
      const admin = await signIn();
      const at = "/api/apps/shop/settings";
      assertEquals((await call(at, settings(admin, VIEW))).status, 403);
      assertEquals(
        (await call(at, settings(admin, { key: "settings.keyboard.binding.reload", value: { key: "x" } }))).status,
        200,
      );
      const post = (path: string, body: unknown) =>
        call(`/api/apps/shop/z${path}`, { ...settings(admin, body), method: "POST" });
      assertEquals((await post("/classes/Settings", {})).status, 403);
      assertEquals((await post("/zen/import/Settings", {})).status, 403);
      for (const method of ["POST", "PUT", "DELETE"]) {
        const res = await call("/api/apps/shop/z/schemas/Settings", { ...settings(admin, {}), method });
        assertEquals(res.status, 403, method);
      }
      // The other entry of the same app has no `config`: the class is as closed there.
      const twin = await call("/api/apps/twin/z/classes/Settings", { ...settings(admin, {}), method: "POST" });
      assertEquals(twin.status, 403);
      assertEquals(
        (await call("/api/apps/twin/z/classes/Todo", { ...settings(admin, {}), method: "POST" })).status,
        200,
      );
      assertEquals(
        (await post("/batch", { requests: [{ method: "POST", path: "/classes/Settings", body: {} }] })).status,
        403,
      );
      assertEquals(
        (await post("/graphql", { query: "mutation { createSettings(input: {}) { clientMutationId } }" })).status,
        403,
      );
    },
    {},
    { config: { className: "Settings", editors: [] } },
    { twin: true },
  ));

Deno.test("settings: a class the app's clients can write is refused, as its views run with master access", () =>
  withServer(
    async ({ call, signIn }) => {
      const admin = await signIn();
      for (const body of [undefined, VIEW]) {
        const res = await call("/api/apps/shop/settings", settings(admin, body));
        assertEquals([res.status, (await res.json()).reason], [409, "settings_open"]);
      }
    },
    {},
    { config: { className: "Settings" } },
    { openSettings: true },
  ));

Deno.test("app: a masterKey given by a function is asked once per masterKeyTtl, and a failure is told without its reason", async () => {
  let asked = 0;
  const masterKey = () => {
    if (++asked === 1) throw new Error(MASTER);
    return Promise.resolve(MASTER);
  };
  await withServer(
    async ({ call, signIn, seen }) => {
      const { cookie } = await signIn();
      const get = () => call("/api/apps/shop/z/classes/Todo", { headers: { cookie } });
      const failed = await get();
      assertEquals([failed.status, (await failed.json()).reason], [502, "no_key"]);
      await get();
      await get();
      assertEquals([asked, seen.at(-1)!.headers["x-parse-master-key"]], [2, MASTER]);
      await new Promise((r) => setTimeout(r, 1100));
      await get();
      assertEquals(asked, 3);
    },
    {},
    { masterKey, masterKeyTtl: 1 },
  );
});

Deno.test("settings: what this server did not write is not used until an editor saves it", () =>
  withServer(
    async ({ call, signIn, rows }) => {
      const at = "/api/apps/shop/settings";
      const admin = await signIn(), careful = await signIn("mate"), viewer = await signIn("viewer");
      const read = async (who: { cookie: string; csrf: string }) => await (await call(at, settings(who))).json();
      const own = { key: "settings.keyboard.binding.reload", value: { key: "x" } };
      for (const body of [VIEW, own]) assertEquals((await call(at, settings(admin, body))).status, 200);
      const [view, mine] = rows();
      const good = structuredClone(view);
      // The database gives keys and dates back in its own way: it is still the same value.
      view.object = Object.fromEntries(Object.entries(view.object as object).reverse());
      assertEquals((await read(careful)).shared, { [VIEW.key]: VIEW.value });

      // Changed by a hook, moved to another key or to another operator, or without a signature.
      const planted = { ...VIEW.value, cloudFunction: "wipe" };
      view.object = planted;
      assertEquals((await read(careful)).shared, {});
      Object.assign(view, good, { key: "views.view.other" });
      assertEquals((await read(careful)).shared, {});
      Object.assign(mine, { operator: "mate" });
      assertEquals((await read(careful)).mine, {});
      Object.assign(view, good);
      rows().push({ objectId: "9", appId: "a", key: "views.view.parse", object: { name: "Old", query: "[]" } });
      rows().push({ objectId: "10", appId: "a", key: "views.view.theirs", user: {}, object: { name: "Someone's" } });

      // Only who may share them is told, and saving one is what signs it.
      const told = await read(admin);
      assertEquals([Object.keys(told.shared), told.unsigned], [[VIEW.key], {
        "views.view.parse": { name: "Old", query: "[]" },
      }]);
      assertEquals([(await read(careful)).unsigned, (await read(viewer)).unsigned], [undefined, undefined]);
      const save = { key: "views.view.parse", value: told.unsigned["views.view.parse"] };
      assertEquals((await call(at, settings(careful, save))).status, 403);
      assertEquals((await call(at, settings(admin, save))).status, 200);
      const now = await read(careful);
      assertEquals(now.shared["views.view.parse"], save.value);
      assertEquals((await read(admin)).unsigned, {});
    },
    {},
    { config: { className: "Settings", editors: ["admin"] } },
  ));

Deno.test("settings: a class of the app is refused, and an empty one or Parse Dashboard's is taken", async () => {
  const cases: [Record<string, { type: string }>, number][] = [
    [{ total: { type: "Number" }, objectId: { type: "String" } }, 409],
    [{ objectId: { type: "String" }, ACL: { type: "ACL" } }, 200],
    [{ appId: { type: "String" }, key: { type: "String" }, user: { type: "Pointer" } }, 200],
  ];
  for (const [settingsFields, status] of cases) {
    await withServer(
      async ({ call, signIn }) => {
        const res = await call("/api/apps/shop/settings", settings(await signIn()));
        assertEquals([res.status, (await res.json()).reason], [status, status === 409 ? "settings_taken" : undefined]);
      },
      {},
      { config: { className: "Settings" } },
      { settingsFields },
    );
  }
});

Deno.test("app: a key that does not fit in a header reaches neither the browser nor the log", async () => {
  const said: string[] = [];
  const { error, warn, log } = console;
  console.error = console.warn = console.log = (...a: unknown[]) => void said.push(a.map(String).join(" "));
  try {
    await withServer(
      async ({ call, signIn }) => {
        const { cookie } = await signIn();
        const res = await call("/api/apps/shop/z/classes/Todo", { headers: { cookie } });
        assertEquals([res.status, (await res.json()).reason], [502, "no_key"]);
      },
      {},
      { masterKey: () => `${MASTER}\nsecond line` },
    );
  } finally {
    Object.assign(console, { error, warn, log });
  }
  assert(said.length > 0 && !said.join("\n").includes(MASTER));
});

const CAPTCHA = { provider: "hcaptcha", siteKey: "10000000-ffff-ffff-ffff-000000000001" };
const browseAs = (s: { cookie: string; csrf: string }, body: Record<string, unknown>): RequestInit => ({
  method: "POST",
  headers: { cookie: s.cookie, "x-dashboard-csrf": s.csrf, "content-type": "application/json" },
  body: JSON.stringify({ username: "ana", password: "zenith password", ...body }),
});

Deno.test("captcha: browsing as a user takes the widget's answer to Zenith, and each one serves once", () =>
  withServer(
    async ({ call, signIn, seen }) => {
      const s = await signIn();
      const start = async (body: Record<string, unknown>) => {
        const res = await call("/api/apps/shop/as-user", browseAs(s, body));
        const { reason, captcha } = await res.json();
        return [res.status, reason, captcha];
      };
      assertEquals(await start({}), [400, "captcha", "missing"]);
      assertEquals(await start({ captcha: "bad" }), [400, "captcha", "rejected"]);
      assertEquals(await start({ captcha: "one", password: "bad" }), [400, "zenith", undefined]);
      assertEquals(await start({ captcha: "one" }), [400, "captcha", "rejected"]);
      // What is no header value is as if it were not there, and never an error of the server.
      assertEquals(await start({ captcha: "a\r\nb: c" }), [400, "captcha", "missing"]);
      assertEquals(await start({ captcha: "two" }), [200, undefined, undefined]);
      assertEquals(seen.at(-1)!.headers["zen-captcha-token"], "two");
      assert(!seen.at(-1)!.body.includes("two"));
    },
    {},
    { captcha: CAPTCHA },
    { captcha: new Set(["one", "two"]) },
  ));

Deno.test("captcha: without the widget's configuration the refusal says so", () =>
  withServer(
    async ({ call, signIn }) => {
      const s = await signIn();
      const res = await call("/api/apps/shop/as-user", browseAs(s, {}));
      const { reason, captcha } = await res.json();
      assertEquals([res.status, reason, captcha], [400, "captcha", "not_configured"]);
      assertEquals((await call("/api/apps/shop/captcha", { headers: { cookie: s.cookie } })).status, 404);
    },
    {},
    {},
    { captcha: new Set() },
  ));

Deno.test("captcha: only its frame opens to the provider, for who sees an app that has it", () =>
  withServer(
    async ({ call, signIn }) => {
      const s = await signIn();
      assertEquals((await call("/api/apps/shop/captcha")).status, 401);
      assertEquals((await call("/api/apps/other/captcha", { headers: { cookie: s.cookie } })).status, 404);
      const frame = await call(`/api/apps/shop/captcha?theme=dark&lang=${encodeURIComponent('"><script>')}`, {
        headers: { cookie: s.cookie },
      });
      const policy = frame.headers.get("content-security-policy")!;
      const nonce = policy.match(/script-src 'nonce-([\w-]+)' /)![1];
      const html = await frame.text();
      assert(
        html.includes(CAPTCHA.siteKey) && html.includes(`<script nonce="${nonce}">`) && html.includes('lang="en"'),
      );
      assert(!html.includes('"><script>'));
      // The provider's script cannot ask this server, and no other site can frame it.
      assert(!/(connect|script|frame)-src[^;]*'self'/.test(policy) && policy.includes("frame-ancestors 'self'"));
      assertEquals(frame.headers.get("x-frame-options"), "SAMEORIGIN");
      const page = await call("/", { headers: { cookie: s.cookie } });
      for (const res of [page, await call("/")]) {
        assert(!res.headers.get("content-security-policy")!.includes("hcaptcha"));
        assertEquals(res.headers.get("referrer-policy"), "no-referrer");
        await res.body?.cancel();
      }
    },
    {},
    { captcha: CAPTCHA },
  ));
