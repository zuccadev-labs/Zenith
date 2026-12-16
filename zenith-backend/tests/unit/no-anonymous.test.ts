/**
 * Zenith has no anonymous users, whatever engine-auth's `anonymous.enabled` says (engine-auth 0.1.17+ can create
 * them). With a fake engine-auth: a token whose `amr` has `anon` is refused like a bad one (209), at sign-in, as a
 * bearer and at a refresh; Parse's anonymous sign-up and login (`authData.anonymous`) answer 252 before engine-auth is
 * called and no `_User` is written; an account view with `kind: "anonymous"` is refused by the socket client, the
 * account hint of `/users/me` and the account flows; an anonymous session is left out of the session list. The real
 * engine-auth, with anonymous accounts on, runs in tests/integration/engine-auth.test.ts.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  type AuthCrud,
  EngineAuthFacade,
  ParseError,
  userRoutes,
} from "../../src/traits/auth/engine-auth.ts";
import {
  acceptedView,
  AccountApiError,
  AccountSocketClient,
  type AccountView,
  type EngineSession,
  isAnonymousAccount,
  isAnonymousAmr,
} from "../../src/traits/auth/account-client.ts";
import { AccountLookup } from "../../src/traits/auth/account-lookup.ts";
import { AccountSessions } from "../../src/traits/auth/account-sessions.ts";
import { AccountFlows } from "../../src/traits/auth/account-flows.ts";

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
const exp = () => Math.floor(Date.now() / 1000) + 900;
const tokens = (amr: string[]) => ({
  access_token: jwt({ sub: "u1", exp: exp(), amr }),
  refresh_token: "rt-1",
  token_type: "Bearer",
  expires_in: 900,
});

const cfg = {
  issuer: "https://auth.test",
  clientId: "zenith",
  audience: "https://api.test",
  sessionKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
};

/**
 * A fake engine-auth. `amr` is what its tokens carry; `verifyAmr` decides whether auth.verify repeats it (engine-auth's
 * verifier answers the claims) or leaves it out (then Zenith reads it from the verified payload).
 */
function setup(o: { amr?: string[]; verifyAmr?: boolean } = {}) {
  const state = { amr: o.amr ?? ["pwd"], verifyAmr: o.verifyAmr ?? true };
  const calls: string[] = [];
  const answers: Record<string, () => Response> = {
    "/.well-known/jwks.json": () => Response.json({ keys: [] }),
    "/api/signup": () => Response.json(tokens(state.amr)),
    "/api/login": () => Response.json(tokens(state.amr)),
    "/oauth/token": () => Response.json(tokens(state.amr)),
    "/oauth/revoke": () => Response.json({}),
  };
  const fetchFn = (async (input: string | URL | Request) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    calls.push(path);
    const a = answers[path];
    return a ? a() : new Response("not found", { status: 404 });
  }) as typeof fetch;
  const feature = {
    call: <T>(_op: string, args: { token: string }) => {
      const claims = JSON.parse(
        atob(args.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
      );
      return ({
        sub: claims.sub,
        groups: [],
        scope: "",
        client_id: "zenith",
        ...(state.verifyAmr && claims.amr ? { amr: claims.amr } : {}),
      }) as T;
    },
  };
  const db = memCrud();
  const f = new EngineAuthFacade(cfg, db.crud, {
    fetch: fetchFn,
    feature: feature as never,
    log: () => {},
  });
  return { f, db, calls, state };
}

const route = (f: EngineAuthFacade, method: string, path: string) =>
  userRoutes(() => f).find((r) => r.method === method && r.path === path)!;
const post = (path: string, body: unknown) =>
  new Request(`http://z${path}`, { method: "POST", body: JSON.stringify(body) });

Deno.test("no anonymous: the helpers read amr and the account kind", () => {
  assert(isAnonymousAmr(["anon"]));
  assert(isAnonymousAmr(["pwd", "anon"]));
  assert(!isAnonymousAmr(["pwd"]) && !isAnonymousAmr(undefined) && !isAnonymousAmr("anon"));
  assert(isAnonymousAccount({ id: "u1", kind: "anonymous" }));
  assert(!isAnonymousAccount({ id: "u1", kind: "regular" }) && !isAnonymousAccount({ id: "u1" }));
  const e = (() => {
    try {
      acceptedView({ id: "u1", kind: "anonymous" });
    } catch (x) {
      return x;
    }
  })();
  assert(e instanceof AccountApiError && e.code === "anonymous_account");
  assertEquals(acceptedView({ id: "u1", kind: "regular" }).id, "u1");
});

Deno.test("no anonymous: a bearer token with amr anon is refused like a bad one (209 on /users/me)", async () => {
  for (const verifyAmr of [true, false]) {
    const { f } = setup({ verifyAmr });
    const anon = jwt({ sub: "u1", exp: exp(), amr: ["anon"] });
    assertEquals(await f.verifySession(anon), null, `verifyAmr=${verifyAmr}`);
    const e = await assertRejects(() => f.me(anon), ParseError);
    assertEquals([e.code, e.status, e.message], [209, 400, "Invalid session token."]);
    const res = await route(f, "GET", "/users/me").handler(
      new Request("http://z/users/me", { headers: { authorization: `Bearer ${anon}` } }),
      { sessionToken: anon },
    );
    assertEquals([res.status, (await res.json()).code], [400, 209]);
    // The same token without anon passes: only the anonymous mark is refused.
    const ok = jwt({ sub: "u1", exp: exp(), amr: ["pwd"] });
    assertEquals((await f.verifySession(ok))?.sub, "u1");
  }
});

Deno.test("no anonymous: an anonymous token at sign-in is 209 and writes no _User nor _Session", async () => {
  const { f, db } = setup({ amr: ["anon"] });
  const su = await assertRejects(
    () => f.signUp({ email: "a@example.com", password: "Str0ng!Pass" }, "203.0.113.1"),
    ParseError,
  );
  assertEquals(su.code, 209);
  const li = await assertRejects(
    () => f.logIn({ email: "a@example.com", password: "Str0ng!Pass" }, "203.0.113.1"),
    ParseError,
  );
  assertEquals(li.code, 209);
  assertEquals(db.tables["_User"] ?? [], []);
  assertEquals(db.tables["_Session"] ?? [], []);
});

Deno.test("no anonymous: a refresh that brings an anonymous token ends the session", async () => {
  const { f, db, state } = setup();
  const { sessionToken } = await f.signUp(
    { email: "a@example.com", password: "Str0ng!Pass" },
    "203.0.113.1",
  );
  assertEquals((await f.verifySession(sessionToken))?.sub, "u1");
  state.amr = ["anon"];
  for (const s of db.tables["_Session"]) Object.assign(s, { accessExp: 0, leaseUntil: 0 });
  const f2 = new EngineAuthFacade(cfg, db.crud, {
    fetch: (async () => Response.json(tokens(["anon"]))) as typeof fetch,
    feature: { call: () => ({ sub: "u1", amr: ["anon"] }) } as never,
    log: () => {},
  });
  assertEquals(await f2.verifySession(sessionToken), null);
  assertEquals(db.tables["_Session"], [], "the session is gone");
});

Deno.test("no anonymous: Parse's anonymous sign-up and login (authData.anonymous) answer 252, engine-auth untouched", async () => {
  const { f, db, calls } = setup();
  const anon = { authData: { anonymous: { id: "5f2c7a61-0000-4000-8000-000000000001" } } };
  for (
    const [path, body] of [
      ["/users", anon],
      // The SDK's linkWith on a new user, with an e-mail and password besides: still refused.
      ["/users", { ...anon, email: "a@example.com", password: "Str0ng!Pass" }],
      ["/login", anon],
      ["/login", { ...anon, username: "a@example.com", password: "Str0ng!Pass" }],
    ] as const
  ) {
    const res = await route(f, "POST", path).handler(post(path, body), {
      clientIp: "203.0.113.1",
      clientIpSource: "socket",
    } as never);
    const out = await res.json();
    assertEquals([res.status, out.code], [400, 252], `${path} ${JSON.stringify(body)}`);
    assert(/anonymous users are not supported/i.test(out.error), out.error);
  }
  assertEquals(calls.filter((c) => c.startsWith("/api/")), [], "engine-auth is never asked");
  assertEquals(db.tables["_User"] ?? [], [], "no _User");
  // Another provider's authData is not this refusal (it is ignored as before).
  const other = await f.signUp(
    { email: "b@example.com", password: "Str0ng!Pass", authData: { google: { id: "1" } } },
    "203.0.113.1",
  );
  assert(other.sessionToken.startsWith("r:"));
});

Deno.test("no anonymous: an account view with kind anonymous is refused by the socket client", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-anon-sock-" });
  const path = `${dir}/account.sock`;
  const listener = Deno.listen({ transport: "unix", path });
  const view = { id: "u1", kind: "anonymous", email: null, emailVerified: false };
  const serve = (async () => {
    for await (const conn of listener) {
      const buf = new Uint8Array(64 * 1024);
      const n = await conn.read(buf);
      const req = JSON.parse(new TextDecoder().decode(buf.subarray(0, n!)));
      const result = req.method === "account/user" || req.method === "account/code-redeem"
        ? view
        : req.method === "account/code-issue"
        ? { issued: true, user: view }
        : { user: view };
      await conn.write(
        new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n"),
      );
      conn.close();
    }
  })();
  try {
    const c = new AccountSocketClient(path);
    const calls: [string, () => Promise<unknown>][] = [
      ["account/user", () => c.accountView({ userId: "u1" })],
      ["account/update", () => c.update({ userId: "u1", email: "a@example.com" })],
      [
        "account/set-password",
        () => c.setPassword({ userId: "u1", current: "x", password: "Str0ng!Pass" }),
      ],
      [
        "account/code-redeem",
        () => c.codeRedeem({ email: "a@example.com", purpose: "verify", code: "x" }),
      ],
      [
        "account/code-issue",
        () => c.codeIssue({ email: "a@example.com", purpose: "verify", code: "x" }),
      ],
    ];
    for (const [name, call] of calls) {
      const e = await assertRejects(call, AccountApiError);
      assertEquals(e.code, "anonymous_account", name);
    }
  } finally {
    listener.close();
    await serve.catch(() => {});
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("no anonymous: an anonymous account view makes /users/me answer 209", async () => {
  const { f } = setup();
  const { sessionToken } = await f.signUp(
    { email: "a@example.com", password: "Str0ng!Pass" },
    "203.0.113.1",
  );
  for (const answer of ["view", "refusal"] as const) {
    const lookup = new AccountLookup({
      api: {
        accountView: () =>
          answer === "view"
            ? Promise.resolve({ id: "u1", kind: "anonymous" } as AccountView)
            : Promise.reject(new AccountApiError("anonymous_account", "anonymous")),
        checkUsername: () => Promise.reject(new Error("unused")),
      },
      log: () => {},
    });
    f.setAccountHint((id) => lookup.accountHint(id));
    const e = await assertRejects(() => f.me(sessionToken), ParseError);
    assertEquals([e.code, e.status], [209, 400], answer);
  }
  // Any other failure of the view is still only a missing hint.
  const lookup = new AccountLookup({
    api: {
      accountView: () => Promise.reject(new AccountApiError("unavailable", "down")),
      checkUsername: () => Promise.reject(new Error("unused")),
    },
    log: () => {},
  });
  f.setAccountHint((id) => lookup.accountHint(id));
  assertEquals((await f.me(sessionToken)).objectId, "u1");
});

Deno.test("no anonymous: an anonymous session is left out of the session list; anonymous_account is 209", async () => {
  const sessions: EngineSession[] = [
    { id: "s1", amr: ["pwd"], createdAt: 1 } as EngineSession,
    { id: "s2", amr: ["anon"], createdAt: 2 } as EngineSession,
  ];
  let fail = false;
  const s = new AccountSessions({
    api: {
      listSessions: () =>
        fail
          ? Promise.reject(new AccountApiError("anonymous_account", "anonymous"))
          : Promise.resolve({ sessions }),
      revokeSession: () => Promise.resolve({ revoked: 0 }),
      revokeOtherSessions: () => Promise.resolve({ revoked: 0 }),
    },
    db: { find: () => Promise.resolve([]) },
    dropSessions: () => Promise.resolve(0),
    log: () => {},
  });
  assertEquals((await s.list("u1")).results.map((r) => r.sid), ["s1"]);
  fail = true;
  const e = await assertRejects(() => s.list("u1"), ParseError);
  assertEquals([e.code, e.status], [209, 400]);
});

Deno.test("no anonymous: the account flows answer an anonymous account with 209", async () => {
  const flows = new AccountFlows({
    api: {
      codeRedeem: () => Promise.reject(new AccountApiError("anonymous_account", "anonymous")),
    } as never,
    db: memCrud().crud,
    mail: { send: () => Promise.resolve() } as never,
    links: { resetPassword: "https://x/r?token={token}", verifyEmail: "https://x/v?token={token}" },
    appName: "Zenith",
    endSessions: () => Promise.resolve(),
    log: () => {},
  });
  const e = await assertRejects(
    () => flows.verifyEmail({ email: "a@example.com", token: "abcdefghijklmnop" }, "203.0.113.1"),
    ParseError,
  );
  assertEquals([e.code, e.status], [209, 400]);
});
