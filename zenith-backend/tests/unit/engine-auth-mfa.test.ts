/**
 * Two-factor sign-in on top of engine-auth, without the real engine: fetch and the zutool feature are injected.
 * Covers the second step of `/login`, the `/account/mfa` routes (engine-auth's `/api/mfa` with the session's own
 * access token), the MFA policy and its gate, and a handoff inheriting its parent's second factor.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  type AuthCrud,
  EngineAuthFacade,
  ParseError,
  userRoutes,
} from "../../src/traits/auth/engine-auth.ts";
import { MfaPolicy, mfaPolicyGate } from "../../src/traits/auth/mfa-policy.ts";
import type { GateContext } from "../../src/core/gates.ts";

type Row = Record<string, any>;

function memCrud() {
  const tables: Record<string, Row[]> = {};
  const t = (c: string) => (tables[c] ??= []);
  let seq = 0;
  const match = (r: Row, w: Row = {}) =>
    Object.entries(w).every(([k, v]) =>
      v && typeof v === "object" && "$lt" in v ? r[k] < (v as { $lt: number }).$lt : r[k] === v
    );
  const crud: AuthCrud = {
    find: async (c, q) => t(c).filter((r) => match(r, q.where)).map((r) => ({ ...r })),
    findOne: async (c, q) => {
      const r = t(c).find((x) => match(x, q.where));
      return r ? { ...r } : null;
    },
    insert: async (c, d) => {
      const row = { objectId: d.objectId ?? `o${++seq}`, ...d };
      t(c).push(row);
      return { ...row };
    },
    update: async (c, id, d) => {
      const r = t(c).find((x) => x.objectId === id);
      if (r) Object.assign(r, d);
      return r;
    },
    updateIf: async (c, id, cond, d) => {
      const r = t(c).find((x) => x.objectId === id && match(x, cond));
      if (!r) return null;
      Object.assign(r, d);
      return { ...r };
    },
    delete: async (c, id) => {
      tables[c] = t(c).filter((x) => x.objectId !== id);
    },
  };
  return { crud, tables };
}

const b64u = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (claims: Row) => `eyJhbGciOiJFUzI1NiJ9.${b64u(JSON.stringify(claims))}.sig`;
const soon = () => Math.floor(Date.now() / 1000) + 900;
const tokens = (amr: string[], n = 1) => ({
  access_token: jwt({ sub: "u1", exp: soon(), amr, n }),
  refresh_token: `rt-${n}`,
  token_type: "Bearer",
  expires_in: 900,
});

type Call = { path: string; method: string; auth: string | null; body: Row | null };

function fakeEngine() {
  const calls: Call[] = [];
  const answers: Record<string, (body: Row | null) => Response> = {
    "/.well-known/jwks.json": () => Response.json({ keys: [] }),
    "/api/login": () => Response.json(tokens(["pwd"])),
  };
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    const headers = new Headers(init?.headers);
    let body: Row | null = null;
    if (typeof init?.body === "string") body = JSON.parse(init.body);
    calls.push({ path, method: init?.method ?? "GET", auth: headers.get("authorization"), body });
    const a = answers[path];
    return a ? a(body) : new Response("not found", { status: 404 });
  }) as typeof fetch;
  const feature = {
    call: <T>(_op: string, _args: unknown) =>
      ({ sub: "u1", groups: [], scope: "", client_id: "zenith" }) as T,
  };
  return { calls, answers, fetchFn, feature };
}

const cfg = {
  issuer: "https://auth.test",
  clientId: "zenith",
  audience: "https://api.test",
  sessionKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
};

function setup() {
  const db = memCrud();
  const engine = fakeEngine();
  const f = new EngineAuthFacade(cfg, db.crud, {
    fetch: engine.fetchFn,
    feature: engine.feature as never,
    log: () => {},
  });
  const routes = userRoutes(() => f);
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const r = routes.find((x) => x.method === method && x.path === path)!;
    assert(r, `${method} ${path}`);
    const res = await r.handler(
      new Request(`http://z${path}`, {
        method,
        headers: token ? { "x-parse-session-token": token } : {},
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { sessionToken: token, clientIp: "203.0.113.9", clientIpSource: "socket" } as never,
    );
    return { status: res.status, body: await res.json() };
  };
  return { f, db, engine, routes, call };
}

const mfaRequired = () =>
  Response.json({
    error: "mfa_required",
    error_description: "This account has two-step sign-in",
    mfa_token: "zmt_secret",
    expires_in: 300,
    methods: ["totp", "recovery"],
  }, { status: 403 });

Deno.test("mfa: /login answers 401 (210) with the mfaToken and opens no session; /login/mfa finishes it", async () => {
  const { f, db, engine, call } = setup();
  engine.answers["/api/login"] = mfaRequired;
  const first = await call("POST", "/login", { username: "ana", password: "x" });
  assertEquals(first.status, 401);
  assertEquals(first.body, {
    mfaToken: "zmt_secret",
    expiresIn: 300,
    methods: ["totp", "recovery"],
    code: 210,
    error: "Two-factor authentication code required.",
  });
  assertEquals(db.tables["_Session"] ?? [], []);

  // Malformed second steps never reach engine-auth.
  const before = engine.calls.length;
  assertEquals((await call("POST", "/login/mfa", { code: "123456" })).body.code, 142);
  assertEquals((await call("POST", "/login/mfa", { mfaToken: "zmt_secret" })).body.code, 142);
  assertEquals(engine.calls.length, before);

  engine.answers["/api/login/mfa"] = () =>
    Response.json({ error: "bad_code", error_description: "The code is wrong." }, { status: 401 });
  const wrong = await call("POST", "/login/mfa", { mfaToken: "zmt_secret", code: "000000" });
  assertEquals([wrong.status, wrong.body.code, wrong.body.error], [400, 210, "The code is wrong."]);
  engine.answers["/api/login/mfa"] = () =>
    Response.json({ error: "mfa_expired", error_description: "Start again." }, { status: 400 });
  const expired = await call("POST", "/login/mfa", { mfaToken: "zmt_secret", code: "000000" });
  assertEquals([expired.status, expired.body.code], [400, 101]);

  engine.answers["/api/login/mfa"] = () => Response.json(tokens(["pwd", "otp", "mfa"]));
  const ok = await call("POST", "/login/mfa", { mfaToken: "zmt_secret", code: "123456" });
  assertEquals(ok.status, 200, JSON.stringify(ok.body));
  assert(ok.body.sessionToken.startsWith("r:"));
  assertEquals(ok.body.mfaSetupRequired, undefined);
  const sent = engine.calls.filter((c) => c.path === "/api/login/mfa").at(-1)!;
  assertEquals(sent.body, { clientId: "zenith", mfaToken: "zmt_secret", code: "123456" });
  const s = db.tables["_Session"][0];
  assertEquals(s.mfa, true);
  // The session's identity says when the user signed in, for Zen.Auth.requireRecentAuth.
  const id = await f.verifySession(ok.body.sessionToken);
  assertEquals([id?.mfa, id?.authTime], [true, s.authAt]);
  assert(typeof s.authAt === "number" && Date.now() - s.authAt < 60_000);
  assert(typeof s.access === "string" && s.access.startsWith("v1."), "access token stored sealed");
  // The tokens themselves, not just "eyJ": sealed text has those three letters by chance now and then.
  for (const token of ["eyJhbGciOiJFUzI1NiJ9", '"rt-1"']) {
    assert(!JSON.stringify(s).includes(token), "no token in clear");
  }

  // A recovery code wins over a code when both come.
  await call("POST", "/login/mfa", { mfaToken: "t", code: "1", recoveryCode: "abcd-efgh" });
  assertEquals(
    engine.calls.filter((c) => c.path === "/api/login/mfa").at(-1)!.body,
    { clientId: "zenith", mfaToken: "t", recoveryCode: "abcd-efgh" },
  );
});

Deno.test("mfa: a password-only session is marked without a second factor", async () => {
  const { db, call } = setup();
  const li = await call("POST", "/login", { username: "ana", password: "x" });
  assertEquals(li.status, 200);
  assertEquals(db.tables["_Session"][0].mfa, false);
  const me = await call("GET", "/sessions/me", undefined, li.body.sessionToken);
  assertEquals([me.body.mfa, me.body.restricted], [false, false]);
});

Deno.test("mfa: /account/mfa routes present the session's own access token to engine-auth's /api/mfa", async () => {
  const { engine, call } = setup();
  // The token engine-auth hands out at login (built from the clock: rebuilding it later can land on another second).
  const issued = tokens(["pwd"]);
  engine.answers["/api/login"] = () => Response.json(issued);
  const { body: { sessionToken } } = await call("POST", "/login", { username: "a", password: "x" });
  const at = engine.calls.length;
  engine.answers["/api/mfa"] = () =>
    Response.json({ available: true, totp: false, pending: false, recoveryLeft: 0 });
  engine.answers["/api/mfa/totp/enroll"] = () =>
    Response.json({ secret: "JBSWY3DP", otpauthUri: "otpauth://totp/Z:a?secret=JBSWY3DP" });
  engine.answers["/api/mfa/totp/confirm"] = (b) =>
    b?.code === "123456"
      ? Response.json({ recoveryCodes: ["r1", "r2"] })
      : Response.json({ error: "bad_code", error_description: "wrong" }, { status: 401 });
  engine.answers["/api/mfa/recovery"] = () => Response.json({ recoveryCodes: ["r3"] });
  engine.answers["/api/mfa/disable"] = () => Response.json({ disabled: true });

  const st = await call("GET", "/account/mfa", undefined, sessionToken);
  assertEquals(st.body, {
    available: true,
    totp: false,
    pending: false,
    recoveryLeft: 0,
    sessionMfa: false,
    required: false,
  });
  assertEquals(
    (await call("POST", "/account/mfa/totp/enroll", {}, sessionToken)).body.secret,
    "JBSWY3DP",
  );
  assertEquals(
    (await call("POST", "/account/mfa/totp/confirm", { code: "123456" }, sessionToken)).body,
    { recoveryCodes: ["r1", "r2"] },
  );
  assertEquals(
    (await call("POST", "/account/mfa/totp/confirm", { code: "1" }, sessionToken)).body.code,
    210,
  );
  assertEquals(
    (await call("POST", "/account/mfa/recovery", { code: "123456" }, sessionToken)).body,
    { recoveryCodes: ["r3"] },
  );
  assertEquals(
    (await call("POST", "/account/mfa/disable", {}, sessionToken)).body.code,
    142,
    "disable needs a code",
  );
  assertEquals(
    (await call("POST", "/account/mfa/disable", { recoveryCode: "r3" }, sessionToken)).body,
    { disabled: true },
  );
  const mine = engine.calls.slice(at).filter((c) => c.path.startsWith("/api/mfa"));
  assertEquals(mine.length, 6);
  const expected = `Bearer ${issued.access_token}`;
  for (const c of mine) assertEquals(c.auth, expected, c.path);
  assertEquals(
    engine.calls.some((c) => c.path === "/oauth/token"),
    false,
    "a fresh token: no refresh",
  );

  // No session, an unknown one, a bearer: 209.
  assertEquals(
    (await call("GET", "/account/mfa", undefined, "r:" + "0".repeat(64))).body.code,
    209,
  );
  assertEquals((await call("GET", "/account/mfa", undefined, jwt({ sub: "u1" }))).body.code, 209);
});

Deno.test("mfa: a session without a stored access token (or about to expire) refreshes before calling /api/mfa", async () => {
  const { db, engine, call } = setup();
  const { body: { sessionToken } } = await call("POST", "/login", { username: "a", password: "x" });
  delete db.tables["_Session"][0].access;
  engine.answers["/oauth/token"] = () => Response.json(tokens(["pwd"], 2));
  engine.answers["/api/mfa"] = () => Response.json({ available: true, totp: true });
  const st = await call("GET", "/account/mfa", undefined, sessionToken);
  assertEquals(st.status, 200, JSON.stringify(st.body));
  assertEquals(
    engine.calls.find((c) => c.path === "/api/mfa")!.auth,
    `Bearer ${tokens(["pwd"], 2).access_token}`,
  );
  assert(db.tables["_Session"][0].access, "kept after the refresh");
});

Deno.test("mfa: a session limited to a micro-app cannot reach /account/mfa", async () => {
  const { db, call } = setup();
  const { body: { sessionToken } } = await call("POST", "/login", { username: "a", password: "x" });
  db.tables["_Session"][0].app = "panel";
  const r = await call("GET", "/account/mfa", undefined, sessionToken);
  assertEquals([r.status, r.body.code], [403, 119]);
});

Deno.test("mfa policy: configuration is checked at boot", () => {
  const roles = async () => [];
  assertEquals(new MfaPolicy(undefined, roles).enabled, false);
  assertEquals(new MfaPolicy({ requiredRoles: ["staff"] }, roles).enabled, false, "off by default");
  for (
    const bad of [
      [],
      "on",
      { enabled: "yes" },
      { enabled: true, requiredRoles: "staff" },
      { enabled: true, requiredRoles: ["a b"] },
      { enabled: true, requiredUsers: ["*"] },
      { enabled: true, other: 1 },
    ]
  ) {
    assertThrows(() => new MfaPolicy(bad, roles), Error, undefined, JSON.stringify(bad));
  }
});

Deno.test("mfa policy: listed users, _Role names and engine-auth groups require a second factor", async () => {
  const p = new MfaPolicy(
    { enabled: true, requiredRoles: ["staff", "ops-group"], requiredUsers: ["boss"] },
    async (u) => (u === "ana" ? ["staff"] : []),
  );
  assertEquals(await p.requires("boss"), true);
  assertEquals(await p.requires("ana"), true);
  assertEquals(await p.requires("leo"), false);
  assertEquals(await p.requires("leo", ["ops-group"]), true);
  assertEquals(await p.requires("leo", [], ["staff"]), true, "roles the caller already has");
});

function gateCtx(method: string, path: string, ctx: Row, headers: Record<string, string> = {}) {
  return {
    req: new Request(`http://z${path}`, { method, headers }),
    ctx,
    route: { method, path, access: "user" },
  } as unknown as GateContext;
}

Deno.test("mfa policy gate: a restricted session reaches only its session and the MFA set-up", async () => {
  const policy = new MfaPolicy(
    { enabled: true, requiredRoles: ["staff"] },
    async (u) => (u === "ana" ? ["staff"] : []),
  );
  const handles: Record<string, { userId: string; mfa: boolean; groups: string[] }> = {
    ["r:" + "a".repeat(64)]: { userId: "ana", mfa: false, groups: [] },
    ["r:" + "b".repeat(64)]: { userId: "ana", mfa: true, groups: [] },
  };
  const gate = mfaPolicyGate(() => policy, async (t) => handles[t]);
  const staff = (mfa: boolean) => ({
    auth: { userId: "ana", roles: ["staff"], via: "session", ...(mfa ? { mfa: true } : {}) },
  });

  const refused = await gate.before!(gateCtx("GET", "/classes/:className", staff(false)));
  assert(refused instanceof Response);
  assertEquals(refused.status, 403);
  const body = await refused.json();
  assertEquals([body.code, body.mfaSetupRequired], [210, true]);

  for (
    const [m, p] of [
      ["GET", "/users/me"],
      ["GET", "/sessions/me"],
      ["POST", "/logout"],
      ["GET", "/account/mfa"],
      ["POST", "/account/mfa/totp/enroll"],
      ["POST", "/account/mfa/totp/confirm"],
    ]
  ) {
    assertEquals(await gate.before!(gateCtx(m, p, staff(false))), undefined, `${m} ${p}`);
  }
  assert(
    (await gate.before!(gateCtx("POST", "/account/mfa/disable", staff(false)))) instanceof Response,
  );
  assertEquals(await gate.before!(gateCtx("GET", "/classes/:className", staff(true))), undefined);
  assertEquals(
    await gate.before!(gateCtx("GET", "/classes/:className", { ...staff(false), masterKey: true })),
    undefined,
    "master key unaffected",
  );
  assertEquals(
    await gate.before!(
      gateCtx("GET", "/classes/:className", { auth: { userId: "leo", roles: [], via: "session" } }),
    ),
    undefined,
    "a user the policy does not name",
  );
  // A second handle in another header is checked too, even when the verified one passed MFA.
  const two = await gate.before!(
    gateCtx("GET", "/classes/:className", staff(true), {
      "x-parse-session-token": "r:" + "a".repeat(64),
    }),
  );
  assert(two instanceof Response);
  // Off: nothing is refused.
  const off = mfaPolicyGate(() => null, async (t) => handles[t]);
  assertEquals(await off.before!(gateCtx("GET", "/classes/:className", staff(false))), undefined);
});

Deno.test("mfa policy: login and /users/me flag a held-back user; disable is refused to them", async () => {
  const { f, call, engine } = setup();
  f.setMfaPolicy(new MfaPolicy({ enabled: true, requiredUsers: ["u1"] }, async () => []));
  const li = await call("POST", "/login", { username: "a", password: "x" });
  assertEquals(li.body.mfaSetupRequired, true);
  const me = await call("GET", "/users/me", undefined, li.body.sessionToken);
  assertEquals(me.body.mfaSetupRequired, true);
  const sess = await call("GET", "/sessions/me", undefined, li.body.sessionToken);
  assertEquals([sess.body.restricted, sess.body.mfaSetupRequired], [true, true]);
  engine.answers["/api/mfa"] = () => Response.json({ available: true, totp: true });
  assertEquals(
    (await call("GET", "/account/mfa", undefined, li.body.sessionToken)).body.required,
    true,
  );
  const off = await call("POST", "/account/mfa/disable", { code: "123456" }, li.body.sessionToken);
  assertEquals([off.status, off.body.code], [403, 119]);
  assertEquals(engine.calls.some((c) => c.path === "/api/mfa/disable"), false);
});

Deno.test("mfa: a handed-off session inherits its parent's second factor, never another user's", async () => {
  const { f, db, engine, call } = setup();
  engine.answers["/api/login"] = () => Response.json(tokens(["pwd", "otp", "mfa"]));
  await call("POST", "/login", { username: "a", password: "x" });
  const parent = db.tables["_Session"][0];
  const minter = { issueSession: async () => ({ ...tokens(["handoff"], 3), scope: "" }) };
  await f.mintSession("u1", "sid-1", minter as never, undefined, undefined, parent.tokenHash);
  assertEquals(db.tables["_Session"][1].mfa, true);
  parent.mfa = false;
  await f.mintSession("u1", "sid-1", minter as never, undefined, undefined, parent.tokenHash);
  assertEquals(db.tables["_Session"][2].mfa, false);
  await f.mintSession("u1", "sid-1", minter as never);
  assertEquals(db.tables["_Session"][3].mfa, false, "no parent: no second factor");
  await assertRejects(() => f.logInMfa({}, "203.0.113.9"), ParseError);
});

Deno.test("mfa policy: a held-back session opens no socket; with its second factor it does", async () => {
  const { sessionAuthenticator } = await import("../../src/core/ws.ts");
  const { UserManagementTrait } = await import("../../src/traits/auth/user.trait.ts");
  const parts = (UserManagementTrait as any).create({
    traits: { "database-crud": memCrud().crud },
  });
  parts["user-manager"].configure({
    issuer: "https://auth.test",
    clientId: "zenith",
    audience: "https://api.test",
    sessionKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
    mfa: { enabled: true, requiredUsers: ["u1"] },
  });
  const open = (sub: string, mfa: boolean) =>
    sessionAuthenticator({
      ...parts.authentication,
      resolveUserRoles: undefined,
      verifySession: () => Promise.resolve({ sub, mfa, via: "session" }),
    })("r:token");
  assertEquals(await open("u1", false), null);
  assertEquals((await open("u1", true))?.user?.objectId, "u1");
  assertEquals((await open("u2", false))?.user?.objectId, "u2");
});
