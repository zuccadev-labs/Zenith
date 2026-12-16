/**
 * Username checks and the username prompt of imported accounts (traits/auth/account-lookup.ts) with a fake
 * engine-auth: `POST /account/username/check` says only valid/free (and the stored form), refuses an invalid name
 * with 142 and its reason, is limited per IP and answers 501 without the socket; `usernameRequired` and
 * `usernameSuggestion` reach `/users/me`. The username refusals of sign-up map to 142 with `reason`. The real
 * engine-auth runs in tests/integration/engine-auth.test.ts.
 */
import { assert, assertEquals } from "@std/assert";
import {
  type AuthCrud,
  EngineAuthFacade,
  ParseError,
  userRoutes,
} from "../../src/traits/auth/engine-auth.ts";
import { AccountLookup } from "../../src/traits/auth/account-lookup.ts";
import type {
  AccountLookupApi,
  AccountView,
  UsernameCheck,
} from "../../src/traits/auth/account-client.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";

type Row = Record<string, any>;

function memCrud(): AuthCrud {
  const tables: Record<string, Row[]> = {};
  const t = (c: string) => (tables[c] ??= []);
  let seq = 0;
  const match = (r: Row, w: Row = {}) => Object.entries(w).every(([k, v]) => r[k] === v);
  return {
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
    updateIf: async (c, id, _cond, d) => {
      const r = t(c).find((x) => x.objectId === id);
      if (r) Object.assign(r, d);
      return r ? { ...r } : null;
    },
    delete: async (c, id) => {
      tables[c] = t(c).filter((x) => x.objectId !== id);
    },
  };
}

const b64u = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => atob(s.replace(/-/g, "+").replace(/_/g, "/"));
const jwt = (claims: Row) => `eyJhbGciOiJFUzI1NiJ9.${b64u(JSON.stringify(claims))}.sig`;
const cfg = {
  issuer: "https://auth.test",
  clientId: "zenith",
  audience: "https://api.test",
  sessionKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
};

/** engine-auth 0.1.14's answers: `ana` and `Ana` share a key; names with a space are refused. */
class FakeLookup implements AccountLookupApi {
  checks: unknown[] = [];
  views: Record<string, AccountView> = {};
  checkUsername(p: { username: string }): Promise<UsernameCheck> {
    this.checks.push(p);
    const n = p.username.trim();
    if (/\s/.test(n)) {
      return Promise.resolve({ ok: false, error: "username_character", message: "Bad character." });
    }
    if ([...n].length < 3) {
      return Promise.resolve({ ok: false, error: "username_length", message: "3 to 64." });
    }
    return Promise.resolve({ ok: true, username: n, available: n.toLowerCase() !== "ana" });
  }
  accountView(p: { userId: string }): Promise<AccountView> {
    const v = this.views[p.userId];
    return v ? Promise.resolve(v) : Promise.reject(new Error("no such account"));
  }
}

function setup(opts: { configured?: boolean; signupError?: string } = {}) {
  const api = new FakeLookup();
  const signups: Row[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    if (path === "/.well-known/jwks.json") return Response.json({ keys: [] });
    if (path === "/api/signup") {
      signups.push(JSON.parse(await (init?.body ? new Response(init.body).text() : "{}")));
      if (opts.signupError) {
        return Response.json(
          { error: opts.signupError, error_description: "engine-auth says no." },
          {
            status: 400,
          },
        );
      }
      return Response.json({
        access_token: jwt({ sub: "uImp", sid: "eas_1", exp: Math.floor(Date.now() / 1000) + 900 }),
        refresh_token: "rt",
        expires_in: 900,
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const feature = {
    call: <T>(_op: string, args: { token: string }) => {
      const c = JSON.parse(unb64u(args.token.split(".")[1]));
      return { sub: c.sub, sid: c.sid, groups: [], scope: "", client_id: "zenith" } as T;
    },
  };
  const f = new EngineAuthFacade(cfg, memCrud(), { fetch: fetchFn, feature, log: () => {} });
  let now = 0;
  const lookup = opts.configured === false
    ? null
    : new AccountLookup({ api, now: () => now, log: () => {} });
  if (lookup) f.setAccountHint((id) => lookup.accountHint(id));
  const router = new ZenithRouter();
  for (const r of userRoutes(() => f, () => null, () => null, () => null, () => lookup)) {
    router.on(r.method, r.path, r.handler as any, r.access ?? "master", (r as any).scope);
  }
  const dispatch = router.dispatch();
  const call = async (body: unknown, ip = "198.51.100.7") => {
    const ctx: ZenithRequestContext = { appId: "a", clientIp: ip, clientIpSource: "socket" } as any;
    const res = await dispatch(
      new Request("http://x/account/username/check", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      ctx,
    );
    return { status: res.status, body: await res.json() };
  };
  return { f, api, call, signups, advance: (ms: number) => (now += ms) };
}

Deno.test("username check: valid and free, valid and taken, and nothing else about the account", async () => {
  const { call, api } = setup();
  assertEquals((await call({ username: "  eva " })).body, { available: true, username: "eva" });
  assertEquals((await call({ username: "Ana" })).body, { available: false, username: "Ana" });
  // engine-auth is never asked about a user id from the request.
  assertEquals(
    await call({ username: "bea", userId: "uOther" }).then((r) => r.body.available),
    true,
  );
  assertEquals(api.checks.at(-1), { username: "bea" });
});

Deno.test("username check: an invalid name is 400 (142) with the reason; a missing one code 200", async () => {
  const { call } = setup();
  const bad = await call({ username: "juan pérez" });
  assertEquals([bad.status, bad.body.code, bad.body.reason], [400, 142, "username_character"]);
  const short = await call({ username: "jo" });
  assertEquals([short.status, short.body.reason], [400, "username_length"]);
  assertEquals((await call({})).body.code, 200);
  assertEquals((await call({ username: "a".repeat(600) })).body.reason, "username_length");
});

Deno.test("username check: 30 a minute per IP, then 429; another IP is not affected; 501 unconfigured", async () => {
  const s = setup();
  for (let i = 0; i < 30; i++) assertEquals((await s.call({ username: `u${i}xx` })).status, 200);
  const over = await s.call({ username: "eva" });
  assertEquals([over.status, over.body.code], [429, 155]);
  assertEquals((await s.call({ username: "eva" }, "198.51.100.8")).status, 200);
  s.advance(60_001);
  assertEquals((await s.call({ username: "eva" })).status, 200);
  assertEquals((await setup({ configured: false }).call({ username: "eva" })).status, 501);
});

Deno.test("username prompt: /users/me carries usernameRequired and the suggestion of an imported account", async () => {
  const s = setup();
  const { sessionToken } = await s.f.signUp(
    { email: "imp@example.test", password: "Str0ng!Pass" },
    "1.2.3.4",
  );
  // An account engine-auth cannot read: no hint, the answer as always.
  assertEquals("usernameRequired" in (await s.f.me(sessionToken as string)), false);
  s.api.views.uImp = { id: "uImp", usernameRequired: true, usernameSuggestion: "juan-pérez" };
  const me = await s.f.me(sessionToken as string);
  assertEquals([me.usernameRequired, me.usernameSuggestion], [true, "juan-pérez"]);
  s.api.views.uImp = { id: "uImp", username: "juan", usernameRequired: false };
  assertEquals("usernameRequired" in (await s.f.me(sessionToken as string)), false);
});

Deno.test("sign-up: engine-auth 0.1.14's username refusals are 142 with the reason", async () => {
  for (const reason of ["username_length", "username_character", "username_mixed_script"]) {
    const s = setup({ signupError: reason });
    const e = await s.f.signUp({
      email: "x@example.test",
      password: "Str0ng!Pass",
      username: "pаypal",
    }, "1.2.3.4")
      .then(() => null, (x) => x);
    assert(e instanceof ParseError);
    assertEquals([e.code, e.status, e.extra?.reason, e.message], [
      142,
      400,
      reason,
      "engine-auth says no.",
    ]);
  }
});

Deno.test("grace mode: sign-up and /users/me carry emailVerified and the verifyBy deadline as a Parse date", async () => {
  const s = setup();
  s.api.views.uImp = { id: "uImp", emailVerified: false, verifyBy: "2026-12-16T18:00:00Z" };
  const out = await s.f.signUp({ email: "new@example.test", password: "Str0ng!Pass" }, "1.2.3.4");
  assertEquals([out.emailVerified, out.verifyBy], [false, {
    __type: "Date",
    iso: "2026-12-16T18:00:00.000Z",
  }]);
  const me = await s.f.me(out.sessionToken as string);
  assertEquals([me.emailVerified, me.verifyBy?.iso], [false, "2026-12-16T18:00:00.000Z"]);
  // Confirmed: no deadline; engine-auth's word wins over the profile's.
  s.api.views.uImp = { id: "uImp", emailVerified: true, verifyBy: null };
  const after = await s.f.me(out.sessionToken as string);
  assertEquals([after.emailVerified, "verifyBy" in after], [true, false]);
  // Other modes and older engine-auth: no verifyBy; a view engine-auth cannot give: neither field.
  s.api.views.uImp = { id: "uImp", emailVerified: false };
  assertEquals("verifyBy" in (await s.f.me(out.sessionToken as string)), false);
});

Deno.test("sign-up: email_required is 204, username_taken 202, email_taken 203, identifier_not_allowed 142 with the reason", async () => {
  const cases: [string, number, string | undefined][] = [
    ["email_required", 204, undefined],
    ["username_taken", 202, undefined],
    ["email_taken", 203, undefined],
    ["identifier_not_allowed", 142, "identifier_not_allowed"],
  ];
  for (const [error, code, reason] of cases) {
    const s = setup({ signupError: error });
    const e = await s.f.signUp({
      email: "x@example.test",
      password: "Str0ng!Pass",
      username: "eva",
    }, "1.2.3.4")
      .then(() => null, (x) => x);
    assert(e instanceof ParseError, error);
    assertEquals([e.code, e.status, e.extra?.reason], [code, 400, reason], error);
  }
});

Deno.test("sign-up: a username equal to the e-mail (Parse SDKs need one) is not sent to engine-auth as a name", async () => {
  const s = setup();
  await s.f.signUp({
    email: "Ana@Example.test",
    password: "Str0ng!Pass",
    username: "ana@example.test",
  }, "1.2.3.4");
  await s.f.signUp(
    { email: "bea@example.test", password: "Str0ng!Pass", username: "bea" },
    "1.2.3.4",
  );
  assertEquals(s.signups.map((b) => b.username), [undefined, "bea"]);
  // Zenith's profile keeps what the client sent.
  assertEquals("username" in s.signups[0], false);
});
