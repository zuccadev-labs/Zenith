/**
 * Parse users and sessions on top of the real engine-auth: its binary, its FFI library
 * (`libzutool_auth`) and plain HTTP, like production. Two facades share one database to stand for
 * two Zenith instances behind a balancer.
 *
 *   ENGINE_AUTH_BIN=…/target/debug/engine-auth ZUTOOL_LIB_DIR=…/target/debug \
 *     deno test -A --no-check tests/integration/engine-auth.test.ts
 *
 * Without both variables the tests are skipped. With `ZENITH_TEST_MONGO=mongodb://host:port` they run
 * on MongoDB through Zenith's own adapter (a fresh database per test) instead of in memory.
 */
import { assert, assertEquals, assertMatch, assertNotEquals, assertRejects } from "@std/assert";
import { composeTraitDescriptors, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { UserManagementTrait } from "../../src/traits/auth/user.trait.ts";
import {
  type AuthCrud,
  EngineAuthFacade,
  openVerifier,
  ParseError,
} from "../../src/traits/auth/engine-auth.ts";
import { buildDynamicRouter } from "../../src/core/router.ts";
import {
  createRequestHandler,
  extractContext,
  resolveAuthentication,
} from "../../src/core/pipeline.ts";
import {
  createMongoAdapter,
  DatabaseMongoTrait,
} from "../../src/adapters/database/mongo.adapter.ts";
import { MongoClient } from "mongodb";
import { ZenCloud } from "../../src/core/cloud.ts";
import { AccountSocketClient, missingCapabilities } from "../../src/traits/auth/account-client.ts";
import { DatabaseSync } from "node:sqlite";

import { AUD, BIN, EngineAuth, engineAuthAtLeast, LIB_DIR, PASSWORD } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const ignore = !BIN || !LIB_DIR;
// The account socket's session operations and the richer account/import (username, bcrypt hashes, warnings).
const ignoreBefore0113 = ignore || !engineAuthAtLeast("0.1.13");
// User names under RFC 8265 (PRECIS): account/username-check, the username refusals and the prompt of imports.
const ignoreBefore0114 = ignore || !engineAuthAtLeast("0.1.14");
// E-mail required at sign-up, accounts.identifiers, grace mode (verifyBy) and account/purged-since.
const ignoreBefore0116 = ignore || !engineAuthAtLeast("0.1.16");
// The purge flow waits for engine-auth's sweep, which runs every 5 minutes: opt in with ENGINE_AUTH_PURGE_WAIT=1.
const ignorePurgeWait = ignoreBefore0116 || Deno.env.get("ENGINE_AUTH_PURGE_WAIT") !== "1";
// engine/status with features and capabilities (the auth facade split into auth_core and auth_* features).
const ignoreBefore020 = ignore || !engineAuthAtLeast("0.2.0");
const SESSION_KEY = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));

// ─── A database with the semantics the facade relies on ─────────────────────

function memoryDb() {
  const cols = new Map<string, Map<string, Record<string, any>>>();
  const col = (c: string) => cols.get(c) ?? cols.set(c, new Map()).get(c)!;
  const matches = (doc: Record<string, any>, where: Record<string, any> = {}) =>
    Object.entries(where).every(([k, v]) => {
      const have = k === "objectId" ? doc.objectId : doc[k];
      if (v && typeof v === "object" && "$lt" in v) return typeof have === "number" && have < v.$lt;
      return have === v;
    });
  let n = 0;
  const db: AuthCrud & { cols: typeof cols; calls: { updateIf: number } } = {
    cols,
    calls: { updateIf: 0 },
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
    // Atomic like Mongo's updateOne with a filter: check and write in one synchronous step.
    updateIf: async (c, id, cond, data) => {
      db.calls.updateIf++;
      const d = col(c).get(id);
      if (!d || !matches(d, cond)) return null;
      Object.assign(d, structuredClone(data));
      return d;
    },
    delete: async (c, id) => void col(c).delete(id),
  };
  return db;
}

/** What the tests need besides the CRUD itself: look inside `_User`/`_Session`, age tokens. */
interface TestDb {
  crud: AuthCrud;
  user(id: string): Promise<Record<string, any> | null>;
  sessions(): Promise<Record<string, any>[]>;
  expireAccess(): Promise<void>;
  close(): Promise<void>;
}

let dbn = 0;
const opened: TestDb[] = [];
const closeAll = async () => {
  for (const d of opened.splice(0)) await d.close();
};
async function testDb(): Promise<TestDb> {
  const d = await openTestDb();
  opened.push(d);
  return d;
}
async function openTestDb(): Promise<TestDb> {
  if (!MONGO) {
    const m = memoryDb();
    return {
      crud: m,
      user: async (id) => m.cols.get("_User")?.get(id) ?? null,
      sessions: async () => [...(m.cols.get("_Session")?.values() ?? [])],
      expireAccess: async () => {
        for (const s of m.cols.get("_Session")?.values() ?? []) s.accessExp = 0;
      },
      close: async () => {},
    };
  }
  // Zenith's real adapter, reached the way the facade reaches it: the trait's `database-crud`.
  const client = await new MongoClient(MONGO).connect();
  const db = client.db(`zenith_ea_${Deno.pid}_${++dbn}`);
  const traits = composeTraitDescriptors([DatabaseMongoTrait] as any).traits as Record<string, any>;
  traits.injectMongoPlugin(createMongoAdapter(db));
  const crud = traits["database-crud"] as AuthCrud;
  const strip = ({ _id, ...d }: Record<string, any>) => ({ objectId: String(_id), ...d });
  return {
    crud,
    user: async (id) => {
      const d = await db.collection("_User").findOne({ _id: id as any });
      return d ? strip(d) : null;
    },
    sessions: async () => (await db.collection("_Session").find().toArray()).map(strip),
    expireAccess: async () =>
      void (await db.collection("_Session").updateMany({}, { $set: { accessExp: 0 } })),
    close: async () => {
      await db.dropDatabase();
      await client.close();
    },
  };
}

// ─── A Zenith instance: composed trait + the real pipeline ───────────────────

function zenith(
  ea: EngineAuth,
  db: AuthCrud,
  configure = true,
  extra: Record<string, unknown> = {},
) {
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
  if (configure) {
    composed["user-manager"].configure({
      issuer: ea.url,
      clientId: "zenith",
      audience: AUD,
      sessionKey: SESSION_KEY,
      libDir: LIB_DIR,
      ...extra,
    });
  }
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
    opts: {
      body?: unknown;
      token?: string;
      bearer?: string;
      ip?: string;
      master?: boolean;
    } = {},
  ) => {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (opts.master) headers["x-parse-master-key"] = "m";
    if (opts.token) headers["x-parse-session-token"] = opts.token;
    if (opts.bearer) headers["authorization"] = `Bearer ${opts.bearer}`;
    const req = new Request(`http://zenith.test${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    (req as any).__socketAddr = {
      hostname: opts.ip ?? (opts.master ? "127.0.0.1" : "198.51.100.20"),
    };
    const r = await handle(req);
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { call, composed };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

Deno.test({
  name: "engine-auth facade: sign up, log in, /users/me and ctx.auth like Parse",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    try {
      const t = await testDb();
      const db = t.crud;
      const z = zenith(ea, db);

      const su = await z.call("POST", "/users", {
        body: {
          username: "leo",
          email: "Leo@Example.test",
          password: PASSWORD,
          emailVerified: true,
          color: "verde",
        },
      });
      assertEquals(su.status, 201, JSON.stringify(su.body));
      assertMatch(su.body.sessionToken, /^r:[0-9a-f]{64}$/);
      const profile = (await t.user(su.body.objectId))!;
      assertEquals([profile.username, profile.email, profile.emailVerified, profile.color], [
        "leo",
        "leo@example.test",
        false,
        "verde",
      ], "a client cannot mark itself verified");

      const session = (await t.sessions())[0];
      assert(!JSON.stringify(session).includes("zrt_"), "the refresh token is stored sealed");
      assertNotEquals(
        session.tokenHash,
        su.body.sessionToken,
        "only the hash of the session token is stored",
      );

      const li = await z.call("POST", "/login", { body: { username: "LEO", password: PASSWORD } });
      assertEquals(li.status, 200, JSON.stringify(li.body));
      assertEquals([li.body.objectId, li.body.username], [su.body.objectId, "leo"]);
      assertEquals(
        (await z.call("POST", "/login", {
          body: { email: "leo@example.test", password: PASSWORD },
        })).status,
        200,
      );

      const bad = await z.call("POST", "/login", {
        body: { username: "leo", password: "no es esta" },
      });
      assertEquals([bad.status, bad.body.code], [404, 101]);
      assertEquals(
        (await z.call("GET", "/login?username=leo&password=x")).status,
        405,
        "no credentials in URLs",
      );

      // Parse's verifyPassword: who it is, without a session here nor in engine-auth.
      const before = (await t.sessions()).length;
      const verify = (body: unknown) => z.call("POST", "/verifyPassword", { body });
      const right = await verify({ username: "leo", password: PASSWORD });
      assertEquals([right.status, right.body.objectId, right.body.sessionToken], [
        200,
        su.body.objectId,
        undefined,
      ], JSON.stringify(right.body));
      const wrong = await verify({ username: "leo", password: "no es esta" });
      assertEquals([wrong.status, wrong.body], [bad.status, bad.body], "as /login answers");
      assertEquals((await verify({ username: "leo" })).body.code, 201);
      assertEquals((await z.call("GET", "/verifyPassword?username=leo&password=x")).status, 405);
      assertEquals((await t.sessions()).length, before);

      const me = await z.call("GET", "/users/me", { token: li.body.sessionToken });
      assertEquals([me.status, me.body.objectId, me.body.sessionToken], [
        200,
        su.body.objectId,
        li.body.sessionToken,
      ]);
      // Parse's GET /sessions/me: the session in Parse's shape, never its sealed refresh token.
      const sess = await z.call("GET", "/sessions/me", { token: li.body.sessionToken });
      assertEquals(sess.status, 200, JSON.stringify(sess.body));
      assertEquals([sess.body.sessionToken, sess.body.user.objectId, sess.body.expiresAt.__type], [
        li.body.sessionToken,
        su.body.objectId,
        "Date",
      ]);
      for (const k of ["refresh", "tokenHash", "leaseUntil", "sub"]) {
        assertEquals(sess.body[k], undefined, k);
      }
      assertEquals(
        (await z.call("GET", "/sessions/me", { token: "r:" + "0".repeat(64) })).body.code,
        209,
      );
      const who = await z.call("GET", "/whoami", { token: li.body.sessionToken });
      assertEquals([who.body.userId, who.body.via], [su.body.objectId, "session"]);
      assertEquals(
        (await z.call("GET", "/whoami", { token: "r:" + "0".repeat(64) })).body,
        null,
        "unknown handle: anonymous",
      );
      assertEquals(
        (await z.call("GET", "/users/me", { token: "r:" + "0".repeat(64) })).body.code,
        209,
      );

      const dup = await z.call("POST", "/users", {
        body: { username: "otro", email: "leo@example.test", password: PASSWORD },
      });
      assertEquals([dup.status, dup.body.code], [400, 202]);
      const weak = await z.call("POST", "/users", {
        body: { username: "ana", email: "ana@example.test", password: "corta" },
      });
      assertEquals([weak.status, weak.body.code], [400, 142]);
      assertEquals(
        (await z.call("POST", "/users", { body: { username: "ana", password: PASSWORD } })).body
          .code,
        204,
      );
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

Deno.test({
  name: "engine-auth facade: Zen.Cloud login and logout triggers run, and beforeLogin can refuse",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    const seen: string[] = [];
    try {
      ZenCloud.beforeLogin((r) => {
        seen.push(`beforeLogin:${r.object.username}`);
        if (r.object.username === "blocked") throw new Error("This account is suspended.");
      });
      ZenCloud.afterLogin((r) => void seen.push(`afterLogin:${r.object.username}`));
      ZenCloud.beforeLogout((r) =>
        void seen.push(`beforeLogout:${r.user?.objectId ? "user" : "?"}`)
      );
      ZenCloud.afterLogout(() => {
        seen.push("afterLogout");
        throw new Error("a failing afterLogout does not undo the logout");
      });
      const t = await testDb();
      const z = zenith(ea, t.crud);
      for (const username of ["okay", "blocked"]) {
        const su = await z.call("POST", "/users", {
          body: { username, email: `${username}@example.test`, password: PASSWORD },
        });
        assertEquals(su.status, 201, JSON.stringify(su.body));
      }
      const before = (await t.sessions()).length;

      const refused = await z.call("POST", "/login", {
        body: { username: "blocked", password: PASSWORD },
      });
      assertEquals([refused.status, refused.body], [400, {
        code: 142,
        error: "This account is suspended.",
      }]);
      assertEquals((await t.sessions()).length, before, "no Zenith session for a refused login");

      const li = await z.call("POST", "/login", { body: { username: "okay", password: PASSWORD } });
      assertEquals(li.status, 200, JSON.stringify(li.body));
      const out = await z.call("POST", "/logout", { token: li.body.sessionToken });
      assertEquals(out.status, 200);
      const after = await z.call("GET", "/users/me", { token: li.body.sessionToken });
      assertNotEquals(after.status, 200, "the session ended despite the failing afterLogout");
      assertEquals(seen, [
        "beforeLogin:blocked",
        "beforeLogin:okay",
        "afterLogin:okay",
        "beforeLogout:user",
        "afterLogout",
      ]);
    } finally {
      // The registry is process-wide: leave no hooks behind for the other tests.
      for (const hook of ["beforeLogin", "afterLogin", "beforeLogout", "afterLogout"] as const) {
        ZenCloud[hook](() => {});
      }
      await closeAll();
      await ea.stop();
    }
  },
});

Deno.test({
  name:
    "engine-auth facade: access tokens from other services are verified by FFI, audience enforced",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    try {
      await ea.cli(["user", "add", "ana@example.test"], `${PASSWORD}\n`);
      const t = await testDb();
      const z = zenith(ea, t.crud);
      const login = async (audience: string) =>
        (await (await fetch(`${ea.url}/api/login`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            clientId: "zenith",
            login: "ana@example.test",
            password: PASSWORD,
            audience: [audience],
          }),
        })).json()).access_token as string;

      const who = await z.call("GET", "/whoami", { bearer: await login(AUD) });
      assertEquals([who.body.via, who.body.clientId], ["bearer", "zenith"]);
      assertMatch(who.body.userId, /^[0-9a-f-]{36}$/);
      assertEquals(
        (await z.call("GET", "/whoami", { bearer: await login("https://otro.example.test") })).body,
        null,
        "a token for another service is not accepted",
      );

      // A key rotated in engine-auth: the new token is accepted after one JWKS refetch.
      const rot = await ea.cli(["keys", "rotate", "EdDSA"]);
      assert(rot.ok, JSON.stringify(rot.out));
      await new Promise((r) => setTimeout(r, 31_000)); // the facade refetches at most every 30 s; engine-auth reloads keys every 30 s
      const after = await z.call("GET", "/whoami", { bearer: await login(AUD) });
      assertEquals(after.body?.via, "bearer", "rotation is picked up");
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

Deno.test({
  name:
    "engine-auth facade: two instances refresh one session once (lease), logout and disable end it",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    try {
      await ea.cli(["user", "add", "ana@example.test", "--username", "ana"], `${PASSWORD}\n`);
      const tdb = await testDb();
      const db = tdb.crud;
      const a = zenith(ea, db), b = zenith(ea, db);
      const t =
        (await a.call("POST", "/login", { body: { username: "ana", password: PASSWORD } })).body
          .sessionToken;

      // Expired access token, the same session on both instances at the same moment, several times.
      for (let round = 0; round < 3; round++) {
        await tdb.expireAccess();
        const r = await Promise.all([
          a.call("GET", "/whoami", { token: t }),
          b.call("GET", "/whoami", { token: t }),
          a.call("GET", "/whoami", { token: t }),
          b.call("GET", "/whoami", { token: t }),
        ]);
        for (const x of r) {
          assertEquals(x.body?.via, "session", `round ${round}: every request is authenticated`);
        }
      }
      assertEquals(
        (await tdb.sessions()).length,
        1,
        "the session survived: engine-auth never saw a reused refresh token",
      );

      // Logout on A ends it everywhere, including engine-auth.
      await a.call("POST", "/logout", { token: t });
      assertEquals(
        (await a.call("GET", "/whoami", { token: t })).body,
        null,
        "at once on the instance that logged out",
      );
      await new Promise((r) => setTimeout(r, 5_100));
      assertEquals(
        (await b.call("GET", "/whoami", { token: t })).body,
        null,
        "within the 5 s cache on the others",
      );
      assertEquals((await tdb.sessions()).length, 0);

      // An account disabled in engine-auth stops at the next refresh, and its session is removed.
      const t2 =
        (await a.call("POST", "/login", { body: { username: "ana", password: PASSWORD } })).body
          .sessionToken;
      assertEquals((await a.call("GET", "/whoami", { token: t2 })).body?.via, "session");
      // What an open WebSocket with a cell asks, by the session and not by its token (cells/renewal.ts).
      const auth = b.composed.authentication;
      const ref = await auth.sessionRef(
        (await a.call("POST", "/login", { body: { username: "ana", password: PASSWORD } })).body
          .sessionToken,
      );
      await tdb.expireAccess();
      const me = (await a.call("GET", "/whoami", { token: t2 })).body;
      assertEquals((await auth.sessionIdentity(ref))?.sub, me.userId);
      assert((await ea.cli(["user", "disable", "ana@example.test"])).ok);
      await tdb.expireAccess();
      assertEquals(await auth.sessionIdentity(ref), null);
      await new Promise((r) => setTimeout(r, 5_100));
      assertEquals((await b.call("GET", "/whoami", { token: t2 })).body, null);
      assertEquals((await tdb.sessions()).length, 0);
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

Deno.test({
  name:
    "engine-auth facade: engine-auth down denies without deleting; failures limit the user, not Zenith",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    try {
      await ea.cli(["user", "add", "ana@example.test"], `${PASSWORD}\n`);
      await ea.cli(["user", "add", "eva@example.test"], `${PASSWORD}\n`);
      const tdb = await testDb();
      const db = tdb.crud;
      const z = zenith(ea, db);
      // Ten failures from one address; another user of the same Zenith is not locked out.
      for (let i = 0; i < 10; i++) {
        await z.call("POST", "/login", {
          body: { email: `x${i}@example.test`, password: "mal" },
          ip: "203.0.113.9",
        });
      }
      assertEquals(
        (await z.call("POST", "/login", {
          body: { email: "eva@example.test", password: PASSWORD },
          ip: "203.0.113.9",
        })).status,
        429,
      );
      const t = (await z.call("POST", "/login", {
        body: { email: "ana@example.test", password: PASSWORD },
        ip: "198.51.100.7",
      })).body.sessionToken;
      assertMatch(t, /^r:/);

      // Unreachable engine-auth: the refresh fails closed but the session is kept for later.
      const down = new EngineAuthFacade(
        {
          issuer: ea.url,
          url: "http://127.0.0.1:9",
          clientId: "zenith",
          audience: AUD,
          sessionKey: SESSION_KEY,
          libDir: LIB_DIR,
        },
        db,
        { log: () => {} },
      );
      await tdb.expireAccess();
      const refused = await assertRejects(() => down.verifySession(t), ParseError);
      assertEquals([refused.status, refused.code], [503, 100], "not a 209: apps would sign out");
      const left = await tdb.sessions();
      assertEquals(left.length, 1);
      assertEquals(left[0].leaseUntil, 0, "the lease is released");
      assertEquals(
        (await z.call("GET", "/whoami", { token: t })).body?.via,
        "session",
        "back to normal once engine-auth answers",
      );
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

Deno.test({
  name:
    "engine-auth facade: not configured means 503 and anonymous, bad configuration refuses to start",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    try {
      const db = (await testDb()).crud;
      const z = zenith(ea, db, false);
      assertEquals(
        (await z.call("POST", "/login", { body: { username: "a", password: "b" } })).status,
        503,
      );
      const base = {
        issuer: ea.url,
        clientId: "zenith",
        audience: AUD,
        sessionKey: SESSION_KEY,
        libDir: LIB_DIR,
      };
      const refuses = (cfg: any, crud: any = db) => {
        try {
          new EngineAuthFacade(cfg, crud);
          return false;
        } catch {
          return true;
        }
      };
      assert(refuses({ ...base, sessionKey: "corta" }), "short key");
      assert(refuses({ ...base, audience: "" }), "no audience");
      assert(
        refuses(base, { ...db, updateIf: undefined }),
        "no conditional updates: no safe refresh",
      );
      assert(!refuses(base));
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

// ─── Two-factor sign-in (engine-auth 0.1.9+) ─────────────────────────────────

/** RFC 6238 (SHA-1, 30 s, 6 digits) for `step` time steps from now, as an authenticator app computes it. */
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

Deno.test({
  name:
    "engine-auth facade: TOTP enrolment, the two-step /login, recovery codes and the MFA policy",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start({
      mfa: { totp: true, providers: ["local"], issuerLabel: "Zenith test" },
    });
    try {
      const t = await testDb();
      const db = t.crud;
      const z = zenith(ea, db);

      const su = await z.call("POST", "/users", {
        body: { username: "eva", email: "eva@example.test", password: PASSWORD },
      });
      assertEquals(su.status, 201, JSON.stringify(su.body));
      const token = su.body.sessionToken;

      const st = await z.call("GET", "/account/mfa", { token });
      assertEquals(st.status, 200, JSON.stringify(st.body));
      assertEquals([st.body.available, st.body.totp, st.body.sessionMfa], [true, false, false]);

      const en = await z.call("POST", "/account/mfa/totp/enroll", { token, body: {} });
      assertEquals(en.status, 200, JSON.stringify(en.body));
      assertMatch(en.body.otpauthUri, /^otpauth:\/\/totp\//);
      const secret = en.body.secret as string;

      const wrong = await z.call("POST", "/account/mfa/totp/confirm", {
        token,
        body: { code: (Number(await totp(secret)) + 1) % 1_000_000 + "" },
      });
      assertEquals(wrong.body.code, 210, JSON.stringify(wrong.body));
      const ok = await z.call("POST", "/account/mfa/totp/confirm", {
        token,
        body: { code: await totp(secret) },
      });
      assertEquals(ok.status, 200, JSON.stringify(ok.body));
      const recovery = ok.body.recoveryCodes as string[];
      assertEquals(recovery.length, 10);

      // Now the password alone opens nothing.
      const first = await z.call("POST", "/login", {
        body: { username: "eva", password: PASSWORD },
      });
      assertEquals([first.status, first.body.code], [401, 210], JSON.stringify(first.body));
      assert(typeof first.body.mfaToken === "string" && first.body.mfaToken.length > 10);
      assertEquals(first.body.methods.includes("totp"), true);
      const sessionsBefore = (await t.sessions()).length;

      const bad = await z.call("POST", "/login/mfa", {
        body: {
          mfaToken: first.body.mfaToken,
          code: "000000" === (await totp(secret, 1)) ? "111111" : "000000",
        },
      });
      assertEquals([bad.status, bad.body.code], [400, 210], JSON.stringify(bad.body));
      // The confirm spent this time step: the next one (accepted ±1 step) signs in.
      const second = await z.call("POST", "/login/mfa", {
        body: { mfaToken: first.body.mfaToken, code: await totp(secret, 1) },
      });
      assertEquals(second.status, 200, JSON.stringify(second.body));
      assertEquals(second.body.objectId, su.body.objectId);
      assertEquals((await t.sessions()).length, sessionsBefore + 1);
      const mfaToken = second.body.sessionToken;
      assertEquals((await z.call("GET", "/whoami", { token: mfaToken })).body.mfa, true);
      assertEquals((await z.call("GET", "/sessions/me", { token: mfaToken })).body.mfa, true);
      const spent = await z.call("POST", "/login/mfa", {
        body: { mfaToken: first.body.mfaToken, code: await totp(secret, 1) },
      });
      assertEquals(spent.body.code, 101, "an mfaToken works once");

      // A recovery code signs in once.
      const again = await z.call("POST", "/login", {
        body: { username: "eva", password: PASSWORD },
      });
      const viaRecovery = await z.call("POST", "/login/mfa", {
        body: { mfaToken: again.body.mfaToken, recoveryCode: recovery[0] },
      });
      assertEquals(viaRecovery.status, 200, JSON.stringify(viaRecovery.body));
      assertEquals((await z.call("GET", "/account/mfa", { token: mfaToken })).body.recoveryLeft, 9);

      // The policy: eva must use a second factor. The old password-only session is held back; the MFA one is not.
      const zp = zenith(ea, db, true, {
        mfa: { enabled: true, requiredUsers: [su.body.objectId] },
      });
      const held = await zp.call("GET", "/whoami", { token });
      assertEquals([held.status, held.body.code, held.body.mfaSetupRequired], [403, 210, true]);
      assertEquals((await zp.call("GET", "/users/me", { token })).body.mfaSetupRequired, true);
      assertEquals((await zp.call("GET", "/account/mfa", { token })).status, 200);
      assertEquals((await zp.call("GET", "/whoami", { token: mfaToken })).status, 200);
      const refused = await zp.call("POST", "/account/mfa/disable", {
        token: mfaToken,
        body: { recoveryCode: recovery[1] },
      });
      assertEquals([refused.status, refused.body.code], [403, 119]);

      // Without the policy, the user turns it off with a recovery code; the password alone works again.
      const off = await z.call("POST", "/account/mfa/disable", {
        token: mfaToken,
        body: { recoveryCode: recovery[1] },
      });
      assertEquals([off.status, off.body.disabled], [200, true], JSON.stringify(off.body));
      assertEquals(
        (await z.call("POST", "/login", { body: { username: "eva", password: PASSWORD } })).status,
        200,
      );
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

Deno.test({
  name:
    "engine-auth account socket (0.1.13): a user lists and ends only their own sessions; the master key any user's",
  ignore: ignoreBefore0113,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start({}, { socket: true });
    try {
      const t = await testDb();
      const z = zenith(ea, t.crud);
      z.composed["user-manager"].configureSessions({ api: new AccountSocketClient(ea.socket!) });

      const su = await z.call("POST", "/users", {
        body: { username: "sara", email: "sara@example.test", password: PASSWORD },
      });
      assertEquals(su.status, 201, JSON.stringify(su.body));
      const a = su.body.sessionToken as string;
      const login = async () =>
        (await z.call("POST", "/login", { body: { username: "sara", password: PASSWORD } })).body
          .sessionToken as string;
      const b = await login();
      const c = await login();
      const bob = await z.call("POST", "/users", {
        body: { username: "bruno", email: "bruno@example.test", password: PASSWORD },
      });
      const bobToken = bob.body.sessionToken as string;

      const list = await z.call("GET", "/account/sessions", { token: a });
      assertEquals(list.status, 200, JSON.stringify(list.body));
      const rows = list.body.results as Record<string, any>[];
      assertEquals(rows.length, 3);
      assertEquals(rows.filter((r) => r.current).length, 1);
      // A session's engine-auth id, as its own user sees it (the one marked current).
      const sidOf = async (token: string) =>
        (await z.call("GET", "/account/sessions", { token })).body.results.find((
          r: Record<string, any>,
        ) => r.current).sid as string;
      const [sa, sb] = [await sidOf(a), await sidOf(b)];
      for (const r of rows) {
        assertEquals(r.clientId, "zenith");
        assertMatch(r.createdAt, /^\d{4}-\d\d-\d\dT/);
        assertEquals(r.expiresAt.__type, "Date");
        assert(typeof r.objectId === "string", "each one is a _Session of this Zenith");
      }

      // Someone else's session is the same 404 as one that does not exist.
      const bobSid = (await z.call("GET", "/account/sessions", { token: bobToken })).body.results[0]
        .sid;
      for (const sid of [bobSid, "eas_doesnotexist"]) {
        const r = await z.call("DELETE", `/account/sessions/${sid}`, { token: a });
        assertEquals([r.status, r.body.code], [404, 101], JSON.stringify(r.body));
      }
      assertEquals((await z.call("GET", "/users/me", { token: bobToken })).status, 200);

      // Ending one: its handle stops at once, the others keep working.
      const one = await z.call("DELETE", `/account/sessions/${sb}`, { token: a });
      assertEquals([one.status, one.body.revoked], [200, 1], JSON.stringify(one.body));
      assertEquals((await z.call("GET", "/users/me", { token: b })).body.code, 209);
      assertEquals((await z.call("GET", "/users/me", { token: c })).status, 200);

      // Ending the others keeps the caller's.
      const others = await z.call("POST", "/account/sessions/revoke-others", { token: a });
      assertEquals([others.status, others.body.revoked], [200, 1], JSON.stringify(others.body));
      assertEquals((await z.call("GET", "/users/me", { token: c })).body.code, 209);
      assertEquals((await z.call("GET", "/users/me", { token: a })).status, 200);
      const left = await z.call("GET", "/account/sessions", { token: a });
      assertEquals(left.body.results.map((r: Record<string, any>) => r.sid), [sa]);
      // engine-auth ended them too: an expired access token cannot be refreshed into a session again.
      await t.expireAccess();
      assertEquals((await z.call("GET", "/users/me", { token: a })).status, 200);

      // The master key: a user's list, without a current one, and ending them all.
      assertEquals(
        (await z.call("GET", `/account/users/${bob.body.objectId}/sessions`)).status,
        401,
      );
      const m = await z.call("GET", `/account/users/${bob.body.objectId}/sessions`, {
        master: true,
      });
      assertEquals(m.status, 200, JSON.stringify(m.body));
      assertEquals(m.body.results.map((r: Record<string, any>) => [r.sid, r.current]), [[
        bobSid,
        false,
      ]]);
      const all = await z.call("POST", `/account/users/${bob.body.objectId}/sessions/revoke`, {
        master: true,
      });
      assertEquals([all.status, all.body.revoked], [200, 1], JSON.stringify(all.body));
      assertEquals((await z.call("GET", "/users/me", { token: bobToken })).body.code, 209);
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

Deno.test({
  name:
    "engine-auth account socket (0.1.13): account/import keeps the username and a Parse bcrypt hash; warns of what it drops",
  ignore: ignoreBefore0113,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start({}, { socket: true });
    try {
      const t = await testDb();
      const z = zenith(ea, t.crud);
      // The bcrypt test vector of OpenBSD's suite: "U*U" with cost 5 (Parse Server writes $2b$10$…).
      const bcrypt = "$2a$05$CCCCCCCCCCCCCCCCCCCCC.E5YPO9kmyuRGyh0XouQYb4YMJKvyOeW";
      const r = await new AccountSocketClient(ea.socket!).importAccounts([
        {
          id: "pAna000001",
          email: "ana.parse@example.test",
          emailVerified: true,
          username: "ana_parse",
          passwordHash: bcrypt,
        },
        { id: "pBad000002", email: "bad.parse@example.test", username: "no vale" },
        { id: "pMd5000003", email: "md5.parse@example.test", passwordHash: "$md5$abc$def" },
      ]);
      assertEquals(r.imported.sort(), ["pAna000001", "pBad000002", "pMd5000003"]);
      assertEquals(r.conflicts, []);
      assertEquals(
        (r.warnings ?? []).map((w) => [w.id, w.reason]).sort(),
        [["pBad000002", "bad_username"], ["pMd5000003", "unsupported_hash"]],
      );
      // An account that is already there is `existing`, untouched.
      const again = await new AccountSocketClient(ea.socket!).importAccounts([
        { id: "pAna000001", email: "ana.parse@example.test", username: "otro_nombre" },
      ]);
      assertEquals(again.existing, ["pAna000001"]);

      // The user signs in through Zenith with the username and the password Parse had, twice (the first sign-in
      // rehashes it with Argon2id).
      for (let i = 0; i < 2; i++) {
        const li = await z.call("POST", "/login", {
          body: { username: "ana_parse", password: "U*U" },
        });
        assertEquals(li.status, 200, JSON.stringify(li.body));
        assertEquals(li.body.objectId, "pAna000001");
      }
      const wrong = await z.call("POST", "/login", {
        body: { username: "ana_parse", password: "U*U*" },
      });
      assertEquals(wrong.body.code, 101);
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

Deno.test({
  name:
    "engine-auth 0.1.14: username check, PRECIS refusals as 142, and the username prompt of an imported account",
  ignore: ignoreBefore0114,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start({}, { socket: true });
    try {
      const t = await testDb();
      const z = zenith(ea, t.crud);
      const api = new AccountSocketClient(ea.socket!);
      const um = z.composed["user-manager"];
      um.configureAccountLookup({ api });
      um.configureAccount({
        api,
        mail: {
          sendMail: async () => {},
          sendPasswordResetEmail: async () => {},
          sendVerificationEmail: async () => {},
        },
        links: { resetPassword: "https://x/r?t={token}", verifyEmail: "https://x/v?t={token}" },
        appName: "test",
      });

      const su = await z.call("POST", "/users", {
        body: { username: "Pérez", email: "perez@example.test", password: PASSWORD },
      });
      assertEquals(su.status, 201, JSON.stringify(su.body));

      // The check: valid and free, taken whatever the case (one key for Pérez and pérez), invalid with its reason.
      const check = (username: string) =>
        z.call("POST", "/account/username/check", { body: { username } });
      assertEquals((await check("maría.josé")).body, { available: true, username: "maría.josé" });
      assertEquals((await check("pérez")).body, { available: false, username: "pérez" });
      assertEquals((await check("ＡＢＣ")).body, { available: true, username: "ABC" });
      for (
        const [name, reason] of [
          ["jo", "username_length"],
          ["juan pérez", "username_character"],
          ["pаypal", "username_mixed_script"],
        ]
      ) {
        const r = await check(name);
        assertEquals([r.status, r.body.code, r.body.reason], [400, 142, reason], name);
      }

      // Sign-up and rename refuse the same names with the same answer.
      const bad = await z.call("POST", "/users", {
        body: { username: "pаypal", email: "mixed@example.test", password: PASSWORD },
      });
      assertEquals([bad.status, bad.body.code, bad.body.reason], [
        400,
        142,
        "username_mixed_script",
      ]);
      const rename = await z.call("POST", "/account/username", {
        token: su.body.sessionToken,
        body: { username: "jo" },
      });
      assertEquals([rename.status, rename.body.code, rename.body.reason], [
        400,
        142,
        "username_length",
      ]);

      // An account imported from Parse with a name engine-auth does not accept: a suggestion, then the prompt.
      const imp = await api.importAccounts([{
        id: "pJuan00001",
        email: "juan@example.test",
        username: "juan pérez",
        passwordHash: "$2a$05$CCCCCCCCCCCCCCCCCCCCC.E5YPO9kmyuRGyh0XouQYb4YMJKvyOeW",
      }]);
      assertEquals(imp.warnings?.map((w) => [w.id, w.reason, w.suggestion]), [[
        "pJuan00001",
        "bad_username",
        "juan-pérez",
      ]]);
      const li = await z.call("POST", "/login", {
        body: { email: "juan@example.test", password: "U*U" },
      });
      assertEquals(li.status, 200, JSON.stringify(li.body));
      assertEquals([li.body.usernameRequired, li.body.usernameSuggestion], [true, "juan-pérez"]);
      const token = li.body.sessionToken as string;
      const me = await z.call("GET", "/users/me", { token });
      assertEquals([me.body.usernameRequired, me.body.usernameSuggestion], [true, "juan-pérez"]);
      // Choosing one ends the prompt.
      const chosen = await z.call("POST", "/account/username", {
        token,
        body: { username: "juan-pérez" },
      });
      assertEquals(
        [chosen.status, chosen.body.username],
        [200, "juan-pérez"],
        JSON.stringify(chosen.body),
      );
      const after = await z.call("GET", "/users/me", { token });
      assertEquals([after.body.usernameRequired, after.body.username], [undefined, "juan-pérez"]);
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

/** engine-auth's mail and grace mode, with the messages left in a directory (no SMTP in tests). */
async function graceConfig(graceS = 3600) {
  const outbox = await Deno.makeTempDir({ prefix: "zenith-ea-outbox-" });
  return {
    mail: { from: "auth@example.test", outbox },
    emailVerification: { mode: "grace", graceS },
  };
}

Deno.test({
  name:
    "engine-auth 0.1.16: grace mode puts emailVerified and verifyBy in sign-up and /users/me; the new refusals map to Parse",
  ignore: ignoreBefore0116,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start(await graceConfig(), { socket: true });
    try {
      const t = await testDb();
      const z = zenith(ea, t.crud);
      z.composed["user-manager"].configureAccountLookup({
        api: new AccountSocketClient(ea.socket!),
      });

      // A Parse SDK signs up with the e-mail as its username: accepted, no name sent to engine-auth.
      const before = Date.now();
      const su = await z.call("POST", "/users", {
        body: { username: "ana@example.test", email: "ana@example.test", password: PASSWORD },
      });
      assertEquals(su.status, 201, JSON.stringify(su.body));
      assertEquals([su.body.emailVerified, su.body.verifyBy?.__type], [false, "Date"]);
      const by = Date.parse(su.body.verifyBy.iso);
      assert(
        by >= before + 3_590_000 && by <= Date.now() + 3_601_000,
        `verifyBy ${su.body.verifyBy.iso} is an hour away`,
      );
      // The verifier (libzutool_auth) reads the session: /users/me and a bearer access token both work.
      const me = await z.call("GET", "/users/me", { token: su.body.sessionToken });
      assertEquals([me.status, me.body.verifyBy?.iso], [200, su.body.verifyBy.iso]);
      const li = await z.call("POST", "/login", {
        body: { email: "ana@example.test", password: PASSWORD },
      });
      assertEquals([li.status, li.body.verifyBy?.iso], [200, su.body.verifyBy.iso]);

      // A username another account has: 202; the same e-mail: 202 (engine-auth's account_exists) or 203.
      const first = await z.call("POST", "/users", {
        body: { username: "eva", email: "eva@example.test", password: PASSWORD },
      });
      assertEquals(first.status, 201, JSON.stringify(first.body));
      const taken = await z.call("POST", "/users", {
        body: { username: "Eva", email: "eva2@example.test", password: PASSWORD },
      });
      assertEquals([taken.status, taken.body.code], [400, 202], JSON.stringify(taken.body));
      const noEmail = await z.call("POST", "/users", {
        body: { username: "zoe", password: PASSWORD },
      });
      assertEquals([noEmail.status, noEmail.body.code], [400, 204]);
    } finally {
      await ea.stop();
      await closeAll();
    }
    // accounts.identifiers: ["email"]: a username is refused (142, identifier_not_allowed), the e-mail as one is not.
    const only = await EngineAuth.start({ accounts: { identifiers: ["email"] } });
    try {
      const t = await testDb();
      const z = zenith(only, t.crud);
      const named = await z.call("POST", "/users", {
        body: { username: "eva", email: "eva@example.test", password: PASSWORD },
      });
      assertEquals([named.status, named.body.code, named.body.reason], [
        400,
        142,
        "identifier_not_allowed",
      ]);
      const plain = await z.call("POST", "/users", {
        body: { username: "eva@example.test", email: "eva@example.test", password: PASSWORD },
      });
      assertEquals(plain.status, 201, JSON.stringify(plain.body));
    } finally {
      await only.stop();
      await closeAll();
    }
  },
});

Deno.test({
  name:
    "engine-auth 0.1.16: an account past its grace period is swept by engine-auth and the purge sync deletes Zenith's side",
  ignore: ignorePurgeWait,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start(await graceConfig(), { socket: true });
    try {
      const t = await testDb();
      const z = zenith(ea, t.crud);
      const api = new AccountSocketClient(ea.socket!);
      const um = z.composed["user-manager"];
      um.configureAccountLookup({ api });
      const late = await z.call("POST", "/users", {
        body: { username: "late", email: "late@example.test", password: PASSWORD },
      });
      const kept = await z.call("POST", "/users", {
        body: { username: "kept", email: "kept@example.test", password: PASSWORD },
      });
      assertEquals([late.status, kept.status], [201, 201]);
      const lateId = late.body.objectId as string;
      // graceS is an hour at least: move this account's deadline into the past in engine-auth's own database.
      const sql = new DatabaseSync(`${ea.dir}/auth.db`);
      sql.prepare("UPDATE users SET verify_by = ? WHERE id = ?").run(
        Math.floor(Date.now() / 1000) - 5,
        lateId,
      );
      sql.close();
      // engine-auth sweeps 5 minutes after it starts, then every 5 minutes.
      const deadline = Date.now() + 330_000;
      let listed: { id: string; reason: string }[] = [];
      while (Date.now() < deadline) {
        listed = (await api.purgedSince({ since: 0 })).accounts;
        if (listed.length) break;
        await new Promise((r) => setTimeout(r, 5000));
      }
      assertEquals(listed.map((a) => [a.id, a.reason]), [[lateId, "email_unverified"]]);
      assert(await t.user(lateId), "Zenith still has the profile before the sync");

      const audit: unknown[] = [];
      const sync = um.configurePurgeSync({
        api,
        // The CRUD is not composed here (its pipeline runs in tests/unit/purge-sync.test.ts): a plain delete.
        crud: {
          listClass: async () => ({ results: [] }),
          cloudDelete: async (c: string, id: string) => {
            if (!(await t.crud.findOne(c, { where: { objectId: id } }))) {
              throw Object.assign(new Error("not found"), { code: 101 });
            }
            await t.crud.delete(c, id);
          },
        },
        log: () => {},
        audit: (e: unknown) => audit.push(e),
      });
      assertEquals(await sync.tick(), 1);
      assertEquals(await t.user(lateId), null);
      assert((await t.sessions()).every((s) => s.sub !== lateId), "its sessions are gone");
      assert(await t.user(kept.body.objectId), "the other account stays");
      assertEquals(audit, [{ userId: lateId, reason: "email_unverified", outcome: "success" }]);
      const gone = await z.call("GET", "/users/me", { token: late.body.sessionToken });
      assertEquals(gone.status, 400);
      // The cursor is past it: another round does nothing.
      assertEquals(await sync.tick(), 0);
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

Deno.test({
  name:
    "FFI verifier: auth_core answers when ZUTOOL_LIB_DIR has it, the auth facade when not; both verify a real token",
  ignore,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    try {
      const v = openVerifier(LIB_DIR);
      const hasCore = await Deno.stat(`${LIB_DIR}/libzutool_auth_core.so`).then(
        () => true,
        () => false,
      );
      assertEquals(v.id, hasCore ? "auth_core" : "auth");
      assertEquals(v.skipped.length, hasCore ? 0 : 1);

      const r = await fetch(`${ea.url}/api/signup`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clientId: "zenith",
          email: "ffi@example.test",
          password: PASSWORD,
          audience: [AUD],
        }),
      });
      const tokens = await r.json();
      assertEquals(r.status, 201, tokens.error);
      const jwks = await (await fetch(`${ea.url}/.well-known/jwks.json`)).json();
      const ok = v.feature.call<Record<string, unknown>>("auth.verify", {
        token: tokens.access_token,
        jwks,
        issuer: ea.url,
        audience: AUD,
      });
      assertEquals(ok.refused, undefined, JSON.stringify(ok));
      assert(typeof ok.sub === "string" && ok.sub.length > 0);
      const bad = v.feature.call<Record<string, unknown>>("auth.verify", {
        token: tokens.access_token,
        jwks,
        issuer: ea.url,
        audience: "https://otro.example.test",
      });
      assert(bad.refused, "another audience is refused");
      v.feature.close();
    } finally {
      await ea.stop();
    }
  },
});

Deno.test({
  name:
    "engine/status (0.2.0): features and capabilities, and what an app asks that engine-auth lacks",
  ignore: ignoreBefore020,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const plain = await EngineAuth.start({}, { socket: true });
    try {
      const st = await new AccountSocketClient(plain.socket!).engineStatus();
      assert(Array.isArray(st.features), JSON.stringify(st));
      assert(st.features!.some((f) => f.id === "auth_core"), JSON.stringify(st.features));
      assert(st.capabilities!.includes("tokens"), JSON.stringify(st.capabilities));
      assert(!st.capabilities!.includes("totp"), "no mfa.totp in its config");
      assertEquals(missingCapabilities({ mfa: { enabled: true } }, st).length, 1);
      assertEquals(missingCapabilities({ provider: "corp-ldap" }, st).length, 1);
    } finally {
      await plain.stop();
    }
    const mfa = await EngineAuth.start({
      mfa: { totp: true, providers: ["local"], issuerLabel: "Zenith test" },
    }, { socket: true });
    try {
      const st = await new AccountSocketClient(mfa.socket!).engineStatus();
      assert(st.capabilities!.includes("totp"), JSON.stringify(st.capabilities));
      assertEquals(missingCapabilities({ mfa: { enabled: true } }, st), []);
    } finally {
      await mfa.stop();
    }
  },
});

Deno.test({
  name:
    "no anonymous users: a real anonymous account (engine-auth with anonymous.enabled) is refused by Zenith",
  // engine-auth 0.1.17 added anonymous accounts (POST /api/anonymous, `amr: ["anon"]`, `kind: "anonymous"`); 0.2.3
  // removed them (an `anonymous` block in its config stops it), so this runs on 0.1.17 to 0.2.2.
  ignore: ignore || !engineAuthAtLeast("0.1.17") || engineAuthAtLeast("0.2.3"),
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start({ anonymous: { enabled: true } }, { socket: true });
    try {
      const t = await testDb();
      const z = zenith(ea, t.crud);

      // engine-auth hands out an anonymous account: its token is genuine and signed by engine-auth's key.
      const r = await fetch(`${ea.url}/api/anonymous`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "zenith", audience: [AUD] }),
      });
      const tokens = await r.json();
      assertEquals(r.status, 201, String(tokens.error));
      const payload = JSON.parse(
        atob(tokens.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
      );
      assertEquals(payload.amr, ["anon"]);
      // The verifier itself accepts it (right issuer, audience and signature): the refusal is Zenith's own.
      const jwks = await (await fetch(`${ea.url}/.well-known/jwks.json`)).json();
      const v = openVerifier(LIB_DIR);
      const verified = v.feature.call<Record<string, unknown>>("auth.verify", {
        token: tokens.access_token,
        jwks,
        issuer: ea.url,
        audience: AUD,
      });
      v.feature.close();
      assertEquals(verified.refused, undefined, JSON.stringify(verified));
      assertEquals(verified.sub, payload.sub);

      // Zenith: what a bad token gets.
      const me = await z.call("GET", "/users/me", { bearer: tokens.access_token });
      assertEquals([me.status, me.body.code], [400, 209], JSON.stringify(me.body));
      assertEquals((await z.call("GET", "/whoami", { bearer: tokens.access_token })).body, null);
      assertEquals(await t.user(payload.sub), null, "no _User for the anonymous account");

      // The account view engine-auth gives of it is refused by the socket client.
      const view = await assertRejectsCode(
        () => new AccountSocketClient(ea.socket!).accountView({ userId: payload.sub }),
      );
      assertEquals(view, "anonymous_account");

      // Parse's anonymous sign-up, even with engine-auth offering anonymous accounts: 252, and no account at all.
      const su = await z.call("POST", "/users", {
        body: { authData: { anonymous: { id: crypto.randomUUID() } } },
      });
      assertEquals([su.status, su.body.code], [400, 252], JSON.stringify(su.body));
      assertEquals(await t.sessions(), []);

      // A regular account on the same engine-auth still signs in.
      const ok = await z.call("POST", "/users", {
        body: { username: "real", email: "real@example.test", password: PASSWORD },
      });
      assertEquals(ok.status, 201, JSON.stringify(ok.body));
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

Deno.test({
  name:
    "no anonymous users: engine-auth 0.2.3 has none either (no /api/anonymous); Parse's anonymous sign-up stays 252",
  ignore: ignore || !engineAuthAtLeast("0.2.3"),
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start({}, { socket: true });
    try {
      const t = await testDb();
      const z = zenith(ea, t.crud);
      const r = await fetch(`${ea.url}/api/anonymous`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: "zenith", audience: [AUD] }),
      });
      await r.body?.cancel();
      assert(r.status === 404 || r.status === 405, `engine-auth answered ${r.status}`);
      const su = await z.call("POST", "/users", {
        body: { authData: { anonymous: { id: crypto.randomUUID() } } },
      });
      assertEquals([su.status, su.body.code], [400, 252], JSON.stringify(su.body));
      assertEquals(await t.sessions(), []);
      // An `anonymous` block in its config stops engine-auth 0.2.3 before it serves anything.
      const dir = await Deno.makeTempDir({ prefix: "zenith-ea-anon-" });
      try {
        await Deno.writeTextFile(
          `${dir}/config.json`,
          JSON.stringify({ issuer: "http://127.0.0.1:1", anonymous: { enabled: false } }),
        );
        const check = await new Deno.Command(BIN!, {
          args: ["--state-dir", dir, "--manifest", `${ea.dir}/features/features.json`, "check"],
          stdout: "null",
          stderr: "piped",
        }).output();
        assertEquals(check.success, false);
        assertMatch(new TextDecoder().decode(check.stderr), /anonymous/);
      } finally {
        await Deno.remove(dir, { recursive: true }).catch(() => {});
      }
    } finally {
      await ea.stop();
      await closeAll();
    }
  },
});

/** The `code` of the AccountApiError `fn` rejects with. */
async function assertRejectsCode(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
  throw new Error("it did not reject");
}
