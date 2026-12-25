/**
 * A user's engine-auth sessions (traits/auth/account-sessions.ts) through the router, with a fake engine-auth: the
 * user routes reach only the caller's own sessions (the user id is the session's, a sid of someone else is a 404),
 * revoking drops the Zenith `_Session` rows of what ended (the handoff family too), the master routes are master-only,
 * and without the account socket every route answers 501. The real engine-auth runs in
 * tests/integration/engine-auth.test.ts.
 */
import { assert, assertEquals } from "@std/assert";
import { type AuthCrud, EngineAuthFacade, userRoutes } from "../../src/traits/auth/engine-auth.ts";
import { AccountSessions } from "../../src/traits/auth/account-sessions.ts";
import {
  AccountApiError,
  type EngineSession,
  type SessionsApi,
} from "../../src/traits/auth/account-client.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";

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
const unb64u = (s: string) => atob(s.replace(/-/g, "+").replace(/_/g, "/"));
const jwt = (claims: Row) => `eyJhbGciOiJFUzI1NiJ9.${b64u(JSON.stringify(claims))}.sig`;
const exp = () => Math.floor(Date.now() / 1000) + 900;

const cfg = {
  issuer: "https://auth.test",
  clientId: "zenith",
  audience: "https://api.test",
  sessionKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
};

/** engine-auth's session table, with its rules: a family ends together; a sid of another account is not_found. */
class FakeSessions implements SessionsApi {
  rows: { id: string; userId: string; parentSid?: string; revoked?: boolean }[] = [];
  calls: string[] = [];
  #family(sid: string): Set<string> {
    const fam = new Set([sid]);
    for (let grew = true; grew;) {
      grew = false;
      for (const r of this.rows) {
        if (r.parentSid && fam.has(r.parentSid) && !fam.has(r.id)) {
          fam.add(r.id);
          grew = true;
        }
      }
    }
    return fam;
  }
  listSessions(p: { userId: string; currentSid?: string }) {
    this.calls.push(`list ${p.userId}`);
    const sessions: EngineSession[] = this.rows.filter((r) => r.userId === p.userId && !r.revoked)
      .map((r) => ({
        id: r.id,
        clientId: "zenith",
        provider: "local",
        amr: ["pwd"],
        createdAt: 1_700_000_000,
        lastSeenAt: null,
        expiresAt: 1_800_000_000,
        parentSid: r.parentSid ?? null,
        current: r.id === p.currentSid,
      }));
    return Promise.resolve({ sessions });
  }
  revokeSession(p: { userId: string; sid: string }) {
    this.calls.push(`revoke ${p.userId} ${p.sid}`);
    const mine = this.rows.find((r) => r.id === p.sid && r.userId === p.userId && !r.revoked);
    if (!mine) {
      return Promise.reject(new AccountApiError("not_found", "No such session for this account."));
    }
    const fam = this.#family(p.sid);
    let n = 0;
    for (const r of this.rows) if (fam.has(r.id) && !r.revoked) (r.revoked = true, n++);
    return Promise.resolve({ revoked: n });
  }
  revokeOtherSessions(p: { userId: string; keepSid?: string }) {
    this.calls.push(`revoke-others ${p.userId} ${p.keepSid ?? "-"}`);
    const keep = p.keepSid ? this.#family(p.keepSid) : new Set<string>();
    let n = 0;
    for (const r of this.rows) {
      if (r.userId === p.userId && !r.revoked && !keep.has(r.id)) (r.revoked = true, n++);
    }
    return Promise.resolve({ revoked: n });
  }
}

function setup(opts: { configured?: boolean } = {}) {
  const db = memCrud();
  const api = new FakeSessions();
  let n = 0;
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    if (path === "/.well-known/jwks.json") return Response.json({ keys: [] });
    if (path === "/api/signup") {
      const email = JSON.parse(String(init?.body)).email as string;
      const sub = email.startsWith("ana") ? "uAna" : "uBob";
      const sid = `eas_${++n}`;
      api.rows.push({ id: sid, userId: sub });
      return Response.json({
        access_token: jwt({ sub, sid, exp: exp() }),
        refresh_token: `rt-${n}`,
        expires_in: 900,
      });
    }
    if (path === "/oauth/revoke") return Response.json({});
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const feature = {
    call: <T>(_op: string, args: { token: string }) => {
      const c = JSON.parse(unb64u(args.token.split(".")[1]));
      return { sub: c.sub, sid: c.sid, groups: [], scope: "", client_id: "zenith" } as T;
    },
  };
  const f = new EngineAuthFacade(cfg, db.crud, { fetch: fetchFn, feature, log: () => {} });
  const sessions = opts.configured === false ? null : new AccountSessions({
    api,
    db: db.crud,
    dropSessions: (userId, sids) => f.dropSessionsBySid(userId, sids),
    log: () => {},
  });
  const router = new ZenithRouter();
  for (const r of userRoutes(() => f, () => null, () => null, () => sessions)) {
    router.on(r.method, r.path, r.handler as any, r.access ?? "master", (r as any).scope);
  }
  const dispatch = router.dispatch();
  const call = async (
    ctx: ZenithRequestContext,
    method: string,
    path: string,
    init: RequestInit = {},
  ) => {
    const res = await dispatch(new Request(`http://x${path}`, { method, ...init }), ctx);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const signIn = async (email: string) => {
    const r = await f.signUp({ email, password: "Str0ng!Pass" }, "203.0.113.1");
    const token = r.sessionToken as string;
    // From the stored row, not verifySession: that would cache the identity for 5 s.
    const row = db.tables["_Session"].at(-1)!;
    const ctx: ZenithRequestContext = {
      appId: "a",
      sessionToken: token,
      auth: { userId: String(r.objectId), roles: [] },
    };
    return { token, ctx, sid: String(row.sid) };
  };
  return { f, db, api, call, signIn };
}

const master: ZenithRequestContext = { appId: "a", masterKey: true };

Deno.test("sessions: the user lists only their own, with the current one marked and Parse dates", async () => {
  const { call, signIn, api } = setup();
  const a1 = await signIn("ana@example.com");
  const a2 = await signIn("ana@example.com");
  await signIn("bob@example.com");
  const r = await call(a1.ctx, "GET", "/account/sessions");
  assertEquals(r.status, 200);
  assertEquals(r.body.results.map((s: Row) => [s.sid, s.current]), [[a1.sid, true], [
    a2.sid,
    false,
  ]]);
  const s = r.body.results[0];
  assert(typeof s.objectId === "string", "the Zenith _Session behind it");
  assertEquals(s.createdAt, new Date(1_700_000_000_000).toISOString());
  assertEquals(s.expiresAt, { __type: "Date", iso: new Date(1_800_000_000_000).toISOString() });
  assertEquals(s.lastSeenAt, null);
  assert(!JSON.stringify(r.body).includes("refresh"), "never a sealed token");
  // engine-auth was asked about the caller's account only.
  assertEquals(api.calls, ["list uAna"]);
});

Deno.test("sessions: revoking one ends it and its handoff family, here and in engine-auth", async () => {
  const { call, signIn, api, db, f } = setup();
  const a1 = await signIn("ana@example.com");
  const a2 = await signIn("ana@example.com");
  // A session handed off from a2 (engine-auth knows the parent; Zenith has a _Session for it too).
  api.rows.push({ id: "eas_child", userId: "uAna", parentSid: a2.sid });
  await db.crud.insert("_Session", { tokenHash: "h-child", sub: "uAna", sid: "eas_child" });

  const r = await call(a1.ctx, "DELETE", `/account/sessions/${a2.sid}`);
  assertEquals([r.status, r.body], [200, { revoked: 2 }]);
  assertEquals(await f.verifySession(a2.token), null, "the handle stops at once");
  assert(!db.tables["_Session"].some((d) => d.sid === "eas_child"), "the child's row is gone");
  assertEquals((await f.verifySession(a1.token))?.sub, "uAna", "the caller's session lives");
});

Deno.test("sessions: another account's sid is a 404, the same as one that does not exist", async () => {
  const { call, signIn, f } = setup();
  const ana = await signIn("ana@example.com");
  const bob = await signIn("bob@example.com");
  for (const sid of [bob.sid, "eas_nope"]) {
    const r = await call(ana.ctx, "DELETE", `/account/sessions/${sid}`);
    assertEquals([r.status, r.body.code], [404, 101], sid);
  }
  assertEquals((await f.verifySession(bob.token))?.sub, "uBob", "Bob's session lives");
  const bad = await call(ana.ctx, "DELETE", "/account/sessions/a%20b");
  assertEquals([bad.status, bad.body.code], [400, 142]);
});

Deno.test("sessions: revoke-others keeps the caller's session and ends the rest of the account", async () => {
  const { call, signIn, api, f } = setup();
  const a1 = await signIn("ana@example.com");
  const a2 = await signIn("ana@example.com");
  const a3 = await signIn("ana@example.com");
  const bob = await signIn("bob@example.com");
  const r = await call(a2.ctx, "POST", "/account/sessions/revoke-others");
  assertEquals([r.status, r.body], [200, { revoked: 2 }]);
  assertEquals(api.calls.at(-2), `revoke-others uAna ${a2.sid}`);
  assertEquals(await f.verifySession(a1.token), null);
  assertEquals(await f.verifySession(a3.token), null);
  assertEquals((await f.verifySession(a2.token))?.sub, "uAna");
  assertEquals((await f.verifySession(bob.token))?.sub, "uBob");
});

Deno.test("sessions: access — no anonymous, no API key, a micro-app session refused; master routes master-only", async () => {
  const { call, signIn, db } = setup();
  const ana = await signIn("ana@example.com");
  const bob = await signIn("bob@example.com");
  assertEquals((await call({ appId: "a" }, "GET", "/account/sessions")).status, 401);
  const key: ZenithRequestContext = {
    appId: "a",
    apiKey: { id: "k1", scopes: ["users:read"] } as any,
  };
  assertEquals((await call(key, "GET", "/account/sessions")).status, 403);
  // A user reaches no master route, not even for their own id.
  for (
    const [m, p] of [
      ["GET", `/account/users/uBob/sessions`],
      ["GET", `/account/users/uAna/sessions`],
      ["POST", `/account/users/uBob/sessions/revoke`],
      ["DELETE", `/account/users/uBob/sessions/${bob.sid}`],
    ]
  ) {
    assertEquals((await call(ana.ctx, m, p)).status, 403, `${m} ${p}`);
  }
  // A session limited to a micro-app manages nothing.
  const row = db.tables["_Session"].find((d) => d.sid === ana.sid)!;
  row.app = "panel";
  const scoped = await call(ana.ctx, "GET", "/account/sessions");
  assertEquals(scoped.status, 403);
});

Deno.test("sessions: the master key lists and ends any user's sessions", async () => {
  const { call, signIn, f } = setup();
  const b1 = await signIn("bob@example.com");
  const b2 = await signIn("bob@example.com");
  const list = await call(master, "GET", "/account/users/uBob/sessions");
  assertEquals(list.body.results.map((s: Row) => [s.sid, s.current]), [[b1.sid, false], [
    b2.sid,
    false,
  ]]);
  assertEquals((await call(master, "DELETE", `/account/users/uBob/sessions/${b1.sid}`)).body, {
    revoked: 1,
  });
  assertEquals(await f.verifySession(b1.token), null);
  assertEquals((await call(master, "POST", "/account/users/uBob/sessions/revoke")).body, {
    revoked: 1,
  });
  assertEquals(await f.verifySession(b2.token), null);
  const bad = await call(master, "GET", "/account/users/a%20b/sessions");
  assertEquals([bad.status, bad.body.code], [400, 142]);
});

Deno.test("sessions: each says the browser and system it was opened from, never the whole user agent", async () => {
  const { call, db } = setup();
  const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:142.0) Gecko/20100101 Firefox/142.0";
  const signUp = (email: string, headers: Record<string, string>, clientVersion?: string) =>
    call(
      { appId: "a", clientIp: "203.0.113.1", ...(clientVersion ? { clientVersion } : {}) },
      "POST",
      "/users",
      { headers, body: JSON.stringify({ email, password: "Str0ng!Pass" }) },
    );
  const web = await signUp("ana@example.com", { "user-agent": ua });
  await signUp("ana@example.com", { "user-agent": "okhttp/4.12.0" }, "a4.3.0");
  await signUp("ana@example.com", { "user-agent": "my-server/1.0" });
  const ctx = {
    appId: "a",
    sessionToken: web.body.sessionToken,
    auth: { userId: "uAna", roles: [] },
  };
  const list = await call(ctx, "GET", "/account/sessions");
  assertEquals(list.body.results.map((s: Row) => s.device), [
    { browser: "Firefox", system: "Windows" },
    { system: "Android" },
    undefined,
  ]);
  const stored = JSON.stringify(db.tables["_Session"]);
  assert(!stored.includes("Gecko") && !stored.includes("203.0.113.1"));
});

Deno.test("account: every error says a reason that does not change; the sign-in routes answer as before", async () => {
  const off = setup({ configured: false });
  const ana = await off.signIn("ana@example.com");
  const paths = userRoutes(() => off.f, () => null, () => null, () => null)
    .filter((r) => r.path.startsWith("/account/"));
  assert(paths.length > 20);
  for (const r of paths) {
    const path = r.path.replace(/:\w+/g, "x");
    for (const ctx of [ana.ctx, { ...master, clientIp: "203.0.113.9" }]) {
      const res = await off.call(ctx, r.method, path, {
        ...(r.method === "GET" ? {} : { body: "{}" }),
      });
      if (res.status < 400 || (res.status === 403 && !res.body.reason)) continue; // the router's own refusal
      assert(
        typeof res.body.reason === "string",
        `${r.method} ${path}: ${JSON.stringify(res.body)}`,
      );
      assertEquals(typeof res.body.code, "number");
    }
  }
  const { call, signIn } = setup();
  const who = await signIn("ana@example.com");
  const gone = await call(who.ctx, "DELETE", "/account/sessions/eas_nope");
  assertEquals([gone.body.code, gone.body.reason], [101, "session_not_found"]);
  const login = await call({ appId: "a", clientIp: "203.0.113.1" }, "POST", "/login", {
    body: "{}",
  });
  assertEquals(Object.keys(login.body), ["code", "error"]);
});

Deno.test("sessions: without the account socket every route answers 501; an old engine-auth too", async () => {
  const off = setup({ configured: false });
  const ana = await off.signIn("ana@example.com");
  for (
    const [ctx, m, p] of [
      [ana.ctx, "GET", "/account/sessions"],
      [ana.ctx, "POST", "/account/sessions/revoke-others"],
      [ana.ctx, "DELETE", `/account/sessions/${ana.sid}`],
      [master, "GET", "/account/users/uAna/sessions"],
    ] as const
  ) {
    assertEquals((await off.call(ctx, m, p)).status, 501, `${m} ${p}`);
  }
  const old = setup();
  old.api.listSessions = () =>
    Promise.reject(new AccountApiError("unknown_operation", "unknown method account/sessions"));
  const who = await old.signIn("ana@example.com");
  const r = await old.call(who.ctx, "GET", "/account/sessions");
  assertEquals([r.status, r.body.code], [501, -1]);
});
