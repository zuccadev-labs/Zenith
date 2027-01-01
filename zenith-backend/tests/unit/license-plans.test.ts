/**
 * Plans the operator changes without a deploy (`_PlanOverride`), unlimited licenses, `requestsPerSecond`, the
 * per-customer safety cap, and who may lift a limit through `/admin` (`plans:manage`).
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { buildDynamicRouter, ZenithRouter } from "../../src/core/router.ts";
import { extractContext } from "../../src/core/pipeline.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import {
  DEFAULT_TENANT_SAFETY_RPS,
  MeteringTrait,
  tenantSafetyRpsFromEnv,
} from "../../src/traits/metering/metering.trait.ts";
import {
  grantsUnlimited,
  LICENSES_GENERATION_KEY,
  LicensesTrait,
} from "../../src/traits/licenses/licenses.trait.ts";
import { BillingTrait } from "../../src/traits/billing/billing.trait.ts";
import { signStripePayload } from "../../src/adapters/billing/stripe.adapter.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { AdminTrait } from "../../src/traits/admin/admin.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { grants } from "../../src/security/permissions.ts";
import { Zen, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { fakeDb } from "./_fake_db.ts";

const APP = "app1";
/** Runs `fn` with console.log captured; the JSON lines it wrote. */
async function logged<T>(fn: () => Promise<T>): Promise<{ value: T; lines: any[] }> {
  const lines: any[] = [];
  const log = console.log;
  console.log = (s: unknown) => {
    try {
      lines.push(JSON.parse(String(s)));
    } catch (_e) {
      // not a JSON line
    }
  };
  try {
    return { value: await fn(), lines };
  } finally {
    console.log = log;
  }
}

async function engine(opts: { cache?: unknown; safetyRps?: number; db?: any } = {}) {
  const db = opts.db ?? fakeDb();
  const keys = new ApiKeyManager(new InMemoryStore());
  const traits: Record<string, any> = { db, "api-key-manager": () => keys };
  if (opts.cache) traits.cache = opts.cache;
  Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
  Object.assign(traits, (TenantTrait as any).create({ traits }));
  Object.assign(traits, (MeteringTrait as any).create({ traits }));
  if (opts.safetyRps) traits.metering.configure({ tenantSafetyRps: opts.safetyRps });
  Object.assign(traits, (BillingTrait as any).create({ traits }));
  Object.assign(traits, (LicensesTrait as any).create({ traits }));
  const log = console.log;
  console.log = () => {};
  const router = buildDynamicRouter({ traits });
  console.log = log;
  const dispatch = router.dispatch();
  const ctxStep = extractContext({
    configMasterKey: "test-master-key",
    apiKeyManager: keys,
    audit: false,
    appId: APP,
  });
  const call = async (
    method: string,
    path: string,
    init: { headers?: Record<string, string>; body?: unknown; ctx?: Record<string, unknown> } = {},
  ) => {
    const req = new Request(`http://localhost${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "X-Parse-Application-Id": APP,
        ...(init.headers ?? {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    (req as any).__socketAddr = { hostname: "203.0.113.5" };
    const base = await ctxStep(req.clone(), { appId: APP } as never);
    return await dispatch(req, { ...base, ...(init.ctx ?? {}) } as never);
  };
  const tenantKey = async (tenantId: string, scopes: string[]) =>
    (await keys.create({
      appId: APP,
      prefix: "sk",
      env: "live",
      scopes: scopes as never,
      name: `${tenantId} key`,
      createdBy: "test",
      tenantId,
    })).plaintext;
  return { db, traits, call, tenantKey };
}

const MASTER = { ctx: { masterKey: true } };
const BY = { by: "test", fn: "license_test" };
const bearer = (k: string) => ({ Authorization: `Bearer ${k}` });

function defineMemory() {
  MICRO_APPS.clear();
  ZenApps.define({
    id: "memory",
    functions: "memory_",
    plans: {
      starter: { requestsPerMonth: 1000, maxKeys: 2, maxRecords: 10 },
      pro: { requestsPerMonth: 100_000, maxKeys: 10 },
    },
    limitsSchema: { maxRecords: { label: "Recuerdos", min: 1 } },
  });
}

Deno.test("Zen.Apps.define: limitsSchema needs a label per limit and a known type", () => {
  MICRO_APPS.clear();
  for (const bad of [{ x: {} }, { "1x": { label: "x" } }, { x: { label: "x", type: "string" } }]) {
    let threw = false;
    try {
      ZenApps.define({ id: "bad", limitsSchema: bad as never });
    } catch (_e) {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
  ZenApps.define({ id: "good", limitsSchema: { maxRecords: { label: "Registros" } } });
});

Deno.test("plans: an override changes a plan for every customer at once; null lifts a cap; DELETE restores it", async () => {
  defineMemory();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.traits.tenant.createTenant({ tenantId: "globex", name: "Globex" });
  for (const t of ["acme", "globex"]) {
    await e.call("POST", "/licenses", {
      ...MASTER,
      body: { tenantId: t, app: "memory", plan: "starter" },
    });
  }
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "memory", plan: "starter", status: "revoked" },
  });

  const view = await (await e.call("GET", "/plans/memory/starter", MASTER)).json();
  assertEquals(view.affected, 2, "customers with a license in force on the plan");
  assertEquals(view.override, null);

  // Only the app's limits, as numbers or null.
  for (const limits of [{ nope: 1 }, { maxRecords: 0 }, { maxKeys: 1.5 }, { maxKeys: "3" }, [1]]) {
    const r = await e.call("PUT", "/plans/memory/starter", { ...MASTER, body: { limits } });
    assertEquals(r.status, 400, JSON.stringify(limits));
  }
  assertEquals(
    (await e.call("PUT", "/plans/memory/gold", { ...MASTER, body: { limits: {} } })).status,
    404,
  );
  assertEquals(
    (await e.call("PUT", "/plans/memory/constructor", { ...MASTER, body: { limits: {} } })).status,
    404,
  );
  assertEquals(
    (await e.call("PUT", "/plans/memory/starter", {
      body: { limits: { maxRecords: 5 } },
    })).status,
    401,
    "master only outside /admin",
  );

  const { value: put, lines } = await logged(() =>
    e.call("PUT", "/plans/memory/starter", {
      ctx: { masterKey: true, adminUserId: "boss" },
      body: { limits: { maxRecords: 50, requestsPerMonth: null } },
    })
  );
  assertEquals(put.status, 200);
  const out = await put.json();
  assertEquals(out.limits, { requestsPerMonth: null, maxKeys: 2, maxRecords: 50 });
  assertEquals(out.before, null);
  assertEquals(out.affected, 2);
  const line = lines.find((l) => l["event.action"] === "plans.set");
  assertEquals(line["event.dataset"], "zenith.admin");
  assertEquals(line["user.id"], "boss");
  assertEquals(line["zenith.before"], null);
  assertEquals(line["zenith.after"], { maxRecords: 50, requestsPerMonth: null });
  assertEquals(line["zenith.affected"], 2);

  const lic = await e.traits.licenses.current("globex", "memory");
  assertEquals(e.traits.licenses.effective(lic).limits, {
    requestsPerMonth: null,
    maxKeys: 2,
    maxRecords: 50,
  });
  const apps = (await (await e.call("GET", "/licenses/apps", MASTER)).json()).results;
  const memory = apps.find((a: any) => a.id === "memory");
  assertEquals(memory.plans.starter.maxRecords, 50);
  assertEquals(memory.declaredPlans.starter.maxRecords, 10);
  assertEquals(memory.overrides, { starter: { maxRecords: 50, requestsPerMonth: null } });
  assertEquals(Object.keys(memory.limitsSchema), [
    "requestsPerMonth",
    "requestsPerMinute",
    "requestsPerSecond",
    "maxKeys",
    "maxMembers",
    "maxRecords",
  ]);

  const { value: del, lines: delLines } = await logged(() =>
    e.call("DELETE", "/plans/memory/starter", MASTER)
  );
  assertEquals((await del.json()).override, null);
  assertEquals(delLines.find((l) => l["event.action"] === "plans.reset")["user.id"], "master");
  const again = await e.traits.licenses.current("globex", "memory");
  assertEquals(e.traits.licenses.effective(again).limits.maxRecords, 10);
});

Deno.test("unlimited: every numeric limit reads null, the app's included; usage is still recorded", async () => {
  defineMemory();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  e.traits.cloud.define("memory_search", (req: any) => req.license, { requireUser: true });
  const k = await e.tenantKey("acme", ["functions:invoke"]);
  const { value: created, lines } = await logged(() =>
    e.call("POST", "/licenses", {
      ctx: { masterKey: true, adminUserId: "boss" },
      body: { tenantId: "acme", app: "memory", plan: "starter", unlimited: true },
    })
  );
  assertEquals(created.status, 201);
  assertEquals(lines.find((l) => l["event.action"] === "licenses.unlimited")["user.id"], "boss");
  const res = await e.call("POST", "/functions/memory_search", { headers: bearer(k), body: {} });
  const seen = (await res.json()).result;
  assertEquals(seen.unlimited, true);
  assertEquals(seen.limits, {
    requestsPerMonth: null,
    requestsPerMinute: null,
    requestsPerSecond: null,
    maxKeys: null,
    maxMembers: null,
    maxRecords: null,
  });
  assert(e.traits.metering.pending().some((c: any) => c.tenantId === "acme" && c.ok === 1));
  assertEquals(
    (await e.call("POST", "/licenses", {
      ...MASTER,
      body: { tenantId: "acme", app: "memory", plan: "starter", unlimited: "yes" },
    })).status,
    400,
  );
});

Deno.test("keys: an unlimited license lifts the customer's key cap; a plan without maxKeys adds none", async () => {
  MICRO_APPS.clear();
  ZenApps.define({ id: "memory", functions: "memory_", plans: { starter: { maxKeys: 1 } } });
  ZenApps.define({ id: "struct", functions: "struct_", plans: { team: {} } });
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "memory", plan: "starter" },
  });
  const r = await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "struct", plan: "team" },
  });
  const admin = await e.tenantKey("acme", ["tenant:admin", "functions:invoke"]);
  const mk = () =>
    e.call("POST", "/t/acme/keys", {
      headers: bearer(admin),
      body: { name: "x", scopes: ["functions:invoke"] },
    });
  assertEquals((await mk()).status, 403, "memory's maxKeys 1 holds: struct's plan says nothing");
  const all = await (await e.call("GET", "/licenses", MASTER)).json();
  // deno-lint-ignore no-explicit-any
  const memory = all.results.find((l: any) => l.app === "memory").objectId;
  await e.call("PUT", `/licenses/${memory}`, { ...MASTER, body: { limits: { maxKeys: 3 } } });
  const burst = await Promise.all([mk(), mk(), mk(), mk(), mk()]);
  assertEquals(
    burst.filter((k) => k.status === 201).length,
    2,
    "two left, however many ask at once",
  );
  const id = (await r.json()).objectId;
  await e.call("PUT", `/licenses/${id}`, { ...MASTER, body: { unlimited: true } });
  assertEquals((await mk()).status, 201, "an unlimited license lifts the cap");
});

Deno.test("metering: requestsPerSecond answers 429 only when set; the safety cap holds even for unlimited licenses", async () => {
  MICRO_APPS.clear();
  ZenApps.define({
    id: "memory",
    functions: "memory_",
    plans: { burst: { requestsPerSecond: 2 }, free: {} },
  });
  const e = await engine({ safetyRps: 5 });
  e.traits.cloud.define("memory_ping", () => "pong", { requireUser: true });
  for (const t of ["acme", "globex"]) await e.traits.tenant.createTenant({ tenantId: t, name: t });
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "memory", plan: "burst" },
  });
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "globex", app: "memory", plan: "free", unlimited: true },
  });
  const acme = await e.tenantKey("acme", ["functions:invoke"]);
  const globex = await e.tenantKey("globex", ["functions:invoke"]);
  const ping = (k: string) =>
    e.call("POST", "/functions/memory_ping", { headers: bearer(k), body: {} });

  const a = [];
  for (let i = 0; i < 3; i++) a.push((await ping(acme)).status);
  assertEquals(a, [200, 200, 429]);

  const g = [];
  for (let i = 0; i < 7; i++) g.push(await ping(globex));
  assertEquals(g.map((r) => r.status), [200, 200, 200, 200, 200, 429, 429]);
  const last = await g[6].json();
  assertEquals(last.code, 155);
  assertStringIncludes(last.error, "Safety limit of 5");
  assertEquals(g[6].headers.get("Retry-After"), "1");
  // The refused ones are counted too, as denied.
  const counted = e.traits.metering.pending().find((c: any) => c.tenantId === "globex");
  assertEquals([counted.ok, counted.denied], [5, 2]);
});

Deno.test("metering: requestsPerMinute holds without a rate limit store", async () => {
  MICRO_APPS.clear();
  ZenApps.define({
    id: "memory",
    functions: "memory_",
    plans: { slow: { requestsPerMinute: 2 }, free: {} },
  });
  const e = await engine({});
  e.traits.cloud.define("memory_ping", () => "pong", { requireUser: true });
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "acme" });
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "memory", plan: "slow" },
  });
  const key = await e.tenantKey("acme", ["functions:invoke"]);
  const got = [];
  for (let i = 0; i < 3; i++) {
    got.push(
      (await e.call("POST", "/functions/memory_ping", { headers: bearer(key), body: {} })).status,
    );
  }
  assertEquals(got, [200, 200, 429]);
});

Deno.test("metering: ZENITH_TENANT_SAFETY_RPS is a positive whole number, else the default", () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (
      const [v, want] of [["50", 50], ["", DEFAULT_TENANT_SAFETY_RPS], [
        "0",
        DEFAULT_TENANT_SAFETY_RPS,
      ], [
        "abc",
        DEFAULT_TENANT_SAFETY_RPS,
      ], ["2.5", DEFAULT_TENANT_SAFETY_RPS]] as const
    ) {
      Deno.env.set("ZENITH_TENANT_SAFETY_RPS", v);
      assertEquals(tenantSafetyRpsFromEnv(), want, v);
    }
  } finally {
    Deno.env.delete("ZENITH_TENANT_SAFETY_RPS");
    console.warn = warn;
  }
});

Deno.test("Zen.Licenses: effective, plans, set and invalidate, as the server", async () => {
  defineMemory();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = e.traits as never;
  try {
    assertEquals(await Zen.Licenses.effective("acme", "memory"), null);
    await assertRejects(
      () => Zen.Licenses.set("acme", "memory", {}, BY),
      Error,
      "plan is required",
    );
    await assertRejects(
      () => Zen.Licenses.set("acme", "memory", { plan: "starter", limits: { maxRecords: -1 } }, BY),
      Error,
      "limits.maxRecords",
    );
    await Zen.Licenses.set("acme", "memory", { plan: "starter", limits: { maxRecords: 8 } }, BY);
    assertEquals((await Zen.Licenses.effective("acme", "memory"))?.limits.maxRecords, 8);
    // The same license changes; no second row.
    await Zen.Licenses.set("acme", "memory", { plan: "pro" }, BY);
    assertEquals((await e.db.find("_License", { tenantId: "acme" })).length, 1);
    assertEquals((await Zen.Licenses.effective("acme", "memory"))?.plan, "pro");
    assertEquals((await Zen.Licenses.plans("memory")).starter.maxRecords, 10);
    // A write behind the piece's back shows after invalidate.
    const [row] = await e.db.find("_License", { tenantId: "acme" });
    await e.db.update("_License", row.objectId, { status: "suspended" });
    assert(await Zen.Licenses.effective("acme", "memory"), "still cached");
    await Zen.Licenses.invalidate("acme");
    assertEquals(await Zen.Licenses.effective("acme", "memory"), null);
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

Deno.test("caches: with an external cache, a write in one replica reaches the others through the generation", async () => {
  defineMemory();
  const store = new Map<string, unknown>();
  const shared = {
    adapter: {},
    get: (k: string) => Promise.resolve(store.get(k) ?? null),
    set: (k: string, v: unknown) => Promise.resolve(void store.set(k, v)),
  };
  const one = await engine({ cache: shared });
  // A second replica: its own licenses piece over the same database and the same shared cache.
  const twoLic = (LicensesTrait as any).create({ traits: { db: one.db, cache: shared } }).licenses;
  await one.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await one.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "memory", plan: "starter" },
  });
  const read = async () =>
    twoLic.effective((await twoLic.current("acme", "memory"))!).limits.maxRecords;
  assertEquals(await read(), 10);
  await logged(() =>
    one.call("PUT", "/plans/memory/starter", { ...MASTER, body: { limits: { maxRecords: 99 } } })
  );
  assert(store.get(LICENSES_GENERATION_KEY), "the write bumped the generation");
  assertEquals(await read(), 10, "within 2 s the other replica may still hold its copy");
  await new Promise((r) => setTimeout(r, 2_050));
  assertEquals(await read(), 99, "after the check it follows");
});

Deno.test("admin: plans need plans:manage; licenses:manage moves numbers but never lifts a limit", async () => {
  defineMemory();
  const seen: unknown[] = [];
  const echo = (_req: Request, ctx: any) => {
    seen.push(ctx.params);
    return Promise.resolve(Response.json({ ok: true }));
  };
  const traits: Record<string, unknown> = {
    "licenses-routes": [
      { method: "POST", path: "/licenses", handler: echo },
      { method: "PUT", path: "/licenses/:id", handler: echo },
      { method: "GET", path: "/plans/:app/:plan", handler: echo },
      { method: "PUT", path: "/plans/:app/:plan", handler: echo },
      { method: "DELETE", path: "/plans/:app/:plan", handler: echo },
    ],
    licenses: {
      byId: (id: string) =>
        Promise.resolve(id === "lifted" ? { limits: { maxRecords: null }, unlimited: true } : null),
    },
    permissions: {
      of: (roles: string[]) =>
        Promise.resolve(
          roles.includes("billing") ? ["licenses:*", "usage:read", "tenants:read"] : [],
        ),
    },
  };
  const caps = (AdminTrait as any).create({ traits });
  const router = new ZenithRouter();
  for (const r of caps["admin-routes"]) router.on(r.method, r.path, r.handler, r.access, r.scope);
  const dispatch = router.dispatch();
  const call = async (role: string, method: string, path: string, body?: unknown) => {
    const res = await dispatch(
      new Request(`http://api.test${path}`, {
        method,
        ...(body
          ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
          : {}),
      }),
      { appId: "a", auth: { userId: role, roles: [role] }, clientIp: "203.0.113.5" } as never,
    ).catch((e) => {
      if (!(e instanceof ZenithError)) throw e;
      return Response.json(e.toJSON(), { status: e.httpStatus });
    });
    return res.status;
  };
  const { value: statuses } = await logged(async () => [
    await call("billing", "GET", "/admin/plans/memory/starter"),
    await call("billing", "PUT", "/admin/plans/memory/starter", { limits: { maxRecords: 5 } }),
    await call("billing", "DELETE", "/admin/plans/memory/starter"),
    await call("billing", "POST", "/admin/licenses", {
      tenantId: "a",
      app: "memory",
      plan: "starter",
      limits: { maxRecords: 5 },
    }),
    await call("billing", "POST", "/admin/licenses", {
      tenantId: "a",
      app: "memory",
      plan: "starter",
      unlimited: true,
    }),
    await call("billing", "PUT", "/admin/licenses/x", { limits: { maxKeys: null } }),
    await call("billing", "PUT", "/admin/licenses/x", { unlimited: false }),
    await call("superadmin", "PUT", "/admin/plans/memory/starter", {
      limits: { maxRecords: null },
    }),
    await call("superadmin", "PUT", "/admin/licenses/x", { unlimited: true }),
    // What a superadmin already lifted may stay lifted while billing moves another number.
    await call("billing", "PUT", "/admin/licenses/lifted", {
      unlimited: true,
      limits: { maxRecords: null, maxKeys: 3 },
    }),
    await call("billing", "PUT", "/admin/licenses/lifted", { limits: { maxKeys: null } }),
  ]);
  assertEquals(statuses, [200, 403, 403, 200, 403, 403, 200, 200, 200, 200, 403]);
  assertEquals(grantsUnlimited({ limits: { a: 1 } }), false);
  assertEquals(grantsUnlimited({ unlimited: false }), false);
  assertEquals(grantsUnlimited({ limits: { a: null } }), true);
});

// ── Review of #67 ────────────────────────────────────────────────────────────

function defineRich() {
  MICRO_APPS.clear();
  ZenApps.define({
    id: "memory",
    functions: "memory_",
    plans: {
      starter: { requestsPerMonth: 1000, maxKeys: 2, maxRecords: 10, feature_snapshots: 0 },
      pro: { requestsPerMonth: 100_000, maxKeys: 10, feature_snapshots: 1, tier: "gold" },
    },
    limitsSchema: { maxRecords: { label: "Recuerdos", min: 1 } },
  });
}

Deno.test("review: a license needs a declared plan (own keys only), on POST, PUT and Zen.Licenses.set", async () => {
  defineRich();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  for (const plan of ["ghost", "constructor", "__proto__", "toString", "hasOwnProperty"]) {
    const r = await e.call("POST", "/licenses", {
      ...MASTER,
      body: { tenantId: "acme", app: "memory", plan },
    });
    assertEquals(r.status, 400, plan);
    assertStringIncludes((await r.json()).error, "declared plans");
  }
  const ok = await logged(() =>
    e.call("POST", "/licenses", {
      ...MASTER,
      body: { tenantId: "acme", app: "memory", plan: "starter" },
    })
  );
  const id = (await ok.value.json()).objectId;
  for (const plan of ["constructor", "ghost"]) {
    const r = await e.call("PUT", `/licenses/${id}`, { ...MASTER, body: { plan } });
    assertEquals(r.status, 400, plan);
  }
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = e.traits as never;
  try {
    for (const plan of ["ghost", "constructor", "__proto__", "toString"]) {
      await assertRejects(
        () => Zen.Licenses.set("acme", "memory", { plan }, BY),
        Error,
        "declared plans",
      );
    }
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

Deno.test("review: limits are finite numbers when they cap; other keys only if the app declares them", async () => {
  defineRich();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const post = (limits: Record<string, unknown>) =>
    e.call("POST", "/licenses", {
      ...MASTER,
      body: { tenantId: "acme", app: "memory", plan: "starter", limits },
    });
  for (
    const limits of [
      { maxRecords: "lots" },
      { maxWidgets: "many" },
      { requestsPerDay: true },
      { feature_snapshots: "yes" },
      { feature_snapshots: { on: true } },
      { somethingElse: 1 },
      { "bad-key": 1 },
    ]
  ) {
    assertEquals((await post(limits)).status, 400, JSON.stringify(limits));
  }
  // Declared by a plan (tier), a number for a cap, a feature flag (named by a plan or not: always the app's own).
  for (
    const limits of [{ tier: "silver" }, { maxWidgets: 3 }, { feature_snapshots: 1 }, {
      feature_offlineSync: 1,
    }]
  ) {
    e.db.rows._License = []; // one per customer and app
    assertEquals((await logged(() => post(limits))).value.status, 201, JSON.stringify(limits));
  }
});

Deno.test("review (L1): a number above the TARGET plan's value, or the ceiling, lifts a cap", () => {
  defineRich();
  const memory = MICRO_APPS.get("memory");
  const lifts = (body: Record<string, unknown>, existing?: Record<string, unknown> | null) =>
    grantsUnlimited({ app: "memory", ...body }, existing as never, memory);
  // starter gives requestsPerMonth 1000, pro 100_000: pro's numbers on starter are a lift.
  assertEquals(lifts({ plan: "starter", limits: { requestsPerMonth: 1000 } }), false);
  assertEquals(lifts({ plan: "starter", limits: { requestsPerMonth: 1001 } }), true);
  assertEquals(
    lifts({ plan: "starter", limits: { requestsPerMonth: 100_000 } }),
    true,
    "pro's number on starter",
  );
  assertEquals(lifts({ plan: "pro", limits: { requestsPerMonth: 100_000 } }), false);
  assertEquals(lifts({ plan: "pro", limits: { requestsPerMonth: 1e300 } }), true);
  // pro does not cap maxRecords (starter does): there the ceiling applies; no plan names maxWidgets.
  assertEquals(lifts({ plan: "pro", limits: { maxRecords: 1e9 } }), false);
  assertEquals(lifts({ plan: "pro", limits: { maxRecords: 1e9 + 1 } }), true);
  assertEquals(lifts({ plan: "starter", limits: { maxWidgets: 1e9 } }), false);
  assertEquals(lifts({ plan: "starter", limits: { maxWidgets: 1e9 + 1 } }), true);
  // The target plan is the license's when the change does not name one.
  const onStarter = { app: "memory", plan: "starter", status: "active", limits: { maxKeys: 50 } };
  assertEquals(
    lifts({ limits: { maxKeys: 3 } }, { ...onStarter, limits: {} }),
    true,
    "maxKeys 3 > starter's 2",
  );
  // What the license already had may stay on the same plan, not past a downgrade.
  assertEquals(lifts({ limits: { maxKeys: 50 } }, onStarter), false);
  assertEquals(lifts({ limits: { maxKeys: 51 } }, onStarter), true);
  const onPro = {
    app: "memory",
    plan: "pro",
    status: "active",
    limits: { requestsPerMonth: 100_000, maxKeys: 10 },
  };
  assertEquals(lifts({ plan: "pro" }, onPro), false);
  assertEquals(
    lifts({ plan: "starter" }, onPro),
    true,
    "a downgrade keeping pro's numbers is a lift",
  );
  assertEquals(
    lifts({ plan: "starter", limits: { maxKeys: 2 } }, onPro),
    false,
    "with starter's numbers it is not",
  );
  // Not a cap: the app's own keys and feature flags.
  assertEquals(lifts({ plan: "starter", limits: { tier: 1e12, feature_snapshots: 1e12 } }), false);
});

Deno.test("review: admin with licenses:manage cannot lift through a huge number; *:manage never gives plans:manage", async () => {
  defineRich();
  assertEquals(grants("*:manage", "plans:manage"), false);
  assertEquals(grants("*", "plans:manage"), true);
  assertEquals(grants("plans:*", "plans:manage"), true);
  assertEquals(grants("*:manage", "licenses:manage"), true);
  const echo = () => Promise.resolve(Response.json({ ok: true }));
  const traits: Record<string, unknown> = {
    "licenses-routes": [
      { method: "POST", path: "/licenses", handler: echo },
      { method: "PUT", path: "/plans/:app/:plan", handler: echo },
    ],
    permissions: {
      of: (roles: string[]) =>
        Promise.resolve(
          roles.includes("billing")
            ? ["licenses:*"]
            : roles.includes("managers")
            ? ["*:manage", "*:read"]
            : [],
        ),
    },
  };
  const caps = (AdminTrait as any).create({ traits });
  const router = new ZenithRouter();
  for (const r of caps["admin-routes"]) router.on(r.method, r.path, r.handler, r.access, r.scope);
  const dispatch = router.dispatch();
  const call = async (role: string, method: string, path: string, body?: unknown) =>
    (await dispatch(
      new Request(`http://api.test${path}`, {
        method,
        ...(body
          ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
          : {}),
      }),
      { appId: "a", auth: { userId: role, roles: [role] }, clientIp: "203.0.113.5" } as never,
    ).catch((e) => Response.json({}, { status: (e as ZenithError).httpStatus }))).status;
  const lic = (limits: Record<string, unknown>) => ({
    tenantId: "a",
    app: "memory",
    plan: "starter",
    limits,
  });
  const { value } = await logged(async () => [
    await call("billing", "POST", "/admin/licenses", lic({ requestsPerMonth: 1e300 })),
    await call("billing", "POST", "/admin/licenses", lic({ requestsPerMonth: 500 })),
    // pro's numbers on a starter license (L1).
    await call(
      "billing",
      "POST",
      "/admin/licenses",
      lic({ requestsPerMonth: 100_000, maxKeys: 10 }),
    ),
    await call("billing", "POST", "/admin/licenses", {
      ...lic({ requestsPerMonth: 100_000 }),
      plan: "pro",
    }),
    await call("managers", "PUT", "/admin/plans/memory/starter", { limits: { maxKeys: 3 } }),
    await call("managers", "POST", "/admin/licenses", lic({ maxKeys: null })),
  ]);
  assertEquals(value, [403, 200, 403, 200, 403, 403]);
});

Deno.test("review: unlimited nulls the caps only; feature flags and the app's other keys stay", async () => {
  defineRich();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await logged(() =>
    e.call("POST", "/licenses", {
      ...MASTER,
      body: { tenantId: "acme", app: "memory", plan: "pro", unlimited: true },
    })
  );
  const l = e.traits.licenses.effective(await e.traits.licenses.current("acme", "memory"));
  assertEquals(l.limits.feature_snapshots, 1, "a flag of 1 still grants the feature");
  assertEquals(l.limits.tier, "gold");
  assertEquals(l.limits.maxKeys, null);
  assertEquals(l.limits.maxRecords, null);
  assertEquals(l.limits.requestsPerSecond, null);
});

Deno.test("review: bringing back a revoked or expired license that lifts caps is a new lift", () => {
  defineRich();
  const revoked = { app: "memory", status: "revoked" as const, unlimited: true };
  assertEquals(grantsUnlimited({ status: "active" }, revoked), true);
  assertEquals(grantsUnlimited({ status: "active", unlimited: false }, revoked), false);
  const expired = {
    app: "memory",
    status: "active" as const,
    limits: { maxKeys: null },
    expiresAt: "2020-01-01T00:00:00.000Z",
  };
  assertEquals(grantsUnlimited({ expiresAt: null }, expired), true);
  assertEquals(grantsUnlimited({ expiresAt: null, limits: { maxKeys: 5 } }, expired), false);
  const big = { app: "memory", status: "revoked" as const, limits: { requestsPerMonth: 9e9 } };
  assertEquals(grantsUnlimited({ status: "active" }, big), true);
  // In force: what it already lifts may stay while the status or dates change.
  assertEquals(
    grantsUnlimited({ expiresAt: "2099-01-01" }, { ...revoked, status: "active" }),
    false,
  );
});

Deno.test("review: Zen.Licenses.set needs { by }, refuses lifts without allowLift and audits before and after", async () => {
  defineRich();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = e.traits as never;
  try {
    await assertRejects(
      () => Zen.Licenses.set("acme", "memory", { plan: "starter" }, undefined as never),
      Error,
      "{ by }",
    );
    await logged(() => Zen.Licenses.set("acme", "memory", { plan: "starter" }, BY));
    for (
      const patch of [{ unlimited: true }, { limits: { maxKeys: null } }, {
        limits: { requestsPerMonth: 1e12 },
      }]
    ) {
      await assertRejects(
        () => Zen.Licenses.set("acme", "memory", patch, BY),
        Error,
        "allowLift",
        JSON.stringify(patch),
      );
    }
    const { lines } = await logged(() =>
      Zen.Licenses.set("acme", "memory", { unlimited: true }, { ...BY, allowLift: true })
    );
    const line = lines.find((l) => l["event.action"] === "licenses.set");
    assertEquals(line["user.id"], "test");
    assertEquals(line["zenith.function"], "license_test");
    assertEquals(line["zenith.before"].unlimited, false);
    assertEquals(line["zenith.after"].unlimited, true);
    assertEquals(line["zenith.after"].plan, "starter");
  } finally {
    ZENITH_ENGINE.current = before;
  }
  // The routes audit before and after too.
  const [row] = await e.db.find("_License", { tenantId: "acme" });
  const { lines } = await logged(() =>
    e.call("PUT", `/licenses/${row.objectId}`, {
      ctx: { masterKey: true, adminUserId: "boss" },
      body: { plan: "pro", limits: { maxKeys: 7 } },
    })
  );
  const upd = lines.find((l) => l["event.action"] === "licenses.update");
  assertEquals(upd["user.id"], "boss");
  assertEquals(upd["zenith.before"].plan, "starter");
  assertEquals(upd["zenith.after"].plan, "pro");
  assertEquals(upd["zenith.after"].limits, { maxKeys: 7 });
});

Deno.test("review: the safety cap's local windows are swept once finished", async () => {
  MICRO_APPS.clear();
  ZenApps.define({ id: "memory", functions: "memory_", plans: { free: {} } });
  const e = await engine({ safetyRps: 50 });
  e.traits.cloud.define("memory_ping", () => "pong", { requireUser: true });
  for (const t of ["a1", "a2", "a3"]) {
    await e.traits.tenant.createTenant({ tenantId: t, name: t });
    await logged(() =>
      e.call("POST", "/licenses", { ...MASTER, body: { tenantId: t, app: "memory", plan: "free" } })
    );
    const k = await e.tenantKey(t, ["functions:invoke"]);
    await e.call("POST", "/functions/memory_ping", { headers: bearer(k), body: {} });
  }
  assertEquals(e.traits.metering.localWindowCount(), 3);
  await new Promise((r) => setTimeout(r, 1_050));
  e.traits.metering.sweepLocal();
  assertEquals(e.traits.metering.localWindowCount(), 0);
  await e.traits.metering.stopBackground();
});

Deno.test("review (M1): the real memory app (no limitsSchema, no feature keys): unlimited nulls every cap; feature flags pass", async () => {
  MICRO_APPS.clear();
  // As agent-memory-engine's DEFAULT_PLANS declared them before it had a limitsSchema.
  ZenApps.define({
    id: "memory",
    functions: "memory_",
    plans: {
      starter: {
        requestsPerMonth: 100_000,
        requestsPerMinute: 300,
        maxKeys: 10,
        maxRecords: 50_000,
        maxBytes: 100 * 1024 * 1024,
        maxContentChars: 8000,
        syncDevices: 5,
      },
      pro: { requestsPerMonth: 1_000_000, maxKeys: 50, maxRecords: 500_000, syncDevices: 100 },
    },
  });
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const r = await logged(() =>
    e.call("POST", "/licenses", {
      ...MASTER,
      body: {
        tenantId: "acme",
        app: "memory",
        plan: "starter",
        unlimited: true,
        limits: { feature_snapshots: 1 },
      },
    })
  );
  assertEquals(r.value.status, 201);
  const l = e.traits.licenses.effective(await e.traits.licenses.current("acme", "memory"));
  for (
    const k of [
      "maxRecords",
      "syncDevices",
      "maxBytes",
      "maxContentChars",
      "maxKeys",
      "requestsPerMonth",
    ]
  ) {
    assertEquals(l.limits[k], null, k);
  }
  assertEquals(l.limits.feature_snapshots, 1, "the per-license feature grant stays");
});

Deno.test("a feature flag is never a lift, null included; the rule is exported from the package", async () => {
  defineRich();
  const pkg = await import("../../src/mod.ts");
  assertEquals(pkg.grantsUnlimited, grantsUnlimited);
  assertEquals(typeof pkg.isCapKey, "function");
  assertEquals(pkg.UNDECLARED_LIMIT_CEILING, 1_000_000_000);
  assert(pkg.FEATURE_KEY.test("feature_snapshots"));
  const memory = MICRO_APPS.get("memory");
  const onPro = {
    app: "memory",
    plan: "pro",
    status: "active" as const,
    limits: { feature_snapshots: 1 },
  };
  for (const v of [null, 0, 1, 1e12, true]) {
    assertEquals(
      grantsUnlimited({ limits: { feature_snapshots: v } }, onPro, memory),
      false,
      String(v),
    );
    assertEquals(
      grantsUnlimited({ plan: "starter", limits: { feature_offlineSync: v } }, null, memory),
      false,
    );
  }
  // A cap set to null still is.
  assertEquals(
    grantsUnlimited({ limits: { feature_snapshots: null, maxKeys: null } }, onPro, memory),
    true,
  );
  // The route takes a flag set to null.
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const r = await logged(() =>
    e.call("POST", "/licenses", {
      ...MASTER,
      body: { tenantId: "acme", app: "memory", plan: "pro", limits: { feature_snapshots: null } },
    })
  );
  assertEquals(r.value.status, 201);
});

Deno.test("licenses: one per customer and app, and withdrawing it reaches the ones a database already had", async () => {
  defineMemory();
  const e = await engine();
  await e.call("POST", "/tenants", { ...MASTER, body: { tenantId: "acme", name: "Acme" } });
  const call = (method: string, path: string, body: unknown): Promise<Response> =>
    e.call(method, path, { ...MASTER, body }).catch((x: ZenithError) => x.toResponse());
  const grant = async (plan = "starter") => {
    const res = await call("POST", "/licenses", { tenantId: "acme", app: "memory", plan });
    return { status: res.status, body: await res.json() };
  };
  const change = async (id: string, body: unknown) =>
    (await call("PUT", `/licenses/${id}`, body)).status;
  const statuses = () => e.db.rows._License.map((l) => l.status);
  const inForce = async () => (await e.traits.licenses.current("acme", "memory"))?.objectId;

  const both = await Promise.all([grant(), grant()]);
  assertEquals(both.map((r) => r.status).sort(), [201, 409]);
  const first = both.find((r) => r.status === 201)!.body.objectId;
  const refused = await grant("pro");
  assertEquals([refused.status, refused.body.code], [409, 137]);
  assertStringIncludes(refused.body.error, first);

  // Two from before: both keep working as they did, until one is withdrawn.
  const second = (await e.db.create("_License", {
    tenantId: "acme",
    app: "memory",
    plan: "pro",
    status: "active",
  })).objectId;
  await e.db.create("_License", {
    tenantId: "other",
    app: "memory",
    plan: "pro",
    status: "active",
  });
  e.traits.licenses.invalidate();
  assertEquals(await inForce(), first);
  assertEquals(await change(second, { status: "suspended" }), 200);
  assertEquals(statuses(), ["suspended", "suspended", "active"]);
  assertEquals(await inForce(), undefined);
  assertEquals(await change(second, { status: "active" }), 200);
  assertEquals(await inForce(), second);
  assertEquals(await change(second, { status: "revoked" }), 200);
  assertEquals(statuses(), ["revoked", "revoked", "active"]);

  // One of the revoked comes back, and then the other cannot.
  assertEquals(await change(first, { status: "active" }), 200);
  assertEquals(await change(second, { status: "active" }), 409);
  // Zen.Licenses.set follows the same rule.
  await e.db.update("_License", second, { status: "active" });
  await e.traits.licenses.set("acme", "memory", { status: "revoked" }, BY);
  assertEquals(statuses(), ["revoked", "revoked", "active"]);
  // A customer who left may come back with a new one.
  assertEquals((await grant()).status, 201);
});

const DAY = 24 * 3600_000;
/** From one instant, so the same day is the same date however slow the machine is. */
const NOW = Math.floor(Date.now() / 1000) * 1000;
const inDays = (n: number) => new Date(NOW + n * DAY).toISOString();

Deno.test("grace: a license works some days past its end, says until when, and then stops", async () => {
  defineMemory();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const put = (id: string, body: unknown) =>
    e.call("PUT", `/licenses/${id}`, { ...MASTER, body }).then((r: Response) => r.status);
  const l = await e.traits.licenses.set("acme", "memory", {
    plan: "starter",
    expiresAt: inDays(-3),
  }, BY);
  const now = async () => {
    const found = await e.traits.licenses.current("acme", "memory");
    return found && e.traits.licenses.effective(found);
  };
  assertEquals(await now(), null);
  for (const graceDays of [-1, 1.5, 91, "7"]) {
    assertEquals(await put(l.objectId, { graceDays }), 400);
  }
  assertEquals(await put(l.objectId, { graceDays: 7 }), 200);
  assertEquals((await now()).graceUntil, inDays(4).slice(0, 19) + ".000Z");
  assertEquals(await put(l.objectId, { graceDays: 2 }), 200);
  assertEquals(await now(), null);
  assertEquals(await put(l.objectId, { graceDays: null, expiresAt: inDays(5) }), 200);
  assertEquals((await now()).graceUntil, undefined);
  // To give days to one that is over brings it back, so what it lifts is lifted again.
  const over = { app: "memory", plan: "starter", status: "active", expiresAt: inDays(-3) } as const;
  assertEquals(grantsUnlimited({ graceDays: 7 }, { ...over, unlimited: true }), true);
  assertEquals(
    grantsUnlimited({ graceDays: 9 }, { ...over, unlimited: true, graceDays: 7 }),
    false,
  );
});

Deno.test("members: a customer's licenses say how many it may have, also for two at once", async () => {
  defineMemory();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  for (let i = 0; i < 6; i++) {
    await e.db.create("_User", {
      objectId: `u${i}`,
      username: `u${i}`,
      email: `u${i}@x.test`,
      emailVerified: true,
    });
  }
  const call = (path: string, init: any): Promise<Response> =>
    e.call("POST", path, init).catch((x: ZenithError) => x.toResponse());
  const add = async (userId: string) =>
    (await call("/tenants/acme/members", { ...MASTER, body: { userId } })).status;
  const cap = (maxMembers: number | null) =>
    e.traits.licenses.set("acme", "memory", { plan: "starter", limits: { maxMembers } }, {
      ...BY,
      allowLift: true,
    });
  const people = () => e.db.rows._TenantMember.length;
  const session = (userId: string) => ({
    ctx: { auth: { userId }, principal: { kind: "user", id: userId } },
  });

  assertEquals(await add("u0"), 201, "no license, no cap");
  const key = await e.tenantKey("acme", ["tenant:admin"]);
  const invite = (email: string) =>
    call("/t/acme/members", { headers: bearer(key), body: { email } });
  assertEquals((await invite("u1@x.test")).status, 202);
  assertEquals((await invite("u2@x.test")).status, 202);
  await cap(2);
  const ids = e.db.rows._TenantInvitation.map((i: any) => i.objectId);
  const both = await Promise.all(
    ["u1", "u2"].map((userId, i) =>
      call(`/zen/tenant-invitations/${ids[i]}/accept`, session(userId))
    ),
  );
  assertEquals(both.map((r) => r.status).sort(), [200, 403]);
  assertEquals(people(), 2);
  // The one left out keeps the invitation, for when there is room.
  assertEquals(
    e.db.rows._TenantInvitation.map((i: any) => i.status).sort(),
    ["accepted", "pending"],
  );
  assertEquals([await add("u3"), (await invite("u4@x.test")).status], [403, 403]);
  await cap(1);
  assertEquals(people(), 2, "nobody is put out");
  await cap(null);
  assertEquals(await add("u3"), 201);
});

Deno.test("a license paid by a subscription ends where what is paid does", async () => {
  defineMemory();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.traits.billing.init({ stripeSecretKey: "sk_test_not_a_key", webhookSecret: "whsec_x" });
  let sent = 0;
  const secs = (iso: string) => Date.parse(iso) / 1000;
  const event = async (
    status: string,
    start: string,
    end: string,
    extra = {},
    created = ++sent,
  ) => {
    const body = JSON.stringify({
      id: `evt_${crypto.randomUUID()}`,
      type: "customer.subscription.updated",
      created,
      data: {
        object: {
          id: "sub_1",
          customer: "cus_1",
          status,
          items: {
            data: [{
              price: { id: "price_a" },
              current_period_start: secs(start),
              current_period_end: secs(end),
            }],
          },
          ...extra,
        },
      },
    });
    const res = await e.traits.billing.handleWebhook(
      body,
      await signStripePayload(body, "whsec_x"),
    );
    assertEquals(res.status, 200);
  };
  const send = async (method: string, path: string, body: unknown) => {
    const res = await e.call(method, path, { ...MASTER, body });
    return { status: res.status, body: await res.json() };
  };
  const grant = { tenantId: "acme", app: "memory", plan: "starter", graceDays: 7 };
  assertEquals(
    (await send("POST", "/licenses", { ...grant, subscriptionId: "sub_1" })).status,
    400,
  );
  await event("active", inDays(-29), inDays(1));
  const made = await send("POST", "/licenses", { ...grant, subscriptionId: "sub_1" });
  assertEquals([made.status, made.body.expiresAt], [201, inDays(1)]);
  const path = `/licenses/${made.body.objectId}`;
  const stored = () => e.db.rows._License[0];
  const works = async () => !!(await e.traits.licenses.current("acme", "memory"));

  assertEquals((await send("PUT", path, { expiresAt: inDays(400) })).status, 400, "not by hand");
  assertEquals((await send("PUT", path, { status: "suspended" })).status, 200);
  await event("active", inDays(1), inDays(31));
  assertEquals([stored().expiresAt, stored().status], [inDays(31), "suspended"]);
  assertEquals((await send("PUT", path, { status: "active" })).status, 200);

  // Stripe opens the period and collects it an hour later: without the money, the end goes back.
  await event("active", inDays(-2), inDays(28));
  await event("past_due", inDays(-2), inDays(28));
  assertEquals([stored().expiresAt, await works()], [inDays(-2), true]);
  await event("past_due", inDays(-8), inDays(22));
  assertEquals(await works(), false, "past the days of grace");
  await event("active", inDays(-8), inDays(22));
  assertEquals([stored().expiresAt, await works()], [inDays(22), true]);
  await event("past_due", inDays(-8), inDays(22), {}, 1);
  assertEquals(stored().expiresAt, inDays(22), "an old event that arrives late");

  await event("canceled", inDays(-8), inDays(22), { ended_at: secs(inDays(-7)) });
  assertEquals([stored().expiresAt, await works()], [inDays(-7), false]);
  assertEquals((await send("PUT", path, { subscriptionId: "sub_1" })).status, 400, "it is over");
  // Let go of it, its end is written by hand again.
  const freed = await send("PUT", path, { subscriptionId: null, expiresAt: inDays(10) });
  assertEquals([freed.status, await works()], [200, true]);
});
