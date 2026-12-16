/**
 * Social sign-in with Parse's `authData` and passkeys, on top of engine-auth, without the real engine: fetch, the
 * token verifier and the account socket are fakes. Covers `POST /users` with `authData` (engine-auth's
 * `/api/login/social`), `PUT /users/:objectId` linking and unlinking through the CRUD, `GET /account/socials`, the
 * passkey routes (`/account/passkeys…`, `/login/passkey…`, a passkey as the second factor of `/login/mfa`), the MFA
 * policy after these sign-ins, and the 501 answers when engine-auth lacks a capability. The real engine-auth 0.2.3 is
 * exercised by tests/integration/engine-auth-identities.test.ts.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  type AuthCrud,
  EngineAuthFacade,
  passedMfa,
  userRoutes,
} from "../../src/traits/auth/engine-auth.ts";
import {
  AccountIdentities,
  proofOf,
  socialProviderList,
} from "../../src/traits/auth/account-identities.ts";
import {
  AccountApiError,
  type EngineAuthStatus,
  EngineCapabilities,
  type IdentitiesApi,
  missingCapabilities,
  reportEngineAuthStatus,
} from "../../src/traits/auth/account-client.ts";
import { MfaPolicy } from "../../src/traits/auth/mfa-policy.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import { ZenithError } from "../../src/core/errors.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";
import { cloudStub, queryDb, schemaOf } from "./_query_db.ts";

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

// engine-auth's signing key and JWKS, for the ID tokens Zenith verifies itself (ES256).
const idKey = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
  "sign",
  "verify",
]);
const JWKS = {
  keys: [{ ...(await crypto.subtle.exportKey("jwk", idKey.publicKey)), kid: "k1", alg: "ES256" }],
};
const enc = (o: Row) => b64u(JSON.stringify(o));
async function signedIdToken(claims: Row): Promise<string> {
  const head = `${enc({ alg: "ES256", kid: "k1", typ: "JWT" })}.${
    enc({ iss: "https://auth.test", aud: "zenith", exp: soon(), ...claims })
  }`;
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      idKey.privateKey,
      new TextEncoder().encode(head),
    ),
  );
  return `${head}.${b64u(String.fromCharCode(...sig))}`;
}
const ID_TOKEN = await signedIdToken({ sub: "u1", email: "Ana@Example.com", email_verified: true });

const tokens = (amr: string[], extra: Row = {}) => ({
  access_token: jwt({ sub: "u1", exp: soon(), amr, sid: "sid-1" }),
  refresh_token: "rt-1",
  token_type: "Bearer",
  expires_in: 900,
  id_token: ID_TOKEN,
  ...extra,
});

type Call = { path: string; body: Row | null; form: Row | null };

function fakeEngine() {
  const calls: Call[] = [];
  const answers: Record<string, (body: Row | null) => Response> = {
    "/.well-known/jwks.json": () => Response.json(JWKS),
    "/api/login/social": () => Response.json({ ...tokens(["ext"]), created: true }),
    "/api/passkeys/login/options": () =>
      Response.json({ ceremony: "zrt_c", options: { challenge: "ch", allowCredentials: [] } }),
    "/api/passkeys/login": () => Response.json(tokens(["hwk", "user", "mfa"])),
    "/api/login/mfa/webauthn/options": () =>
      Response.json({ ceremony: "zrt_m", options: { challenge: "c2" } }),
    "/api/login/mfa": () => Response.json(tokens(["pwd", "hwk", "user", "mfa"])),
    "/oauth/revoke": () => Response.json({}),
  };
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    let body: Row | null = null;
    let form: Row | null = null;
    if (typeof init?.body === "string") body = JSON.parse(init.body);
    if (init?.body instanceof URLSearchParams) form = Object.fromEntries(init.body);
    calls.push({ path, body, form });
    const a = answers[path];
    return a ? a(body) : new Response("not found", { status: 404 });
  }) as typeof fetch;
  const feature = {
    call: <T>(_op: string, args: { token: string }) => {
      const c = JSON.parse(atob(args.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
      return ({
        sub: c.sub,
        sid: c.sid,
        amr: c.amr,
        groups: [],
        scope: "",
        client_id: "zenith",
      }) as T;
    },
  };
  return { calls, answers, fetchFn, feature };
}

/** The account socket's identity and passkey operations, recorded. */
function fakeSocket() {
  const calls: { op: string; p: Row }[] = [];
  const refusals: Record<string, AccountApiError> = {};
  const identities: Row[] = [{ provider: "google", subject: "g-1", email: "ana@example.com" }];
  const rec = <T>(op: string, p: Row, out: T): Promise<T> => {
    calls.push({ op, p });
    if (refusals[op]) return Promise.reject(refusals[op]);
    return Promise.resolve(out);
  };
  let status: EngineAuthStatus = {
    version: "0.2.3",
    capabilities: ["tokens", "passwords", "oidc", "passkeys"],
    providers: [
      { id: "google", type: "oidc" },
      { id: "github", type: "oauth2" },
      { id: "corp", type: "ldap" },
    ],
  };
  const api: IdentitiesApi = {
    socials: (p) => rec("socials", p, { identities: identities as never }),
    linkSocial: (p) =>
      rec("linkSocial", p, {
        identity: { provider: p.provider, subject: p.provider === "github" ? "4242" : "g-1" },
      }),
    unlinkSocial: (p) => rec("unlinkSocial", p, { ok: true }),
    passkeyRegisterOptions: (p) =>
      rec("passkeyRegisterOptions", p, { ceremony: "zrt_r", options: { challenge: "x" } }),
    passkeyRegisterVerify: (p) =>
      rec("passkeyRegisterVerify", p, {
        passkey: { id: "pk-1", credentialId: "cred", name: p.name ?? "Passkey", createdAt: 1 },
      }),
    passkeys: (p) =>
      rec("passkeys", p, {
        passkeys: [{ id: "pk-1", credentialId: "cred", name: "Laptop", createdAt: 1 }],
      }),
    passkeyRename: (p) => rec("passkeyRename", p, { ok: true }),
    passkeyDelete: (p) => rec("passkeyDelete", p, { ok: true }),
    engineStatus: () => Promise.resolve(status),
  };
  return {
    api,
    calls,
    refusals,
    identities,
    setStatus: (s: EngineAuthStatus) => status = s,
  };
}

const cfg = {
  issuer: "https://auth.test",
  clientId: "zenith",
  audience: "https://api.test",
  sessionKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
};

function setup(o: { social?: string[]; passkeys?: boolean; off?: boolean } = {}) {
  const db = memCrud();
  const engine = fakeEngine();
  const socket = fakeSocket();
  const f = new EngineAuthFacade(cfg, db.crud, {
    fetch: engine.fetchFn,
    feature: engine.feature as never,
    log: () => {},
  });
  // A fresh status on every request: the tests change it between calls.
  const ids = o.off ? null : new AccountIdentities({
    api: socket.api,
    capabilities: new EngineCapabilities(socket.api, 0),
    social: o.social ?? ["google", "github"],
    passkeys: o.passkeys ?? true,
    log: () => {},
  });
  const routes = userRoutes(
    () => f,
    () => null,
    () => null,
    () => null,
    () => null,
    () => ids,
  );
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const template = path.replace(
      /^\/account\/passkeys\/(?!register)[^/]+$/,
      "/account/passkeys/:id",
    );
    const r = routes.find((x) => x.method === method && x.path === template)!;
    assert(r, `${method} ${path}`);
    const res = await r.handler(
      new Request(`http://z${path}`, {
        method,
        headers: token ? { "x-parse-session-token": token } : {},
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      {
        sessionToken: token,
        clientIp: "203.0.113.9",
        clientIpSource: "socket",
        params: template !== path ? { id: decodeURIComponent(path.split("/").pop()!) } : {},
      } as never,
    );
    return { status: res.status, body: await res.json() };
  };
  return { f, db, engine, socket, ids, routes, call };
}

const googleAuthData = { google: { id: "g-1", id_token: "eyJ.a.b", nonce: "n-1" } };

Deno.test("social: POST /users with authData signs in through /api/login/social; 201 when created, 200 after", async () => {
  const { db, engine, socket, call } = setup();
  const first = await call("POST", "/users", { authData: googleAuthData });
  assertEquals(first.status, 201, JSON.stringify(first.body));
  assert(first.body.sessionToken.startsWith("r:"));
  assertEquals(first.body.objectId, "u1");
  assertEquals(first.body.email, "ana@example.com", "seeded from engine-auth's ID token");
  assertEquals(first.body.authData, undefined);
  const sent = engine.calls.find((c) => c.path === "/api/login/social")!;
  assertEquals(sent.body, {
    clientId: "zenith",
    audience: ["https://api.test"],
    provider: "google",
    idToken: "eyJ.a.b",
    nonce: "n-1",
  });
  assertEquals(db.tables._User[0].emailVerified, true);
  const s = db.tables._Session[0];
  assertEquals([s.createdWith.authProvider, s.mfa], ["google", false]);
  // Parse's id is checked against the identity engine-auth signed in with.
  assertEquals(socket.calls.map((c) => c.op), ["socials"]);
  assertEquals(socket.calls[0].p, { userId: "u1" });

  engine.answers["/api/login/social"] = () => Response.json({ ...tokens(["ext"]), created: false });
  const again = await call("POST", "/users", { authData: googleAuthData });
  assertEquals(again.status, 200);
  assertEquals(db.tables._User.length, 1);

  // GitHub (oauth2): the authorization code, never an access token.
  engine.answers["/api/login/social"] = () => Response.json(tokens(["ext"]));
  socket.identities.push({ provider: "github", subject: "4242" });
  await call("POST", "/users", {
    authData: {
      github: { id: 4242, code: "c-1", redirect_uri: "https://app/cb", code_verifier: "v" },
    },
  });
  assertEquals(
    engine.calls.filter((c) => c.path === "/api/login/social").at(-1)!.body!.code,
    "c-1",
  );
  // An access token is refused, before engine-auth, while engine/status does not say the provider accepts one (it
  // could not tell which app a GitHub token was issued to), and a non-JWT `token` is not an ID token.
  const n = engine.calls.length;
  for (
    const ad of [
      { github: { id: "4242", access_token: "gho_x" } },
      { google: { id: "g-1", access_token: "ya29.x" } },
      { google: { id: "a", token: "opaque" } },
      { google: { id: "g-1", id_token: "not-a-jwt" } },
    ]
  ) {
    const r = await call("POST", "/users", { authData: ad });
    assertEquals([r.status, r.body.code], [404, 101], JSON.stringify(ad));
  }
  assertEquals(engine.calls.length, n);
});

Deno.test("social: the profile is seeded only from an ID token whose signature Zenith verifies, for the same subject", async () => {
  const { db, engine, call } = setup();
  // A forged signature: nothing seeded.
  const t = tokens(["ext"], {
    id_token: jwt({ sub: "u1", email: "eve@example.com", email_verified: true }),
  });
  engine.answers["/api/login/social"] = () => Response.json({ ...t, created: true });
  const r = await call("POST", "/users", { authData: googleAuthData });
  assertEquals(r.status, 201, JSON.stringify(r.body));
  assertEquals(db.tables._User[0].email, undefined, "nothing seeded from an unverified ID token");
  // Another subject's ID token: nothing seeded either.
  const other = setup();
  const foreign = await signedIdToken({
    sub: "u2",
    email: "eve@example.com",
    email_verified: true,
  });
  other.engine.answers["/api/login/social"] = () =>
    Response.json({ ...tokens(["ext"], { id_token: foreign }), created: true });
  assertEquals((await other.call("POST", "/users", { authData: googleAuthData })).status, 201);
  assertEquals(other.db.tables._User[0].email, undefined);
});

Deno.test("errors: an engine-auth code Zenith does not map never shows engine-auth's description", async () => {
  const { engine, call } = setup();
  engine.answers["/api/login/social"] = () =>
    Response.json({ error: "weird_state", error_description: "internal detail 42" }, {
      status: 409,
    });
  const r = await call("POST", "/users", { authData: googleAuthData });
  assertEquals(r.body, { code: 1, error: "The authentication service refused the request." });
});

Deno.test("passkeys: a passkey alone is a second factor only with user verification (amr hwk + user)", async () => {
  assertEquals(passedMfa(["hwk", "user", "mfa"]), true);
  assertEquals(passedMfa(["hwk", "mfa"]), false, "a key without user verification is one factor");
  assertEquals(passedMfa(["pwd", "hwk", "mfa"]), true, "after a password, the key is the second");
  assertEquals(passedMfa(["pwd", "hwk", "user", "mfa"]), true);
  assertEquals(passedMfa(["ext", "hwk", "mfa"]), true);
  assertEquals(passedMfa(["pwd", "otp"]), true);
  assertEquals(passedMfa(["pwd"]), false);
  assertEquals(passedMfa(["ext"]), false);
  assertEquals(passedMfa(undefined), false);

  const { f, db, engine, call } = setup();
  engine.answers["/api/passkeys/login"] = () => Response.json(tokens(["hwk", "mfa"]));
  f.setMfaPolicy(new MfaPolicy({ enabled: true, requiredUsers: ["u1"] }, async () => []));
  const r = await call("POST", "/login/passkey", { ceremony: "zrt_c", response: { id: "c" } });
  assertEquals([r.status, r.body.mfaSetupRequired], [200, true]);
  assertEquals(db.tables._Session[0].mfa, false);
});

Deno.test("passkeys: account state and user verification fold into the same 101; the server's own errors do not", async () => {
  const { engine, call } = setup();
  const answer = (status: number, error: string) => () =>
    Response.json({ error, error_description: `about ${error}` }, { status });
  for (
    const [st, error] of [[401, "uv_required"], [403, "account_locked"], [400, "something_new"], [
      409,
      "x",
    ]] as const
  ) {
    engine.answers["/api/passkeys/login"] = answer(st, error);
    const r = await call("POST", "/login/passkey", { ceremony: "zrt_c", response: { id: "c" } });
    assertEquals(
      [r.status, r.body],
      [404, { code: 101, error: "The passkey was not accepted." }],
      error,
    );
  }
  engine.answers["/api/passkeys/login"] = answer(429, "rate_limited");
  assertEquals((await call("POST", "/login/passkey", { ceremony: "c", response: {} })).status, 429);
  engine.answers["/api/passkeys/login"] = answer(500, "boom");
  assertEquals((await call("POST", "/login/passkey", { ceremony: "c", response: {} })).status, 502);
});

Deno.test("reauth: registering a passkey needs a recent sign-in; a handoff keeps its parent's moment", async () => {
  const { db, socket, call } = setup();
  const { body: { sessionToken } } = await call("POST", "/login/passkey", {
    ceremony: "zrt_c",
    response: { id: "c" },
  });
  assert(typeof db.tables._Session[0].authAt === "number");
  assertEquals(
    (await call("POST", "/account/passkeys/register/options", {}, sessionToken)).status,
    200,
  );
  db.tables._Session[0].authAt = Date.now() - 601_000;
  for (
    const [p, b] of [
      ["/account/passkeys/register/options", {}],
      ["/account/passkeys/register/verify", { ceremony: "zrt_r", response: { id: "n" } }],
    ] as const
  ) {
    const r = await call("POST", p, b, sessionToken);
    assertEquals([r.status, r.body.code, r.body.reason], [403, 210, "reauth_required"], p);
  }
  // Reading and deleting do not need it.
  assertEquals((await call("GET", "/account/passkeys", undefined, sessionToken)).status, 200);
  assertEquals(socket.calls.filter((c) => c.op === "passkeyRegisterOptions").length, 1);
  // A session from before authAt existed is never recent.
  delete db.tables._Session[0].authAt;
  assertEquals(
    (await call("POST", "/account/passkeys/register/options", {}, sessionToken)).status,
    403,
  );
  assertThrows(
    () => new EngineAuthFacade({ ...cfg, reauthWindowSeconds: 5 }, memCrud().crud),
    Error,
    "reauthWindowSeconds",
  );
});

Deno.test("social: an authData.id that is not the identity's is refused and engine-auth's session revoked", async () => {
  const { db, engine, call } = setup();
  const r = await call("POST", "/users", {
    authData: { google: { id: "someone-else", id_token: "eyJ.a.b", nonce: "n" } },
  });
  assertEquals([r.status, r.body.code], [404, 101]);
  assertEquals(db.tables._Session ?? [], []);
  const revoked = engine.calls.find((c) => c.path === "/oauth/revoke")!;
  assertEquals(revoked.form, { token: "rt-1", token_type_hint: "refresh_token" });
});

Deno.test("social: refusals keep Parse's codes and never reach engine-auth when Zenith can tell", async () => {
  const { engine, socket, call } = setup();
  const before = engine.calls.length;
  const cases: [unknown, number, number][] = [
    [{ authData: { anonymous: { id: "x" } } }, 400, 252],
    [{ authData: { facebook: { id: "1", access_token: "t" } } }, 400, 252],
    [{ authData: { google: { id: "1" } } }, 404, 101],
    [{ authData: { google: "token" } }, 404, 101],
    [{ authData: { google: googleAuthData.google, github: { access_token: "t" } } }, 400, 142],
    [{ authData: googleAuthData, password: "x" }, 400, 142],
  ];
  for (const [body, status, code] of cases) {
    const r = await call("POST", "/users", body);
    assertEquals([r.status, r.body.code], [status, code], JSON.stringify(body));
  }
  assertEquals(engine.calls.length, before, "none reached engine-auth");

  // engine-auth's own refusals.
  const answer = (status: number, error: string) => () =>
    Response.json({ error, error_description: `engine says ${error}` }, { status });
  const table: [number, string, number, number][] = [
    [401, "bad_token", 404, 101],
    [400, "email_required", 400, 204],
    [409, "email_taken", 400, 203],
    [404, "provider_unknown", 400, 252],
    [429, "rate_limited", 429, 155],
    // engine-auth 0.3.1: the provider is down or answered 5xx.
    [502, "upstream_unavailable", 502, 100],
  ];
  for (const [st, error, status, code] of table) {
    engine.answers["/api/login/social"] = answer(st, error);
    const r = await call("POST", "/users", { authData: googleAuthData });
    assertEquals([r.status, r.body.code], [status, code], error);
  }

  // The provider's URL in engine-auth's description never reaches the client.
  engine.answers["/api/login/social"] = answer(502, "upstream_unavailable");
  const down = await call("POST", "/users", { authData: googleAuthData });
  assertEquals(down.body.error, "The sign-in provider is unavailable; try again later.");

  // A provider Zenith lists but engine-auth lacks: 501, never sent.
  socket.setStatus({
    capabilities: ["tokens", "oidc"],
    providers: [{ id: "github", type: "oauth2" }],
  });
  const n = engine.calls.length;
  const missing = await call("POST", "/users", { authData: googleAuthData });
  assertEquals([missing.status, missing.body.code], [501, -1]);
  assertEquals(engine.calls.length, n);
});

Deno.test("social: an access token reaches engine-auth only for a provider whose engine/status accepts it", async () => {
  const { engine, socket, call } = setup();
  engine.answers["/api/login/social"] = () => Response.json(tokens(["ext"]));
  socket.identities.push({ provider: "github", subject: "4242" });
  const byToken = { github: { id: "4242", access_token: "gho_x" } };
  const sent = () => engine.calls.filter((c) => c.path === "/api/login/social").length;
  // engine-auth 0.3.1 with tokenCheck on github: the token goes as `accessToken`.
  socket.setStatus({
    version: "0.3.1",
    capabilities: ["tokens", "oidc"],
    providers: [
      { id: "google", type: "oidc", accepts: ["idToken", "code"] },
      { id: "github", type: "oauth2", accepts: ["code", "accessToken"] },
    ],
  });
  const ok = await call("POST", "/users", { authData: byToken });
  assertEquals(ok.status, 200, JSON.stringify(ok.body));
  const body = engine.calls.filter((c) => c.path === "/api/login/social").at(-1)!.body!;
  assertEquals([body.provider, body.accessToken, body.code], ["github", "gho_x", undefined]);
  // Google (oidc) does not accept one; nor github without tokenCheck, nor an engine-auth that does not say.
  for (
    const [status, ad] of [
      [{ providers: [{ id: "google", type: "oidc", accepts: ["idToken", "code"] }] }, {
        google: { id: "g-1", access_token: "ya29.x" },
      }],
      [{ providers: [{ id: "github", type: "oauth2", accepts: ["code"] }] }, byToken],
      [{ providers: [{ id: "github", type: "oauth2" }] }, byToken],
      [null, byToken], // engine/status unknown
    ] as const
  ) {
    socket.setStatus(
      (status && { capabilities: ["tokens", "oidc"], ...status }) as EngineAuthStatus,
    );
    const n = sent();
    const r = await call("POST", "/users", { authData: ad });
    assertEquals([r.status, r.body.code], [404, 101], JSON.stringify(status));
    assertEquals(sent(), n, "refused before engine-auth");
  }
});

Deno.test("social: off (no engineAuth.social) answers 252 to authData, as Parse with the provider off", async () => {
  for (const o of [{ off: true }, { social: [] as string[] }]) {
    const { engine, call } = setup(o);
    const r = await call("POST", "/users", { authData: googleAuthData });
    assertEquals([r.status, r.body.code], [400, 252], JSON.stringify(o));
    assertEquals(engine.calls.some((c) => c.path === "/api/login/social"), false);
  }
});

Deno.test("social: an account with TOTP answers 401 (210) with the mfaToken; the MFA policy applies after", async () => {
  const { f, db, engine, call } = setup();
  engine.answers["/api/login/social"] = () =>
    Response.json({
      error: "mfa_required",
      error_description: "two-step",
      mfa_token: "zmt_s",
      expires_in: 300,
      methods: ["totp", "webauthn", "recovery"],
    }, { status: 403 });
  const r = await call("POST", "/users", { authData: googleAuthData });
  assertEquals([r.status, r.body.code, r.body.mfaToken], [401, 210, "zmt_s"]);
  assertEquals(r.body.methods, ["totp", "webauthn", "recovery"]);
  assertEquals(db.tables._Session ?? [], []);

  // A social sign-in without a second factor, for a user the policy requires it of: restricted like /login.
  engine.answers["/api/login/social"] = () => Response.json(tokens(["ext"]));
  f.setMfaPolicy(new MfaPolicy({ enabled: true, requiredUsers: ["u1"] }, async () => []));
  const held = await call("POST", "/users", { authData: googleAuthData });
  assertEquals([held.status, held.body.mfaSetupRequired], [200, true]);
  assertEquals(db.tables._Session[0].mfa, false);
  // A passkey sign-in is a second factor (`amr` has `mfa`): not held back.
  const pk = await call("POST", "/login/passkey", { ceremony: "zrt_c", response: { id: "c" } });
  assertEquals([pk.status, pk.body.mfaSetupRequired], [200, undefined]);
  assertEquals(db.tables._Session[1].mfa, true);
});

Deno.test("passkeys: passwordless options never name an account; one answer for every refused passkey", async () => {
  const { db, engine, call } = setup();
  const o = await call("POST", "/login/passkey/options", { username: "ana@example.com" });
  assertEquals(o.status, 200);
  assertEquals(o.body, { ceremony: "zrt_c", options: { challenge: "ch", allowCredentials: [] } });
  assertEquals(
    engine.calls.find((c) => c.path === "/api/passkeys/login/options")!.body,
    { clientId: "zenith" },
    "no login is sent, whatever the body says",
  );

  const ok = await call("POST", "/login/passkey", { ceremony: "zrt_c", response: { id: "c" } });
  assertEquals(ok.status, 200, JSON.stringify(ok.body));
  assert(ok.body.sessionToken.startsWith("r:"));
  assertEquals(db.tables._Session[0].createdWith.authProvider, "passkey");
  assertEquals(
    engine.calls.find((c) => c.path === "/api/passkeys/login")!.body,
    {
      clientId: "zenith",
      audience: ["https://api.test"],
      ceremony: "zrt_c",
      response: { id: "c" },
    },
  );

  const bodies = new Set<string>();
  for (
    const error of ["invalid_credentials", "unknown_credential", "account_disabled", "unauthorized"]
  ) {
    engine.answers["/api/passkeys/login"] = () =>
      Response.json({ error, error_description: `about ${error}` }, { status: 401 });
    const r = await call("POST", "/login/passkey", { ceremony: "zrt_c", response: { id: "c" } });
    assertEquals(r.status, 404, error);
    bodies.add(JSON.stringify(r.body));
  }
  assertEquals([...bodies], [
    JSON.stringify({ code: 101, error: "The passkey was not accepted." }),
  ]);

  engine.answers["/api/passkeys/login"] = () =>
    Response.json({ error: "ceremony_expired", error_description: "Start again." }, {
      status: 400,
    });
  const exp = await call("POST", "/login/passkey", { ceremony: "zrt_c", response: { id: "c" } });
  assertEquals([exp.status, exp.body.code, exp.body.reason], [400, 142, "ceremony_expired"]);

  const n = engine.calls.length;
  for (const bad of [{}, { ceremony: "x" }, { ceremony: "x", response: "s" }, { response: {} }]) {
    assertEquals((await call("POST", "/login/passkey", bad)).body.code, 142, JSON.stringify(bad));
  }
  assertEquals(engine.calls.length, n, "malformed bodies never reach engine-auth");
});

Deno.test("passkeys: the second factor of /login/mfa, with its own options", async () => {
  const { db, engine, call } = setup();
  const o = await call("POST", "/login/mfa/webauthn/options", { mfaToken: "zmt_s" });
  assertEquals(o.body, { ceremony: "zrt_m", options: { challenge: "c2" } });
  assertEquals(
    engine.calls.find((c) => c.path === "/api/login/mfa/webauthn/options")!.body,
    { clientId: "zenith", mfaToken: "zmt_s" },
  );
  assertEquals((await call("POST", "/login/mfa/webauthn/options", {})).body.code, 142);
  const r = await call("POST", "/login/mfa", {
    mfaToken: "zmt_s",
    webauthn: { ceremony: "zrt_m", response: { id: "c" } },
  });
  assertEquals(r.status, 200, JSON.stringify(r.body));
  assertEquals(
    engine.calls.find((c) => c.path === "/api/login/mfa")!.body,
    {
      clientId: "zenith",
      mfaToken: "zmt_s",
      webauthn: { ceremony: "zrt_m", response: { id: "c" } },
    },
  );
  assertEquals(db.tables._Session[0].mfa, true);
});

Deno.test("passkeys: off, or an engine-auth without them, answers 501 everywhere and sends nothing", async () => {
  for (const o of [{ off: true }, { passkeys: false }]) {
    const { engine, call } = setup(o);
    const n = engine.calls.length;
    for (
      const [m, p, b] of [
        ["POST", "/login/passkey/options", {}],
        ["POST", "/login/passkey", { ceremony: "c", response: {} }],
        ["POST", "/login/mfa/webauthn/options", { mfaToken: "t" }],
        ["POST", "/login/mfa", { mfaToken: "t", webauthn: { ceremony: "c", response: {} } }],
      ] as const
    ) {
      const r = await call(m, p, b);
      assertEquals(r.status, 501, `${JSON.stringify(o)} ${p}`);
    }
    assertEquals(engine.calls.length, n);
  }
  const { socket, call, engine } = setup();
  socket.setStatus({ capabilities: ["tokens", "passwords"] });
  const r = await call("POST", "/login/passkey/options", {});
  assertEquals([r.status, r.body.code], [501, -1]);
  assert(/offers no passkeys/.test(r.body.error));
  assertEquals(engine.calls.length, 0);
  // engine-auth before 0.2.0 (no capabilities) or unreachable: it answers for itself.
  socket.setStatus({ version: "0.1.17" });
  assertEquals((await call("POST", "/login/passkey/options", {})).status, 200);
});

Deno.test("passkeys: the signed-in user's own passkeys, through the socket with the session's user id", async () => {
  const { db, socket, call } = setup();
  const { body: { sessionToken } } = await call("POST", "/login/passkey", {
    ceremony: "zrt_c",
    response: { id: "c" },
  });
  const list = await call("GET", "/account/passkeys", undefined, sessionToken);
  assertEquals(list.body.results[0].name, "Laptop");
  assertEquals(list.body.results[0].createdAt, "1970-01-01T00:00:01.000Z");
  const opts = await call("POST", "/account/passkeys/register/options", {}, sessionToken);
  assertEquals(opts.body, { ceremony: "zrt_r", options: { challenge: "x" } });
  const ver = await call(
    "POST",
    "/account/passkeys/register/verify",
    { ceremony: "zrt_r", response: { id: "n" }, name: "  Phone ", userId: "u2" },
    sessionToken,
  );
  assertEquals(ver.body.passkey.name, "Phone");
  assertEquals(
    (await call("PUT", "/account/passkeys/pk-1", { name: "Work" }, sessionToken)).body,
    { ok: true },
  );
  assertEquals((await call("DELETE", "/account/passkeys/pk-1", undefined, sessionToken)).body, {
    ok: true,
  });
  for (const c of socket.calls) assertEquals(c.p.userId, "u1", c.op);
  assertEquals(socket.calls.map((c) => c.op), [
    "passkeys",
    "passkeyRegisterOptions",
    "passkeyRegisterVerify",
    "passkeyRename",
    "passkeyDelete",
  ]);

  // Refusals.
  assertEquals(
    (await call("PUT", "/account/passkeys/pk-1", { name: "" }, sessionToken)).body.code,
    142,
  );
  assertEquals(
    (await call("PUT", "/account/passkeys/a%20b", { name: "x" }, sessionToken)).body.code,
    142,
  );
  socket.refusals.passkeyDelete = new AccountApiError("last_factor", "the only way in");
  const last = await call("DELETE", "/account/passkeys/pk-1", undefined, sessionToken);
  assertEquals([last.status, last.body.code], [403, 119]);
  socket.refusals.passkeyRename = new AccountApiError("not_found", "No such passkey.");
  const other = await call("PUT", "/account/passkeys/pk-9", { name: "x" }, sessionToken);
  assertEquals([other.status, other.body.code], [404, 101]);
  socket.refusals.passkeyRegisterVerify = new AccountApiError("ceremony_expired", "again");
  const exp = await call(
    "POST",
    "/account/passkeys/register/verify",
    { ceremony: "zrt_r", response: { id: "n" } },
    sessionToken,
  );
  assertEquals([exp.status, exp.body.reason], [400, "ceremony_expired"]);

  // No session, a bearer, a session limited to a micro-app.
  assertEquals((await call("GET", "/account/passkeys")).body.code, 209);
  assertEquals(
    (await call("GET", "/account/passkeys", undefined, jwt({ sub: "u1" }))).body.code,
    209,
  );
  // A fresh session (the facade caches a verified one for 5 s) limited to a micro-app.
  const { body: fresh } = await call("POST", "/login/passkey", { ceremony: "c", response: {} });
  db.tables._Session.at(-1)!.app = "panel";
  const scoped = await call("GET", "/account/passkeys", undefined, fresh.sessionToken);
  assertEquals([scoped.status, scoped.body.code], [403, 119]);
});

Deno.test("social: GET /account/socials lists the caller's identities with Parse's id", async () => {
  const { socket, call } = setup();
  const { body: { sessionToken } } = await call("POST", "/users", { authData: googleAuthData });
  const r = await call("GET", "/account/socials", undefined, sessionToken);
  assertEquals(r.body, {
    results: [{
      provider: "google",
      id: "g-1",
      email: "ana@example.com",
      linked: false,
      createdAt: null,
    }],
  });
  assertEquals(socket.calls.at(-1)!.p, { userId: "u1" });
  const off = setup({ social: [] });
  const { body: s2 } = await off.call("POST", "/login/passkey", { ceremony: "c", response: {} });
  assertEquals((await off.call("GET", "/account/socials", undefined, s2.sessionToken)).status, 501);
});

// ─── PUT /users/:objectId with authData, through the CRUD ────────────────────

function crudSetup(
  linkAuthData?: (t: string, id: string, a: unknown) => Promise<void>,
  checkAuthData?: (t: string, id: string, a: unknown) => Promise<void>,
) {
  const db = queryDb({
    _User: [
      { objectId: "u1", username: "ana", nickname: "a", authData: { google: { id: "old" } } },
      { objectId: "u2", username: "bob" },
    ],
  });
  const traits: Row = { db, schema: schemaOf({}), cloud: cloudStub() };
  if (linkAuthData) {
    traits["user-manager"] = { linkAuthData, ...(checkAuthData ? { checkAuthData } : {}) };
  }
  const caps = (RestCrudTrait as any).create({ traits });
  const router = new ZenithRouter();
  for (const r of caps["crud-routes"]) router.on(r.method, r.path, r.handler, r.access, r.scope);
  const dispatch = router.dispatch();
  const call = async (ctx: ZenithRequestContext, method: string, path: string, body?: unknown) => {
    const res = await dispatch(
      new Request(`http://api.test${path}`, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      ctx,
    ).catch((e) => {
      if (!(e instanceof ZenithError)) throw e;
      return Response.json(e.toJSON(), { status: e.httpStatus });
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { db, call };
}

const userCtx = (uid: string): ZenithRequestContext => ({
  appId: "a",
  sessionToken: "r:" + "a".repeat(64),
  auth: { userId: uid, roles: [], via: "session" },
} as unknown as ZenithRequestContext);

Deno.test("own _User: authData links or unlinks through the user manager, never stored; others are 404", async () => {
  const seen: { token: string; id: string; authData: unknown }[] = [];
  const { db, call } = crudSetup(async (token, id, authData) => {
    seen.push({ token, id, authData });
  });
  const link = { google: { id: "g-1", id_token: "eyJ.a.b" }, github: null };
  const r = await call(userCtx("u1"), "PUT", "/users/u1", { authData: link, nickname: "b" });
  assertEquals(r.status, 200, JSON.stringify(r.body));
  assertEquals(seen, [{ token: "r:" + "a".repeat(64), id: "u1", authData: link }]);
  assertEquals(db.rows._User[0].authData, { google: { id: "old" } }, "the profile keeps no token");
  assertEquals(db.rows._User[0].nickname, "b");
  assertEquals(r.body.authData, undefined);

  // Somebody else's profile: 404 before anything is linked.
  assertEquals((await call(userCtx("u1"), "PUT", "/users/u2", { authData: link })).status, 404);
  assertEquals(seen.length, 1);
  // The value the profile happens to hold is not a reason to skip: Zenith never stores authData, so it is a request.
  await call(userCtx("u1"), "PUT", "/users/u1", { authData: { google: { id: "old" } } });
  assertEquals(seen.length, 2);
  // Another protected field in the same write: refused before linking.
  const mixed = await call(userCtx("u1"), "PUT", "/users/u1", {
    authData: link,
    emailVerified: true,
  });
  assertEquals([mixed.status, mixed.body.code], [403, 119]);
  assertEquals(seen.length, 2);
});

Deno.test("own _User: the link runs after beforeSave and the write; a refused check saves nothing", async () => {
  const order: string[] = [];
  let checkFails = false;
  const { db, call } = crudSetup(async () => {
    order.push(`link:${db.rows._User[0].nickname}`);
  }, async () => {
    order.push("check");
    if (checkFails) throw new ZenithError(210 as never, "Sign in again", 403);
  });
  const r = await call(userCtx("u1"), "PUT", "/users/u1", {
    authData: googleAuthData,
    nickname: "z",
  });
  assertEquals(r.status, 200, JSON.stringify(r.body));
  assertEquals(order, ["check", "link:z"], "checked first, linked once the profile is written");
  checkFails = true;
  const refused = await call(userCtx("u1"), "PUT", "/users/u1", {
    authData: googleAuthData,
    nickname: "y",
  });
  assertEquals([refused.status, refused.body.code], [403, 210]);
  assertEquals(db.rows._User[0].nickname, "z", "nothing saved");
  assertEquals(order.length, 3);
});

Deno.test("own _User: a refusal of the user manager keeps its Parse code; without one authData stays 119", async () => {
  const { call } = crudSetup(() => {
    throw new ZenithError(208 as never, "this auth is already used", 400);
  });
  const r = await call(userCtx("u1"), "PUT", "/users/u1", { authData: googleAuthData });
  assertEquals([r.status, r.body.code], [400, 208]);
  const none = crudSetup();
  const n = await none.call(userCtx("u1"), "PUT", "/users/u1", { authData: googleAuthData });
  assertEquals([n.status, n.body.code], [403, 119]);
});

Deno.test("user manager: linking needs the owner's Parse session; unlinking sends null; ids are checked", async () => {
  const { f, socket, call } = setup();
  const { body: { sessionToken } } = await call("POST", "/users", { authData: googleAuthData });
  const notices: string[] = [];
  const ids = new AccountIdentities({
    api: socket.api,
    capabilities: new EngineCapabilities(socket.api, 0),
    social: ["google", "github"],
    passkeys: true,
    notify: async (userId, what) => void notices.push(`${userId}: ${what}`),
    log: () => {},
  });
  const gh = { code: "c-1", redirect_uri: "https://app/cb" };
  await ids.applyAuthData("u1", { github: { id: "4242", ...gh }, google: null });
  assertEquals(socket.calls.slice(-2).map((c) => [c.op, c.p]), [
    ["linkSocial", {
      userId: "u1",
      provider: "github",
      code: "c-1",
      redirectUri: "https://app/cb",
    }],
    ["unlinkSocial", { userId: "u1", provider: "google" }],
  ]);
  assertEquals(notices, ["u1: el inicio de sesión con github"], "a new link is notified");
  // engine-auth linked another subject than the client said: undone (this request made it) and refused.
  let err: unknown;
  try {
    await ids.applyAuthData("u1", { github: { id: "1", ...gh } });
  } catch (e) {
    err = e;
  }
  assertEquals((err as { code: number }).code, 101);
  assertEquals(socket.calls.at(-1)!.op, "unlinkSocial");
  // The same, with GitHub 4242 already linked before: refused, and the existing link stays.
  socket.identities.push({ provider: "github", subject: "4242" });
  const before = socket.calls.length;
  await ids.applyAuthData("u1", { github: { id: "1", ...gh } }).catch((e) => err = e);
  assertEquals((err as { code: number }).code, 101);
  assertEquals(socket.calls.slice(before).map((c) => c.op), ["socials", "linkSocial"]);
  assertEquals(notices.length, 1, "an identity linked before is not notified again");
  // A registered passkey is notified too.
  await ids.registerVerify("u1", { ceremony: "zrt_r", response: { id: "n" }, name: "Mac" });
  assertEquals(notices.at(-1), "u1: una llave de acceso (Mac)");
  for (
    const [code, parse] of [["identity_taken", 208], ["already_linked", 208], [
      "last_factor",
      119,
    ], ["bad_token", 101]] as const
  ) {
    socket.refusals.linkSocial = new AccountApiError(code, code);
    try {
      await ids.applyAuthData("u1", { github: { code: "c" } });
      throw new Error("not refused");
    } catch (e) {
      assertEquals((e as { code: number }).code, parse, code);
    }
  }
  assert(sessionToken && f);
});

Deno.test("identities: configuration and capabilities are checked; boot warns about what engine-auth lacks", async () => {
  assertEquals(socialProviderList(undefined), []);
  assertEquals(socialProviderList({ providers: ["google", "google", "apple"] }), [
    "google",
    "apple",
  ]);
  for (
    const bad of [["google"], { providers: "google" }, { providers: ["a b"] }, {
      providers: ["anonymous"],
    }]
  ) {
    assertThrows(() => socialProviderList(bad), Error, undefined, JSON.stringify(bad));
  }
  const status: EngineAuthStatus = {
    version: "0.2.3",
    capabilities: ["tokens", "passwords", "oidc"],
    providers: [{ id: "google", type: "oidc" }, { id: "corp", type: "ldap" }],
  };
  assertEquals(
    missingCapabilities({ social: { providers: ["google", "corp"] }, passkeys: true }, status)
      .length,
    2,
  );
  assertEquals(missingCapabilities({ social: { providers: ["google"] } }, status), []);
  assertEquals(
    missingCapabilities({ passkeys: true }, { version: "0.1.17" }),
    [],
    "no capabilities",
  );
  const warned: string[] = [];
  await reportEngineAuthStatus(
    { engineStatus: async () => status },
    { passkeys: true, social: { providers: ["github"] } },
    { info: () => {}, warn: (m) => warned.push(m) },
  );
  assertEquals(warned.length, 2);
  assert(warned.some((w) => w.includes("webauthn")));
  assert(warned.some((w) => w.includes('"github"')));

  // The proof of each Parse provider shape.
  const oidc = { type: "oidc", accepts: ["idToken", "code"] };
  const oauth2 = { type: "oauth2", accepts: ["code"] };
  const checked = { type: "oauth2", accepts: ["code", "accessToken"] };
  assertEquals(proofOf("google", { id: "1", id_token: "eyJ.a.b", nonce: "n" }, oidc), {
    proof: { idToken: "eyJ.a.b", nonce: "n" },
    id: "1",
  });
  assertEquals(proofOf("apple", { id: "1", token: "eyJ.a.b" }, { type: "oidc" }).proof, {
    idToken: "eyJ.a.b",
  });
  assertEquals(proofOf("github", { id: 7, code: "c" }, oauth2), {
    proof: { code: "c" },
    id: "7",
  });
  assertEquals(
    proofOf("x", { code: "c", redirect_uri: "https://a/cb", code_verifier: "v" }).proof,
    { code: "c", redirectUri: "https://a/cb", codeVerifier: "v" },
  );
  // An access token only when engine/status says the provider accepts it (an oauth2 provider with tokenCheck).
  assertEquals(proofOf("github", { id: "7", access_token: "gho" }, checked), {
    proof: { accessToken: "gho" },
    id: "7",
  });
  assertEquals(proofOf("github", { accessToken: "gho" }, checked).proof, { accessToken: "gho" });
  // Never an access token otherwise, never a non-JWT token; an oauth2 provider takes no ID token.
  for (
    const [p, d, t] of [
      ["github", { access_token: "gho" }, oauth2],
      ["github", { access_token: "gho" }, { type: "oauth2" }], // engine-auth before 0.3.1: no `accepts`
      ["github", { accessToken: "gho" }, undefined], // engine/status unknown
      ["google", { access_token: "ya29" }, oidc],
      ["github", { access_token: "gho", code: "c" }, checked], // one proof at a time
      ["apple", { token: "opaque" }, oidc],
      ["google", { id_token: "a.b" }, oidc],
      ["github", { id_token: "eyJ.a.b" }, oauth2],
    ] as const
  ) {
    assertThrows(() => proofOf(p, d, t), Error, undefined, JSON.stringify(d));
  }
  assertThrows(() => proofOf("x", { id_token: "a".repeat(20_000) }));
});

Deno.test("capabilities: engine/status is cached and a failure keeps the last answer", async () => {
  let n = 0;
  let fail = false;
  let now = 0;
  const caps = new EngineCapabilities(
    {
      engineStatus: async () => {
        if (fail) throw new Error("down");
        n++;
        return { capabilities: [String(n)] };
      },
    },
    60_000,
    () => now,
  );
  assertEquals((await caps.status())?.capabilities, ["1"]);
  assertEquals((await caps.status())?.capabilities, ["1"]);
  now = 61_000;
  fail = true;
  assertEquals((await caps.status())?.capabilities, ["1"], "kept while engine-auth is down");
  fail = false;
  now = 66_001; // past the 5 s of remembered failure
  assertEquals((await caps.status())?.capabilities, ["2"]);
  const none = new EngineCapabilities({ engineStatus: () => Promise.reject(new Error("x")) });
  assertEquals(await none.status(), null);
  // A failure is remembered for 5 s: engine-auth is not asked on every request while it is down.
  let asked = 0;
  let t = 0;
  const down = new EngineCapabilities(
    {
      engineStatus: () => {
        asked++;
        return Promise.reject(new Error("down"));
      },
    },
    60_000,
    () => t,
  );
  await down.status();
  await down.status();
  t = 4_999;
  await down.status();
  assertEquals(asked, 1);
  t = 5_000;
  await down.status();
  assertEquals(asked, 2);
});
