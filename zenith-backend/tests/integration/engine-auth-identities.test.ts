/**
 * Social sign-in and passkeys against the real engine-auth (0.2.3+): its binary, its `auth_oidc` and `auth_webauthn`
 * libraries and its account socket. No real provider and no browser:
 *
 * - an **OIDC provider** (`google`) is a local HTTP server with a discovery document and a JWKS of an RSA key made
 *   here; the test signs its ID tokens. engine-auth takes `http://` issuers only on loopback;
 * - an **oauth2 provider** (`github`) is a local HTTP server answering `profileUrl` and `emailsUrl` for one access
 *   token; with engine-auth 0.3.1+, a second one (`forge`) has `tokenCheck` on the same kind of server, which says which
 *   app each access token was issued to (GitHub's `POST /applications/{clientId}/token`). engine-auth takes `http://`
 *   provider endpoints only on loopback;
 * - the **passkeys** come from a software authenticator (`_webauthn_authenticator.ts`, ES256, attestation `none`).
 *
 *   ENGINE_AUTH_BIN=…/engine-auth ZUTOOL_LIB_DIR=…/features deno test -A --no-check \
 *     tests/integration/engine-auth-identities.test.ts
 *
 * Without both variables, or with an engine-auth before 0.2.3, the tests are skipped.
 */
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { composeTraitDescriptors, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { UserManagementTrait } from "../../src/traits/auth/user.trait.ts";
import type { AuthCrud } from "../../src/traits/auth/engine-auth.ts";
import { buildDynamicRouter } from "../../src/core/router.ts";
import {
  createRequestHandler,
  extractContext,
  resolveAuthentication,
} from "../../src/core/pipeline.ts";
import {
  AccountSocketClient,
  EngineCapabilities,
  missingCapabilities,
} from "../../src/traits/auth/account-client.ts";
import { AUD, BIN, EngineAuth, engineAuthAtLeast, LIB_DIR, PASSWORD } from "./_engine_auth_lab.ts";
import { VirtualAuthenticator } from "./_webauthn_authenticator.ts";

const ignore = !BIN || !LIB_DIR || !engineAuthAtLeast("0.2.3");
const SESSION_KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
const ORIGIN = "http://localhost:5173";

// ─── An in-memory database with the semantics the facade relies on ──────────

function memoryDb() {
  const cols = new Map<string, Map<string, Record<string, any>>>();
  const col = (c: string) => cols.get(c) ?? cols.set(c, new Map()).get(c)!;
  const matches = (doc: Record<string, any>, where: Record<string, any> = {}) =>
    Object.entries(where).every(([k, v]) => {
      const have = doc[k];
      if (v && typeof v === "object" && "$lt" in v) return typeof have === "number" && have < v.$lt;
      return have === v;
    });
  let n = 0;
  const db: AuthCrud & { cols: typeof cols } = {
    cols,
    find: async (c, q) =>
      [...col(c).values()].filter((d) => matches(d, q.where)).map((d) => structuredClone(d)),
    findOne: async (c, q) => {
      const d = [...col(c).values()].find((d) => matches(d, q.where));
      return d ? structuredClone(d) : null;
    },
    insert: async (c, data) => {
      const id = (data.objectId as string) ?? `o${++n}`;
      if (col(c).has(id)) throw new Error("E11000 duplicate key");
      col(c).set(id, { ...structuredClone(data), objectId: id });
      return { ...data, objectId: id };
    },
    update: async (c, id, data) => {
      const d = col(c).get(id);
      if (d) Object.assign(d, structuredClone(data));
      return d;
    },
    updateIf: async (c, id, cond, data) => {
      const d = col(c).get(id);
      if (!d || !matches(d, cond)) return null;
      Object.assign(d, structuredClone(data));
      return d;
    },
    delete: async (c, id) => void col(c).delete(id),
  };
  return db;
}

// ─── The mock providers ──────────────────────────────────────────────────────

const b64u = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** An OIDC provider on loopback: discovery, JWKS and an ID-token signer. */
async function oidcProvider() {
  const kp = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const kid = crypto.randomUUID();
  const jwk = { ...(await crypto.subtle.exportKey("jwk", kp.publicKey)), kid, alg: "RS256" };
  let issuer = "";
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, (req) => {
    const path = new URL(req.url).pathname;
    if (path === "/.well-known/openid-configuration") {
      return Response.json({
        issuer,
        jwks_uri: `${issuer}/jwks`,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        id_token_signing_alg_values_supported: ["RS256"],
      });
    }
    if (path === "/jwks") return Response.json({ keys: [jwk] });
    return new Response("not found", { status: 404 });
  });
  issuer = `http://127.0.0.1:${server.addr.port}`;
  const enc = new TextEncoder();
  const sign = async (claims: Record<string, unknown>) => {
    const now = Math.floor(Date.now() / 1000);
    const h = b64u(enc.encode(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })));
    const p = b64u(
      enc.encode(JSON.stringify({ iss: issuer, iat: now, exp: now + 600, ...claims })),
    );
    const s = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, enc.encode(`${h}.${p}`)),
    );
    return `${h}.${p}.${b64u(s)}`;
  };
  return { issuer, sign, close: () => server.shutdown() };
}

/**
 * An oauth2 provider on loopback (GitHub's shape): its token endpoint trades the code `good-code` for the access token
 * `gho_good`, which reads a profile and its e-mails. `tokenRequests` keeps what engine-auth sent to the token endpoint.
 */
function oauth2Provider() {
  const tokenRequests: Record<string, string>[] = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
    if (new URL(req.url).pathname === "/token") {
      const form = Object.fromEntries(new URLSearchParams(await req.text()));
      tokenRequests.push(form);
      if (form.code !== "good-code") {
        return Response.json({ error: "bad_verification_code" }, { status: 400 });
      }
      return Response.json({ access_token: "gho_good", token_type: "bearer", scope: "read:user" });
    }
    if (req.headers.get("authorization") !== "Bearer gho_good") {
      return new Response("bad credentials", { status: 401 });
    }
    const path = new URL(req.url).pathname;
    if (path === "/user") return Response.json({ id: 4242, login: "octo", name: "Octo" });
    if (path === "/user/emails") {
      return Response.json([{ email: "octo@example.test", verified: true, primary: true }]);
    }
    return new Response("not found", { status: 404 });
  });
  return {
    url: `http://127.0.0.1:${server.addr.port}`,
    tokenRequests,
    close: () => server.shutdown(),
  };
}

/** engine-auth with the two providers, `webauthn` and TOTP, and its account socket. */
async function lab() {
  const google = await oidcProvider();
  const github = oauth2Provider();
  const secretDir = await Deno.makeTempDir({ prefix: "zenith-ea-secret-" });
  await Deno.writeTextFile(`${secretDir}/github.secret`, "not-a-real-secret");
  const ea = await EngineAuth.start({
    mfa: { totp: true, providers: ["local", "google", "github"], issuerLabel: "Zenith test" },
    webauthn: {
      rpId: "localhost",
      rpName: "Zenith test",
      origins: [ORIGIN],
      passwordless: true,
      secondFactor: true,
    },
    providers: [
      {
        type: "oidc",
        id: "google",
        label: "Google",
        issuer: google.issuer,
        clientId: "google-web",
        nativeClientIds: ["google-ios"],
        autoCreate: true,
      },
      {
        type: "oauth2",
        id: "github",
        label: "GitHub",
        issuer: github.url,
        authorizeUrl: `${github.url}/authorize`,
        tokenUrl: `${github.url}/token`,
        profileUrl: `${github.url}/user`,
        emailsUrl: `${github.url}/user/emails`,
        clientId: "gh-client",
        clientSecretFile: `${secretDir}/github.secret`,
        scopes: ["read:user"],
        autoCreate: true,
        mapping: {
          subject: "id",
          name: "name",
          username: "login",
          emails: { email: "email", verified: "verified", primary: "primary" },
        },
      },
    ],
  }, { socket: true });
  return {
    ea,
    google,
    github,
    stop: async () => {
      await ea.stop();
      await google.close();
      await github.close();
      await Deno.remove(secretDir, { recursive: true }).catch(() => {});
    },
  };
}

// ─── A Zenith instance on the real pipeline ──────────────────────────────────

function zenith(ea: EngineAuth, db: AuthCrud, extra: Record<string, unknown> = {}) {
  const MemDb = createTraitDescriptor({
    name: "MemDb",
    provides: ["database-crud"],
    consumes: [],
    state: [],
    runtimes: ["deno"],
    summary: "test db",
    create: () => ({ "database-crud": db }),
  });
  const composed = composeTraitDescriptors([MemDb, UserManagementTrait] as any).traits as Record<
    string,
    any
  >;
  const um = composed["user-manager"];
  um.configure({
    issuer: ea.url,
    clientId: "zenith",
    audience: AUD,
    sessionKey: SESSION_KEY,
    libDir: LIB_DIR,
    accountSocket: ea.socket,
    social: { providers: ["google", "github"] },
    passkeys: true,
    ...extra,
  });
  // Account e-mails on, left in `mails`: the notice of a new way in.
  const mails: { to: string; subject: string; text: string }[] = [];
  um.configureAccount({
    api: new AccountSocketClient(ea.socket!),
    mail: {
      sendMail: async (m: { to: string; subject: string; text: string }) => void mails.push(m),
      sendPasswordResetEmail: async () => {},
      sendVerificationEmail: async () => {},
    },
    links: { resetPassword: "https://x/r?t={token}", verifyEmail: "https://x/v?t={token}" },
    appName: "test",
  });
  um.configureIdentities({
    api: new AccountSocketClient(ea.socket!),
    capabilities: new EngineCapabilities(new AccountSocketClient(ea.socket!, 2_000)),
    social: (extra.social as { providers?: string[] } | undefined)?.providers ??
      ["google", "github"],
    passkeys: true,
  });
  const whoami = [{
    access: "public",
    method: "GET",
    path: "/whoami",
    handler: async (_r: Request, ctx: any) => Response.json(ctx.auth ?? null),
  }];
  const router = buildDynamicRouter({ ...composed, "probe-routes": whoami });
  const handle = createRequestHandler([
    extractContext({ configMasterKey: "m" }),
    resolveAuthentication(composed.authentication),
  ], router.dispatch());
  const call = async (
    method: string,
    path: string,
    opts: { body?: unknown; token?: string } = {},
  ) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.token) headers["x-parse-session-token"] = opts.token;
    const req = new Request(`http://zenith.test${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    (req as any).__socketAddr = { hostname: "198.51.100.20" };
    const r = await handle(req);
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { call, um, mails };
}

/** RFC 6238 (SHA-1, 30 s, 6 digits) for `step` time steps from now. */
async function totp(secret: string, step = 0): Promise<string> {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const ch of secret.replace(/=+$/, "").toUpperCase()) {
    bits += alphabet.indexOf(ch).toString(2).padStart(5, "0");
  }
  const key = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < key.length; i++) key[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  const counter = Math.floor(Date.now() / 1000 / 30) + step;
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setBigUint64(0, BigInt(counter));
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-1" }, false, [
    "sign",
  ]);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg));
  const o = h[h.length - 1] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, "0");
}

/** The `amr` of the engine-auth access token behind a Parse session (sealed in `_Session`): read from engine-auth. */
async function amrOf(api: AccountSocketClient, userId: string, sid: string): Promise<string[]> {
  const { sessions } = await api.listSessions({ userId });
  return sessions.find((s) => s.id === sid)?.amr ?? [];
}

// ─── Tests ───────────────────────────────────────────────────────────────────

Deno.test({
  name:
    "engine-auth 0.2.3 passkeys: register, list, rename, passwordless sign-in, second factor, delete; no account told apart",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const l = await lab();
    try {
      const db = memoryDb();
      const z = zenith(l.ea, db);
      const api = new AccountSocketClient(l.ea.socket!);
      const st = await api.engineStatus();
      assert(st.capabilities?.includes("passkeys"), JSON.stringify(st));
      assertEquals(missingCapabilities({ passkeys: true }, st), []);

      const su = await z.call("POST", "/users", {
        body: { username: "pia", email: "pia@example.test", password: PASSWORD },
      });
      assertEquals(su.status, 201, JSON.stringify(su.body));
      const token = su.body.sessionToken as string;
      const userId = su.body.objectId as string;

      // Registration: options for navigator.credentials.create(), the authenticator's answer, the passkey.
      const va = new VirtualAuthenticator(ORIGIN);
      const ro = await z.call("POST", "/account/passkeys/register/options", { token, body: {} });
      assertEquals(ro.status, 200, JSON.stringify(ro.body));
      assertEquals(ro.body.options.rp.id, "localhost");
      const created = await va.create(ro.body.options);
      const rv = await z.call("POST", "/account/passkeys/register/verify", {
        token,
        body: { ceremony: ro.body.ceremony, response: created, name: "Portátil" },
      });
      assertEquals(rv.status, 200, JSON.stringify(rv.body));
      assertEquals(rv.body.passkey.name, "Portátil");
      // The account e-mail is told a new way in was added.
      assertEquals(z.mails.map((m) => [m.to, m.subject]), [[
        "pia@example.test",
        "test: Nueva forma de entrar en tu cuenta",
      ]]);
      assertEquals(rv.body.passkey.credentialId, created.id);
      const again = await z.call("POST", "/account/passkeys/register/verify", {
        token,
        body: { ceremony: ro.body.ceremony, response: created },
      });
      assertEquals([again.status, again.body.reason], [400, "ceremony_expired"], "single use");

      const list = await z.call("GET", "/account/passkeys", { token });
      assertEquals(list.body.results.length, 1);
      const pk = list.body.results[0];
      const renamed = await z.call("PUT", `/account/passkeys/${pk.id}`, {
        token,
        body: { name: "Mi portátil" },
      });
      assertEquals(renamed.status, 200, JSON.stringify(renamed.body));
      assertEquals(
        (await z.call("GET", "/account/passkeys", { token })).body.results[0].name,
        "Mi portátil",
      );

      // Passwordless: the options never name an account; the sign-in is a second factor (hwk, user, mfa).
      const o1 = await z.call("POST", "/login/passkey/options", { body: {} });
      const o2 = await z.call("POST", "/login/passkey/options", {
        body: { username: "pia@example.test" },
      });
      assertEquals(o1.status, 200, JSON.stringify(o1.body));
      assertEquals(o1.body.options.allowCredentials, []);
      assertEquals(o2.body.options.allowCredentials, [], "a login in the body changes nothing");
      assertNotEquals(o1.body.ceremony, o2.body.ceremony);
      const li = await z.call("POST", "/login/passkey", {
        body: { ceremony: o1.body.ceremony, response: await va.get(o1.body.options) },
      });
      assertEquals(li.status, 200, JSON.stringify(li.body));
      assertEquals(li.body.objectId, userId);
      const pkToken = li.body.sessionToken as string;
      assertEquals((await z.call("GET", "/whoami", { token: pkToken })).body.mfa, true);
      assertEquals((await z.call("GET", "/sessions/me", { token: pkToken })).body.mfa, true);
      const pkSession = [...db.cols.get("_Session")!.values()].find((s) =>
        s.createdWith.authProvider === "passkey"
      )!;
      assertEquals(await amrOf(api, userId, pkSession.sid), ["hwk", "user", "mfa"]);
      const spent = await z.call("POST", "/login/passkey", {
        body: { ceremony: o1.body.ceremony, response: await va.get(o1.body.options) },
      });
      assertEquals([spent.status, spent.body.reason], [400, "ceremony_expired"]);

      // Without user verification (the key touched, not unlocked) engine-auth refuses a passwordless sign-in
      // (`uv_required`): the same 101 as any refused passkey.
      const oNoUv = await z.call("POST", "/login/passkey/options", { body: {} });
      const noUv = await z.call("POST", "/login/passkey", {
        body: {
          ceremony: oNoUv.body.ceremony,
          response: await va.get(oNoUv.body.options, { uv: false }),
        },
      });
      assertEquals([noUv.status, noUv.body], [404, {
        code: 101,
        error: "The passkey was not accepted.",
      }]);

      // A forged signature and a passkey nobody registered get the same answer.
      const o3 = await z.call("POST", "/login/passkey/options", { body: {} });
      const forged = await z.call("POST", "/login/passkey", {
        body: {
          ceremony: o3.body.ceremony,
          response: await va.get(o3.body.options, { tamper: true }),
        },
      });
      const stranger = new VirtualAuthenticator(ORIGIN);
      await stranger.create({ ...ro.body.options, challenge: "eA" });
      const o4 = await z.call("POST", "/login/passkey/options", { body: {} });
      const unknown = await z.call("POST", "/login/passkey", {
        body: { ceremony: o4.body.ceremony, response: await stranger.get(o4.body.options) },
      });
      assertEquals([forged.status, unknown.status], [404, 404]);
      assertEquals(forged.body, unknown.body);
      assertEquals(forged.body, { code: 101, error: "The passkey was not accepted." });

      // The passkey as the second factor of a password sign-in (with TOTP on, engine-auth asks for one).
      const en = await z.call("POST", "/account/mfa/totp/enroll", { token, body: {} });
      const conf = await z.call("POST", "/account/mfa/totp/confirm", {
        token,
        body: { code: await totp(en.body.secret) },
      });
      assertEquals(conf.status, 200, JSON.stringify(conf.body));
      const first = await z.call("POST", "/login", {
        body: { username: "pia@example.test", password: PASSWORD },
      });
      assertEquals([first.status, first.body.code], [401, 210], JSON.stringify(first.body));
      assert(first.body.methods.includes("webauthn"), JSON.stringify(first.body.methods));
      const mo = await z.call("POST", "/login/mfa/webauthn/options", {
        body: { mfaToken: first.body.mfaToken },
      });
      assertEquals(mo.status, 200, JSON.stringify(mo.body));
      const second = await z.call("POST", "/login/mfa", {
        body: {
          mfaToken: first.body.mfaToken,
          webauthn: { ceremony: mo.body.ceremony, response: await va.get(mo.body.options) },
        },
      });
      assertEquals(second.status, 200, JSON.stringify(second.body));
      assertEquals(
        (await z.call("GET", "/whoami", { token: second.body.sessionToken })).body.mfa,
        true,
      );
      const mfaSession = [...db.cols.get("_Session")!.values()].at(-1)!;
      const amr = await amrOf(api, userId, mfaSession.sid);
      for (const a of ["pwd", "hwk", "mfa"]) assert(amr.includes(a), JSON.stringify(amr));
      // The passkey as the second factor without user verification: engine-auth takes it ("preferred") after the
      // password, without `user`; a password and a key are still two factors.
      const first2 = await z.call("POST", "/login", {
        body: { username: "pia@example.test", password: PASSWORD },
      });
      const mo2 = await z.call("POST", "/login/mfa/webauthn/options", {
        body: { mfaToken: first2.body.mfaToken },
      });
      const second2 = await z.call("POST", "/login/mfa", {
        body: {
          mfaToken: first2.body.mfaToken,
          webauthn: {
            ceremony: mo2.body.ceremony,
            response: await va.get(mo2.body.options, { uv: false }),
          },
        },
      });
      assertEquals(second2.status, 200, JSON.stringify(second2.body));
      const noUvSession = [...db.cols.get("_Session")!.values()].at(-1)!;
      const amr2 = await amrOf(api, userId, noUvSession.sid);
      assert(amr2.includes("hwk") && !amr2.includes("user"), JSON.stringify(amr2));
      assertEquals(noUvSession.mfa, true, JSON.stringify(amr2));

      // A session whose sign-in is older than engineAuth.reauthWindowSeconds cannot register a passkey.
      const old = [...db.cols.get("_Session")!.values()].find((d) =>
        d.objectId === mfaSession.objectId
      )!;
      old.authAt = Date.now() - 11 * 60_000;
      const stale = await z.call("POST", "/account/passkeys/register/options", {
        token: second.body.sessionToken,
        body: {},
      });
      assertEquals([stale.status, stale.body.code, stale.body.reason], [
        403,
        210,
        "reauth_required",
      ]);

      // Another user's passkey id is not found; the password keeps the account reachable, so the delete goes.
      const other = await z.call("POST", "/users", {
        body: { username: "otto", email: "otto@example.test", password: PASSWORD },
      });
      const foreign = await z.call("DELETE", `/account/passkeys/${pk.id}`, {
        token: other.body.sessionToken,
      });
      assertEquals([foreign.status, foreign.body.code], [404, 101]);
      const del = await z.call("DELETE", `/account/passkeys/${pk.credentialId}`, { token });
      assertEquals(del.status, 200, JSON.stringify(del.body));
      assertEquals((await z.call("GET", "/account/passkeys", { token })).body.results, []);
    } finally {
      await l.stop();
    }
  },
});

Deno.test({
  name:
    "engine-auth 0.2.3 social: authData sign-in and sign-up (OIDC and oauth2), link, unlink, list, MFA and Parse's codes",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const l = await lab();
    try {
      const db = memoryDb();
      const z = zenith(l.ea, db);
      const api = new AccountSocketClient(l.ea.socket!);
      const st = await api.engineStatus();
      assertEquals(missingCapabilities({ social: { providers: ["google", "github"] } }, st), []);
      assertEquals(
        missingCapabilities({ social: { providers: ["apple"] } }, st).length,
        1,
        "a provider engine-auth lacks is reported at boot",
      );

      // Google (OIDC): a verified e-mail creates the account (201); the same identity signs in after (200).
      const idToken = (
        sub: string,
        email: string,
        verified = true,
        nonce = "n-1",
        aud = "google-web",
      ) => l.google.sign({ sub, email, email_verified: verified, nonce, aud });
      const g = { id: "g-1", id_token: await idToken("g-1", "gil@example.test"), nonce: "n-1" };
      const up = await z.call("POST", "/users", { body: { authData: { google: g } } });
      assertEquals(up.status, 201, JSON.stringify(up.body));
      assertEquals(up.body.email, "gil@example.test");
      const gilId = up.body.objectId as string;
      const gilSession = [...db.cols.get("_Session")!.values()][0];
      assertEquals(gilSession.createdWith.authProvider, "google");
      assertEquals(await amrOf(api, gilId, gilSession.sid), ["ext"]);
      const back = await z.call("POST", "/users", {
        body: {
          authData: { google: { ...g, id_token: await idToken("g-1", "gil@example.test") } },
        },
      });
      assertEquals([back.status, back.body.objectId], [200, gilId]);
      // A native app's client id is accepted too.
      const ios = await z.call("POST", "/users", {
        body: {
          authData: {
            google: {
              id: "g-1",
              id_token: await idToken("g-1", "gil@example.test", true, "n-2", "google-ios"),
              nonce: "n-2",
            },
          },
        },
      });
      assertEquals([ios.status, ios.body.objectId], [200, gilId], JSON.stringify(ios.body));

      // Refusals: an unverified e-mail creates nothing (204), a wrong nonce or id, a provider Zenith does not take.
      const unverified = await z.call("POST", "/users", {
        body: {
          authData: {
            google: {
              id: "g-2",
              id_token: await idToken("g-2", "new@example.test", false),
              nonce: "n-1",
            },
          },
        },
      });
      assertEquals(
        [unverified.status, unverified.body.code],
        [400, 204],
        JSON.stringify(unverified.body),
      );
      const badNonce = await z.call("POST", "/users", {
        body: {
          authData: {
            google: { ...g, id_token: await idToken("g-1", "gil@example.test"), nonce: "x" },
          },
        },
      });
      assertEquals([badNonce.status, badNonce.body.code], [404, 101]);
      const wrongId = await z.call("POST", "/users", {
        body: {
          authData: {
            google: { ...g, id: "g-9", id_token: await idToken("g-1", "gil@example.test") },
          },
        },
      });
      assertEquals([wrongId.status, wrongId.body.code], [404, 101]);
      const taken = await z.call("POST", "/users", {
        body: { username: "pat", email: "pat@example.test", password: PASSWORD },
      });
      assertEquals(taken.status, 201);
      const sameMail = await z.call("POST", "/users", {
        body: {
          authData: {
            google: { id: "g-3", id_token: await idToken("g-3", "pat@example.test"), nonce: "n-1" },
          },
        },
      });
      assertEquals([sameMail.status, sameMail.body.code], [400, 203], "never merged by e-mail");
      const fb = await z.call("POST", "/users", {
        body: { authData: { facebook: { id: "1", access_token: "x" } } },
      });
      assertEquals([fb.status, fb.body.code], [400, 252]);

      // GitHub (oauth2): the access token; engine-auth reads the profile and e-mails from the mock.
      const gh = await z.call("POST", "/users", {
        body: {
          authData: {
            github: { id: "4242", code: "good-code", redirect_uri: "https://app.example.test/cb" },
          },
        },
      });
      assertEquals(gh.status, 201, JSON.stringify(gh.body));
      assertEquals(l.github.tokenRequests.at(-1)?.code, "good-code", "engine-auth traded the code");
      const octoId = gh.body.objectId as string;
      const octo = gh.body.sessionToken as string;
      const badGh = await z.call("POST", "/users", {
        body: {
          authData: {
            github: { id: "4242", code: "bad-code", redirect_uri: "https://app.example.test/cb" },
          },
        },
      });
      assertEquals([badGh.status, badGh.body.code], [404, 101]);
      // An access token is refused before engine-auth: github has no tokenCheck, so its accepts lacks accessToken.
      const sent = l.github.tokenRequests.length;
      const byToken = await z.call("POST", "/users", {
        body: { authData: { github: { id: "4242", access_token: "gho_good" } } },
      });
      assertEquals([byToken.status, byToken.body.code], [404, 101]);
      assertEquals(l.github.tokenRequests.length, sent);

      // Link and unlink to the password account; another account's identity is 208; the list.
      const patToken = taken.body.sessionToken as string;
      const patId = taken.body.objectId as string;
      await z.um.linkAuthData(patToken, patId, {
        google: {
          id: "g-4",
          id_token: await idToken("g-4", "pat.g@example.test", false),
          nonce: "n-1",
        },
      });
      const socials = await z.call("GET", "/account/socials", { token: patToken });
      assertEquals(socials.status, 200, JSON.stringify(socials.body));
      assertEquals(
        socials.body.results.map((r: any) => [r.provider, r.id, r.linked]),
        [["google", "g-4", true]],
      );
      assertEquals(z.mails.at(-1)?.to, "pat@example.test", "the new link is notified");
      // A session older than engineAuth.reauthWindowSeconds links nothing: sign in again first (403, 210).
      const patSession = [...db.cols.get("_Session")!.values()].find((d) => d.sub === patId)!;
      const at = patSession.authAt;
      patSession.authAt = Date.now() - 11 * 60_000;
      let stale: { code?: number; httpStatus?: number } = {};
      try {
        await z.um.linkAuthData(patToken, patId, {
          google: { id: "g-5", id_token: await idToken("g-5", "pat.h@example.test"), nonce: "n-1" },
        });
      } catch (e) {
        stale = e as typeof stale;
      }
      assertEquals([stale.code, stale.httpStatus], [210, 403]);
      patSession.authAt = at;
      let code = 0;
      try {
        await z.um.linkAuthData(patToken, patId, {
          github: { id: "4242", code: "good-code", redirect_uri: "https://app.example.test/cb" },
        });
      } catch (e) {
        code = (e as { code: number }).code;
      }
      assertEquals(code, 208, "GitHub 4242 is octo's");
      try {
        await z.um.linkAuthData(patToken, octoId, { github: null });
      } catch (e) {
        code = (e as { code: number }).code;
      }
      assertEquals(code, 101, "only one's own profile");
      await z.um.linkAuthData(patToken, patId, { google: null });
      assertEquals((await z.call("GET", "/account/socials", { token: patToken })).body.results, []);
      // The provider is octo's only way in: unlinking it is refused.
      try {
        await z.um.linkAuthData(octo, octoId, { github: null });
        code = 0;
      } catch (e) {
        code = (e as { code: number }).code;
      }
      assertEquals(code, 119, "last factor");

      // TOTP on a social account: the sign-in owes a second factor, finished by /login/mfa.
      const en = await z.call("POST", "/account/mfa/totp/enroll", { token: octo, body: {} });
      assertEquals(en.status, 200, JSON.stringify(en.body));
      await z.call("POST", "/account/mfa/totp/confirm", {
        token: octo,
        body: { code: await totp(en.body.secret) },
      });
      const owe = await z.call("POST", "/users", {
        body: {
          authData: {
            github: { id: "4242", code: "good-code", redirect_uri: "https://app.example.test/cb" },
          },
        },
      });
      assertEquals([owe.status, owe.body.code], [401, 210], JSON.stringify(owe.body));
      const done = await z.call("POST", "/login/mfa", {
        body: { mfaToken: owe.body.mfaToken, code: await totp(en.body.secret, 1) },
      });
      assertEquals([done.status, done.body.objectId], [200, octoId], JSON.stringify(done.body));
      assertEquals(
        (await z.call("GET", "/whoami", { token: done.body.sessionToken })).body.mfa,
        true,
      );

      // The MFA policy after a social sign-in without a second factor: held back, as after a password.
      const zp = zenith(l.ea, db, { mfa: { enabled: true, requiredUsers: [gilId] } });
      const held = await zp.call("POST", "/users", {
        body: {
          authData: { google: { ...g, id_token: await idToken("g-1", "gil@example.test") } },
        },
      });
      assertEquals(
        [held.status, held.body.mfaSetupRequired],
        [200, true],
        JSON.stringify(held.body),
      );
      const gate = await zp.call("GET", "/whoami", { token: held.body.sessionToken });
      assertEquals([gate.status, gate.body.code], [403, 210]);

      // zen parse import: authData.<provider>.id links the imported account, with engine-auth's warnings.
      const imp = await api.importAccounts([
        { id: "pImp000001", email: "imp1@example.test", authData: { google: { id: "g-50" } } },
        { id: "pImp000002", email: "imp2@example.test", authData: { facebook: { id: "1" } } },
        { id: "pImp000003", email: "imp3@example.test", authData: { github: { id: "4242" } } },
      ]);
      assertEquals(imp.imported.length, 3, JSON.stringify(imp));
      assertEquals(
        (imp.warnings ?? []).map((w) => [w.id, w.reason, w.provider]),
        [["pImp000002", "authdata_unknown", "facebook"], [
          "pImp000003",
          "identity_taken",
          "github",
        ]],
      );
      const imported = await z.call("POST", "/users", {
        body: {
          authData: {
            google: {
              id: "g-50",
              id_token: await idToken("g-50", "imp1@example.test"),
              nonce: "n-1",
            },
          },
        },
      });
      assertEquals([imported.status, imported.body.objectId], [200, "pImp000001"]);
    } finally {
      await l.stop();
    }
  },
});

/**
 * An oauth2 provider with GitHub's token check on loopback: `POST /applications/<clientId>/token` (Basic
 * `clientId:secret`, `{"access_token"}`) answers `{app: {client_id}}` with the app each token was issued to, 404 for
 * a token it does not know and 503 for `gho_down`. `gho_ours` reads a profile and its e-mails; `requests` keeps the
 * path of every request.
 */
function tokenCheckProvider(clientId: string, secret: string) {
  const requests: string[] = [];
  const issuedTo: Record<string, string> = { gho_ours: clientId, gho_theirs: "another-app" };
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
    const path = new URL(req.url).pathname;
    requests.push(path);
    if (req.method === "POST" && path === `/applications/${clientId}/token`) {
      if (req.headers.get("authorization") !== `Basic ${btoa(`${clientId}:${secret}`)}`) {
        return new Response("bad credentials", { status: 401 });
      }
      const { access_token } = await req.json();
      if (access_token === "gho_down") return new Response("unavailable", { status: 503 });
      const app = issuedTo[access_token];
      if (!app) return Response.json({ message: "Not Found" }, { status: 404 });
      return Response.json({ id: 1, token: access_token, app: { client_id: app, name: "x" } });
    }
    const auth = req.headers.get("authorization") ?? "";
    if (!["Bearer gho_ours", "Bearer gho_theirs"].includes(auth)) {
      return new Response("bad credentials", { status: 401 });
    }
    if (path === "/user") return Response.json({ id: 7777, login: "forgey", name: "Forgey" });
    if (path === "/user/emails") {
      return Response.json([{ email: "forgey@example.test", verified: true, primary: true }]);
    }
    return new Response("not found", { status: 404 });
  });
  return { url: `http://127.0.0.1:${server.addr.port}`, requests, close: () => server.shutdown() };
}

Deno.test({
  name:
    "engine-auth 0.3.1 social: an oauth2 access token signs in only through the provider's tokenCheck (engine/status accepts)",
  ignore: ignore || !engineAuthAtLeast("0.3.1"),
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const SECRET = "forge-test-secret";
    const forge = tokenCheckProvider("forge-client", SECRET);
    const github = oauth2Provider();
    const secretDir = await Deno.makeTempDir({ prefix: "zenith-ea-secret-" });
    await Deno.writeTextFile(`${secretDir}/forge.secret`, SECRET);
    await Deno.writeTextFile(`${secretDir}/github.secret`, "not-a-real-secret");
    const oauth2 = (id: string, url: string, clientId: string, extra = {}) => ({
      type: "oauth2",
      id,
      label: id,
      issuer: url,
      authorizeUrl: `${url}/authorize`,
      tokenUrl: `${url}/token`,
      profileUrl: `${url}/user`,
      emailsUrl: `${url}/user/emails`,
      clientId,
      clientSecretFile: `${secretDir}/${id}.secret`,
      scopes: ["read:user"],
      autoCreate: true,
      mapping: {
        subject: "id",
        name: "name",
        username: "login",
        emails: { email: "email", verified: "verified", primary: "primary" },
      },
      ...extra,
    });
    const ea = await EngineAuth.start({
      providers: [
        oauth2("forge", forge.url, "forge-client", {
          tokenCheck: {
            url: `${forge.url}/applications/{clientId}/token`,
            clientIdPointer: "/app/client_id",
          },
        }),
        oauth2("github", github.url, "gh-client"),
      ],
    }, { socket: true });
    try {
      // engine/status says what each provider accepts.
      const st = await new AccountSocketClient(ea.socket!).engineStatus();
      const accepts = Object.fromEntries((st.providers ?? []).map((p) => [p.id, p.accepts]));
      assertEquals(accepts, { forge: ["code", "accessToken"], github: ["code"] });

      const db = memoryDb();
      const z = zenith(ea, db, { social: { providers: ["forge", "github"] }, passkeys: false });
      const signIn = (provider: string, token: string, id?: string) =>
        z.call("POST", "/users", {
          body: { authData: { [provider]: { ...(id ? { id } : {}), access_token: token } } },
        });

      // A token the provider says was issued to our client: signs up, then signs in.
      const up = await signIn("forge", "gho_ours", "7777");
      assertEquals(up.status, 201, JSON.stringify(up.body));
      assertEquals(up.body.email, "forgey@example.test");
      const checks = forge.requests.filter((r) => r === "/applications/forge-client/token");
      assertEquals(checks.length, 1, "engine-auth asked the provider's tokenCheck");
      const again = await signIn("forge", "gho_ours", "7777");
      assertEquals([again.status, again.body.objectId], [200, up.body.objectId]);

      // Issued to another app, or unknown to the provider: 101, and the profile is never read with it.
      const profileReads = forge.requests.filter((r) => r === "/user").length;
      for (const token of ["gho_theirs", "gho_unknown"]) {
        const r = await signIn("forge", token);
        assertEquals([r.status, r.body.code], [404, 101], `${token}: ${JSON.stringify(r.body)}`);
      }
      assertEquals(forge.requests.filter((r) => r === "/user").length, profileReads);

      // The provider's check is down: 502, Parse's 100, and a message that names no URL.
      const down = await signIn("forge", "gho_down");
      assertEquals([down.status, down.body.code], [502, 100], JSON.stringify(down.body));
      assert(!String(down.body.error).includes("127.0.0.1"), down.body.error);

      // Without tokenCheck (github): refused by Zenith before engine-auth, which never reaches the provider.
      const before = github.tokenRequests.length;
      const gh = await signIn("github", "gho_good", "4242");
      assertEquals([gh.status, gh.body.code], [404, 101], JSON.stringify(gh.body));
      assertEquals(github.tokenRequests.length, before);
      // engine-auth would refuse it too (invalid_request), had Zenith sent it.
      const direct = await fetch(`${ea.url}/api/login/social`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "zenith", provider: "github", accessToken: "gho_good" }),
      });
      assertEquals([direct.status, (await direct.json()).error], [400, "invalid_request"]);
    } finally {
      await ea.stop();
      await forge.close();
      await github.close();
      await Deno.remove(secretDir, { recursive: true }).catch(() => {});
    }
  },
});
