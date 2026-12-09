/**
 * Session handoff (traits/auth/handoff.ts) over the facade with a fake engine-auth: fetch, the verifier and the
 * session minter (`account/session-issue`) are injected. Also the lazy verifier (Z22): without libzutool_auth a
 * facade still builds, and a bearer token that cannot be verified is refused.
 */
import { assert, assertEquals, assertNotEquals, assertRejects } from "@std/assert";
import {
  type AuthCrud,
  EngineAuthFacade,
  ParseError,
  userRoutes,
} from "../../src/traits/auth/engine-auth.ts";
import {
  type MintedTokens,
  SessionHandoff,
  type SessionMinter,
} from "../../src/traits/auth/handoff.ts";
import { sha256Hex } from "../../src/core/crypto.ts";
import { UserManagementTrait } from "../../src/traits/auth/user.trait.ts";
import type { AccountApi } from "../../src/traits/auth/account-client.ts";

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
let rt = 0;
const tokensFor = (sub: string, sid: string): MintedTokens => ({
  access_token: jwt({ sub, sid, exp: exp() }),
  refresh_token: `rt-${++rt}`,
  expires_in: 900,
});

const cfg = {
  issuer: "https://auth.test",
  clientId: "zenith",
  audience: "https://api.test",
  sessionKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
};

function setup(opts: { mintSub?: string; mintError?: string } = {}) {
  const db = memCrud();
  const calls: string[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    calls.push(path);
    if (path === "/.well-known/jwks.json") return Response.json({ keys: [] });
    if (path === "/api/signup") return Response.json(tokensFor("u1", "s-origin"));
    if (path === "/oauth/revoke") return Response.json({});
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  // The verifier reads the claims of the fake tokens (the real one checks the signature too).
  const feature = {
    call: <T>(_op: string, args: { token: string }) => {
      const c = JSON.parse(unb64u(args.token.split(".")[1]));
      return { sub: c.sub, sid: c.sid, groups: [], scope: "", client_id: "zenith" } as T;
    },
  };
  const f = new EngineAuthFacade(cfg, db.crud, { fetch: fetchFn, feature, log: () => {} });
  const minted: Parameters<SessionMinter["issueSession"]>[0][] = [];
  const minter: SessionMinter = {
    issueSession: (p) => {
      minted.push(p);
      if (opts.mintError) {
        return Promise.reject(Object.assign(new Error("refused"), { code: opts.mintError }));
      }
      return Promise.resolve(tokensFor(opts.mintSub ?? p.userId, `s-${minted.length}`));
    },
  };
  let now = Date.now();
  const h = new SessionHandoff({
    db: db.crud,
    sessions: f,
    minter,
    now: () => now,
    log: () => {},
  });
  const signIn = async () =>
    (await f.signUp({ email: "a@example.com", password: "Str0ng!Pass" }, "203.0.113.1"))
      .sessionToken;
  return {
    f,
    h,
    db,
    calls,
    minted,
    signIn,
    advance: (ms: number) => (now += ms),
  };
}

const refusedCode = async (p: Promise<unknown>) => {
  const e = await assertRejects(() => p, ParseError);
  assertEquals([e.code, e.status, e.message], [101, 400, "Invalid or expired handoff code."]);
};

Deno.test("handoff: a code gives a new session for the same user; only its hash is stored", async () => {
  const { f, h, db, minted, signIn } = setup();
  const origin = await signIn();
  const { code, expiresIn } = await h.issue(origin);
  assert(/^[A-Za-z0-9_-]{43}$/.test(code), "32 random bytes, base64url");
  assertEquals(expiresIn, 60);
  const rows = db.tables["_SessionHandoff"];
  assertEquals(rows.length, 1);
  assertEquals(rows[0].codeHash, await sha256Hex(code));
  assert(!JSON.stringify(rows).includes(code), "the code itself is never stored");

  const res = await h.redeem({ code }, "198.51.100.9");
  const token = res.sessionToken as string;
  assert(/^r:[0-9a-f]{64}$/.test(token));
  assertNotEquals(token, origin);
  assertEquals(res.objectId, "u1");
  assertEquals((await f.verifySession(token))?.sub, "u1");
  // engine-auth was asked for a new session of that user, child of the issuing one.
  assertEquals(minted, [{
    userId: "u1",
    clientId: "zenith",
    audience: ["https://api.test"],
    parentSid: "s-origin",
  }]);
  const sessions = db.tables["_Session"];
  assertEquals(sessions.length, 2);
  assertEquals(sessions[1].createdWith.action, "handoff");
  assertEquals(db.tables["_SessionHandoff"].length, 0, "a spent code is deleted");
  // Both sessions live on their own.
  await f.logOut(origin);
  assertEquals((await f.verifySession(token))?.sub, "u1");
});

Deno.test("handoff: reused, expired, unknown, malformed and orphaned codes get the same answer", async () => {
  const { f, h, signIn, advance, minted } = setup();
  const origin = await signIn();

  const once = (await h.issue(origin)).code;
  await h.redeem({ code: once }, "198.51.100.1");
  await refusedCode(h.redeem({ code: once }, "198.51.100.1"));

  const late = (await h.issue(origin)).code;
  advance(60_001);
  await refusedCode(h.redeem({ code: late }, "198.51.100.1"));

  await refusedCode(h.redeem({ code: "A".repeat(43) }, "198.51.100.1"));
  await refusedCode(h.redeem({ code: "short" }, "198.51.100.1"));
  await refusedCode(h.redeem({}, "198.51.100.1"));

  // Bound to the issuing session: after its logout the code is worthless.
  const orphan = (await h.issue(origin)).code;
  await f.logOut(origin);
  await refusedCode(h.redeem({ code: orphan }, "198.51.100.1"));
  assertEquals(minted.length, 1, "engine-auth minted only the first one");
});

Deno.test("handoff: two redemptions of one code at once give one session", async () => {
  const { h, signIn } = setup();
  const { code } = await h.issue(await signIn());
  const results = await Promise.allSettled([
    h.redeem({ code }, "198.51.100.1"),
    h.redeem({ code }, "198.51.100.2"),
  ]);
  assertEquals(results.filter((r) => r.status === "fulfilled").length, 1);
});

Deno.test("handoff: redemptions are limited per IP (429, code 155)", async () => {
  const { h } = setup();
  for (let i = 0; i < 10; i++) await refusedCode(h.redeem({ code: "x" }, "198.51.100.7"));
  const e = await assertRejects(() => h.redeem({ code: "x" }, "198.51.100.7"), ParseError);
  assertEquals([e.code, e.status], [155, 429]);
  // Another address is not affected.
  await refusedCode(h.redeem({ code: "x" }, "198.51.100.8"));
});

Deno.test("handoff: only a Parse session issues a code (a bearer or nothing is 209)", async () => {
  const { h } = setup();
  for (const token of ["", jwt({ sub: "u1", exp: exp() }), `r:${"0".repeat(64)}`]) {
    const e = await assertRejects(() => h.issue(token), ParseError);
    assertEquals(e.code, 209);
  }
});

Deno.test("handoff: a minted session for another subject is revoked and refused", async () => {
  const { h, calls, db, signIn } = setup({ mintSub: "intruder" });
  const { code } = await h.issue(await signIn());
  const e = await assertRejects(() => h.redeem({ code }, "198.51.100.1"), ParseError);
  assertEquals(e.status, 502);
  assert(calls.includes("/oauth/revoke"));
  assertEquals(db.tables["_Session"].length, 1, "no session for the wrong user");
});

Deno.test("handoff: engine-auth refusing to mint is the generic error; down is 503", async () => {
  for (
    const [code, status, parse] of [
      ["account_disabled", 400, 101],
      ["unavailable", 503, 100],
      ["method_not_found", 503, 100],
    ] as const
  ) {
    const { h, db, signIn } = setup({ mintError: code });
    const { code: handoff } = await h.issue(await signIn());
    const e = await assertRejects(() => h.redeem({ code: handoff }, "198.51.100.1"), ParseError);
    assertEquals([e.status, e.code], [status, parse], code);
    assertEquals(db.tables["_Session"].length, 1, `${code}: no new session`);
  }
});

Deno.test("handoff routes: 501 until configured, then issue and redeem over HTTP", async () => {
  const { f, h, signIn } = setup();
  const origin = await signIn();
  const routes = (handoff: SessionHandoff | null) => userRoutes(() => f, () => null, () => handoff);
  const call = (handoff: SessionHandoff | null, path: string, body: unknown, token?: string) => {
    const r = routes(handoff).find((x) => x.path === path)!;
    assertEquals(r.access, "public");
    return r.handler(
      new Request(`http://x${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { sessionToken: token, clientIp: "198.51.100.3" },
    );
  };
  assertEquals((await call(null, "/account/handoff", {}, origin)).status, 501);
  assertEquals((await call(null, "/account/handoff/redeem", { code: "x" })).status, 501);

  const issued = await call(h, "/account/handoff", {}, origin);
  assertEquals(issued.status, 200);
  assertEquals(issued.headers.get("cache-control"), "no-store");
  const { code } = await issued.json();
  const redeemed = await call(h, "/account/handoff/redeem", { code });
  assertEquals(redeemed.status, 200);
  assert(/^r:/.test((await redeemed.json()).sessionToken));
  const again = await call(h, "/account/handoff/redeem", { code });
  assertEquals(again.status, 400);
  assertEquals((await again.json()).code, 101);
});

Deno.test("lazy verifier: no libzutool_auth, the facade still builds and a bearer is never accepted", async () => {
  const db = memCrud();
  const f = new EngineAuthFacade({ ...cfg, libDir: "/nonexistent-zutool-lib" }, db.crud, {
    fetch: (async () => Response.json({ keys: [] })) as typeof fetch,
    log: () => {},
  });
  // A handle that does not exist needs no verifier: anonymous.
  assertEquals(await f.verifySession(`r:${"0".repeat(64)}`), null);
  // A bearer that cannot be verified is refused (503), never treated as valid.
  const e = await assertRejects(() => f.verifySession(jwt({ sub: "u1", exp: exp() })), ParseError);
  assertEquals([e.status, e.code], [503, 100]);
  // Production calls this at boot: it throws, so the server does not start half-working.
  let threw = false;
  try {
    f.loadVerifier();
  } catch {
    threw = true;
  }
  assert(threw);
});

Deno.test("user-manager: requestPasswordReset is 501 without the flows, then shares the route's limits", async () => {
  const db = memCrud();
  // deno-lint-ignore no-explicit-any
  const caps = (UserManagementTrait as any).create({ traits: { "database-crud": db.crud } });
  const manager = caps["user-manager"];
  const route = (caps["user-routes"] as { path: string; handler: any }[])
    .find((r) => r.path === "/requestPasswordReset")!;
  const post = () =>
    route.handler(
      new Request("http://x/requestPasswordReset", {
        method: "POST",
        body: JSON.stringify({ email: "a@example.com" }),
      }),
      { clientIp: "198.51.100.4" },
    );
  manager.configure(cfg, {
    fetch: (async () => Response.json({ keys: [] })) as typeof fetch,
    feature: { call: () => ({}) as never },
    log: () => {},
  });
  const e = await assertRejects(
    () => manager.requestPasswordReset({ email: "a@example.com" }, "198.51.100.4"),
    ParseError,
  );
  assertEquals(e.status, 501);
  assertEquals((await post()).status, 501);

  const issued: string[] = [];
  const api: AccountApi = {
    codeIssue: (p) => {
      issued.push(p.email);
      return Promise.resolve({ issued: false });
    },
    codeRedeem: () => Promise.reject(new Error("unused")),
    setPassword: () => Promise.reject(new Error("unused")),
    checkPassword: () => Promise.reject(new Error("unused")),
    update: () => Promise.reject(new Error("unused")),
  };
  const mail = {
    sendMail: () => Promise.resolve(),
    sendPasswordResetEmail: () => Promise.resolve(),
    sendVerificationEmail: () => Promise.resolve(),
  };
  manager.configureAccount({
    api,
    mail,
    links: { resetPassword: "https://a/r?t={token}", verifyEmail: "https://a/v?t={token}" },
    appName: "t",
  });
  // An address without an account: the same {} (no enumeration), three times per hour between both callers.
  assertEquals(await manager.requestPasswordReset({ email: "a@example.com" }, "198.51.100.4"), {});
  assertEquals((await post()).status, 200);
  assertEquals(await manager.requestPasswordReset({ email: "a@example.com" }, "198.51.100.4"), {});
  const over = await post();
  assertEquals([over.status, (await over.json()).code], [429, 155]);
  assertEquals(issued.length, 3);
});
