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
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { AdminTrait } from "../../src/traits/admin/admin.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";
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

async function engine(opts: { cache?: unknown; safetyRps?: number } = {}) {
  const db = fakeDb();
  const keys = new ApiKeyManager(new InMemoryStore());
  const traits: Record<string, any> = { db, "api-key-manager": () => keys };
  if (opts.cache) traits.cache = opts.cache;
  Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
  Object.assign(traits, (TenantTrait as any).create({ traits }));
  Object.assign(traits, (MeteringTrait as any).create({ traits }));
  if (opts.safetyRps) traits.metering.configure({ tenantSafetyRps: opts.safetyRps });
  Object.assign(traits, (LicensesTrait as any).create({ traits }));
  const log = console.log;
  console.log = () => {};
  const router = buildDynamicRouter({ traits });
  console.log = log;
  const dispatch = router.dispatch();
  const ctxStep = extractContext({ apiKeyManager: keys, audit: false, appId: APP });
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
    await assertRejects(() => Zen.Licenses.set("acme", "memory", {}), Error, "plan is required");
    await assertRejects(
      () => Zen.Licenses.set("acme", "memory", { plan: "starter", limits: { maxRecords: -1 } }),
      Error,
      "limits.maxRecords",
    );
    await Zen.Licenses.set("acme", "memory", { plan: "starter", limits: { maxRecords: 20 } });
    assertEquals((await Zen.Licenses.effective("acme", "memory"))?.limits.maxRecords, 20);
    // The same license changes; no second row.
    await Zen.Licenses.set("acme", "memory", { plan: "pro" });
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
