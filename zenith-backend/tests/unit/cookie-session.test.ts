/**
 * Cookie sessions (cookie-session.ts, cookie-routes.ts) on the facade without the real engine: an in-memory
 * `_Session`, a fake engine-auth and a fake `signatures` capability whose signature is `sig:<kid>:<msg>`.
 */
import { assert, assertEquals } from "@std/assert";
import { type AuthCrud, EngineAuthFacade } from "../../src/traits/auth/engine-auth.ts";
import {
  COOKIE_NAME,
  cookieSessionsOptions,
  parseProof,
  PROOF_CTX,
  ProofReplay,
  readRefreshCookie,
  SESSION_KEY_BYTES,
  type SessionSigner,
} from "../../src/traits/auth/cookie-session.ts";
import { cookieSessionRoutes, withCookieSignIn } from "../../src/traits/auth/cookie-routes.ts";
import { claimDelivery } from "../../src/security/inbound-replay.ts";
import { fakeDb } from "./_fake_db.ts";
import { corsHeadersFor, setCredentialedOrigins } from "../../src/core/pipeline.ts";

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

const ORIGIN = "https://app.example.com";
const enc = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const pub = (fill: number) =>
  btoa(String.fromCharCode(...new Uint8Array(SESSION_KEY_BYTES).fill(fill)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A fake signer: kid = "k" + first char of pub; a signature is valid when it is `sig.<kid>.<msg>` encoded. */
function fakeSigner(): SessionSigner & { calls: Array<Record<string, string>> } {
  const calls: Array<Record<string, string>> = [];
  return {
    calls,
    thumbprint: async ({ pub }) => ({ kid: `k${pub[0]}` }),
    verify: async (p) => {
      calls.push(p);
      return { valid: p.ctx === PROOF_CTX && p.sig === enc(`sig.k${p.pub[0]}.${p.msg}`) };
    },
  };
}

let jtiSeq = 0;
function proof(kid: string, over: Record<string, unknown> = {}) {
  const payload = enc(JSON.stringify({
    htm: "POST",
    htu: "/session/refresh",
    origin: ORIGIN,
    iat: Math.floor(Date.now() / 1000),
    jti: `jti-${String(++jtiSeq).padStart(16, "0")}`,
    kid,
    ...over,
  }));
  const msg = enc(payload);
  return `${payload}.${enc(`sig.${kid}.${msg}`)}`;
}

function setup(claimProof?: (jti: string, ttlSeconds: number) => Promise<boolean>) {
  const db = memCrud();
  const engine = fakeEngine();
  const f = new EngineAuthFacade(cfg, db.crud, {
    fetch: engine.fetchFn,
    feature: engine.feature as never,
    log: () => {},
  });
  const signer = fakeSigner();
  const options = cookieSessionsOptions({ origins: [ORIGIN], accessSeconds: 120 });
  const deps = { facade: () => f, signer: () => signer, options: () => options, claimProof };
  const [refresh, logout] = cookieSessionRoutes(deps);
  const signUp: (req: Request, ctx: unknown) => Promise<Response> = async (req) => {
    const body = await req.json();
    assertEquals(body.sessionKey, undefined, "the route never sees sessionKey");
    return Response.json(await f.signUp(body, "203.0.113.1"), { status: 201 });
  };
  const signIn = withCookieSignIn(signUp, deps);
  const sessions = () => db.tables["_Session"] ?? [];
  return { f, db, engine, signer, refresh, logout, signIn, sessions };
}

const signInReq = (
  headers: Record<string, string> = {},
  key: unknown = { alg: "mldsa65-ed25519", pub: pub(1) },
) =>
  new Request("http://localhost/users", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      "zen-session-mode": "cookie",
      ...headers,
    },
    body: JSON.stringify({
      email: "a@example.com",
      password: "Str0ng!Pass",
      ...(key === "omit" ? {} : { sessionKey: key }),
    }),
  });

const cookieOf = (res: Response) => {
  const sc = res.headers.get("set-cookie") ?? "";
  const m = sc.match(new RegExp(`${COOKIE_NAME}=([^;]*)`));
  return m ? m[1] : null;
};

const refreshReq = (cookie: string | null, proofHeader: string | null, origin = ORIGIN) =>
  new Request("http://localhost/session/refresh", {
    method: "POST",
    headers: {
      origin,
      ...(cookie ? { cookie: `${COOKIE_NAME}=${cookie}` } : {}),
      ...(proofHeader ? { "zen-session-proof": proofHeader } : {}),
    },
  });

Deno.test("cookie sessions: sign-in sets an HttpOnly __Host- cookie and a short access handle", async () => {
  const { signIn, sessions } = setup();
  const res = await signIn(signInReq(), {});
  assertEquals(res.status, 201);
  const sc = res.headers.get("set-cookie")!;
  for (const attr of ["Path=/", "Secure", "HttpOnly", "SameSite=Strict"]) {
    assert(sc.includes(attr), attr);
  }
  assert(!/Domain=/i.test(sc));
  const body = await res.json();
  assert(body.sessionToken.startsWith("r:"));
  assertEquals(body.accessExpiresAt.__type, "Date");
  const until = Date.parse(body.accessExpiresAt.iso);
  assert(until - Date.now() <= 120_000 && until - Date.now() > 100_000);
  const s = sessions()[0];
  assertEquals(s.bindKid, "kA");
  assert(s.cookieHash && s.cookieHash !== cookieOf(res), "only the hash is stored");
});

Deno.test("cookie sessions: sign-in refuses an unlisted origin, a missing key and a key of the wrong size", async () => {
  const { signIn, sessions } = setup();
  assertEquals((await signIn(signInReq({ origin: "https://evil.example" }), {})).status, 403);
  assertEquals((await signIn(signInReq({}, null), {})).status, 400);
  assertEquals(
    (await signIn(signInReq({}, { alg: "mldsa65-ed25519", pub: enc("short") }), {})).status,
    400,
  );
  assertEquals((await signIn(signInReq({}, { alg: "ed25519", pub: pub(1) }), {})).status, 400);
  assertEquals(sessions().length, 0, "no session for a refused cookie sign-in");
  // Without the header the route works as before: no cookie.
  const plain = await signIn(signInReq({ "zen-session-mode": "" }, "omit"), {});
  assertEquals(plain.status, 201);
  assertEquals(plain.headers.get("set-cookie"), null);
});

Deno.test("cookie sessions: refresh rotates handle and cookie; the access handle dies at accessUntil", async () => {
  const { f, db, engine, signIn, refresh, sessions } = setup();
  const first = await signIn(signInReq(), {});
  const { sessionToken: t1 } = await first.json();
  const c1 = cookieOf(first)!;
  assert(await f.verifySession(t1));

  const res = await refresh.handler(refreshReq(c1, proof("kA")));
  assertEquals(res.status, 200);
  const body = await res.json();
  const c2 = cookieOf(res)!;
  assert(c2 && c2 !== c1);
  assert(body.sessionToken !== t1);
  assertEquals(body.objectId, sessions()[0].sub);
  assertEquals(await f.verifySession(t1), null, "the old handle stops working");

  // Past accessUntil the handle is no session; the cookie still renews it.
  // (A second facade on the same database: this one's cache keeps a verified handle up to 5 s, never past
  // accessUntil.)
  sessions()[0].accessUntil = Date.now() - 1;
  const replica = new EngineAuthFacade(cfg, db.crud, {
    fetch: engine.fetchFn,
    feature: engine.feature as never,
    log: () => {},
  });
  assertEquals(await replica.verifySession(body.sessionToken), null);
  const again = await refresh.handler(refreshReq(c2, proof("kA")));
  assertEquals(again.status, 200);
  assert(await f.verifySession((await again.json()).sessionToken));
});

Deno.test("cookie sessions: a refresh without a valid proof is refused and clears the cookie", async () => {
  const { signIn, refresh, sessions } = setup();
  const first = await signIn(signInReq(), {});
  const c1 = cookieOf(first)!;
  const bad = [
    refreshReq(c1, null),
    refreshReq(c1, proof("kB")), // another key
    refreshReq(c1, proof("kA", { htu: "/login" })),
    refreshReq(c1, proof("kA", { origin: "https://other.example" })),
    refreshReq(c1, proof("kA", { iat: Math.floor(Date.now() / 1000) - 600 })),
    refreshReq(c1, proof("kA").replace(/\.[^.]+$/, ".AAAA")), // bad signature
    refreshReq(null, proof("kA")),
  ];
  for (const [i, req] of bad.entries()) {
    const res = await refresh.handler(req);
    assertEquals(res.status, 400, `case ${i}`);
    assertEquals((await res.json()).code, 209);
    assert(res.headers.get("set-cookie")!.includes("Max-Age=0"), `case ${i} clears the cookie`);
  }
  assertEquals(
    (await refresh.handler(refreshReq(c1, proof("kA"), "https://evil.example"))).status,
    403,
  );
  assertEquals(sessions().length, 1, "a bad proof does not end the session");
  assertEquals((await refresh.handler(refreshReq(c1, proof("kA")))).status, 200);
});

Deno.test("cookie sessions: a proof is good once", async () => {
  const { signIn, refresh } = setup();
  const first = await signIn(signInReq(), {});
  const p = proof("kA");
  const r1 = await refresh.handler(refreshReq(cookieOf(first)!, p));
  assertEquals(r1.status, 200);
  assertEquals((await refresh.handler(refreshReq(cookieOf(r1)!, p))).status, 400);
});

Deno.test("cookie sessions: the previous cookie answers 409 within the grace, and later revokes the session", async () => {
  const { f, signIn, refresh, sessions } = setup();
  const first = await signIn(signInReq(), {});
  const c1 = cookieOf(first)!;
  const r1 = await refresh.handler(refreshReq(c1, proof("kA")));
  const { sessionToken } = await r1.json();

  const raced = await refresh.handler(refreshReq(c1, proof("kA")));
  assertEquals(raced.status, 409);
  assertEquals((await raced.json()).reason, "refresh_raced");
  assertEquals(sessions().length, 1);

  sessions()[0].cookiePrevUntil = Date.now() - 1;
  assertEquals((await refresh.handler(refreshReq(c1, proof("kA")))).status, 400);
  assertEquals(sessions().length, 0, "reuse of an old cookie revokes the session");
  assertEquals(await f.verifySession(sessionToken), null);
});

Deno.test("cookie sessions: logout ends the session and clears the cookie", async () => {
  const { signIn, logout, refresh, sessions } = setup();
  const first = await signIn(signInReq(), {});
  const c1 = cookieOf(first)!;
  const res = await logout.handler(
    new Request("http://localhost/session/logout", {
      method: "POST",
      headers: { origin: ORIGIN, cookie: `${COOKIE_NAME}=${c1}` },
    }),
  );
  assertEquals(res.status, 200);
  assert(res.headers.get("set-cookie")!.includes("Max-Age=0"));
  assertEquals(sessions().length, 0);
  assertEquals((await refresh.handler(refreshReq(c1, proof("kA")))).status, 400);
});

Deno.test("cookie sessions: refresh is refused while engine-auth's tokens are being refreshed (lease)", async () => {
  const { signIn, refresh, sessions } = setup();
  const first = await signIn(signInReq(), {});
  sessions()[0].leaseUntil = Date.now() + 30_000;
  assertEquals((await refresh.handler(refreshReq(cookieOf(first)!, proof("kA")))).status, 409);
});

Deno.test("cookie sessions: a proof another replica took is refused; without the database, 503", async () => {
  const shared = fakeDb() as never;
  const claim = async (jti: string, ttlSeconds: number) =>
    !!await claimDelivery(shared, "session.proof", jti, { ttlSeconds });
  const [a, b] = [setup(claim), setup(claim)];
  const p = proof("kA");
  const first = await a.signIn(signInReq(), {});
  assertEquals((await a.refresh.handler(refreshReq(cookieOf(first)!, p))).status, 200);
  const other = cookieOf(await b.signIn(signInReq(), {}))!;
  assertEquals((await b.refresh.handler(refreshReq(other, p))).status, 400);

  const down = setup(() => Promise.reject(new Error("no database")));
  const cookie = cookieOf(await down.signIn(signInReq(), {}))!;
  const res = await down.refresh.handler(refreshReq(cookie, proof("kA")));
  assertEquals(res.status, 503);
  assertEquals(res.headers.get("set-cookie"), null, "the session is kept");
});

Deno.test("cookie sessions: 501 when not configured", async () => {
  const db = memCrud();
  const engine = fakeEngine();
  const f = new EngineAuthFacade(cfg, db.crud, {
    fetch: engine.fetchFn,
    feature: engine.feature as never,
  });
  const [refresh] = cookieSessionRoutes({
    facade: () => f,
    signer: () => null,
    options: () => null,
  });
  assertEquals((await refresh.handler(refreshReq("x".repeat(43), proof("kA")))).status, 501);
});

Deno.test("cookie sessions: config, cookie and proof parsing", async () => {
  for (const bad of [[], ["http://app.example.com"], ["https://app.example.com/path"], ["nope"]]) {
    let threw = false;
    try {
      cookieSessionsOptions({ origins: bad });
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
  assertEquals([...cookieSessionsOptions({ origins: ["http://localhost:5173"] }).origins], [
    "http://localhost:5173",
  ]);
  let threw = false;
  try {
    cookieSessionsOptions({ origins: [ORIGIN], accessSeconds: 3600 });
  } catch {
    threw = true;
  }
  assert(threw);

  const v = "a".repeat(43);
  const req = (c: string) => new Request("http://x/", { headers: { cookie: c } });
  assertEquals(readRefreshCookie(req(`other=1; ${COOKIE_NAME}=${v}`)), v);
  assertEquals(readRefreshCookie(req(`${COOKIE_NAME}=short`)), null);
  assertEquals(readRefreshCookie(req("x=1")), null);

  assertEquals(parseProof(null), null);
  assertEquals(parseProof("a.b.c"), null);
  assertEquals(parseProof(`${enc("not json")}.AAAA`), null);
  assert(parseProof(proof("kA")));

  const r = new ProofReplay(1000);
  assert(r.claim("j", 0));
  assert(!r.claim("j", 500));
  assert(r.claim("j", 2000));
});

Deno.test("cookie sessions: CORS answers listed origins with credentials, others with *", () => {
  setCredentialedOrigins([ORIGIN]);
  try {
    const listed = corsHeadersFor(new Request("http://x/", { headers: { origin: ORIGIN } }));
    assertEquals(listed["Access-Control-Allow-Origin"], ORIGIN);
    assertEquals(listed["Access-Control-Allow-Credentials"], "true");
    assertEquals(listed["Vary"], "Origin");
    assert(listed["Access-Control-Allow-Headers"].includes("Zen-Session-Proof"));
    const other = corsHeadersFor(
      new Request("http://x/", { headers: { origin: "https://evil.example" } }),
    );
    assertEquals(other["Access-Control-Allow-Origin"], "*");
    assertEquals(other["Access-Control-Allow-Credentials"], undefined);
  } finally {
    setCredentialedOrigins([]);
  }
  const off = corsHeadersFor(new Request("http://x/", { headers: { origin: ORIGIN } }));
  assertEquals(off["Access-Control-Allow-Origin"], "*");
  assertEquals(off["Vary"], undefined);
});
