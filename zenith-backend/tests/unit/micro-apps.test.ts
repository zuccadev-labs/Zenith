/**
 * Micro-apps on one Zenith (ADR-022): request gates in the router, customers (multiTenant), licenses, metering and
 * MCP, wired the way the engine wires them, over the real router and Cloud Code. No network and no database: an
 * in-memory db, an in-memory key store and contexts built as the pipeline builds them.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { buildDynamicRouter } from "../../src/core/router.ts";
import { classify, collectGates, type RequestGate } from "../../src/core/gates.ts";
import { extractContext } from "../../src/core/pipeline.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { MeteringTrait } from "../../src/traits/metering/metering.trait.ts";
import { LicensesTrait } from "../../src/traits/licenses/licenses.trait.ts";
import { McpTrait } from "../../src/traits/mcp/mcp.trait.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { Zen, ZenCloudError, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { zenithContext } from "../../src/core/context.ts";
import { fakeDb } from "./_fake_db.ts";

const APP = "app1";
const quiet = <T>(fn: () => T): T => {
  const log = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
  }
};

/** The engine's pieces for micro-apps, composed by hand, with the router over them. */
async function engine(opts: { metering?: boolean; licenses?: boolean } = {}) {
  const db = fakeDb();
  const keys = new ApiKeyManager(new InMemoryStore());
  // deno-lint-ignore no-explicit-any
  const traits: Record<string, any> = { db, "api-key-manager": () => keys };
  Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
  Object.assign(traits, (TenantTrait as any).create({ traits }));
  if (opts.metering !== false) Object.assign(traits, (MeteringTrait as any).create({ traits }));
  if (opts.licenses !== false) Object.assign(traits, (LicensesTrait as any).create({ traits }));
  Object.assign(traits, (McpTrait as any).create({ traits }));
  const router = quiet(() => buildDynamicRouter({ traits }));
  const dispatch = router.dispatch();
  const ctxStep = extractContext({
    configMasterKey: "test-master-key",
    apiKeyManager: keys,
    audit: false,
    appId: APP,
  });
  /** A request through extractContext and the router, as the server runs it. */
  const call = async (
    method: string,
    path: string,
    init: { headers?: Record<string, string>; body?: unknown; ctx?: Record<string, unknown> } = {},
  ) => {
    const headers = { "X-Parse-Application-Id": APP, ...(init.headers ?? {}) };
    const req = new Request(`http://localhost${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    (req as any).__socketAddr = { hostname: "203.0.113.5" };
    const base = await ctxStep(req.clone(), { appId: APP } as never);
    return await dispatch(req, { ...base, ...(init.ctx ?? {}) } as never);
  };
  const tenantKey = async (tenantId: string, scopes: string[], metadata = {}) =>
    (await keys.create({
      appId: APP,
      prefix: "sk",
      env: "live",
      scopes: scopes as never,
      name: `${tenantId} key`,
      createdBy: "test",
      tenantId,
      metadata,
    })).plaintext;
  return { db, keys, traits, call, tenantKey };
}

const bearer = (k: string) => ({ Authorization: `Bearer ${k}` });
const MASTER = { ctx: { masterKey: true } };

function defineMemory() {
  MICRO_APPS.clear();
  ZenApps.define({
    id: "memory",
    functions: "memory_",
    plans: { starter: { requestsPerMonth: 3, maxKeys: 2, maxRecords: 10 } },
    keyPolicy: (_creator, req) =>
      (req.metadata as { memory?: { admin?: boolean } }).memory?.admin
        ? "admins are made by the operator"
        : undefined,
  });
}

Deno.test("gates: collected by key, run in order; a before() response cuts the chain; outcomes are classified", () => {
  const seen: string[] = [];
  const a: RequestGate = { order: 200, before: () => void seen.push("a") };
  const b: RequestGate = { order: 10, before: () => void seen.push("b") };
  const gates = collectGates({ "a-gate": a, "b-gate": b, "not-a-gate": { order: 1 }, "x-gate": 5 });
  assertEquals(gates, [b, a]);
  assertEquals(classify(200), "ok");
  assertEquals(classify(403), "denied");
  assertEquals(classify(429), "denied");
  assertEquals(classify(401), "denied");
  assertEquals(classify(400), "error");
  assertEquals(classify(400, "denied"), "denied", "a handler's hint wins");
});

Deno.test("customers: a key's tenant fixes ctx.tenantId; a header naming another is refused; only master may name one", async () => {
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const k = await e.tenantKey("acme", ["functions:invoke"]);
  const step = extractContext({
    configMasterKey: "test-master-key",
    apiKeyManager: e.keys,
    audit: false,
    appId: APP,
  });
  const req = (h: Record<string, string>) => {
    const r = new Request("http://localhost/x", {
      headers: { "X-Parse-Application-Id": APP, ...h },
    });
    (r as any).__socketAddr = { hostname: "203.0.113.5" };
    return r;
  };
  const ctx = await step(req(bearer(k)), { appId: APP } as never);
  assertEquals(ctx.tenantId, "acme");
  assertEquals(ctx.apiKey?.tenantId, "acme");
  let refused = false;
  try {
    await step(req({ ...bearer(k), "Zen-Tenant-Id": "globex" }), { appId: APP } as never);
  } catch (err) {
    refused = (err as ZenithError).httpStatus === 403;
  }
  assert(refused, "a header naming another tenant is a 403");
  // Without a key of its own, the header is only a request: nobody checked it yet.
  const anon = await step(req({ "Zen-Tenant-Id": "acme" }), { appId: APP } as never);
  assertEquals(anon.tenantId, undefined);
  assertEquals(anon.requestedTenantId, "acme");
});

Deno.test("licenses: a function of a micro-app needs a license in force of the caller's customer", async () => {
  defineMemory();
  const e = await engine();
  let seen: any;
  e.traits.cloud.define("memory_search", (req: any) => {
    seen = req;
    return { hits: 1 };
  }, { requireUser: true });
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const k = await e.tenantKey("acme", ["functions:invoke"], { memory: { mode: "agent" } });

  const none = await e.call("POST", "/functions/memory_search", { headers: bearer(k), body: {} });
  assertEquals(none.status, 403);
  const refusal = await none.json();
  assertStringIncludes(refusal.error, "license required: memory");
  assertEquals(refusal.reason, "license_required");
  // The gates see the name the handler runs, however the URL spells it.
  const spelled = await e.call("POST", "/functions/memory%5Fsearch", {
    headers: bearer(k),
    body: {},
  });
  assertEquals(spelled.status, 403);
  await spelled.body?.cancel();

  const lic = await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "memory", plan: "starter", limits: { maxRecords: 50 } },
  });
  assertEquals(lic.status, 201);
  const ok = await e.call("POST", "/functions/memory_search", {
    headers: bearer(k),
    body: { q: "x" },
  });
  assertEquals(ok.status, 200);
  assertEquals((await ok.json()).result, { hits: 1 });
  assertEquals(seen.tenantId, "acme");
  assertEquals(seen.principal.kind, "apiKey");
  assertEquals(seen.principal.metadata, { memory: { mode: "agent" } });
  assertEquals(seen.license.plan, "starter");
  assertEquals(seen.license.status, "active");
  assertEquals(
    seen.license.limits,
    { requestsPerMonth: 3, maxKeys: 2, maxRecords: 50 },
    "the plan, overridden field by field",
  );

  // Suspended: refused again (the cache is per process; the route clears it).
  const id = (await lic.json()).objectId;
  await e.call("PUT", `/licenses/${id}`, { ...MASTER, body: { status: "suspended" } });
  assertEquals(
    (await e.call("POST", "/functions/memory_search", { headers: bearer(k), body: {} })).status,
    403,
  );
  // Expired: the same.
  await e.call("PUT", `/licenses/${id}`, {
    ...MASTER,
    body: { status: "active", expiresAt: "2020-01-01" },
  });
  assertEquals(
    (await e.call("POST", "/functions/memory_search", { headers: bearer(k), body: {} })).status,
    403,
  );
  // A function outside any micro-app is not gated.
  e.traits.cloud.define("hello", () => "hi", { requireUser: true });
  assertEquals(
    (await e.call("POST", "/functions/hello", { headers: bearer(k), body: {} })).status,
    200,
  );
});

Deno.test("metering: API-key requests count per customer, micro-app, subject and operation; the monthly quota answers 429", async () => {
  defineMemory();
  const e = await engine();
  e.traits.cloud.define("memory_store", (req: any) => {
    if (req.params.forbidden) throw new ZenithError(119 as never, "finanzas is not yours");
    if (req.params.broken) throw new ZenithError(1 as never, "internal");
    return { ok: true };
  }, { requireUser: true });
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "memory", plan: "starter" },
  });
  const k = await e.tenantKey("acme", ["functions:invoke", "analytics:read"]);
  const keyId = (await e.keys.listByApp(APP))[0].id;

  assertEquals(
    (await e.call("POST", "/functions/memory_store", { headers: bearer(k), body: {} })).status,
    200,
  );
  assertEquals(
    (await e.call("POST", "/functions/memory_store", {
      headers: bearer(k),
      body: { forbidden: true },
    })).status,
    400,
  );
  assertEquals(
    (await e.call("POST", "/functions/memory_store", {
      headers: bearer(k),
      body: { broken: true },
    })).status,
    400,
  );
  // So far ok 1, error 1, denied 1: two billable (ok + error) of the 3 a month.
  assertEquals(
    (await e.call("POST", "/functions/memory_store", { headers: bearer(k), body: {} })).status,
    200,
  );
  const over = await e.call("POST", "/functions/memory_store", { headers: bearer(k), body: {} });
  assertEquals(over.status, 429);
  assertEquals((await over.json()).code, 155);
  assert(Number(over.headers.get("Retry-After")) > 0);

  const usage = await (await e.call("GET", "/metering/usage", { headers: bearer(k) })).json();
  assertEquals(usage.tenantId, "acme");
  const row = usage.bySubject[`key:${keyId}`];
  assertEquals(row, { ok: 2, error: 1, denied: 2 }, "the 119 and the 429 are denied");
  assertEquals(usage.byMicroApp.memory.ok, 2);
  assertEquals(usage.byOperation["fn:memory_store"].ok, 2);

  const csv = await (await e.call("GET", "/metering/usage.csv", MASTER)).text();
  assertStringIncludes(csv, "day,tenantId,microApp,subject,operation,ok,error,denied,billable");
  assertStringIncludes(csv, `acme,memory,key:${keyId},fn:memory_store,2,1,2,3`);

  // An amount that is not requests (seconds of a call) is shown apart and never billed as one.
  await e.traits.metering.flush();
  const { totals } = await e.traits.metering.usage(APP, usage.month, "acme");
  e.traits.metering.recordUnits({
    appId: APP,
    tenantId: "acme",
    subject: "user:u1",
    operation: "media:seconds",
    units: 90,
  });
  await e.traits.metering.flush();
  const later = await e.traits.metering.usage(APP, usage.month, "acme");
  assertEquals(later.units, { "media:seconds": 90 });
  assertEquals(later.byOperation["fn:memory_store"], usage.byOperation["fn:memory_store"]);
  assertEquals(later.totals, totals);
  assertStringIncludes(
    await (await e.call("GET", "/metering/usage.csv", MASTER)).text(),
    "user:u1,media:seconds,0,0,0,0,90",
  );

  // A key of a customer reads only its own usage, whatever it asks for.
  const other =
    await (await e.call("GET", "/metering/usage?tenantId=globex", { headers: bearer(k) })).json();
  assertEquals(other.tenantId, "acme");
  // Cloud Code reads the same numbers (Zen.Metering) and the licence in force (Zen.Apps.license).
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = e.traits;
  try {
    await zenithContext.run({ appId: APP } as never, async () => {
      const month = usage.month;
      const mine = await Zen.Metering.usage(month, { tenantId: "acme" });
      // The usage reads above count too: compare the function's own row.
      assertEquals(mine.byOperation["fn:memory_store"], usage.byOperation["fn:memory_store"]);
      assertEquals(mine.tenantId, "acme");
      assertEquals(Object.keys((await Zen.Metering.usage(month)).byTenant ?? {}), ["acme"]);
      await assertRejectsCode(() => Zen.Metering.usage("2026-13"), 142);
      const lic = await Zen.Apps.license("acme", "memory");
      assertEquals([lic?.app, lic?.plan, lic?.status], ["memory", "starter", "active"]);
      assertEquals(lic?.limits.requestsPerMonth, 3);
      assertEquals(await Zen.Apps.license("globex", "memory"), null);
    });
    ZENITH_ENGINE.current = { db: e.db };
    await assertRejectsCode(
      () => Zen.Metering.usage("2026-12"),
      undefined,
      "metering piece is off",
    );
    await assertRejectsCode(
      () => Zen.Apps.license("acme", "memory"),
      undefined,
      "licenses piece is off",
    );
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

Deno.test("customers' keys: tenant:admin creates keys within its scopes, under the license's maxKeys and the app's keyPolicy; the last admin stays", async () => {
  defineMemory();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "memory", plan: "starter" },
  });
  const admin = await e.tenantKey("acme", ["tenant:admin", "functions:invoke"]);
  const plain = await e.tenantKey("acme", ["functions:invoke"]);

  assertEquals((await e.call("GET", "/t/acme/keys", { headers: bearer(plain) })).status, 403);
  assertEquals((await e.call("GET", "/t/globex/keys", { headers: bearer(admin) })).status, 403);
  const wider = await e.call("POST", "/t/acme/keys", {
    headers: bearer(admin),
    body: { name: "x", scopes: ["data:read"] },
  });
  assertEquals(wider.status, 403);
  const vetoed = await e.call("POST", "/t/acme/keys", {
    headers: bearer(admin),
    body: { name: "x", scopes: ["functions:invoke"], metadata: { memory: { admin: true } } },
  });
  assertEquals(vetoed.status, 403);
  assertStringIncludes((await vetoed.json()).error, "admins are made by the operator");
  // maxKeys 2 and two exist: refused.
  const capped = await e.call("POST", "/t/acme/keys", {
    headers: bearer(admin),
    body: { name: "x", scopes: ["functions:invoke"] },
  });
  assertEquals(capped.status, 403);
  const list = await (await e.call("GET", "/t/acme/keys", { headers: bearer(admin) })).json();
  assertEquals(list.results.length, 2);
  assert(list.results.every((k: any) => !("hash" in k)));
  // Revoke the plain one, then a new key fits, and it belongs to acme.
  const plainId = list.results.find((k: any) => !k.scopes.includes("tenant:admin")).id;
  assertEquals(
    (await e.call("DELETE", `/t/acme/keys/${plainId}`, { headers: bearer(admin) })).status,
    200,
  );
  const made = await e.call("POST", "/t/acme/keys", {
    headers: bearer(admin),
    body: { name: "agent", scopes: ["functions:invoke"] },
  });
  assertEquals(made.status, 201);
  const body = await made.json();
  assert(body.key.startsWith("sk_live_"));
  assertEquals(body.record.tenantId, "acme");
  const adminId = list.results.find((k: any) => k.scopes.includes("tenant:admin")).id;
  assertEquals(
    (await e.call("DELETE", `/t/acme/keys/${adminId}`, { headers: bearer(admin) })).status,
    409,
  );
});

Deno.test("Zen.Keys: Cloud Code lists, creates and revokes a customer's keys with the routes' rules", async () => {
  defineMemory();
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "memory", plan: "starter" },
  });
  await e.tenantKey("acme", ["tenant:admin", "functions:invoke"]);
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = e.traits;
  try {
    await zenithContext.run({ appId: APP } as never, async () => {
      const { key, record } = await Zen.Keys.create("acme", {
        name: "bot",
        scopes: ["functions:invoke"],
        metadata: { org: { userId: "u1" } },
      });
      assert(key.startsWith("sk_live_"));
      assertEquals([record.tenantId, record.metadata?.org], ["acme", { userId: "u1" }]);
      const list = await Zen.Keys.list("acme");
      assertEquals(list.length, 2);
      assert(list.every((k) => !("hash" in k)));
      // The same rules as the routes, as Zen.Error with the Parse code.
      for (
        const [draft, code] of [
          [{ name: "x", scopes: ["*"] }, 142],
          [{ name: "x", metadata: { memory: { admin: true } } }, 119], // the app's keyPolicy
          [{ name: "x" }, 119], // the licence's maxKeys (2)
        ] as const
      ) {
        const err = await Zen.Keys.create("acme", draft as never).catch((x) => x);
        assert(err instanceof ZenCloudError, String(err));
        assertEquals(err.code, code);
      }
      await assertRejectsCode(() => Zen.Keys.create("nope", { name: "x" }), 101);
      await Zen.Keys.revoke("acme", record.id);
      assert((await Zen.Keys.list("acme")).find((k) => k.id === record.id)?.revokedAt);
      const adminId = list.find((k) => k.scopes.includes("tenant:admin"))!.id;
      await assertRejectsCode(() => Zen.Keys.revoke("acme", adminId), 119); // the last admin key stays
    });
    ZENITH_ENGINE.current = { db: e.db };
    await assertRejectsCode(() => Zen.Keys.list("acme"), undefined, "multiTenant piece is off");
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

async function assertRejectsCode(fn: () => Promise<unknown>, code?: number, msg?: string) {
  const err = await fn().then(() => null, (x) => x);
  assert(err, "expected a rejection");
  if (code !== undefined) assertEquals(err.code, code, err.message);
  if (msg) assertStringIncludes(err.message, msg);
}

Deno.test("customers: a member's role in the chosen customer reaches req.principal.tenantRole", async () => {
  const e = await engine({ licenses: false, metering: false });
  e.traits.cloud.define("who", (req: any) => req.principal ?? null, { requireUser: true });
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.traits.tenant.addMember("acme", "u1", "admin");
  await e.traits.tenant.addMember("acme", "u2");
  const as = async (id: string) =>
    (await (await e.call("POST", "/functions/who", {
      headers: { "Zen-Tenant-Id": "acme" },
      body: {},
      ctx: { auth: { userId: id, roles: [] } },
    })).json()).result;
  const admin = await as("u1");
  assertEquals([admin.kind, admin.userId, admin.tenantId, admin.tenantRole], [
    "user",
    "u1",
    "acme",
    "admin",
  ]);
  assertEquals((await as("u2")).tenantRole, "member");
  assertEquals(await e.traits.tenant.memberRole("acme", "u1"), "admin");
  assertEquals(await e.traits.tenant.memberRole("acme", "u9"), null);
});

Deno.test("customers: a suspended customer is refused; a member chooses its customer with Zen-Tenant-Id, a stranger cannot", async () => {
  const e = await engine({ licenses: false, metering: false });
  e.traits.cloud.define("whoami", (req: any) => req.tenantId ?? null, { requireUser: true });
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.traits.tenant.addMember("acme", "u1");
  const user = (id: string) => ({ ctx: { auth: { userId: id, roles: [] } } });
  const asMember = await e.call("POST", "/functions/whoami", {
    headers: { "Zen-Tenant-Id": "acme" },
    body: {},
    ...user("u1"),
  });
  assertEquals((await asMember.json()).result, "acme");
  const stranger = await e.call("POST", "/functions/whoami", {
    headers: { "Zen-Tenant-Id": "acme" },
    body: {},
    ...user("u2"),
  });
  assertEquals(stranger.status, 403);
  // The operator lists who is in: username and email of each _User, `missing` once it is gone.
  await e.db.create("_User", { objectId: "u1", username: "ana", email: "ana@example.test" });
  await e.traits.tenant.addMember("acme", "u9", "admin");
  const members = await e.call("GET", "/tenants/acme/members", MASTER);
  const listed = (await members.json()).results.sort((a: any, b: any) =>
    a.userId.localeCompare(b.userId)
  );
  assertEquals(listed.map((m: any) => [m.userId, m.role, m.username ?? null, m.missing ?? false]), [
    ["u1", "member", "ana", false],
    ["u9", "admin", null, true],
  ]);
  assertEquals((await e.call("GET", "/tenants/nadie/members", MASTER)).status, 404);
  await e.traits.tenant.updateTenant("acme", { status: "suspended" });
  const k = await e.tenantKey("acme", ["functions:invoke"]);
  assertEquals(
    (await e.call("POST", "/functions/whoami", { headers: bearer(k), body: {} })).status,
    403,
  );
});

Deno.test("mcp: initialize, tools/list filtered by access and license, tools/call with refusals as results, Origin and 401", async () => {
  defineMemory();
  const e = await engine();
  e.traits.cloud.define(
    "memory_search",
    (req: any) => ({ q: req.params.query, tenant: req.tenantId }),
    {
      requireUser: true,
      mcp: {
        description: "Busca",
        inputSchema: { type: "object", properties: { query: { type: "string" } } },
        annotations: { readOnlyHint: true },
      },
    },
  );
  e.traits.cloud.define("memory_forget", () => {
    throw new ZenithError(119 as never, "not yours");
  }, { requireUser: true, mcp: { description: "Olvida" } });
  e.traits.cloud.define("admin_only", () => 1, { mcp: { description: "Master" } });
  e.traits.cloud.define("not_a_tool", () => 1, { requireUser: true });
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const k = await e.tenantKey("acme", ["functions:invoke"]);
  const rpc = (
    method: string,
    params: unknown = {},
    headers: Record<string, string> = bearer(k),
    path = "/mcp",
  ) => e.call("POST", path, { headers, body: { jsonrpc: "2.0", id: 1, method, params } });

  const unauth = await rpc("initialize", {}, {}, "/t/acme/mcp");
  assertEquals(unauth.status, 401);
  assertStringIncludes(
    unauth.headers.get("WWW-Authenticate")!,
    'resource_metadata="http://localhost/.well-known/oauth-protected-resource/t/acme/mcp"',
  );
  assertEquals(
    (await rpc("ping", {}, { ...bearer(k), Origin: "https://evil.example" })).status,
    403,
  );

  const init = await (await rpc("initialize", { protocolVersion: "2025-06-18" })).json();
  assertEquals(init.result.protocolVersion, "2025-06-18");
  assert(init.result.capabilities.tools);

  // No license yet: the memory tools are not listed; master-only and undeclared functions never are.
  assertEquals((await (await rpc("tools/list")).json()).result.tools, []);
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "memory", plan: "starter", limits: { requestsPerMonth: 100 } },
  });
  e.traits.licenses.invalidate();
  const tools = (await (await rpc("tools/list")).json()).result.tools;
  assertEquals(tools.map((t: any) => t.name).sort(), ["memory_forget", "memory_search"]);
  assertEquals(tools.find((t: any) => t.name === "memory_search").annotations, {
    readOnlyHint: true,
  });

  const ok =
    (await (await rpc("tools/call", { name: "memory_search", arguments: { query: "q4" } })).json())
      .result;
  assertEquals(ok.isError, false);
  assertEquals(ok.structuredContent, { q: "q4", tenant: "acme" });
  const no =
    (await (await rpc("tools/call", { name: "memory_forget", arguments: {} })).json()).result;
  assertEquals(no.isError, true);
  assertEquals(no.content[0].text, "forbidden: not yours");
  const unknown = await (await rpc("tools/call", { name: "admin_only", arguments: {} })).json();
  assertEquals(unknown.error.code, -32602);
  assertEquals((await (await rpc("nope")).json()).error.code, -32601);

  // Each tool call is metered as fn:<name>; a JSON-RPC request to /mcp is not, only one refused before it
  // is read (the foreign Origin).
  const usage = await e.traits.metering.usage(APP, new Date().toISOString().slice(0, 7), "acme");
  assertEquals(Object.keys(usage.byOperation).sort(), [
    "POST /mcp",
    "fn:memory_forget",
    "fn:memory_search",
  ]);
  assertEquals(usage.byOperation["POST /mcp"], { ok: 0, error: 0, denied: 1 });
  assertEquals(usage.byOperation["fn:memory_forget"].denied, 1);

  // A key without functions:invoke cannot use MCP.
  const narrow = await e.tenantKey("acme", ["data:read"]);
  assertEquals((await rpc("ping", {}, bearer(narrow))).status, 403);
  assertEquals((await e.call("GET", "/mcp", { headers: bearer(k) })).status, 405);
});

Deno.test("mcp clients send only Authorization: the key names the app; MCP routes and their RFC 9728 document need no app header", async () => {
  defineMemory();
  const { createRequestHandler, validateAppId } = await import("../../src/core/pipeline.ts");
  const e = await engine();
  e.traits.cloud.define("memory_search", () => ({ ok: 1 }), {
    requireUser: true,
    mcp: { description: "Busca" },
  });
  await e.traits.tenant.createTenant({
    tenantId: "acme",
    name: "Acme",
    oauth: { issuer: "https://login.acme.test" },
  });
  const k = await e.tenantKey("acme", ["functions:invoke"]);
  const router = quiet(() => buildDynamicRouter({ traits: e.traits }));
  const handler = createRequestHandler(
    [
      extractContext({
        configMasterKey: "test-master-key",
        apiKeyManager: e.keys,
        audit: false,
        appId: APP,
      }),
      validateAppId(APP, (req) => router.appIdOptional(req.method, new URL(req.url).pathname)),
    ],
    router.dispatch(),
    "*",
  );
  const send = (path: string, headers: Record<string, string>, body?: unknown) => {
    const req = new Request(`http://localhost${path}`, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    (req as any).__socketAddr = { hostname: "203.0.113.5" };
    return handler(req);
  };
  const init = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18" },
  };
  const ok = await send("/mcp", bearer(k), init);
  assertEquals(ok.status, 200);
  assertEquals((await ok.json()).result.protocolVersion, "2025-06-18");
  const noCred = await send("/t/acme/mcp", {}, init);
  assertEquals(noCred.status, 401);
  assertStringIncludes(noCred.headers.get("WWW-Authenticate") ?? "", "resource_metadata=");
  const meta = await send("/.well-known/oauth-protected-resource/t/acme/mcp", {});
  assertEquals(meta.status, 200);
  assertEquals((await meta.json()).authorization_servers, ["https://login.acme.test"]);
  // Any other route still needs the app header without a key.
  assertEquals((await send("/functions/memory_search", {}, {})).status, 401);
  // A key of this app works anywhere without the header.
  assertEquals(
    (await send("/functions/memory_search", bearer(k), {})).status,
    403,
    "no license yet",
  );
});
