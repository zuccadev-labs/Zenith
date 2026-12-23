/**
 * The device authorization flow (RFC 8628, traits/auth/device-authorization.ts) over the real router and pipeline
 * step, with the tenant piece minting device keys in an in-memory key store and a fake engine-auth session check.
 * Refusals first where they matter: what a device, a stranger or a stale session must not get.
 */
import { assert, assertEquals, assertMatch, assertStringIncludes, assertThrows } from "@std/assert";
import { actorOf, buildDynamicRouter } from "../../src/core/router.ts";
import { extractContext } from "../../src/core/pipeline.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { subjectOf } from "../../src/traits/metering/metering.trait.ts";
import { tenantMemberOf } from "../../src/security/tenant-acl.ts";
import {
  type AuthCrud,
  ParseError,
  reauthRequired,
  userRoutes,
} from "../../src/traits/auth/engine-auth.ts";
import {
  DeviceAuthorization,
  deviceAuthorizationSettings,
  normalizeUserCode,
} from "../../src/traits/auth/device-authorization.ts";
import type { ZenithPrincipal } from "../../src/core/types.ts";
import { fakeDb } from "./_fake_db.ts";

const APP = "app1";
const IP = "203.0.113.9";
const PANEL = "https://panel.example.test/_/acceso";
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

/** AuthCrud in memory: equality and `$lt`, as the flow queries it. */
function memCrud() {
  const tables: Record<string, Row[]> = {};
  const t = (c: string) => (tables[c] ??= []);
  let seq = 0;
  const match = (r: Row, w: Row = {}) =>
    Object.entries(w).every(([k, v]) =>
      v && typeof v === "object" && "$lt" in v ? r[k] < (v as { $lt: number }).$lt : r[k] === v
    );
  const crud: AuthCrud = {
    find: (c, q) => Promise.resolve(t(c).filter((r) => match(r, q.where)).map((r) => ({ ...r }))),
    findOne: (c, q) => {
      const r = t(c).find((x) => match(x, q.where));
      return Promise.resolve(r ? { ...r } : null);
    },
    insert: (c, d) => {
      const row = { objectId: `d${++seq}`, ...d };
      t(c).push(row);
      return Promise.resolve({ ...row });
    },
    update: (c, id, d) => {
      const r = t(c).find((x) => x.objectId === id);
      if (r) Object.assign(r, d);
      return Promise.resolve(r);
    },
    updateIf: (c, id, cond, d) => {
      const r = t(c).find((x) => x.objectId === id && match(x, cond));
      if (!r) return Promise.resolve(null);
      Object.assign(r, d);
      return Promise.resolve({ ...r });
    },
    delete: (c, id) => {
      tables[c] = t(c).filter((r) => r.objectId !== id);
      return Promise.resolve();
    },
  };
  return { crud, tables };
}

/** Parse sessions: `r:<user>` is a recent sign-in, `r:<user>-old` a session older than the reauth window. */
const sessions = {
  sessionUser: (token: string, opts: { recent?: boolean } = {}) => {
    const m = /^r:([a-z0-9]+)(-old)?$/.exec(token);
    if (!m) return Promise.reject(new ParseError(209, "Invalid session token.", 400));
    if (opts.recent && m[2]) return Promise.reject(reauthRequired());
    return Promise.resolve({ userId: m[1] });
  },
};

/** Runs `fn` with the console captured (audit lines are JSON on stdout). */
async function quiet<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const { log, warn, info } = console;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  console.warn = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  console.info = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    return { value: await fn(), lines };
  } finally {
    console.log = log;
    console.warn = warn;
    console.info = info;
  }
}

async function engine(
  opts: { off?: boolean; config?: Record<string, unknown>; failedLookupsPerMinute?: number } = {},
) {
  MICRO_APPS.clear();
  ZenApps.define({ id: "memory", functions: "mem_" });
  ZenApps.define({ id: "crm", functions: ["crm_list"] });
  const db = fakeDb();
  const store = new InMemoryStore();
  const keys = new ApiKeyManager(store);
  // deno-lint-ignore no-explicit-any
  const traits: Record<string, any> = {
    db,
    "api-key-manager": () => keys,
    authentication: { resolveUserRoles: () => Promise.resolve([]) },
  };
  // deno-lint-ignore no-explicit-any
  Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
  // deno-lint-ignore no-explicit-any
  Object.assign(traits, (TenantTrait as any).create({ traits }));
  const { crud, tables } = memCrud();
  const clock = { now: Date.now() };
  const device = opts.off ? null : new DeviceAuthorization({
    db: crud,
    sessions,
    keys: () => traits.tenant.deviceKeys,
    settings: deviceAuthorizationSettings({ verificationUri: PANEL, ...(opts.config ?? {}) }),
    now: () => clock.now,
    ...(opts.failedLookupsPerMinute ? { failedLookupsPerMinute: opts.failedLookupsPerMinute } : {}),
  });
  const routes = userRoutes(
    () => {
      throw new Error("no facade in this test");
    },
    () => null,
    () => null,
    () => null,
    () => null,
    () => null,
    () => device,
  ).filter((r) => r.path.startsWith("/device/") || r.path.startsWith("/account/device-keys"));
  const router =
    (await quiet(() => Promise.resolve(buildDynamicRouter({ traits }, routes as never)))).value;
  const dispatch = router.dispatch();
  const ctxStep = extractContext({ apiKeyManager: keys, audit: false, appId: APP });
  const call = async (
    method: string,
    path: string,
    init: { body?: unknown; form?: string; key?: string; session?: string } = {},
  ) => {
    const headers: Record<string, string> = {
      "X-Parse-Application-Id": APP,
      "content-type": init.form !== undefined
        ? "application/x-www-form-urlencoded"
        : "application/json",
      ...(init.key ? { Authorization: `Bearer ${init.key}` } : {}),
      ...(init.session ? { "X-Parse-Session-Token": init.session } : {}),
    };
    const req = new Request(`http://localhost${path}`, {
      method,
      headers,
      ...(init.form !== undefined
        ? { body: init.form }
        : init.body !== undefined
        ? { body: JSON.stringify(init.body) }
        : {}),
    });
    const forCtx = req.clone();
    // deno-lint-ignore no-explicit-any
    (forCtx as any).__socketAddr = { hostname: IP };
    try {
      const base = await ctxStep(forCtx, { appId: APP } as never);
      // The session as the pipeline's authentication step leaves it (engine-auth is faked here); never next to a
      // device key, as resolveAuthentication does.
      const m = init.session ? /^r:([a-z0-9]+)/.exec(init.session) : null;
      const ctx = m && base.apiKey?.kind !== "device"
        ? { ...base, auth: { userId: m[1], roles: [] } }
        : base;
      const res = await dispatch(req, ctx as never);
      return { status: res.status, body: await res.json().catch(() => null) };
    } catch (err) {
      if (!(err instanceof ZenithError)) throw err;
      return { status: err.httpStatus, body: err.toJSON() };
    }
  };
  await traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await traits.tenant.createTenant({ tenantId: "globex", name: "Globex" });
  await traits.tenant.addMember("acme", "alice", "owner");
  await traits.tenant.addMember("acme", "bob");
  return { traits, keys, store, tables, clock, call };
}

type Engine = Awaited<ReturnType<typeof engine>>;

/** A device asks for `app`; returns the RFC answer. */
const ask = async (e: Engine, app = "memory") => {
  const r = await e.call("POST", "/device/code", {
    body: { app, name: "Laptop de Alice", platform: "linux" },
  });
  assertEquals(r.status, 200, JSON.stringify(r.body));
  return r.body as Row;
};

/** Code, approval by alice in acme, first poll: the device key. */
const approvedKey = async (e: Engine, extra: Record<string, unknown> = {}) => {
  const c = await ask(e);
  const ok = await e.call("POST", "/device/approve", {
    session: "r:alice",
    body: { user_code: c.user_code, tenantId: "acme", ...extra },
  });
  assertEquals(ok.status, 200, JSON.stringify(ok.body));
  const t = await e.call("POST", "/device/token", { body: { device_code: c.device_code } });
  assertEquals(t.status, 200, JSON.stringify(t.body));
  return t.body as Row;
};

// ─── Off by default ──────────────────────────────────────────────────────────

Deno.test("device flow: without engineAuth.deviceAuthorization every route answers 501", async () => {
  const e = await engine({ off: true });
  for (
    const [m, p] of [
      ["POST", "/device/code"],
      ["POST", "/device/token"],
      ["GET", "/device/verify?user_code=BCDF-GHJK"],
      ["POST", "/device/approve"],
      ["POST", "/device/deny"],
      ["GET", "/account/device-keys"],
      ["DELETE", "/account/device-keys/ABCDEFGH"],
    ]
  ) {
    const r = await e.call(m, p, { ...(m === "GET" ? {} : { body: {} }), session: "r:alice" });
    assertEquals(r.status, 501, `${m} ${p}`);
    assertStringIncludes(r.body.error, "engineAuth.deviceAuthorization");
  }
});

Deno.test("device flow: the setting is checked at boot (https page, ranges, app ids)", () => {
  const s = deviceAuthorizationSettings({ verificationUri: PANEL });
  assertEquals(
    [s.codeTtlSeconds, s.intervalSeconds, s.keyTtlDays, s.maxKeyTtlDays],
    [600, 5, 90, 365],
  );
  assertEquals(
    deviceAuthorizationSettings({ verificationUri: PANEL, maxKeyTtlDays: 30 }).keyTtlDays,
    30,
  );
  for (
    const bad of [
      undefined,
      {},
      { verificationUri: "http://panel.example.test/" },
      { verificationUri: "not a url" },
      { verificationUri: PANEL, codeTtlSeconds: 10 },
      { verificationUri: PANEL, intervalSeconds: 0 },
      { verificationUri: PANEL, maxKeyTtlDays: 400 },
      { verificationUri: PANEL, maxKeyTtlDays: 30, keyTtlDays: 31 },
      { verificationUri: PANEL, apps: ["Memory!"] },
    ]
  ) {
    assertThrows(() => deviceAuthorizationSettings(bad), Error, "deviceAuthorization");
  }
});

// ─── The happy path ──────────────────────────────────────────────────────────

Deno.test("device flow: code → pending → approve → token gives a device key that acts as the device, once", async () => {
  const e = await engine();
  const { value: key, lines } = await quiet(async () => {
    const c = await ask(e);
    assertMatch(c.user_code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    assertMatch(c.device_code, /^[A-Za-z0-9_-]{43}$/);
    assertEquals(c.verification_uri, PANEL);
    assertEquals(
      new URL(c.verification_uri_complete).searchParams.get("user_code"),
      c.user_code,
    );
    assertEquals([c.expires_in, c.interval], [600, 5]);
    // Only hashes are stored.
    const stored = JSON.stringify(e.tables["_DeviceAuthorization"]);
    assert(!stored.includes(c.device_code) && !stored.includes(c.user_code.replace("-", "")));

    const pending = await e.call("POST", "/device/token", { body: { device_code: c.device_code } });
    assertEquals(pending.status, 400);
    assertEquals([pending.body.error, pending.body.code], ["authorization_pending", 124]);
    assert(typeof pending.body.error_description === "string");

    // The panel shows what asks (lowercase, no dash: the same code).
    const shown = await e.call(
      "GET",
      `/device/verify?user_code=${c.user_code.replace("-", "").toLowerCase()}`,
      { session: "r:alice" },
    );
    assertEquals(shown.status, 200, JSON.stringify(shown.body));
    assertEquals(
      [shown.body.app, shown.body.name, shown.body.platform, shown.body.requestedFrom],
      ["memory", "Laptop de Alice", "linux", IP],
    );

    const ok = await e.call("POST", "/device/approve", {
      session: "r:alice",
      body: {
        user_code: c.user_code,
        tenantId: "acme",
        projects: ["web"],
        environments: ["staging"],
        expiresInDays: 30,
      },
    });
    assertEquals(ok.status, 200, JSON.stringify(ok.body));
    assertEquals(ok.body.scopes, ["functions:invoke:mem_*"]);

    e.clock.now += 6_000;
    const t = await e.call("POST", "/device/token", {
      form: `grant_type=${
        encodeURIComponent("urn:ietf:params:oauth:grant-type:device_code")
      }&device_code=${c.device_code}`,
    });
    assertEquals(t.status, 200, JSON.stringify(t.body));
    assertMatch(t.body.apiKey, /^dk_live_[A-Za-z0-9]{8}_[A-Za-z0-9]{32}$/);
    assertEquals([t.body.tenantId, t.body.app], ["acme", "memory"]);
    assertEquals(t.body.scopes, ["functions:invoke:mem_*"]);
    // 30 days from the poll that minted it (the flow's clock).
    assertEquals(Date.parse(t.body.expiresAt), e.clock.now + 30 * 86_400_000);

    // Never twice: the request is gone.
    const again = await e.call("POST", "/device/token", { body: { device_code: c.device_code } });
    assertEquals([again.status, again.body.error, again.body.code], [400, "expired_token", 101]);
    assertEquals(e.tables["_DeviceAuthorization"].length, 0);
    return { ...t.body, code: c };
  });
  // Audited, without the codes nor the key.
  const all = lines.join("\n");
  assertStringIncludes(all, "key.device_approved");
  assertStringIncludes(all, "key.created");
  assertStringIncludes(all, "user:alice");
  for (const secret of [key.apiKey, key.code.device_code, key.code.user_code]) {
    assert(!all.includes(secret), "no code or key in the logs");
  }

  // The key works as the device: principal kind device, the owner named, never the person's session.
  e.traits.cloud.define("mem_who", (req: Row) => req.principal, { requireUser: true });
  e.traits.cloud.define("crm_list", () => "crm", { requireUser: true });
  const who = await e.call("POST", "/functions/mem_who", { key: key.apiKey, body: {} });
  assertEquals(who.status, 200, JSON.stringify(who.body));
  const p = who.body.result as ZenithPrincipal & { kind: "device" };
  assertEquals(p.kind, "device");
  assertEquals([p.keyId, p.userId, p.tenantId, p.app], [key.keyId, "alice", "acme", "memory"]);
  assertEquals([p.name, p.platform], ["Laptop de Alice", "linux"]);
  assertEquals(p.metadata, { device: { projects: ["web"], environments: ["staging"] } });
  assertEquals(actorOf(p), `device:${key.keyId}`);
  assertEquals(subjectOf({ principal: p }), `key:${key.keyId}`);
  assertEquals(tenantMemberOf("acme", p), "acme");
  assertEquals(tenantMemberOf("globex", p), undefined);
  // Only its micro-app's functions.
  const other = await e.call("POST", "/functions/crm_list", { key: key.apiKey, body: {} });
  assertEquals(other.status, 403);
});

Deno.test('device flow: projects and environments are always on the key: ["*"] when omitted, never empty or mixed', async () => {
  const e = await engine();
  const c = await ask(e);
  const approve = (body: Record<string, unknown>) =>
    e.call("POST", "/device/approve", {
      session: "r:alice",
      body: { user_code: c.user_code, tenantId: "acme", ...body },
    });
  for (
    const bad of [
      { projects: [] },
      { environments: [] },
      { projects: ["*", "web"] },
      { environments: ["prod", "*"] },
      { projects: ["has space"] },
      { projects: "web" },
    ]
  ) {
    const r = await approve(bad);
    assertEquals([r.status, r.body.code], [400, 142], JSON.stringify(bad));
  }
  assertEquals((await approve({ projects: ["web", "api"] })).status, 200);
  const t = await e.call("POST", "/device/token", { body: { device_code: c.device_code } });
  assertEquals(t.status, 200, JSON.stringify(t.body));
  const rec = await e.store.get(t.body.keyId);
  assertEquals(rec?.metadata, { device: { projects: ["web", "api"], environments: ["*"] } });

  const all = await approvedKey(e);
  assertEquals((await e.store.get(all.keyId))?.metadata, {
    device: { projects: ["*"], environments: ["*"] },
  });
});

// ─── Polling ─────────────────────────────────────────────────────────────────

Deno.test("device flow: polling faster than the interval answers slow_down and adds 5 seconds", async () => {
  const e = await engine();
  const c = await ask(e);
  const poll = () => e.call("POST", "/device/token", { body: { device_code: c.device_code } });
  assertEquals((await poll()).body.error, "authorization_pending");
  e.clock.now += 2_000;
  const slow = await poll();
  assertEquals([slow.status, slow.body.error, slow.body.code], [400, "slow_down", 155]);
  assertEquals(slow.body.interval, 10);
  e.clock.now += 6_000; // under the new 10 s
  assertEquals((await poll()).body.interval, 15);
  e.clock.now += 16_000;
  assertEquals((await poll()).body.error, "authorization_pending");
});

Deno.test("device flow: a denied request answers access_denied once, then expired_token", async () => {
  const e = await engine();
  const c = await ask(e);
  const { value: no, lines } = await quiet(() =>
    e.call("POST", "/device/deny", { session: "r:bob", body: { user_code: c.user_code } })
  );
  assertEquals(no.status, 200);
  assertStringIncludes(lines.join("\n"), "key.device_denied");
  const t = await e.call("POST", "/device/token", { body: { device_code: c.device_code } });
  assertEquals([t.status, t.body.error, t.body.code], [400, "access_denied", 119]);
  const again = await e.call("POST", "/device/token", { body: { device_code: c.device_code } });
  assertEquals(again.body.error, "expired_token");
  // A denied code cannot be approved afterwards.
  const late = await e.call("POST", "/device/approve", {
    session: "r:alice",
    body: { user_code: c.user_code, tenantId: "acme" },
  });
  assertEquals([late.status, late.body.code], [404, 101]);
});

Deno.test("device flow: an expired code answers expired_token, and 101 on the panel", async () => {
  const e = await engine();
  const c = await ask(e);
  e.clock.now += 601_000;
  const shown = await e.call("GET", `/device/verify?user_code=${c.user_code}`, {
    session: "r:alice",
  });
  assertEquals([shown.status, shown.body.code], [404, 101]);
  const t = await e.call("POST", "/device/token", { body: { device_code: c.device_code } });
  assertEquals([t.status, t.body.error], [400, "expired_token"]);
  const bad = await e.call("POST", "/device/token", { body: { device_code: "short" } });
  assertEquals([bad.body.error, bad.body.code], ["invalid_request", 142]);
  const grant = await e.call("POST", "/device/token", {
    body: { device_code: c.device_code, grant_type: "password" },
  });
  assertEquals(grant.body.error, "unsupported_grant_type");
});

Deno.test("device flow: unknown user codes are capped across all users, not only per user", async () => {
  const e = await engine({ failedLookupsPerMinute: 5 });
  const { value: c } = await quiet(async () => {
    const c = await ask(e);
    // Five users, one wrong guess each: each is far under its own limit, together they reach the global one.
    for (const u of ["u1", "u2", "u3", "u4", "u5"]) {
      const r = await e.call("GET", "/device/verify?user_code=BCDF-GHJK", { session: `r:${u}` });
      assertEquals([r.status, r.body.code], [404, 101]);
    }
    return c;
  });
  // Now every lookup waits, even a right code from a user that never guessed.
  const paused = await e.call("GET", `/device/verify?user_code=${c.user_code}`, {
    session: "r:alice",
  });
  assertEquals([paused.status, paused.body.code], [429, 155]);
  e.clock.now += 61_000;
  const again = await e.call("GET", `/device/verify?user_code=${c.user_code}`, {
    session: "r:alice",
  });
  assertEquals(again.status, 200, JSON.stringify(again.body));
});

Deno.test("device flow: user codes compare case-insensitively without the dash; others are refused", () => {
  assertEquals(normalizeUserCode("bcdf-ghjk"), "BCDFGHJK");
  assertEquals(normalizeUserCode(" BCDF GHJK "), "BCDFGHJK");
  assertEquals(normalizeUserCode("BCDFGHJK"), "BCDFGHJK");
  for (const bad of ["AEIO-UBCD", "BCDF-GHJ", "BCDF-GHJKL", "", 12345678, null]) {
    assertEquals(normalizeUserCode(bad), null, String(bad));
  }
});

// ─── Who may approve ─────────────────────────────────────────────────────────

Deno.test("device flow: approval needs a recent sign-in of a member, within the app's functions", async () => {
  const e = await engine();
  const c = await ask(e);
  const approve = (session: string, body: Record<string, unknown>) =>
    e.call("POST", "/device/approve", { session, body: { user_code: c.user_code, ...body } });

  const stale = await approve("r:alice-old", { tenantId: "acme" });
  assertEquals([stale.status, stale.body.code, stale.body.reason], [403, 210, "reauth_required"]);

  const stranger = await approve("r:carol", { tenantId: "acme" });
  assertEquals([stranger.status, stranger.body.code], [403, 119]);
  const otherTenant = await approve("r:alice", { tenantId: "globex" });
  assertEquals([otherTenant.status, otherTenant.body.code], [403, 119]);

  for (
    const scopes of [["*"], ["data:read"], ["tenant:admin"], ["keys:manage"], ["functions:invoke"]]
  ) {
    const wide = await approve("r:alice", { tenantId: "acme", scopes });
    assertEquals(wide.status, 403, JSON.stringify(scopes));
  }
  const tooLong = await approve("r:alice", { tenantId: "acme", expiresInDays: 366 });
  assertEquals([tooLong.status, tooLong.body.code], [400, 142]);

  // Nothing was recorded by the refusals: a member with a narrower scope still can.
  const ok = await approve("r:bob", { tenantId: "acme", scopes: ["functions:invoke:mem_list"] });
  assertEquals(ok.status, 200, JSON.stringify(ok.body));
  assertEquals(ok.body.scopes, ["functions:invoke:mem_list"]);
  // Used: the same code answers 101.
  const twice = await approve("r:alice", { tenantId: "acme" });
  assertEquals([twice.status, twice.body.code], [404, 101]);
});

Deno.test("device flow: a code for an app the server does not offer is refused", async () => {
  const e = await engine({ config: { apps: ["crm"] } });
  const r = await e.call("POST", "/device/code", {
    body: { app: "memory", name: "x", platform: "linux" },
  });
  assertEquals([r.status, r.body.code], [400, 142]);
  const bad = await e.call("POST", "/device/code", {
    body: { app: "crm", name: "bad\u0000name", platform: "linux" },
  });
  assertEquals(bad.status, 400);
  assertEquals((await ask(e, "crm")).interval, 5);
});

// ─── The key afterwards ──────────────────────────────────────────────────────

Deno.test("device keys: refused on user routes that take no keys, even with the owner's session along", async () => {
  const e = await engine();
  const key = await approvedKey(e);
  const list = await e.call("GET", "/account/device-keys", { key: key.apiKey });
  assertEquals(list.status, 403);
  assertStringIncludes(list.body.error, "does not accept API keys");
  const both = await e.call("GET", "/account/device-keys", {
    key: key.apiKey,
    session: "r:alice",
  });
  assertEquals(both.status, 403, "the key decides, not the owner's session");
});

Deno.test("device keys: the owner lists and revokes them; someone else's is 101; the tenant admin sees them", async () => {
  const e = await engine();
  const key = await approvedKey(e, { projects: ["api"] });
  const mine = await e.call("GET", "/account/device-keys", { session: "r:alice" });
  assertEquals(mine.status, 200);
  assertEquals(mine.body.results.length, 1);
  const row = mine.body.results[0];
  assertEquals(
    [row.keyId, row.name, row.platform, row.tenantId, row.app, row.projects, row.environments],
    [key.keyId, "Laptop de Alice", "linux", "acme", "memory", ["api"], ["*"]],
  );
  assert(!JSON.stringify(mine.body).includes(key.apiKey) && !("hash" in row));
  assertEquals(
    (await e.call("GET", "/account/device-keys", { session: "r:bob" })).body.results,
    [],
  );

  const theirs = await e.call("DELETE", `/account/device-keys/${key.keyId}`, { session: "r:bob" });
  assertEquals([theirs.status, theirs.body.code], [404, 101]);

  // The customer's admin key lists it among the customer's keys.
  const admin = (await e.traits.tenant.keys.create(APP, "acme", {
    name: "admin",
    scopes: ["tenant:admin", "functions:invoke"],
  }, { principal: { kind: "master" }, scopes: ["*"], createdBy: "master" })).key;
  const listed = await e.call("GET", "/t/acme/keys", { key: admin });
  assertEquals(listed.status, 200);
  const dk = listed.body.results.find((k: Row) => k.id === key.keyId);
  assertEquals([dk.kind, dk.ownerId, dk.app], ["device", "alice", "memory"]);

  const { value: gone, lines } = await quiet(() =>
    e.call("DELETE", `/account/device-keys/${key.keyId}`, { session: "r:alice" })
  );
  assertEquals(gone.status, 200);
  assertStringIncludes(lines.join("\n"), "key.revoked");
  e.traits.cloud.define("mem_ping", () => "pong", { requireUser: true });
  const after = await e.call("POST", "/functions/mem_ping", { key: key.apiKey, body: {} });
  assertEquals([after.status, after.body.code, after.body.reason], [401, 212, undefined]);
  assertEquals(
    (await e.call("GET", "/account/device-keys", { session: "r:alice" })).body.results,
    [],
  );
});

Deno.test("device keys: expired answers 401 with reason device_key_expired; a removed member's key stops", async () => {
  const e = await engine();
  e.traits.cloud.define("mem_ping", () => "pong", { requireUser: true });
  const key = await approvedKey(e);
  const ping = () => e.call("POST", "/functions/mem_ping", { key: key.apiKey, body: {} });
  assertEquals((await ping()).status, 200);

  await quiet(() => e.traits.tenant.removeMember("acme", "alice"));
  const out = await ping();
  assertEquals([out.status, out.body.code], [403, 119]);
  await e.traits.tenant.addMember("acme", "alice", "owner");
  assertEquals((await ping()).status, 200);

  await e.store.update(key.keyId, { expiresAt: new Date(Date.now() - 1000).toISOString() });
  const expired = await ping();
  assertEquals(
    [expired.status, expired.body.code, expired.body.reason],
    [401, 212, "device_key_expired"],
  );
  // A wrong secret for the same id is the generic refusal: only the holder learns it expired.
  const forged = key.apiKey.slice(0, -1) + (key.apiKey.endsWith("A") ? "B" : "A");
  const wrong = await e.call("POST", "/functions/mem_ping", { key: forged, body: {} });
  assertEquals([wrong.status, wrong.body.reason], [401, undefined]);
});
