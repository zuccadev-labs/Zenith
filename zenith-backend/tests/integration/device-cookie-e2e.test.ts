/**
 * End to end through a real HTTP server (`Deno.serve` on loopback) with MongoDB and the real engine-auth:
 *
 * 1. The device authorization flow (RFC 8628, docs/users/23-claves-de-dispositivo.md): a device asks for a code, a
 *    member approves it with a recent sign-in, the next poll delivers the device key once, and the key reaches only
 *    the micro-app's functions until its owner revokes it. Also a denial, a stranger and a stale session.
 * 2. Cookie sessions bound to a browser key (`engineAuth.cookieSessions`, cookie-session.ts; engine-auth 0.4.0+ with
 *    its `sign` library): sign-in with `Zen-Session-Mode: cookie`, refresh with a real composite proof
 *    (`Zen-Session-Proof`, ML-DSA-65 + Ed25519), rotation of the handle and the cookie, a reused cookie revoking the
 *    session, and logout. The browser's signature is made with the same `sign` library engine-auth ships (in the
 *    browser it is WebCrypto plus the ML-DSA half); Zenith checks it through engine-auth's account socket.
 *
 * Clocks are not waited for: a stale sign-in, an expired access handle and a past refresh grace are reached by moving
 * the dates stored in `_Session` back, as time would.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=…/bin/engine-auth ZUTOOL_LIB_DIR=…/features
 *
 * Without them the tests are skipped; the cookie sessions test also needs engine-auth 0.4.0+.
 */
import { assert, assertEquals, assertMatch, assertNotEquals } from "@std/assert";
import { openPinnedFeature } from "../../src/core/native-feature.ts";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { sha256Hex } from "../../src/core/crypto.ts";
import { AUD, BIN, EngineAuth, engineAuthAtLeast, LIB_DIR, PASSWORD } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PANEL = "https://panel.example.test/_/acceso";
const ORIGIN = "http://localhost:5173";
const KEYS_DB = "zenith_api_keys";
const KEYS_COLLECTION = "api_keys";
const sessionKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

type Res = { status: number; body: any; headers: Headers };

/** A Zenith app behind a real HTTP server on loopback, its MongoDB, and a `fetch` helper. */
async function serve(appId: string, engineAuth: Record<string, unknown>) {
  const { MongoClient } = await import("mongodb");
  const client = await new MongoClient(MONGO!).connect();
  const master = crypto.randomUUID() + crypto.randomUUID();
  const { engine, handler } = await createZenithApp({
    appId,
    masterKey: master,
    serverURL: "http://localhost:1/parse",
    port: 1,
    databaseURI: `${MONGO}/${appId}?directConnection=true`,
    features: { multiTenant: true },
    engineAuth: { clientId: "zenith", audience: AUD, libDir: LIB_DIR, ...engineAuth },
  } as any);
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, (req, info) => {
    // What the multi-app server does (mod.ts): the pipeline reads the client address from here.
    (req as any).__socketAddr = info.remoteAddr;
    return handler!(req);
  });
  const base = `http://127.0.0.1:${server.addr.port}`;
  const call = async (
    method: string,
    path: string,
    o: {
      body?: unknown;
      form?: string;
      token?: string;
      key?: string;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Res> => {
    const headers: Record<string, string> = {
      "X-Parse-Application-Id": appId,
      "content-type": o.form !== undefined
        ? "application/x-www-form-urlencoded"
        : "application/json",
      ...(o.token ? { "X-Parse-Session-Token": o.token } : {}),
      ...(o.key ? { Authorization: `Bearer ${o.key}` } : {}),
      ...(o.headers ?? {}),
    };
    const r = await fetch(`${base}${path}`, {
      method,
      headers,
      body: o.form ?? (o.body === undefined ? undefined : JSON.stringify(o.body)),
    });
    const text = await r.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch { /* not JSON */ }
    return { status: r.status, body, headers: r.headers };
  };
  const db = client.db(appId);
  const close = async () => {
    await server.shutdown();
    await client.db(KEYS_DB).collection(KEYS_COLLECTION).deleteMany({ appId }).catch(() => {});
    await db.dropDatabase().catch(() => {});
    await client.close();
  };
  return { engine: engine as any, call, db, close };
}

/** Moves a session's stored dates (`_Session`, found by its handle's hash), as time would. */
async function ageSession(db: any, token: string, set: Record<string, number>) {
  const r = await db.collection("_Session").updateOne({ tokenHash: await sha256Hex(token) }, {
    $set: set,
  });
  assertEquals(r.matchedCount, 1, "the session of that handle is in _Session");
}

const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const { log, warn, info } = console;
  console.log = console.warn = console.info = () => {}; // boot, audit and engine-auth notice lines
  try {
    return await fn();
  } finally {
    Object.assign(console, { log, warn, info });
  }
};

// ─── 1. The device authorization flow ─────────────────────────────────────────

Deno.test({
  name: "e2e device flow: code, verify, approve with a recent sign-in, key delivered once, revoked",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    quiet(async () => {
      const ea = await EngineAuth.start();
      MICRO_APPS.clear();
      ZenApps.define({ id: "dke-mem", functions: "dkemem_" });
      Zen.Cloud.define("dkemem_whoami", (req: any) => ({
        kind: req.principal?.kind,
        tenantId: req.principal?.tenantId,
      }), { requireUser: true });
      Zen.Cloud.define("dkeother_ping", () => "other", { requireUser: true });
      const app = await serve(`dke${Date.now()}`, {
        issuer: ea.url,
        sessionKey: sessionKey(),
        deviceAuthorization: { verificationUri: PANEL, intervalSeconds: 1 },
      });
      try {
        const { call, engine } = app;
        const signup = async (name: string) => {
          const r = await call("POST", "/users", {
            body: { username: name, email: `${name}@example.test`, password: PASSWORD },
          });
          assertEquals(r.status, 201, JSON.stringify(r.body));
          return { id: r.body.objectId as string, token: r.body.sessionToken as string };
        };
        const alice = await signup("alice");
        const bob = await signup("bob");
        await engine.tenant.createTenant({ tenantId: "acme", name: "Acme" });
        await engine.tenant.addMember("acme", alice.id, "owner");

        // ── The device asks ─────────────────────────────────────────────────────
        const code = await call("POST", "/device/code", {
          body: { app: "dke-mem", name: "Laptop de Alice", platform: "linux" },
        });
        assertEquals(code.status, 200, JSON.stringify(code.body));
        const { device_code, user_code } = code.body;
        assertMatch(user_code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
        assertEquals(code.body.verification_uri, PANEL);
        assertEquals(
          new URL(code.body.verification_uri_complete).searchParams.get("user_code"),
          user_code,
        );
        assertEquals(code.body.interval, 1);
        const refusedApp = await call("POST", "/device/code", {
          body: { app: "nope", name: "X", platform: "linux" },
        });
        assertEquals([refusedApp.status, refusedApp.body?.code], [400, 142]);
        // Nothing of the codes is stored in clear.
        const stored = await app.db.collection("_DeviceAuthorization").find({}).toArray();
        assertEquals(stored.length, 1);
        assert(!JSON.stringify(stored).includes(device_code), "device code stored hashed");
        assert(!JSON.stringify(stored).includes(user_code.replace("-", "")), "user code hashed");

        // RFC 8628 §3.4, as a form, with the grant type.
        const poll = (form = true) =>
          form
            ? call("POST", "/device/token", {
              form: new URLSearchParams({
                grant_type: "urn:ietf:params:oauth:grant-type:device_code",
                device_code,
              }).toString(),
            })
            : call("POST", "/device/token", { body: { device_code } });
        const pending = await poll();
        assertEquals(pending.status, 400, JSON.stringify(pending.body));
        assertEquals([pending.body.error, pending.body.code], ["authorization_pending", 124]);
        // Faster than `interval`: slow down, and every later poll waits 5 seconds more (RFC 8628 §3.5).
        const fast = await poll(false);
        assertEquals([fast.status, fast.body?.error, fast.body?.interval], [400, "slow_down", 6]);

        // ── The page: who asks ──────────────────────────────────────────────────
        assertEquals((await call("GET", `/device/verify?user_code=${user_code}`)).status, 401);
        const verify = await call("GET", `/device/verify?user_code=${user_code.toLowerCase()}`, {
          token: alice.token,
        });
        assertEquals(verify.status, 200, JSON.stringify(verify.body));
        assertEquals([verify.body.app, verify.body.name, verify.body.platform], [
          "dke-mem",
          "Laptop de Alice",
          "linux",
        ]);
        const unknown = await call("GET", "/device/verify?user_code=BBBB-BBBB", {
          token: alice.token,
        });
        assertEquals([unknown.status, unknown.body?.code], [404, 101]);

        // ── Approvals that must fail ────────────────────────────────────────────
        // A stranger to the customer.
        const stranger = await call("POST", "/device/approve", {
          token: bob.token,
          body: { user_code, tenantId: "acme" },
        });
        assertEquals(
          [stranger.status, stranger.body?.code],
          [403, 119],
          JSON.stringify(stranger.body),
        );
        // A live session whose sign-in is older than the reauth window (600 s by default).
        const login = await call("POST", "/login", {
          body: { username: "alice", password: PASSWORD },
        });
        assertEquals(login.status, 200, JSON.stringify(login.body));
        const stale = login.body.sessionToken as string;
        await ageSession(app.db, stale, { authAt: Date.now() - 3_600_000 });
        const old = await call("POST", "/device/approve", {
          token: stale,
          body: { user_code, tenantId: "acme" },
        });
        assertEquals(old.status, 403, JSON.stringify(old.body));
        assertEquals([old.body.code, old.body.reason], [210, "reauth_required"]);
        // Wider than the micro-app's functions.
        const wider = await call("POST", "/device/approve", {
          token: alice.token,
          body: { user_code, tenantId: "acme", scopes: ["functions:invoke:dkeother_ping"] },
        });
        assertEquals([wider.status, wider.body?.code], [403, 119], JSON.stringify(wider.body));
        const still = await poll(false);
        assertEquals(still.status, 400, "nothing delivered before the approval");
        assert(
          ["authorization_pending", "slow_down"].includes(still.body?.error),
          still.body?.error,
        );

        // ── The approval ────────────────────────────────────────────────────────
        const approved = await call("POST", "/device/approve", {
          token: alice.token,
          body: { user_code, tenantId: "acme", expiresInDays: 7, projects: ["web"] },
        });
        assertEquals(approved.status, 200, JSON.stringify(approved.body));
        assertEquals(approved.body.scopes, ["functions:invoke:dkemem_*"]);
        const again = await call("POST", "/device/approve", {
          token: alice.token,
          body: { user_code, tenantId: "acme" },
        });
        assertEquals([again.status, again.body?.code], [404, 101], "a user code works once");

        // ── Delivered once ──────────────────────────────────────────────────────
        const got = await poll();
        assertEquals(got.status, 200, JSON.stringify(got.body));
        const apiKey = got.body.apiKey as string;
        assert(apiKey.startsWith("dk_"), apiKey.slice(0, 3));
        assertEquals([got.body.tenantId, got.body.app], ["acme", "dke-mem"]);
        assertEquals(got.body.scopes, ["functions:invoke:dkemem_*"]);
        const days = (new Date(got.body.expiresAt).getTime() - Date.now()) / 86_400_000;
        assert(days > 6.9 && days <= 7, `expires in 7 days, not ${days}`);
        const twice = await poll();
        assertEquals(twice.status, 400);
        assertEquals([twice.body.error, twice.body.code], ["expired_token", 101]);
        assertEquals(await app.db.collection("_DeviceAuthorization").countDocuments({}), 0);
        const rec = await (await import("mongodb")).MongoClient.connect(MONGO!).then(
          async (c) => {
            try {
              return await c.db(KEYS_DB).collection(KEYS_COLLECTION).findOne({
                id: got.body.keyId,
              });
            } finally {
              await c.close();
            }
          },
        );
        assertEquals([rec?.kind, rec?.ownerId, rec?.tenantId], ["device", alice.id, "acme"]);
        assertEquals(rec?.metadata?.device, { projects: ["web"], environments: ["*"] });

        // ── The key: its micro-app's functions only ─────────────────────────────
        const who = await call("POST", "/functions/dkemem_whoami", { key: apiKey, body: {} });
        assertEquals(who.status, 200, JSON.stringify(who.body));
        assertEquals(who.body.result, { kind: "device", tenantId: "acme" });
        const other = await call("POST", "/functions/dkeother_ping", { key: apiKey, body: {} });
        assertEquals(other.status, 403, JSON.stringify(other.body));
        const data = await call("GET", "/classes/Anything", { key: apiKey });
        assertEquals(data.status, 403, `no data access: ${JSON.stringify(data.body)}`);
        const keys = await call("GET", "/zen/api-keys", { key: apiKey });
        assertEquals(keys.status, 403, "no key management");
        // A device key is not a session: the account routes refuse it.
        assertEquals((await call("GET", "/account/device-keys", { key: apiKey })).status, 403);

        // ── Its owner sees it and revokes it ─────────────────────────────────────
        assertEquals((await call("GET", "/account/device-keys", { token: bob.token })).body, {
          results: [],
        });
        const mine = await call("GET", "/account/device-keys", { token: alice.token });
        assertEquals(mine.status, 200, JSON.stringify(mine.body));
        assertEquals(mine.body.results.length, 1);
        assertEquals(mine.body.results[0].keyId, got.body.keyId);
        assertEquals(mine.body.results[0].projects, ["web"]);
        assert(!JSON.stringify(mine.body).includes(apiKey.split("_").pop()!), "never the secret");
        const notHis = await call("DELETE", `/account/device-keys/${got.body.keyId}`, {
          token: bob.token,
        });
        assertEquals([notHis.status, notHis.body?.code], [404, 101]);
        const revoke = await call("DELETE", `/account/device-keys/${got.body.keyId}`, {
          token: alice.token,
        });
        assertEquals([revoke.status, revoke.body], [200, { revoked: true }]);
        const dead = await call("POST", "/functions/dkemem_whoami", { key: apiKey, body: {} });
        assertEquals([dead.status, dead.body?.code], [401, 212], JSON.stringify(dead.body));
        assertEquals(dead.body.reason, undefined, "revoked, not expired");

        // ── A denial ────────────────────────────────────────────────────────────
        const second = await call("POST", "/device/code", {
          body: { app: "dke-mem", name: "Móvil", platform: "android" },
        });
        const deny = await call("POST", "/device/deny", {
          token: alice.token,
          body: { user_code: second.body.user_code },
        });
        assertEquals([deny.status, deny.body], [200, { denied: true }]);
        const denied = await call("POST", "/device/token", {
          body: { device_code: second.body.device_code },
        });
        assertEquals([denied.status, denied.body?.error, denied.body?.code], [
          400,
          "access_denied",
          119,
        ]);
      } finally {
        MICRO_APPS.clear();
        await app.close();
        await ea.stop();
      }
    }),
});

// ─── 2. Cookie sessions ──────────────────────────────────────────────────────

/** The browser's key and its proofs, with engine-auth's own `sign` library. */
function browserKey() {
  const sign = openPinnedFeature("sign", { dir: LIB_DIR! });
  const enc = new TextEncoder();
  const b64u = (b: Uint8Array) =>
    btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return {
    async keypair(): Promise<{ alg: string; pub: string; seed: string; kid: string }> {
      return await sign.call("sign.keypair", { alg: "mldsa65-ed25519" }) as any;
    },
    /** `Zen-Session-Proof` for `POST /session/refresh` from `origin` (cookie-session.ts, parseProof). */
    async proof(
      k: { alg: string; seed: string; kid: string },
      over: Record<string, unknown> = {},
    ): Promise<string> {
      const payload = b64u(enc.encode(JSON.stringify({
        htm: "POST",
        htu: "/session/refresh",
        origin: ORIGIN,
        iat: Math.floor(Date.now() / 1000),
        jti: b64u(crypto.getRandomValues(new Uint8Array(18))),
        kid: k.kid,
        ...over,
      })));
      const { sig } = await sign.call("sign.sign", {
        alg: k.alg,
        seed: k.seed,
        msg: b64u(enc.encode(payload)),
        ctx: "zenith-session-refresh-v1",
      }) as { sig: string };
      return `${payload}.${sig}`;
    },
    close: () => sign.close(),
  };
}

/** The refresh cookie's value in a `Set-Cookie`, and its attributes. */
function refreshCookie(res: Res): { value: string; attrs: string } {
  const set = res.headers.get("set-cookie") ?? "";
  const m = /^__Host-zen-rt=([^;]*);(.*)$/.exec(set);
  assert(m, `a refresh cookie in ${JSON.stringify(set)}`);
  return { value: m[1], attrs: m[2] };
}

Deno.test({
  name:
    "e2e cookie sessions (engine-auth 0.4.0+): sign-in, refresh with a real proof, rotation, reuse, logout",
  ignore: !MONGO || !BIN || !LIB_DIR || !engineAuthAtLeast("0.4.0"),
  sanitizeResources: false,
  sanitizeOps: false,
  fn: () =>
    quiet(async () => {
      const ea = await EngineAuth.start({ sign: {} }, { socket: true });
      const app = await serve(`ck${Date.now()}`, {
        issuer: ea.url,
        sessionKey: sessionKey(),
        accountSocket: ea.socket,
        cookieSessions: { origins: [ORIGIN], accessSeconds: 60 },
      });
      const browser = browserKey();
      try {
        const { call } = app;
        const signup = await call("POST", "/users", {
          body: { username: "carla", email: "carla@example.test", password: PASSWORD },
        });
        assertEquals(signup.status, 201, JSON.stringify(signup.body));
        const key = await browser.keypair();
        const pub = { alg: key.alg, pub: key.pub };
        const cookieLogin = (headers: Record<string, string> = {}, body: unknown = {
          username: "carla",
          password: PASSWORD,
          sessionKey: pub,
        }) =>
          call("POST", "/login", {
            body,
            headers: { "Zen-Session-Mode": "cookie", Origin: ORIGIN, ...headers },
          });
        const refresh = (cookie: string, proof: string | null, origin = ORIGIN) =>
          call("POST", "/session/refresh", {
            headers: {
              Origin: origin,
              Cookie: `__Host-zen-rt=${cookie}`,
              ...(proof ? { "Zen-Session-Proof": proof } : {}),
            },
          });
        const me = (token: string) => call("GET", "/users/me", { token });

        // ── Refusals at sign-in ─────────────────────────────────────────────────
        const evil = await cookieLogin({ Origin: "https://evil.example" });
        assertEquals([evil.status, evil.body?.code], [403, 119], JSON.stringify(evil.body));
        const noKey = await cookieLogin({}, { username: "carla", password: PASSWORD });
        assertEquals([noKey.status, noKey.body?.code], [400, 142]);
        const badKey = await cookieLogin({}, {
          username: "carla",
          password: PASSWORD,
          sessionKey: { alg: key.alg, pub: key.pub.slice(0, -8) },
        });
        assertEquals(badKey.status, 400, JSON.stringify(badKey.body));
        const wrongPassword = await cookieLogin({}, {
          username: "carla",
          password: "no es esta",
          sessionKey: pub,
        });
        assertEquals(wrongPassword.status, 404, "a failed sign-in passes through unchanged");
        assertEquals(wrongPassword.headers.get("set-cookie"), null);

        // ── Sign-in with a cookie ─────────────────────────────────────────────────
        const login = await cookieLogin();
        assertEquals(login.status, 200, JSON.stringify(login.body));
        const c1 = refreshCookie(login);
        assertMatch(c1.value, /^[A-Za-z0-9_-]{43}$/);
        for (const attr of ["Path=/", "Secure", "HttpOnly", "SameSite=Strict", "Max-Age="]) {
          assert(c1.attrs.includes(attr), `${attr} in ${c1.attrs}`);
        }
        assert(
          !JSON.stringify(login.body).includes(c1.value),
          "the cookie secret is not in the body",
        );
        assertEquals(login.body.sessionKey, undefined);
        const t1 = login.body.sessionToken as string;
        const accessLeft = new Date(login.body.accessExpiresAt.iso).getTime() - Date.now();
        assert(
          accessLeft > 50_000 && accessLeft <= 60_000,
          `access handle for 60 s: ${accessLeft}`,
        );
        assert(new Date(login.body.sessionExpiresAt.iso).getTime() > Date.now() + 3_600_000);
        assertEquals(login.headers.get("access-control-allow-credentials"), "true");
        assertEquals((await me(t1)).status, 200);
        const stored = await app.db.collection("_Session").findOne({
          tokenHash: await sha256Hex(t1),
        });
        assertEquals([stored?.bindAlg, stored?.bindKid], [key.alg, key.kid]);
        assert(stored?.cookieHash && stored.cookieHash !== c1.value, "only the cookie's hash");

        // ── Refresh: proofs that must fail, none of which ends the session ─────────
        const other = await browser.keypair();
        for (
          const [why, p, origin] of [
            ["no proof", null, ORIGIN],
            ["another key", await browser.proof(other), ORIGIN],
            [
              "another key claiming this kid",
              await browser.proof({ ...other, kid: key.kid }),
              ORIGIN,
            ],
            ["another route", await browser.proof(key, { htu: "/login" }), ORIGIN],
            [
              "another origin in the proof",
              await browser.proof(key, { origin: "https://x.example" }),
              ORIGIN,
            ],
            [
              "too old",
              await browser.proof(key, { iat: Math.floor(Date.now() / 1000) - 600 }),
              ORIGIN,
            ],
          ] as const
        ) {
          const r = await refresh(c1.value, p, origin);
          assertEquals([r.status, r.body?.code], [400, 209], `${why}: ${JSON.stringify(r.body)}`);
          assert(/Max-Age=0/.test(r.headers.get("set-cookie") ?? ""), `${why}: cookie cleared`);
        }
        const foreign = await refresh(c1.value, await browser.proof(key), "https://evil.example");
        assertEquals(foreign.status, 403, "only the listed origins");
        assertEquals((await me(t1)).status, 200, "a bad proof does not end the session");

        // ── Refresh: rotation of the handle and the cookie ───────────────────────────
        const p1 = await browser.proof(key);
        const r1 = await refresh(c1.value, p1);
        assertEquals(r1.status, 200, JSON.stringify(r1.body));
        const c2 = refreshCookie(r1);
        const t2 = r1.body.sessionToken as string;
        assertNotEquals(c2.value, c1.value);
        assertNotEquals(t2, t1);
        assertEquals(r1.body.username, "carla", "answers like a sign-in");
        assertEquals((await me(t2)).status, 200);
        assertNotEquals((await me(t1)).status, 200, "the previous handle stops working");
        // The same proof again (its jti), even with the new cookie: refused.
        const replay = await refresh(c2.value, p1);
        assertEquals([replay.status, replay.body?.code], [400, 209]);
        // The previous cookie within the grace (another tab refreshed first): retry, nothing revoked.
        const raced = await refresh(c1.value, await browser.proof(key));
        assertEquals(raced.status, 409, JSON.stringify(raced.body));
        assertEquals(raced.body.reason, "refresh_raced");
        assertEquals((await me(t2)).status, 200);

        // ── The access handle dies on its own; the cookie renews it ───────────────────
        await ageSession(app.db, t2, { accessUntil: Date.now() - 1_000 });
        // The facade keeps a verified handle for 5 s at most (never past accessUntil); this test moved accessUntil
        // behind its back, so it waits that cache out.
        await new Promise((ok) => setTimeout(ok, 5_200));
        assertNotEquals((await me(t2)).status, 200, "past accessUntil the handle is no session");
        const r2 = await refresh(c2.value, await browser.proof(key));
        assertEquals(r2.status, 200, JSON.stringify(r2.body));
        const c3 = refreshCookie(r2);
        const t3 = r2.body.sessionToken as string;
        assertEquals((await me(t3)).status, 200);

        // ── A cookie used after its grace was copied: the session is revoked ─────────
        await app.db.collection("_Session").updateOne({ tokenHash: await sha256Hex(t3) }, {
          $set: { cookiePrevUntil: Date.now() - 1_000 },
        });
        const stolen = await refresh(c2.value, await browser.proof(key));
        assertEquals([stolen.status, stolen.body?.code], [400, 209], JSON.stringify(stolen.body));
        assertNotEquals((await me(t3)).status, 200, "the live handle is revoked too");
        const after = await refresh(c3.value, await browser.proof(key));
        assertEquals([after.status, after.body?.code], [400, 209], "and the live cookie");
        assertEquals(
          await app.db.collection("_Session").countDocuments({ tokenHash: await sha256Hex(t3) }),
          0,
        );

        // ── Logout ───────────────────────────────────────────────────────────────
        const l2 = await cookieLogin();
        assertEquals(l2.status, 200, JSON.stringify(l2.body));
        const c4 = refreshCookie(l2);
        const t4 = l2.body.sessionToken as string;
        const foreignOut = await call("POST", "/session/logout", {
          headers: { Origin: "https://evil.example", Cookie: `__Host-zen-rt=${c4.value}` },
        });
        assertEquals(foreignOut.status, 403);
        assertEquals((await me(t4)).status, 200, "a foreign origin cannot log the session out");
        const out = await call("POST", "/session/logout", {
          headers: { Origin: ORIGIN, Cookie: `__Host-zen-rt=${c4.value}` },
        });
        assertEquals([out.status, out.body], [200, {}]);
        assert(/Max-Age=0/.test(out.headers.get("set-cookie") ?? ""), "cookie cleared");
        assertNotEquals((await me(t4)).status, 200);
        const dead = await refresh(c4.value, await browser.proof(key));
        assertEquals([dead.status, dead.body?.code], [400, 209]);
        // Logging out twice, or with an unknown cookie, is still {}.
        const unknown = await call("POST", "/session/logout", {
          headers: { Origin: ORIGIN, Cookie: `__Host-zen-rt=${c4.value}` },
        });
        assertEquals([unknown.status, unknown.body], [200, {}]);

        // ── A normal sign-in next to them is untouched ─────────────────────────────
        const plain = await call("POST", "/login", {
          body: { username: "carla", password: PASSWORD },
        });
        assertEquals(plain.status, 200);
        assertEquals(plain.headers.get("set-cookie"), null);
        assertEquals(plain.body.accessExpiresAt, undefined);
      } finally {
        browser.close();
        await app.close();
        await ea.stop();
      }
    }),
});
