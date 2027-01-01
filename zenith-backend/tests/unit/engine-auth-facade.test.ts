/**
 * EngineAuthFacade without the real engine: fetch and the zutool feature are injected
 * (FacadeOptions). Covers the error paths that the end-to-end tests (real binary) cannot force:
 * sign-up field names, refresh failures that must not end a session, and the JWKS backoff.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { SyncbinError } from "@zuccadev-labs/syncbin-ffi";
import {
  type AuthCrud,
  EngineAuthFacade,
  ParseError,
  userRoutes,
} from "../../src/traits/auth/engine-auth.ts";

type Row = Record<string, any>;

/** In-memory AuthCrud: equality and `$lt`, enough for the facade. */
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
const tokens = (exp: number) => ({
  access_token: jwt({ sub: "u1", exp }),
  refresh_token: "rt-1",
  token_type: "Bearer",
  expires_in: 900,
});

/** A fake engine-auth: each path answers what the test sets; every call is recorded. */
function fakeEngine() {
  const calls: string[] = [];
  const answers: Record<string, () => Response> = {
    "/.well-known/jwks.json": () => Response.json({ keys: [] }),
    "/api/signup": () => Response.json(tokens(Math.floor(Date.now() / 1000) + 900)),
  };
  const fetchFn = (async (input: string | URL | Request) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    calls.push(path);
    const a = answers[path];
    return a ? a() : new Response("not found", { status: 404 });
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

function facade() {
  const db = memCrud();
  const engine = fakeEngine();
  const f = new EngineAuthFacade(cfg, db.crud, {
    fetch: engine.fetchFn,
    feature: engine.feature as never,
    log: () => {},
  });
  return { f, db, engine };
}

Deno.test("engine-auth facade: sign-up refuses internal and unstorable field names before the account exists", async () => {
  for (const key of ["_rperm", "_wperm", "_anything", "a.b", "$where"]) {
    const { f, engine } = facade();
    const e = await assertRejects(
      () =>
        f.signUp({ email: "a@example.com", password: "Str0ng!Pass", [key]: ["*"] }, "203.0.113.1"),
      ParseError,
    );
    assertEquals(e.code, 105, key);
    assert(!engine.calls.includes("/api/signup"), `${key}: engine-auth must not be called`);
  }
  const { f } = facade();
  const ok = await f.signUp(
    { email: "a@example.com", password: "Str0ng!Pass", nickname: "ana" },
    "203.0.113.1",
  );
  assert(ok.sessionToken.startsWith("r:"));
});

Deno.test("engine-auth facade: a failed refresh ends the session only on invalid_grant", async () => {
  const { f, db, engine } = facade();
  const { sessionToken } = await f.signUp(
    { email: "a@example.com", password: "Str0ng!Pass" },
    "203.0.113.1",
  );
  const sessions = () => db.tables["_Session"] ?? [];
  const expireAccess = () => {
    for (const s of sessions()) Object.assign(s, { accessExp: 0, leaseUntil: 0 });
  };

  // A proxy's 403, a misrouted 404 or an engine-auth that is starting: "try again", and the session stays.
  for (const status of [403, 404, 503]) {
    engine.answers["/oauth/token"] = () =>
      Response.json({ error: status === 403 ? "forbidden" : "not_found" }, { status });
    expireAccess();
    const away = await assertRejects(() => f.verifySession(sessionToken), ParseError);
    assertEquals([away.status, away.code], [503, 100], "a 209 would sign the user out");
    assertEquals(sessions().length, 1, `HTTP ${status} must keep the session`);
  }

  // engine-auth says the grant is gone: the session ends.
  engine.answers["/oauth/token"] = () =>
    Response.json({ error: "invalid_grant", error_description: "revoked" }, { status: 400 });
  expireAccess();
  assertEquals(await f.verifySession(sessionToken), null);
  assertEquals(sessions().length, 0);
});

Deno.test("engine-auth facade: sessionIdentity asks engine-auth when it is time, and tells an end from no answer", async () => {
  const { f, db, engine } = facade();
  const { sessionToken } = await f.signUp(
    { email: "a@example.com", password: "Str0ng!Pass" },
    "203.0.113.1",
  );
  const ref = (await f.sessionRef(sessionToken))!;
  const session = () => db.tables["_Session"][0];
  const expireAccess = () => Object.assign(session(), { accessExp: 0, leaseUntil: 0 });
  const asked = () => engine.calls.filter((c) => c === "/oauth/token").length;
  assertEquals([(await f.sessionIdentity(ref))?.sub, asked()], ["u1", 0]);
  // Without a token that works any more (a cookie renewed it), the session is still asked about.
  session().accessUntil = Date.now() - 1;
  expireAccess();
  engine.answers["/oauth/token"] = () => Response.json(tokens(Math.floor(Date.now() / 1000) + 900));
  assertEquals([(await f.sessionIdentity(ref))?.sub, asked()], ["u1", 1]);
  assert(session().accessExp > Date.now() / 1000);

  expireAccess();
  engine.answers["/oauth/token"] = () => new Response("down", { status: 503 });
  await assertRejects(() => f.sessionIdentity(ref), Error, "could not be checked");
  // Sealed with another key: no retry opens it.
  expireAccess();
  const { refresh } = session();
  session().refresh = "v1.AAAA";
  assertEquals(await f.sessionIdentity(ref), null);
  session().refresh = refresh;
  expireAccess();
  engine.answers["/oauth/token"] = () => Response.json({ error: "invalid_grant" }, { status: 400 });
  assertEquals(await f.sessionIdentity(ref), null);
  assertEquals(await f.sessionIdentity(ref), null);
});

Deno.test("engine-auth facade: without a JWKS yet, a failed fetch is not retried for 30 s", async () => {
  const { f, engine } = facade();
  engine.answers["/.well-known/jwks.json"] = () => new Response("down", { status: 503 });
  const bearer = jwt({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 900 });
  for (let i = 0; i < 5; i++) await f.verifySession(bearer);
  assertEquals(engine.calls.filter((p) => p === "/.well-known/jwks.json").length, 1);
});

Deno.test("engine-auth facade: a verifier that throws (SyncbinError) is a 503 on /users/me, never a 500", async () => {
  const { f, engine } = facade();
  engine.feature.call = () => {
    throw new SyncbinError("bad_args", "`jwks`: invalid type", "auth", "auth.verify");
  };
  const bearer = jwt({ sub: "u1", exp: Math.floor(Date.now() / 1000) + 900 });
  const e = await assertRejects(() => f.me(bearer), ParseError);
  assertEquals([e.status, e.code], [503, 100]);

  const me = userRoutes(() => f).find((r) => r.path === "/users/me")!;
  const res = await me.handler(
    new Request("http://x/users/me", { headers: { authorization: `Bearer ${bearer}` } }),
    { sessionToken: bearer },
  );
  assertEquals(res.status, 503);
  assertEquals((await res.json()).code, 100);
});

Deno.test("sign-up: the profile starts unverified (a client cannot set it) and, with the account flows on, the link is sent; a failed mail or an unknown address never undoes the sign-up", async () => {
  const { userRoutes } = await import("../../src/traits/auth/engine-auth.ts");
  const mk = () => {
    const { f, db } = facade();
    const sent: string[] = [];
    let fail = false;
    const flows = {
      requestVerification: (b: { email?: string }) => {
        if (fail) return Promise.reject(new Error("SES down"));
        sent.push(String(b.email));
        return Promise.resolve({});
      },
    };
    const route = userRoutes(() => f, () => flows as never).find((r) =>
      r.path === "/users" && r.method === "POST"
    )!;
    const call = (body: unknown, ctx: Record<string, unknown>) =>
      route.handler(
        new Request("http://z/users", { method: "POST", body: JSON.stringify(body) }),
        ctx as never,
      );
    return { db, sent, call, setFail: () => void (fail = true) };
  };
  const a = mk();
  const ok = await a.call(
    { email: "a@example.com", password: "Str0ng!Pass", emailVerified: true },
    {
      clientIp: "203.0.113.1",
      clientIpSource: "socket",
    },
  );
  assertEquals(ok.status, 201);
  assertEquals(a.sent, ["a@example.com"]);
  assertEquals(
    (a.db.tables["_User"] ?? [])[0].emailVerified,
    false,
    "emailVerified: true from the client is ignored",
  );
  const b = mk();
  b.setFail();
  assertEquals(
    (await b.call({ email: "b@example.com", password: "Str0ng!Pass" }, {
      clientIp: "203.0.113.2",
      clientIpSource: "socket",
    })).status,
    201,
  );
  const c = mk();
  assertEquals(
    (await c.call({ email: "c@example.com", password: "Str0ng!Pass" }, {})).status,
    201,
    "unknown client address",
  );
  assertEquals(c.sent, []);
});

Deno.test("sign-up runs the save triggers of _User: beforeSave fills or refuses before the account exists", async () => {
  const seen: Row[] = [];
  let refuse = false;
  const db = memCrud();
  const engine = fakeEngine();
  const f = new EngineAuthFacade(cfg, db.crud, {
    fetch: engine.fetchFn,
    feature: engine.feature as never,
    log: () => {},
    triggers: () => ({
      runBeforeSave: async (c, r) => {
        seen.push({ on: "before", c, ...structuredClone(r.object as Row) });
        if (refuse) throw new Error("not today");
        Object.assign(r.object as Row, { plan: "free", email: "other@example.com", _rperm: ["*"] });
      },
      runAfterSave: async (c, r) => void seen.push({ on: "after", c, ...(r.object as Row) }),
    }),
  });
  const body = { email: "A@example.com", password: "Str0ng!Pass", nickname: "ana" };
  refuse = true;
  const e = await assertRejects(() => f.signUp(body, "203.0.113.1"), ParseError);
  assertEquals([e.code, e.message], [142, "not today"]);
  assertEquals([engine.calls.length, db.tables._User ?? []], [0, []], "nothing was created");
  refuse = false;
  await f.signUp(body, "203.0.113.1");
  const [user] = db.tables._User;
  assertEquals([user.nickname, user.plan, user.email], ["ana", "free", "a@example.com"]);
  assert(!("_rperm" in user) && !seen.some((s) => "password" in s));
  assertEquals(seen.map((s) => [s.on, s.c]), [
    ["before", "_User"],
    ["before", "_User"],
    ["after", "_User"],
  ]);
  assertEquals(seen[2].objectId, "u1");
  const [session] = db.tables._Session;
  assert(session.createdAt instanceof Date, "a session is dated");
});
