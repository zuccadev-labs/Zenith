/**
 * Session handoff (traits/auth/handoff.ts) over the facade with a fake engine-auth: fetch, the verifier and the
 * session minter (`account/session-issue`) are injected. Also the lazy verifier (Z22): without libzutool_auth a
 * facade still builds, and a bearer token that cannot be verified is refused.
 */
import { assert, assertEquals, assertNotEquals, assertRejects } from "@std/assert";
import {
  type AuthCrud,
  EngineAuthFacade,
  limitAddress,
  ParseError,
  userRoutes,
} from "../../src/traits/auth/engine-auth.ts";
import {
  handoffChallenge,
  type MintedTokens,
  SessionHandoff,
  type SessionMinter,
} from "../../src/traits/auth/handoff.ts";
import { sha256Hex } from "../../src/core/crypto.ts";
import { UserManagementTrait } from "../../src/traits/auth/user.trait.ts";
import type { AccountApi } from "../../src/traits/auth/account-client.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import { resolveAuthentication } from "../../src/core/pipeline.ts";
import { sessionAuthenticator } from "../../src/core/ws.ts";
import { sessionScopeGate, sharedFunctionList } from "../../src/traits/auth/session-scope.ts";
import { createLiveQueryServer } from "../../src/traits/realtime/livequery.ts";
import { serve, wsClient } from "../integration/_ws.ts";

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

function setup(
  opts: {
    mintSub?: string;
    mintError?: string;
    originSid?: string | null;
    requireApp?: boolean;
  } = {},
) {
  const db = memCrud();
  const calls: string[] = [];
  const revoked: string[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    calls.push(path);
    if (path === "/.well-known/jwks.json") return Response.json({ keys: [] });
    if (path === "/api/signup") {
      const t = tokensFor("u1", "s-origin");
      return Response.json(
        opts.originSid === null ? { ...t, access_token: jwt({ sub: "u1", exp: exp() }) } : t,
      );
    }
    if (path === "/oauth/token") return Response.json(tokensFor("u1", "s-refreshed"));
    if (path === "/oauth/revoke") {
      revoked.push(String(new URLSearchParams(String(init?.body)).get("token")));
      return Response.json({});
    }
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
  const audits: string[] = [];
  const h = new SessionHandoff({
    db: db.crud,
    sessions: f,
    minter,
    now: () => now,
    log: () => {},
    audit: (m) => audits.push(m),
    requireApp: opts.requireApp,
  });
  const signIn = async () =>
    (await f.signUp({ email: "a@example.com", password: "Str0ng!Pass" }, "203.0.113.1"))
      .sessionToken;
  return {
    f,
    h,
    db,
    fetchFn,
    feature,
    calls,
    revoked,
    audits,
    minted,
    signIn,
    advance: (ms: number) => (now += ms),
    /** From now on, storing a `_Session` fails (a database that went away mid-handoff). */
    failSessions: () => {
      const insert = db.crud.insert;
      db.crud.insert = (c, d) =>
        c === "_Session" ? Promise.reject(new Error("db down")) : insert(c, d);
    },
  };
}

const refusedCode = async (p: Promise<unknown>) => {
  const e = await assertRejects(() => p, ParseError);
  assertEquals([e.code, e.status, e.message], [101, 400, "Invalid or expired handoff code."]);
};

/** The receiving web's side of PKCE: a verifier it keeps and the challenge it sends. */
async function pkce() {
  const codeVerifier = b64u(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  return { codeVerifier, codeChallenge: await handoffChallenge(codeVerifier) };
}

/** Issues a code with a fresh PKCE pair; returns the code and its verifier. */
async function issued(h: SessionHandoff, token: string) {
  const p = await pkce();
  const { code } = await h.issue(token, { codeChallenge: p.codeChallenge });
  return { code, codeVerifier: p.codeVerifier };
}

Deno.test("handoff: a code gives a new session for the same user; only hashes are stored", async () => {
  const { f, h, db, minted, audits, signIn } = setup();
  const origin = await signIn();
  const p = await pkce();
  const { code, expiresIn } = await h.issue(origin, { codeChallenge: p.codeChallenge });
  assert(/^[A-Za-z0-9_-]{43}$/.test(code), "32 random bytes, base64url");
  assertEquals(expiresIn, 60);
  const rows = db.tables["_SessionHandoff"];
  assertEquals(rows.length, 1);
  assertEquals(rows[0].codeHash, await sha256Hex(code));
  assertEquals(rows[0].codeChallenge, p.codeChallenge);
  assert(!JSON.stringify(rows).includes(code), "the code itself is never stored");

  const res = await h.redeem({ code, codeVerifier: p.codeVerifier }, "198.51.100.9");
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
  // Zenith's audit line: who, from which session and address; never the code, the verifier or a token.
  assertEquals(audits, [
    "[handoff] audit: session handed off user=u1 parentSid=s-origin ip=198.51.100.9",
  ]);
  // Both sessions live on their own.
  await f.logOut(origin);
  assertEquals((await f.verifySession(token))?.sub, "u1");
});

Deno.test("handoff: from a cookie session, the new session is tied to it and ends with it", async () => {
  const { f, h, db, revoked, signIn } = setup();
  const key = { alg: "mldsa65-ed25519", pub: "pub", kid: "kid" };
  const origin = await signIn();
  const grant = await f.bindCookie(origin, key, 300);
  const redeem = async (token: string) => {
    const { code, codeVerifier } = await issued(h, token);
    return (await h.redeem({ code, codeVerifier }, "198.51.100.9")).sessionToken as string;
  };
  const child = await redeem(grant.sessionToken);
  const rows = db.tables["_Session"];
  const parentRow = rows.find((r) => r.cookieHash);
  const childRow = rows.find((r) => r.createdWith.action === "handoff");
  assertEquals(childRow?.parentSession, parentRow?.objectId);
  assert(childRow!.expiresAt <= parentRow!.expiresAt, "never outlives the cookie session");
  // A session handed off from the tied one is tied to the same cookie session.
  const grandchild = await redeem(child);
  const grandRow = db.tables["_Session"].find((r) =>
    r.createdWith.action === "handoff" && r.objectId !== childRow!.objectId
  );
  assertEquals(grandRow?.parentSession, parentRow?.objectId);
  assertEquals((await f.verifySession(child))?.sub, "u1");
  assertEquals((await f.verifySession(grandchild))?.sub, "u1");

  // Logging out of the cookie session ends both, cache included, and revokes their engine-auth tokens.
  await f.logOutCookie(grant.secret);
  assertEquals(await f.verifySession(child), null);
  assertEquals(await f.verifySession(grandchild), null);
  assertEquals(db.tables["_Session"].length, 0);
  // engine-auth revoked the cookie session's tokens and both handed-off sessions' tokens.
  assert(revoked.length >= 3);
});

Deno.test("handoff: a session tied to a cookie session ends however the parent ended", async () => {
  const { f, h, db, signIn } = setup();
  const origin = await signIn();
  const grant = await f.bindCookie(origin, { alg: "mldsa65-ed25519", pub: "pub", kid: "kid" }, 300);
  const { code, codeVerifier } = await issued(h, grant.sessionToken);
  const child = (await h.redeem({ code, codeVerifier }, "198.51.100.9")).sessionToken as string;
  // The parent's row disappears without the facade (another instance, an operator): the child is checked on use.
  const parent = db.tables["_Session"].find((r) => r.cookieHash)!;
  await db.crud.delete("_Session", parent.objectId);
  assertEquals(await f.verifySession(child), null);
  assertEquals(db.tables["_Session"].length, 0);
});

Deno.test("handoff: from a token session, the new session stays independent", async () => {
  const { h, db, signIn } = setup();
  const origin = await signIn();
  const { code, codeVerifier } = await issued(h, origin);
  await h.redeem({ code, codeVerifier }, "198.51.100.9");
  const child = db.tables["_Session"].find((r) => r.createdWith.action === "handoff");
  assertEquals(child?.parentSession, undefined);
});

Deno.test("handoff: the challenge is mandatory and S256 only", async () => {
  const { h, db, signIn } = setup();
  const origin = await signIn();
  const verifier = (await pkce()).codeVerifier;
  for (
    const body of [
      {},
      { codeChallenge: "short" },
      { codeChallenge: verifier, codeChallengeMethod: "plain" },
    ]
  ) {
    const e = await assertRejects(() => h.issue(origin, body), ParseError);
    assertEquals([e.code, e.status], [142, 400], JSON.stringify(body));
  }
  assertEquals(db.tables["_SessionHandoff"] ?? [], []);
});

Deno.test("handoff: a code minted for someone else's challenge cannot be redeemed (login CSRF)", async () => {
  const { h, minted, signIn } = setup();
  // The attacker mints a code for their own account with their own challenge…
  const attacker = await issued(h, await signIn());
  // …and the victim's receiving web redeems it with the verifier it made itself.
  const victim = await pkce();
  await refusedCode(
    h.redeem({ code: attacker.code, codeVerifier: victim.codeVerifier }, "198.51.100.1"),
  );
  // The wrong verifier spent the code: not even the right one works afterwards.
  await refusedCode(h.redeem(attacker, "198.51.100.1"));
  // No verifier at all, or a malformed one, is the same refusal.
  const other = await issued(h, await signIn());
  await refusedCode(h.redeem({ code: other.code }, "198.51.100.1"));
  await refusedCode(h.redeem({ code: other.code, codeVerifier: "x" }, "198.51.100.1"));
  assertEquals(minted.length, 0);
});

Deno.test("handoff: reused, expired, unknown, malformed and orphaned codes get the same answer", async () => {
  const { f, h, signIn, advance, minted } = setup();
  const origin = await signIn();

  const once = await issued(h, origin);
  await h.redeem(once, "198.51.100.1");
  await refusedCode(h.redeem(once, "198.51.100.1"));

  const late = await issued(h, origin);
  advance(60_001);
  await refusedCode(h.redeem(late, "198.51.100.1"));

  const v = (await pkce()).codeVerifier;
  await refusedCode(h.redeem({ code: "A".repeat(43), codeVerifier: v }, "198.51.100.1"));
  await refusedCode(h.redeem({ code: "short", codeVerifier: v }, "198.51.100.1"));
  await refusedCode(h.redeem({}, "198.51.100.1"));

  // Bound to the issuing session: after its logout the code is worthless.
  const orphan = await issued(h, origin);
  await f.logOut(origin);
  await refusedCode(h.redeem(orphan, "198.51.100.1"));
  assertEquals(minted.length, 1, "engine-auth minted only the first one");
});

Deno.test("handoff: a session without an engine-auth session id cannot hand off", async () => {
  const { h, db, signIn } = setup({ originSid: null });
  const e = await assertRejects(
    async () => await h.issue(await signIn(), { codeChallenge: (await pkce()).codeChallenge }),
    ParseError,
  );
  assertEquals([e.code, e.status], [119, 403]);
  assertEquals(db.tables["_SessionHandoff"] ?? [], []);
});

Deno.test("handoff: two redemptions of one code at once give one session", async () => {
  const { h, signIn } = setup();
  const c = await issued(h, await signIn());
  const results = await Promise.allSettled([
    h.redeem(c, "198.51.100.1"),
    h.redeem(c, "198.51.100.2"),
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
  const { codeChallenge } = await pkce();
  for (const token of ["", jwt({ sub: "u1", exp: exp() }), `r:${"0".repeat(64)}`]) {
    const e = await assertRejects(() => h.issue(token, { codeChallenge }), ParseError);
    assertEquals(e.code, 209);
  }
});

Deno.test("handoff: a minted session for another subject is revoked and refused", async () => {
  const { h, calls, db, signIn } = setup({ mintSub: "intruder" });
  const c = await issued(h, await signIn());
  const e = await assertRejects(() => h.redeem(c, "198.51.100.1"), ParseError);
  assertEquals(e.status, 502);
  assert(calls.includes("/oauth/revoke"));
  assertEquals(db.tables["_Session"].length, 1, "no session for the wrong user");
});

Deno.test("handoff: if Zenith cannot store the new session, engine-auth's is revoked", async () => {
  const { h, calls, revoked, signIn, failSessions } = setup();
  const c = await issued(h, await signIn());
  failSessions();
  await assertRejects(() => h.redeem(c, "198.51.100.1"), Error, "db down");
  assert(calls.includes("/oauth/revoke"));
  assertEquals(revoked.length, 1, "the minted refresh token");
  assert(revoked[0].startsWith("rt-"));
});

Deno.test("handoff: engine-auth refusing to mint is the generic error; down is 503", async () => {
  for (
    const [code, status, parse] of [
      ["account_disabled", 400, 101],
      ["unauthorized", 400, 101],
      ["invalid_grant", 400, 101],
      ["bad_args", 400, 101],
      ["invalid_client", 503, 100],
      ["unauthorized_client", 503, 100],
      ["invalid_target", 503, 100],
      ["unavailable", 503, 100],
      ["method_not_found", 503, 100],
    ] as const
  ) {
    const { h, db, signIn } = setup({ mintError: code });
    const c = await issued(h, await signIn());
    const e = await assertRejects(() => h.redeem(c, "198.51.100.1"), ParseError);
    assertEquals([e.status, e.code], [status, parse], code);
    assertEquals(db.tables["_Session"].length, 1, `${code}: no new session`);
  }
});

Deno.test("handoff routes: 501 until configured, then issue and redeem over HTTP", async () => {
  const { f, h, signIn } = setup();
  const origin = await signIn();
  const routes = (handoff: SessionHandoff | null) => userRoutes(() => f, () => null, () => handoff);
  const call = (
    handoff: SessionHandoff | null,
    path: string,
    body: unknown,
    token?: string,
    ctx: Record<string, unknown> = { clientIp: "198.51.100.3", clientIpSource: "socket" },
  ) => {
    const r = routes(handoff).find((x) => x.path === path)!;
    assertEquals(r.access, "public");
    return r.handler(
      new Request(`http://x${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { sessionToken: token, ...ctx },
    );
  };
  const p = await pkce();
  assertEquals((await call(null, "/account/handoff", p, origin)).status, 501);
  assertEquals((await call(null, "/account/handoff/redeem", { code: "x" })).status, 501);

  const res = await call(h, "/account/handoff", { codeChallenge: p.codeChallenge }, origin);
  assertEquals(res.status, 200);
  assertEquals(res.headers.get("cache-control"), "no-store");
  const { code } = await res.json();
  // Clients the server cannot tell apart are refused, never counted in one shared bucket.
  for (
    const ctx of [
      { clientIp: "unknown", clientIpSource: "unknown" },
      {},
      { clientIp: "10.0.0.2", clientIpSource: "relayed" },
    ]
  ) {
    const r = await call(
      h,
      "/account/handoff/redeem",
      { code, codeVerifier: p.codeVerifier },
      undefined,
      ctx,
    );
    assertEquals(r.status, 503, JSON.stringify(ctx));
  }
  // Those refusals did not touch the code: it still works from a known address.
  const redeemed = await call(h, "/account/handoff/redeem", { code, codeVerifier: p.codeVerifier });
  assertEquals(redeemed.status, 200);
  assert(/^r:/.test((await redeemed.json()).sessionToken));
  const again = await call(h, "/account/handoff/redeem", { code, codeVerifier: p.codeVerifier });
  assertEquals(again.status, 400);
  assertEquals((await again.json()).code, 101);
});

Deno.test("limitAddress: a known socket or trusted-proxy address counts; unknown or relayed is refused", () => {
  assertEquals(limitAddress("198.51.100.1", "socket"), "198.51.100.1");
  assertEquals(limitAddress("2001:db8::1", "forwarded"), "2001:db8::1");
  assertEquals(limitAddress("198.51.100.1"), "198.51.100.1"); // a caller without the pipeline's source
  for (
    const [ip, source] of [
      [undefined, undefined],
      ["unknown", undefined],
      ["198.51.100.1", "unknown"],
      ["10.0.0.2", "relayed"],
    ] as const
  ) {
    let e: unknown;
    try {
      limitAddress(ip, source);
    } catch (x) {
      e = x;
    }
    assert(e instanceof ParseError, `${ip} ${source}`);
    assertEquals((e as ParseError).status, 503);
  }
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

// ─── Sessions limited to one micro-app (session-scope.ts) ─────────────────────

/** Two micro-apps that own functions and routes; whatever else is the panel's own Cloud Code. */
function declareApps() {
  MICRO_APPS.clear();
  ZenApps.define({ id: "memory", functions: "memory_", routes: ["/memory/"] });
  ZenApps.define({ id: "crm", functions: ["crm_list"] });
}

/** Issues a code for `app` and redeems it: the scoped session's token and the redeem answer. */
async function scopedSession(h: SessionHandoff, origin: string, app = "memory") {
  const p = await pkce();
  const { code } = await h.issue(origin, { codeChallenge: p.codeChallenge, app });
  const res = await h.redeem({ code, codeVerifier: p.codeVerifier }, "198.51.100.9");
  return { token: res.sessionToken as string, res };
}

/**
 * The real router with the session-scope gate, the user routes, a `/functions/:functionName` that runs anything,
 * `/classes/:className` and an app route; the context comes from the real pipeline step, as on the server.
 */
function scopedServer(f: EngineAuthFacade, h: SessionHandoff, shared: string[] = []) {
  const router = new ZenithRouter(
    undefined,
    undefined,
    () => [sessionScopeGate((t) => f.sessionApp(t), () => new Set(shared))],
  );
  for (const r of userRoutes(() => f, () => null, () => h)) {
    router.on(r.method, r.path, r.handler, r.access);
  }
  const ok = (req: Request, ctx: any) =>
    Promise.resolve(Response.json({ result: new URL(req.url).pathname, user: ctx.user?.objectId }));
  router.on("POST", "/functions/:functionName", ok, "user");
  router.on("GET", "/classes/:className", ok, "public");
  router.on("GET", "/memory/notes", ok, "user");
  const dispatch = router.dispatch();
  const auth = resolveAuthentication({ verifySession: (t: string) => f.verifySession(t) });
  return async (method: string, path: string, headers: Record<string, string>, body?: unknown) => {
    const req = new Request(`http://x${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const base = {
      appId: "a",
      clientIp: "198.51.100.3",
      clientIpSource: "socket",
      sessionToken: headers["X-Parse-Session-Token"],
    } as any;
    const res = await dispatch(req, await auth(req, base));
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}

Deno.test("scoped handoff: a code for an app gives a session limited to it, stored server-side", async () => {
  declareApps();
  const { f, h, db, audits, signIn } = setup();
  const origin = await signIn();
  const { token, res } = await scopedSession(h, origin);
  assertEquals(res.sessionApp, "memory");
  assertEquals(db.tables["_SessionHandoff"].length, 0);
  const row = db.tables["_Session"].find((r) => r.app === "memory")!;
  assertEquals(row.restricted, true);
  assertEquals((await f.verifySession(token))?.app, "memory");
  assertEquals(await f.sessionApp(token), "memory");
  assertEquals(await f.sessionApp(origin), undefined, "the panel's session stays full");
  assertEquals((await f.me(token)).sessionApp, "memory");
  assertEquals((await f.currentSession(token)).restricted, true);
  assertEquals(audits, [
    "[handoff] audit: session handed off user=u1 parentSid=s-origin ip=198.51.100.9 app=memory",
  ]);
  MICRO_APPS.clear();
});

Deno.test("scoped handoff: an unknown or malformed app is 142; handoffRequireApp refuses a code without one", async () => {
  declareApps();
  const { h, db, signIn } = setup();
  const origin = await signIn();
  const { codeChallenge } = await pkce();
  for (const app of ["nope", "", 7, null, ["memory"]]) {
    const e = await assertRejects(() => h.issue(origin, { codeChallenge, app }), ParseError);
    assertEquals([e.code, e.status], [142, 400], JSON.stringify(app));
  }
  assertEquals(db.tables["_SessionHandoff"] ?? [], []);
  // Without the flag a code without app is still accepted (the flow before scoped sessions).
  assert((await h.issue(origin, { codeChallenge })).code);

  const strict = setup({ requireApp: true });
  const o2 = await strict.signIn();
  const e = await assertRejects(() => strict.h.issue(o2, { codeChallenge }), ParseError);
  assertEquals([e.code, e.status], [142, 400]);
  assert((await strict.h.issue(o2, { codeChallenge, app: "crm" })).code);
  MICRO_APPS.clear();
});

Deno.test("scoped handoff: a scoped session cannot hand off again nor change the account (403, 119)", async () => {
  declareApps();
  const { f, h, signIn } = setup();
  const { token } = await scopedSession(h, await signIn());
  const { codeChallenge } = await pkce();
  for (const body of [{ codeChallenge }, { codeChallenge, app: "memory" }]) {
    const e = await assertRejects(() => h.issue(token, body), ParseError);
    assertEquals([e.code, e.status], [119, 403]);
  }
  // The account routes read the token themselves: the facade refuses it too, whatever the gate does.
  const e = await assertRejects(() => f.sessionUser(token), ParseError);
  assertEquals([e.code, e.status], [119, 403]);
  MICRO_APPS.clear();
});

Deno.test("scoped handoff: through the router, only the app's functions and routes and the session's own routes", async () => {
  declareApps();
  const { f, h, signIn } = setup();
  const origin = await signIn();
  const { token } = await scopedSession(h, origin);
  const call = scopedServer(f, h);
  const as = { "X-Parse-Session-Token": token };
  const refused = {
    code: 119,
    error: "This session is limited to the micro-app memory; it cannot reach this route.",
  };

  // Its app: its functions (by prefix) and its routes.
  const fn = await call("POST", "/functions/memory_search", as, {});
  assertEquals([fn.status, fn.body.user], [200, "u1"]);
  assertEquals((await call("GET", "/memory/notes", as)).status, 200);
  // Its own session.
  assertEquals((await call("GET", "/users/me", as)).body.sessionApp, "memory");
  assertEquals((await call("GET", "/sessions/me", as)).status, 200);

  // Another app's function, the panel's own Cloud Code, the classes: 403, code 119.
  for (const path of ["/functions/crm_list", "/functions/org_admin_members"]) {
    const r = await call("POST", path, as, {});
    assertEquals([r.status, r.body], [403, refused], path);
  }
  assertEquals((await call("GET", "/classes/Org", as)).status, 403);
  // A new handoff code, or an account change.
  const { codeChallenge } = await pkce();
  const again = await call("POST", "/account/handoff", as, { codeChallenge });
  assertEquals([again.status, again.body.code], [403, 119]);
  // A second credential does not hide it: the handler would read X-Parse-Session-Token.
  const hidden = await call(
    "POST",
    "/account/handoff",
    { ...as, Authorization: `Bearer r:${"0".repeat(64)}` },
    { codeChallenge },
  );
  assertEquals([hidden.status, hidden.body.code], [403, 119]);

  // The full session of the panel is untouched: the same routes answer as before.
  const panel = { "X-Parse-Session-Token": origin };
  assertEquals((await call("POST", "/functions/org_admin_members", panel, {})).status, 200);
  assertEquals((await call("POST", "/functions/crm_list", panel, {})).status, 200);
  assertEquals((await call("GET", "/classes/Org", panel)).status, 200);
  assertEquals((await call("POST", "/account/handoff", panel, { codeChallenge })).status, 200);

  // Logging out is always allowed.
  assertEquals((await call("POST", "/logout", as)).status, 200);
  assertEquals(await f.verifySession(token), null);
  MICRO_APPS.clear();
});

Deno.test("scoped handoff: an app that is no longer declared leaves only the session's own routes", async () => {
  declareApps();
  const { f, h, signIn } = setup();
  const { token } = await scopedSession(h, await signIn());
  MICRO_APPS.delete("memory");
  const call = scopedServer(f, h);
  const as = { "X-Parse-Session-Token": token };
  assertEquals((await call("POST", "/functions/memory_search", as, {})).status, 403);
  assertEquals((await call("GET", "/users/me", as)).status, 200);
  MICRO_APPS.clear();
});

Deno.test("scoped handoff: a refresh keeps the scope; sockets refuse a scoped session", async () => {
  declareApps();
  const { h, db, fetchFn, feature, signIn } = setup();
  const origin = await signIn();
  const { token } = await scopedSession(h, origin);
  // Another instance (no cache) after the access token expired: it refreshes through engine-auth.
  const row = db.tables["_Session"].find((r) => r.app === "memory")!;
  row.accessExp = 0;
  const other = new EngineAuthFacade(cfg, db.crud, { fetch: fetchFn, feature, log: () => {} });
  const id = await other.verifySession(token);
  assertEquals([id?.sub, id?.app, id?.sessionId], ["u1", "memory", "s-refreshed"]);
  assertEquals(db.tables["_Session"].find((r) => r.objectId === row.objectId)?.app, "memory");

  const socket = sessionAuthenticator({ verifySession: (t: string) => other.verifySession(t) });
  assertEquals(await socket(token), null);
  assertEquals((await socket(origin))?.user?.objectId, "u1");
  MICRO_APPS.clear();
});

Deno.test("user-manager publishes the session-scope gate before the tenant gate", () => {
  // deno-lint-ignore no-explicit-any
  const caps = (UserManagementTrait as any).create({ traits: { "database-crud": memCrud().crud } });
  const gate = caps["session-scope-gate"];
  assertEquals(gate.order, 5);
  assertEquals(typeof gate.before, "function");
});

// ─── Functions shared with every scoped session (engineAuth.scopedSessionFunctions) ──

Deno.test("scoped handoff: a shared function is open to every scoped session; others stay closed", async () => {
  declareApps();
  const { f, h, signIn } = setup();
  const origin = await signIn();
  const memory = (await scopedSession(h, origin, "memory")).token;
  const crm = (await scopedSession(h, origin, "crm")).token;
  const call = scopedServer(f, h, ["org_mine", "org_get", "org_member_list"]);
  for (const token of [memory, crm]) {
    const as = { "X-Parse-Session-Token": token };
    for (const fn of ["org_mine", "org_get", "org_member_list"]) {
      const r = await call("POST", `/functions/${fn}`, as, {});
      // It runs as the user: the function's own membership checks see who calls.
      assertEquals([r.status, r.body.user], [200, "u1"], fn);
    }
    // Not listed: still the panel's own Cloud Code.
    const admin = await call("POST", "/functions/org_admin_members", as, {});
    assertEquals([admin.status, admin.body.code], [403, 119]);
  }
  // The list never hands one app's function to another app's session.
  assertEquals(
    (await call("POST", "/functions/crm_list", { "X-Parse-Session-Token": memory }, {})).status,
    403,
  );
  // Nor does it widen a full session (it already reaches everything) or change what it reaches.
  const panel = { "X-Parse-Session-Token": origin };
  assertEquals((await call("POST", "/functions/org_admin_members", panel, {})).status, 200);
  assertEquals((await call("POST", "/functions/org_mine", panel, {})).status, 200);
  assertEquals((await call("GET", "/classes/Org", panel)).status, 200);
  // The list opens functions only: a route with the same name stays closed.
  assertEquals(
    (await call("GET", "/classes/org_mine", { "X-Parse-Session-Token": memory })).status,
    403,
  );
  MICRO_APPS.clear();
});

Deno.test("scoped handoff: an app declared later that claims a shared name takes it back", async () => {
  declareApps();
  const { f, h, signIn } = setup();
  const origin = await signIn();
  const memory = (await scopedSession(h, origin, "memory")).token;
  const call = scopedServer(f, h, ["org_mine"]);
  const as = { "X-Parse-Session-Token": memory };
  assertEquals((await call("POST", "/functions/org_mine", as, {})).status, 200);
  ZenApps.define({ id: "orgs", functions: "org_" });
  assertEquals((await call("POST", "/functions/org_mine", as, {})).status, 403);
  MICRO_APPS.clear();
});

Deno.test("scopedSessionFunctions: exact names, none of a micro-app's; a bad list throws", () => {
  declareApps();
  assertEquals(sharedFunctionList(undefined), []);
  assertEquals(sharedFunctionList([]), []);
  assertEquals(sharedFunctionList(["org_mine", "org_get", "org_mine"]), ["org_mine", "org_get"]);
  for (
    const bad of [
      "org_mine",
      {},
      [""],
      [7],
      [null],
      ["org *"],
      ["org_*"],
      ["a".repeat(129)],
      Array.from({ length: 101 }, (_, i) => `f${i}`),
      ["memory_search"], // the memory app claims the prefix memory_
      ["crm_list"], // the crm app lists it
    ]
  ) {
    let threw = false;
    try {
      sharedFunctionList(bad);
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(bad).slice(0, 60));
  }
  // The user-manager's own entry point checks the same way.
  // deno-lint-ignore no-explicit-any
  const caps = (UserManagementTrait as any).create({ traits: { "database-crud": memCrud().crud } });
  caps["user-manager"].configureSessionScope({ sharedFunctions: ["org_mine"] });
  let threw = false;
  try {
    caps["user-manager"].configureSessionScope({ sharedFunctions: ["memory_x"] });
  } catch {
    threw = true;
  }
  assert(threw);
  MICRO_APPS.clear();
});

Deno.test("scoped handoff: LiveQuery takes a scoped session only for its app's classes; media sockets refuse it", async () => {
  MICRO_APPS.clear();
  ZenApps.define({ id: "memory", functions: "memory_", routes: ["/memory/"], classes: ["Board"] });
  ZenApps.define({ id: "crm", functions: ["crm_list"], classes: ["Deal"] });
  const { f, h, signIn } = setup();
  const origin = await signIn();
  const { token } = await scopedSession(h, origin);
  // Media rooms keep refusing it: no option, no caller.
  assertEquals(
    await sessionAuthenticator({ verifySession: (t: string) => f.verifySession(t) })(token),
    null,
  );
  const lq = createLiveQueryServer({
    schema: {
      resolve: async (c) => ({
        className: c,
        clp: { find: { "*": true }, get: { "*": true }, protectedFields: { "*": ["secret"] } },
      }),
    },
    authenticate: sessionAuthenticator({ verifySession: (t: string) => f.verifySession(t) }, {
      appSessions: true,
    }),
    runTrigger: async () => ({ ran: false }),
    log: () => {},
  });
  const srv = serve((req) =>
    lq.handleUpgrade(req, { appId: "app", clientIp: "203.0.113.9" } as any)
  );
  try {
    const c = await wsClient(srv.url("/livequery"));
    c.send({ op: "connect", applicationId: "app", sessionToken: token });
    assertEquals((await c.next()).op, "connected");
    // Its app's class: subscribed, and events still go through ACL and protected fields.
    c.send({ op: "subscribe", requestId: 1, query: { className: "Board", where: {} } });
    assertEquals((await c.next()).op, "subscribed");
    // Another app's class, a class no app owns and a server class: 119.
    for (const [i, className] of [[2, "Deal"], [3, "Note"], [4, "_User"]] as const) {
      c.send({ op: "subscribe", requestId: i, query: { className, where: {} } });
      const err = await c.next();
      assertEquals([err.op, err.requestId, err.code], ["error", i, 119], className);
    }
    await lq.publish("create", "Board", {
      objectId: "b1",
      title: "Sprint",
      secret: "x",
      ACL: { "*": { r: true } },
    });
    const ev = await c.next();
    assertEquals([ev.op, ev.object.objectId, ev.object.title], ["create", "b1", "Sprint"]);
    assertEquals(ev.object.secret, undefined, "protected fields still hidden");
    await lq.publish("create", "Board", { objectId: "b2", ACL: { someoneElse: { r: true } } });
    await lq.publish("create", "Board", { objectId: "b3", ACL: { "*": { r: true } } });
    assertEquals((await c.next()).object.objectId, "b3", "b2's ACL hides it");
    await c.close();

    // The panel's full session subscribes to any class as before.
    const e = await wsClient(srv.url("/livequery"));
    e.send({ op: "connect", applicationId: "app", sessionToken: origin });
    assertEquals((await e.next()).op, "connected");
    e.send({ op: "subscribe", requestId: 1, query: { className: "Note", where: {} } });
    assertEquals((await e.next()).op, "subscribed");
    await e.close();
  } finally {
    lq.closeAll();
    await srv.server.shutdown();
    MICRO_APPS.clear();
  }
});

Deno.test("micro-apps: classes are plain class names, never a server class, one app each", () => {
  MICRO_APPS.clear();
  ZenApps.define({ id: "memory", classes: ["Board", "Board"] });
  assertEquals(ZenApps.get("memory")?.classes, ["Board"]);
  for (const classes of [["_User"], [""], ["a b"], "Board"] as unknown[]) {
    let threw = false;
    try {
      ZenApps.define({ id: "x", classes } as never);
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(classes));
  }
  let clash = false;
  try {
    ZenApps.define({ id: "crm", classes: ["Board"] });
  } catch {
    clash = true;
  }
  assert(clash, "one class, one app");
  MICRO_APPS.clear();
});
