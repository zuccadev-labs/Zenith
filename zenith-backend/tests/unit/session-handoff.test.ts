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
  opts: { mintSub?: string; mintError?: string; originSid?: string | null } = {},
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
  });
  const signIn = async () =>
    (await f.signUp({ email: "a@example.com", password: "Str0ng!Pass" }, "203.0.113.1"))
      .sessionToken;
  return {
    f,
    h,
    db,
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
