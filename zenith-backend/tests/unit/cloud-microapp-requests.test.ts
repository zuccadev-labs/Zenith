/**
 * What the micro-apps asked of Cloud Code, each tested by what it must refuse first:
 * Zen.DB.count, indexes of Zen.Cloud.defineSchema, functions:invoke:<pattern> scopes, scheduled jobs,
 * Zen.Cloud.run across micro-apps with the target's licence, and redaction of sensitive params.
 * Over the real router, pipeline step and pieces, with an in-memory db and key store.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { buildDynamicRouter } from "../../src/core/router.ts";
import { extractContext } from "../../src/core/pipeline.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { functionScope, hasScope, unknownScope } from "../../src/security/api-keys/scopes.ts";
import { isRedactedKey, REDACTED, redactParams } from "../../src/security/sanitize.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { LicensesTrait } from "../../src/traits/licenses/licenses.trait.ts";
import { McpTrait } from "../../src/traits/mcp/mcp.trait.ts";
import { MeteringTrait } from "../../src/traits/metering/metering.trait.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { createScheduler, SCHEDULE_CLASS } from "../../src/traits/cloud/scheduler.ts";
import { codeIndexSpecs, SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import {
  _cloudCodeRegistry,
  customRouteTable,
  KEY_SCOPE_REFUSAL,
  Zen,
  ZenAPI,
  ZenAppRegistry,
  ZenCloud,
  ZenDB,
  zenEventsEngine,
  ZENITH_ENGINE,
} from "../../src/core/cloud.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";
import { nextRun, parseSchedule } from "../../src/core/cloud-schedule.ts";
import { zenithContext } from "../../src/core/context.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { fakeDb } from "./_fake_db.ts";
import { cloudStub, queryDb, schemaOf } from "./_query_db.ts";
import { master as masterCtx } from "./_route_harness.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { MAX_RUN_DEPTH } from "../../src/core/cloud.ts";
import { scrubText, sensitiveValues } from "../../src/security/sanitize.ts";

const APP = "app1";
const uid = () => crypto.randomUUID().slice(0, 8).replace(/-/g, "");
const quiet = async <T>(fn: () => Promise<T> | T): Promise<{ value: T; lines: string[] }> => {
  const lines: string[] = [];
  const { log, warn, error } = console;
  console.log = console.warn = console.error = (...a: unknown[]) =>
    void lines.push(a.map((x) => typeof x === "string" ? x : JSON.stringify(x)).join(" "));
  try {
    return { value: await fn(), lines };
  } finally {
    Object.assign(console, { log, warn, error });
  }
};

// deno-lint-ignore no-explicit-any
type Any = any;

/** Cloud Code, customers, licences and MCP over the router, as the server mounts them. */
async function engine(opts: { metering?: boolean } = {}) {
  const db = fakeDb();
  const keys = new ApiKeyManager(new InMemoryStore());
  const traits: Record<string, Any> = { db, "api-key-manager": () => keys };
  Object.assign(traits, (CloudCodeTrait as Any).create({ traits }));
  Object.assign(traits, (TenantTrait as Any).create({ traits }));
  Object.assign(traits, (LicensesTrait as Any).create({ traits }));
  Object.assign(traits, (McpTrait as Any).create({ traits }));
  if (opts.metering) Object.assign(traits, (MeteringTrait as Any).create({ traits }));
  const router = (await quiet(() => buildDynamicRouter({ traits }))).value;
  const dispatch = router.dispatch();
  const ctxStep = extractContext({ apiKeyManager: keys, audit: false, appId: APP });
  const call = async (
    method: string,
    path: string,
    init: { key?: string; body?: unknown; ctx?: Record<string, unknown> } = {},
  ) => {
    const req = new Request(`http://localhost${path}`, {
      method,
      headers: {
        "X-Parse-Application-Id": APP,
        "content-type": "application/json",
        ...(init.key ? { Authorization: `Bearer ${init.key}` } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    (req as Any).__socketAddr = { hostname: "203.0.113.5" };
    try {
      const base = await ctxStep(req.clone(), { appId: APP } as never);
      const res = await dispatch(req, { ...base, ...(init.ctx ?? {}) } as never);
      return { status: res.status, body: await res.json().catch(() => null) };
    } catch (err) {
      if (!(err instanceof ZenithError)) throw err;
      return { status: err.httpStatus, body: { code: err.code, error: err.message } };
    }
  };
  const key = async (scopes: string[], tenantId?: string) =>
    (await keys.create({
      appId: APP,
      prefix: "sk",
      env: "live",
      scopes: scopes as never,
      name: "k",
      createdBy: "test",
      ...(tenantId ? { tenantId } : {}),
    })).plaintext;
  const license = (tenantId: string, app: string) =>
    call("POST", "/licenses", { ctx: { masterKey: true }, body: { tenantId, app, plan: "p" } });
  /** Zen.* sees this engine (Zen.Keys, Zen.Cloud.run's licences), as after boot. */
  const asEngine = async <T>(fn: () => Promise<T>): Promise<T> => {
    const before = ZENITH_ENGINE.current;
    ZENITH_ENGINE.current = traits;
    try {
      return await fn();
    } finally {
      ZENITH_ENGINE.current = before;
    }
  };
  return { db, keys, traits, call, key, license, asEngine };
}

const MASTER = { ctx: { masterKey: true } };

// ─── Z12: Zen.DB.count ─────────────────────────────────────────────────────────

Deno.test("Zen.DB.count: same query checks as find (102), the ACL applies, the adapter counts when it can", async () => {
  const counted: Array<[string, Any]> = [];
  const found: Any[] = [];
  const withCount = {
    count: (c: string, where: Any) => (counted.push([c, where]), Promise.resolve(7)),
    find: (_c: string, q: Any) => (found.push(q), Promise.resolve([])),
  };
  const noCount = {
    find: (c: string, q: Any) =>
      c === "_Role" || c.startsWith("_Join:")
        ? Promise.resolve([])
        : (found.push(q), Promise.resolve([{ objectId: "a" }, { objectId: "b" }])),
  };
  ZenAppRegistry.set("zc1", { db: withCount });
  ZenAppRegistry.set("zc2", { db: noCount });
  try {
    const as = <T>(appId: string, fn: () => Promise<T>) =>
      zenithContext.run({ appId, auth: { userId: "u1", roles: [] } as Any }, fn);

    for (const bad of [{ tenantId: "acme" }, [], { where: [] }, { where: 1 }]) {
      const e = await as("zc1", () => ZenDB.count("Note", bad as Any).catch((x) => x));
      assert(e instanceof ZenithError, JSON.stringify(bad));
      assertEquals(e.code, 102, JSON.stringify(bad));
    }
    assertEquals(counted.length, 0, "a refused query never reaches the database");

    assertEquals(await as("zc1", () => ZenDB.count("Note", { where: { tenantId: "acme" } })), 7);
    assertEquals(counted[0][0], "Note");
    assertEquals(counted[0][1].tenantId, "acme");
    assert(counted[0][1].$or, "the ACL filter is part of the count");
    assertEquals(
      await as("zc1", () => ZenDB.count("Note", { where: { a: 1 } }, { useMasterKey: true })),
      7,
    );
    assertEquals(counted[1][1], { a: 1 }, "the master key counts everything");
    assertEquals(await as("zc1", () => ZenDB.count("Note")), 7, "no query: every readable row");

    assertEquals(await as("zc2", () => ZenDB.count("Note", { where: {} })), 2, "read and counted");
    assert(found.at(-1).where.$or, "the fallback read carries the ACL too");
  } finally {
    ZenAppRegistry.delete("zc1");
    ZenAppRegistry.delete("zc2");
  }
});

// ─── Z13: indexes of Zen.Cloud.defineSchema ───────────────────────────────────

Deno.test("defineSchema indexes: compound and unique; malformed declarations are refused", () => {
  assertEquals(codeIndexSpecs("T", { byTenant: { tenantId: 1, updatedAt: -1 } }), [
    { name: "byTenant", spec: { tenantId: 1, updatedAt: -1 }, unique: false },
  ]);
  assertEquals(codeIndexSpecs("T", { fqdn: { fields: { fqdn: 1 }, unique: true } }), [
    { name: "fqdn", spec: { fqdn: 1 }, unique: true },
  ]);
  assertEquals(
    codeIndexSpecs("T", { u: { fields: { tenantId: 1, userId: 1 }, unique: true, sparse: true } }),
    [{ name: "u", spec: { tenantId: 1, userId: 1 }, unique: true, sparse: true }],
  );
  const partial = { deletedAt: { $exists: true }, status: "active", n: { $gt: 0 } };
  assertEquals(
    codeIndexSpecs("T", {
      p: { fields: { tenantId: 1, fqdn: 1 }, unique: true, partialFilterExpression: partial },
    }),
    [{
      name: "p",
      spec: { tenantId: 1, fqdn: 1 },
      unique: true,
      partialFilterExpression: partial,
    }],
  );
  for (
    const bad of [
      [],
      { "bad name": { a: 1 } },
      { _id_: { a: 1 } },
      { x: {} },
      { x: { a: 2 } },
      { x: { "$where": 1 } },
      { x: { fields: { a: 1 }, unique: "yes" } },
      { x: { fields: { a: 1 }, hidden: true } },
      { x: { fields: { a: 1 }, sparse: "yes" } },
      { x: { fields: { a: 1 }, sparse: true, partialFilterExpression: { a: 1 } } },
      { x: { fields: { a: 1 }, partialFilterExpression: {} } },
      { x: { fields: { a: 1 }, partialFilterExpression: [] } },
      { x: { fields: { a: 1 }, partialFilterExpression: { $where: "1" } } },
      { x: { fields: { a: 1 }, partialFilterExpression: { a: { $exists: false } } } },
      { x: { fields: { a: 1 }, partialFilterExpression: { a: { $in: [1] } } } },
      { x: { fields: { a: 1 }, partialFilterExpression: { a: { $gt: { $x: 1 } } } } },
      { x: { fields: { a: 1 }, partialFilterExpression: { a: { b: 1 } } } },
      { x: { fields: { a: "text" }, unique: true } },
      { x: { __op: "Delete" } },
    ]
  ) {
    assertThrows(() => codeIndexSpecs("T", bad), ZenithError, undefined, JSON.stringify(bad));
  }
});

Deno.test("defineSchema indexes: created at boot, idempotent; a failed index warns, a failed unique one stops the boot", async () => {
  const cls = `Idx${uid()}`;
  defineSchema(cls, { tenantId: { type: "String" } }, {
    indexes: {
      byTenant: { tenantId: 1, updatedAt: -1 },
      oneFqdn: { fields: { tenantId: 1, fqdn: 1 }, unique: true },
    },
  });
  const created: Array<[string, Any, Any]> = [];
  let failOn: string | undefined;
  const existing = new Map<string, string>();
  const db: Any = {
    supports: (n: string) => n === "createIndex",
    createIndex: (c: string, spec: Any, opts: Any) => {
      if (opts.name === failOn) return Promise.reject(new Error("E11000 duplicate key"));
      // Like MongoDB: the same name and fields again is a no-op; other fields under that name fail.
      const k = `${c}.${opts.name}`;
      const sig = JSON.stringify([spec, !!opts.unique]);
      if (existing.has(k) && existing.get(k) !== sig) {
        return Promise.reject(new Error("IndexOptionsConflict"));
      }
      existing.set(k, sig);
      created.push([c, spec, opts]);
      return Promise.resolve(opts.name);
    },
  };
  const schema = (SchemaManagementTrait as Any).create({ traits: { db } }).schema;
  const warns: string[] = [];
  const warn = (m: string) => void warns.push(m);

  const done = await schema.ensureCodeIndexes(warn);
  assert(done.includes(`${cls}.byTenant`) && done.includes(`${cls}.oneFqdn`));
  const mine = created.filter(([c]) => c === cls);
  assertEquals(mine.map(([, spec, o]) => [spec, o]), [
    [{ tenantId: 1, updatedAt: -1 }, { name: "byTenant" }],
    [{ tenantId: 1, fqdn: 1 }, { name: "oneFqdn", unique: true }],
  ]);
  await schema.ensureCodeIndexes(warn);
  assertEquals(warns.filter((w) => w.includes(cls)), [], "the same indexes again: no change");

  // /schemas shows them as Parse does: { name: { field: 1 } }.
  assertEquals(schema.getSchema(cls).indexes, {
    byTenant: { tenantId: 1, updatedAt: -1 },
    oneFqdn: { tenantId: 1, fqdn: 1 },
  });

  // Another definition under an existing name: logged, the boot goes on.
  existing.set(`${cls}.byTenant`, "other");
  await schema.ensureCodeIndexes(warn);
  assert(warns.some((w) => w.includes(cls) && w.includes("byTenant")));

  // A unique index that cannot be built (duplicates): the boot stops.
  failOn = "oneFqdn";
  await assertRejects(() => schema.ensureCodeIndexes(warn), Error, "unique index oneFqdn");
  failOn = undefined;

  // A database without indexes: plain ones are skipped with a warning, a unique one stops the boot.
  const noIdx = (SchemaManagementTrait as Any).create({
    traits: { db: { supports: () => false, createIndex: () => Promise.reject(new Error("no")) } },
  }).schema;
  await assertRejects(
    () => noIdx.ensureCodeIndexes(warn),
    Error,
    "uniqueness would not be enforced",
  );

  // A unique index on a class with tenantId but without it: unique across customers, so it warns.
  const global = `Idx${uid()}`;
  defineSchema(global, { tenantId: { type: "String" }, email: { type: "String" } }, {
    indexes: {
      email: {
        fields: { email: 1 },
        unique: true,
        partialFilterExpression: { email: { $exists: true } },
      },
    },
  });
  warns.length = 0;
  await schema.ensureCodeIndexes(warn);
  assert(warns.some((w) => w.includes(global) && w.includes("does not include tenantId")));
  assertEquals(created.filter(([c]) => c === global).map(([, , o]) => o), [{
    name: "email",
    unique: true,
    partialFilterExpression: { email: { $exists: true } },
  }]);
  defineSchema(global, { tenantId: { type: "String" } }, {});

  // A malformed declaration fails at boot too.
  defineSchema(cls, { tenantId: { type: "String" } }, { indexes: { x: { a: 5 } } });
  await assertRejects(() => schema.ensureCodeIndexes(warn), ZenithError);
  defineSchema(cls, { tenantId: { type: "String" } }, {});
});

// ─── Z17: functions:invoke:<pattern> ──────────────────────────────────────────

Deno.test("scopes: functions:invoke:<name|prefix*> covers only its functions; patterns cannot escape", () => {
  const inv = "functions:invoke:inv_*" as never;
  assert(hasScope(["functions:invoke"], functionScope("inv_list")));
  assert(hasScope(["functions:*"], functionScope("inv_list")));
  assert(hasScope(["*"], functionScope("inv_list")));
  assert(hasScope([inv], functionScope("inv_list")));
  assert(hasScope([inv], functionScope("inv_")));
  assert(hasScope(["functions:invoke:inv_list" as never], functionScope("inv_list")));
  assert(!hasScope([inv], functionScope("crm_list")));
  assert(!hasScope([inv], functionScope("in")));
  assert(!hasScope([inv], "functions:invoke"), "a pattern never covers every function");
  assert(!hasScope([inv], "functions:deploy"));
  assert(!hasScope([inv], "data:read"));
  assert(!hasScope(["functions:invoke:inv_list" as never], functionScope("inv_listAll")));
  assert(!hasScope(["functions:invoke:inv_list" as never], functionScope("inv_list:x")));
  // Granting: a pattern covers narrower patterns and names, never wider ones.
  assert(hasScope([inv], "functions:invoke:inv_a*" as never));
  assert(!hasScope([inv], "functions:invoke:in*" as never));
  assert(hasScope(["functions:invoke"], "functions:invoke:inv_*" as never));

  assertEquals(unknownScope(["functions:invoke:inv_*", "functions:invoke:inv_list"]), undefined);
  assertEquals(unknownScope(["functions:invoke:a.b-c_D9"]), undefined);
  for (
    const bad of [
      "functions:invoke:*",
      "functions:invoke:",
      "functions:invoke:**",
      "functions:invoke:a**",
      "functions:invoke:a*b",
      "functions:invoke:*a",
      "functions:invoke:a:b",
      "functions:invoke:a?",
      "functions:invoke:a b",
      "functions:invoke:a%2A",
      `functions:invoke:${"a".repeat(129)}`,
      "functions:invoke:inv_*:x",
    ]
  ) {
    assertEquals(unknownScope([bad]), bad, bad);
    assert(!hasScope([bad as never], functionScope("a")), `${bad} covers nothing`);
  }
});

Deno.test("functions: a key with functions:invoke:inv_* runs inv_ functions only; MCP shows and runs only those", async () => {
  const e = await engine();
  const p = `inv${uid()}_`;
  ZenCloud.define(`${p}list`, () => "inv", { requireUser: true, mcp: { description: "inv" } });
  ZenCloud.define(`crm${p}list`, () => "crm", { requireUser: true, mcp: { description: "crm" } });
  ZenCloud.define(`${p}pub`, () => "pub", { public: true });
  const narrow = await e.key([`functions:invoke:${p}*`]);
  const one = await e.key([`functions:invoke:${p}list`]);
  const all = await e.key(["functions:invoke"]);

  assertEquals((await e.call("POST", `/functions/${p}list`, { key: narrow, body: {} })).body, {
    result: "inv",
  });
  assertEquals((await e.call("POST", `/functions/${p}list`, { key: one, body: {} })).status, 200);
  assertEquals(
    (await e.call("POST", `/functions/crm${p}list`, { key: all, body: {} })).status,
    200,
  );
  for (const [k, fn] of [[narrow, `crm${p}list`], [one, `crm${p}list`]] as const) {
    const r = await e.call("POST", `/functions/${fn}`, { key: k, body: {} });
    assertEquals([r.status, r.body.code], [403, 119], fn);
  }
  // A public function stays public: the key's scope does not close it.
  assertEquals((await e.call("POST", `/functions/${p}pub`, { key: narrow, body: {} })).status, 200);
  // A key without any function scope is still refused.
  const none = await e.key(["data:read"]);
  assertEquals((await e.call("POST", `/functions/${p}list`, { key: none, body: {} })).status, 403);

  const rpc = (k: string, method: string, params: unknown = {}) =>
    e.call("POST", "/mcp", { key: k, body: { jsonrpc: "2.0", id: 1, method, params } });
  const names = (await rpc(narrow, "tools/list")).body.result.tools.map((t: Any) => t.name);
  assert(names.includes(`${p}list`) && !names.includes(`crm${p}list`), names.join());
  const refused = (await rpc(narrow, "tools/call", { name: `crm${p}list`, arguments: {} })).body;
  assertEquals(refused.result.isError, true);
  const ran = (await rpc(narrow, "tools/call", { name: `${p}list`, arguments: {} })).body;
  assertEquals(ran.result.isError, false);
  assertEquals((await rpc(none, "tools/list")).status, 403, "the MCP door needs a function scope");
});

Deno.test("customers' keys: functions:invoke:<pattern> within the creator's own, on /t/:tenantId/keys and Zen.Keys", async () => {
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const admin = await e.key(["tenant:admin", "functions:invoke:inv_*"], "acme");
  const mint = (scopes: string[]) =>
    e.call("POST", "/t/acme/keys", { key: admin, body: { name: "n", scopes } });

  assertEquals((await mint(["functions:invoke:inv_*"])).status, 201);
  assertEquals((await mint(["functions:invoke:inv_report*"])).status, 201);
  assertEquals((await mint(["functions:invoke:inv_report"])).status, 201);
  for (
    const [scopes, status, code] of [
      [["functions:invoke"], 403, 119],
      [["functions:invoke:in*"], 403, 119],
      [["functions:invoke:crm_*"], 403, 119],
      [["functions:*"], 403, 119],
      [["functions:invoke:*"], 400, 142],
      [["functions:invoke:inv_*x"], 400, 142],
    ] as const
  ) {
    const r = await mint([...scopes]);
    assertEquals([r.status, r.body.code], [status, code], scopes.join());
  }

  const viaCloud = await e.asEngine(() =>
    zenithContext.run({ appId: APP } as never, async () => {
      const ok = await Zen.Keys.create("acme", { name: "b", scopes: ["functions:invoke:inv_*"] });
      const bad = await Zen.Keys.create("acme", { name: "b", scopes: ["functions:invoke:*"] })
        .catch((x) => x);
      return { ok, bad };
    })
  );
  assertEquals(viaCloud.ok.record.scopes, ["functions:invoke:inv_*"]);
  assertEquals(viaCloud.bad.code, 142);
});

// ─── Z1: scheduled jobs ───────────────────────────────────────────────────────

Deno.test("schedules: intervals, daily HH:MM and cron; a wrong one is refused when declared", () => {
  const T = Date.UTC(2026, 0, 10, 10, 7, 30);
  const every = parseSchedule("s", { every: "15m", job: "j" });
  assertEquals(new Date(nextRun(every.timing, T)).toISOString(), "2026-01-10T10:15:00.000Z");
  const daily = parseSchedule("s", { at: "06:00", job: "j" });
  assertEquals(new Date(nextRun(daily.timing, T)).toISOString(), "2026-01-11T06:00:00.000Z");
  const later = parseSchedule("s", { at: "23:59", job: "j" });
  assertEquals(new Date(nextRun(later.timing, T)).toISOString(), "2026-01-10T23:59:00.000Z");
  assertEquals(parseSchedule("s", { cron: "*/5 * * * *", job: "j" }).signature, "every:300000");
  assertEquals(parseSchedule("s", { cron: "30 3 * * *", job: "j" }).signature, "daily:210");
  assertEquals(parseSchedule("s", { every: "2h", job: "j", tenant: "all" }).tenant, "all");

  for (
    const [name, o] of [
      ["s", { job: "j" }],
      ["s", { every: "15m", at: "06:00", job: "j" }],
      ["s", { every: "30s", job: "j" }],
      ["s", { every: "0m", job: "j" }],
      ["s", { every: "8d", job: "j" }],
      ["s", { every: "15", job: "j" }],
      ["s", { at: "24:00", job: "j" }],
      ["s", { at: "6:00", job: "j" }],
      ["s", { cron: "0 0 * *", job: "j" }],
      ["s", { cron: "*/90 * * * *", job: "j" }],
      ["s", { cron: "0 0 31 2 *", job: "j" }],
      ["s", { cron: "0 0 * * 1", timezone: "Mars/Olympus", job: "j" }],
      ["s", { every: "15m", timezone: "Europe/Madrid", job: "j" }],
      ["s", { cron: "@daily", job: "j" }],
      ["s", { every: "15m" }],
      ["s", { every: "15m", job: "j", params: [] }],
      ["s", { every: "15m", job: "j", tenant: "a/b" }],
      ["bad name", { every: "15m", job: "j" }],
    ] as const
  ) {
    assertThrows(() => ZenCloud.schedule(name, o as Any), Error, undefined, JSON.stringify(o));
  }
});

Deno.test("schedules: one instance runs each tick (lease); runs are recorded in _JobStatus; per customer with tenant", async () => {
  const db = fakeDb();
  let now = Date.UTC(2026, 0, 10, 10, 0, 0);
  const runs: Array<{ tenantId?: string; params: Any; app?: string }> = [];
  const job = `job${uid()}`;
  ZenCloud.job(job, (req) => {
    runs.push({ tenantId: req.tenantId, params: req.params });
  });
  const name = `sch${uid()}`;
  ZenCloud.schedule(name, { every: "15m", job, params: { token: "s3cret", n: 1 } });
  const perTenant = `sch${uid()}`;
  ZenCloud.schedule(perTenant, { at: "11:00", job, tenant: "all" });
  try {
    // Two instances of the same app, over the same database.
    const instance = () => {
      const traits: Record<string, Any> = { db };
      Object.assign(traits, (CloudCodeTrait as Any).create({ traits }));
      Object.assign(traits, (TenantTrait as Any).create({ traits }));
      traits.cloud.configure({ appId: APP });
      return traits;
    };
    const [a, b] = [instance(), instance()];
    await a.tenant.createTenant({ tenantId: "acme", name: "Acme" });
    await a.tenant.createTenant({ tenantId: "beta", name: "Beta" });
    await a.tenant.createTenant({ tenantId: "gone", name: "Gone", status: "suspended" });

    const clock = () => now;
    const scheduler = (t: Any) =>
      createScheduler({
        db: () => db,
        now: clock,
        schedules: () =>
          _cloudCodeRegistry.listSchedules().filter((s) => [name, perTenant].includes(s.name)),
        runJob: async (s, tenantId) => {
          const started = await t.cloud.startJob(s.job, structuredClone(s.params), {
            source: "schedule",
            schedule: s.name,
            ...(tenantId ? { tenantId } : {}),
          });
          if (!started) return false;
          await started.done;
          return true;
        },
        tenants: async () =>
          (await t.tenant.listTenants()).filter((x: Any) => x.status !== "suspended").map((
            x: Any,
          ) => x.tenantId),
        tenantActive: async () => true,
      });
    const [sa, sb] = [scheduler(a), scheduler(b)];

    // First tick: records are created, nothing is due yet.
    assertEquals([...await sa.tick(), ...await sb.tick()], []);
    assertEquals(db.rows[SCHEDULE_CLASS].filter((r) => r.name === name).length, 1);

    // 10:15: due. Both instances tick at once: one runs it.
    now = Date.UTC(2026, 0, 10, 10, 15, 1);
    const both = await Promise.all([sa.tick(), sb.tick()]);
    assertEquals(both.flat().filter((n) => n === name).length, 1, "one instance per tick");
    assertEquals(runs.length, 1);
    assertEquals(runs[0].params, { token: "s3cret", n: 1 }, "the job gets its params in clear");
    const status = db.rows["_JobStatus"].at(-1)!;
    assertEquals([status.source, status.schedule, status.status], ["schedule", name, "succeeded"]);
    assertEquals(status.params, { token: REDACTED, n: 1 }, "the record never keeps a secret");

    // Same tick again: nothing (next is 10:30).
    assertEquals(await sa.tick(), []);
    // A record left leased by a dead instance runs again once the lease expires, never before.
    const rec = db.rows[SCHEDULE_CLASS].find((r) => r.name === name)!;
    now = Date.UTC(2026, 0, 10, 10, 30, 1);
    rec.leaseUntil = new Date(now + 60_000).toISOString();
    assertEquals(await sa.tick(), []);
    now += 61_000;
    assertEquals(await sb.tick(), [name]);

    // 11:00: the daily one, once per active customer (not the suspended one).
    runs.length = 0;
    now = Date.UTC(2026, 0, 10, 11, 0, 5);
    await Promise.all([sa.tick(), sb.tick()]);
    const tenants = runs.filter((r) => r.tenantId).map((r) => r.tenantId).sort();
    assertEquals(tenants, ["acme", "beta"]);
  } finally {
    _cloudCodeRegistry.unschedule(name);
    _cloudCodeRegistry.unschedule(perTenant);
  }
});

Deno.test("schedules: a missing job, a missing customer or no multiTenant never run anything and warn once", async () => {
  const db = fakeDb();
  let now = Date.UTC(2026, 0, 10, 10, 0, 0);
  const warns: string[] = [];
  const job = `job${uid()}`;
  let ran = 0;
  ZenCloud.job(job, () => void ran++);
  const s1 = `sch${uid()}`, s2 = `sch${uid()}`, s3 = `sch${uid()}`;
  ZenCloud.schedule(s1, { every: "1m", job: `nojob${uid()}` });
  ZenCloud.schedule(s2, { every: "1m", job, tenant: "all" });
  ZenCloud.schedule(s3, { every: "1m", job, tenant: "nobody" });
  try {
    const sch = createScheduler({
      db: () => db,
      now: () => now,
      warn: (m) => void warns.push(m),
      schedules: () =>
        _cloudCodeRegistry.listSchedules().filter((s) => [s1, s2, s3].includes(s.name)),
      runJob: (s) => Promise.resolve(!!_cloudCodeRegistry.getJob(s.job) && (ran++, true)),
      tenants: () => Promise.resolve(undefined),
      tenantActive: () => Promise.resolve(false),
    });
    await sch.tick();
    for (let i = 1; i <= 2; i++) {
      now += 60_000;
      await sch.tick();
    }
    assertEquals(ran, 0);
    assertEquals(warns.length, 3, warns.join("\n"));
  } finally {
    for (const s of [s1, s2, s3]) _cloudCodeRegistry.unschedule(s);
  }
});

Deno.test("schedules: the engine's runner starts the job in the app's context, with the customer", async () => {
  const db = fakeDb();
  const traits: Record<string, Any> = { db };
  Object.assign(traits, (CloudCodeTrait as Any).create({ traits }));
  Object.assign(traits, (TenantTrait as Any).create({ traits }));
  traits.cloud.configure({ appId: "sched-app" });
  await traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const job = `job${uid()}`;
  const seen: Any[] = [];
  ZenCloud.job(job, (req) => void seen.push({ req, ctx: zenithContext.getStore() }));
  const name = `sch${uid()}`;
  ZenCloud.schedule(name, { every: "1m", job, tenant: "acme" });
  try {
    await traits.cloud.runSchedules(); // creates the record, due on the next minute
    const rec = db.rows[SCHEDULE_CLASS].find((r) => r.name === name)!;
    rec.nextAttemptAt = new Date(Date.now() - 1000).toISOString();
    const ran = await traits.cloud.runSchedules();
    assert(ran.includes(name));
    assertEquals(seen.length, 1);
    assertEquals([seen[0].req.tenantId, seen[0].req.schedule], ["acme", name]);
    assertEquals([seen[0].ctx.appId, seen[0].ctx.tenantId], ["sched-app", "acme"]);
    assertEquals(seen[0].ctx.masterKey, undefined, "never the master key");
    assert(
      Date.parse(db.rows[SCHEDULE_CLASS].find((r) => r.name === name)!.nextAttemptAt) > Date.now(),
    );
  } finally {
    _cloudCodeRegistry.unschedule(name);
  }
});

// ─── Z2: Zen.Cloud.run across micro-apps ──────────────────────────────────────

Deno.test("Zen.Cloud.run: keeps the customer and principal, applies the target app's licence (119), never switches customers", async () => {
  const e = await engine();
  const a = `za${uid()}`, b = `zb${uid()}`;
  ZenApps.define({ id: a, functions: `${a}_` });
  ZenApps.define({ id: b, functions: `${b}_`, tenantRoles: { member: "agent" } });
  try {
    let seen: Any;
    ZenCloud.define(`${b}_target`, (req) => {
      seen = req;
      return "done";
    }, { requireUser: true });
    ZenCloud.define(`${a}_caller`, async (req) => {
      const how = req.params.how as string;
      const opts = how === "other" ? { tenantId: "beta" } : {};
      return await ZenCloud.run(`${b}_target`, { x: 1 }, opts);
    }, { requireUser: true });
    await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
    await e.traits.tenant.createTenant({ tenantId: "beta", name: "Beta" });
    await e.license("acme", a);
    const k = await e.key(["functions:invoke"], "acme");
    const call = (how = "same") =>
      e.asEngine(() =>
        quiet(() => e.call("POST", `/functions/${a}_caller`, { key: k, body: { how } }))
      ).then((r) => r.value);

    // The caller's app is licensed, the target's is not: refused with 119.
    let r = await call();
    assertEquals([r.status, r.body.code, r.body.error], [400, 119, `license required: ${b}`]);
    assertEquals(r.body.reason, "license_required");
    assertEquals(seen, undefined);

    await e.license("acme", b);
    e.traits.licenses.invalidate();
    r = await call();
    assertEquals([r.status, r.body.result], [200, "done"]);
    assertEquals(seen.tenantId, "acme");
    assertEquals(seen.principal.kind, "apiKey");
    assertEquals(seen.license.app, b, "the target's licence, not the caller's");
    assertEquals(seen.params, { x: 1 });

    // Naming another customer inside a request: refused, the target never runs.
    seen = undefined;
    r = await call("other");
    assertEquals([r.status, r.body.code, r.body.reason], [400, 119, undefined]);
    assertEquals(seen, undefined);

    // Outside a request (a job): no customer needs master; a customer needs its licence, master or not.
    await e.asEngine(async () => {
      const noTenant = await ZenCloud.run(`${b}_target`, {}).catch((x) => x);
      assertEquals(noTenant.code, 119);
      assertEquals(await ZenCloud.run(`${b}_target`, {}, { master: true }), "done");
      assertEquals(seen.tenantId, undefined);
      const beta = await ZenCloud.run(`${b}_target`, {}, { tenantId: "beta", master: true })
        .catch((x) => x);
      assertEquals([beta.code, beta.message], [119, `license required: ${b}`]);
      assertEquals([beta.reason, noTenant.reason], ["license_required", "license_required"]);
      assertEquals(await ZenCloud.run(`${b}_target`, {}, { tenantId: "acme" }), "done");
      assertEquals(seen.tenantId, "acme");
      const unknown = await ZenCloud.run(`nope${uid()}`, {}).catch((x) => x);
      assertEquals(unknown.code, 141);
    });
  } finally {
    MICRO_APPS.delete(a);
    MICRO_APPS.delete(b);
  }
});

Deno.test("Zen.Cloud.run: a user's role reaches the target as that app names it (tenantRoles)", async () => {
  const e = await engine();
  const b = `zr${uid()}`;
  ZenApps.define({ id: b, functions: `${b}_`, tenantRoles: { member: "agent" } });
  try {
    await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
    await e.license("acme", b);
    let seen: Any;
    ZenCloud.define(`${b}_t`, (req) => void (seen = req));
    const principal = {
      kind: "user",
      userId: "u1",
      roles: [],
      tenantId: "acme",
      tenantRole: "member",
    };
    await e.asEngine(() =>
      zenithContext.run(
        { appId: APP, tenantId: "acme", principal } as Any,
        () => ZenCloud.run(`${b}_t`, {}),
      )
    );
    assertEquals(seen.principal.tenantRole, "agent");
    assertEquals(seen.principal.tenantRoleRaw, "member");
    assertEquals(seen.principal.userId, "u1");
  } finally {
    MICRO_APPS.delete(b);
  }
});

// ─── Z18: redaction ───────────────────────────────────────────────────────────

Deno.test("redaction: built-in names at any depth, a function's own list, the original untouched", () => {
  for (
    const k of [
      "password",
      "newPassword",
      "client_secret",
      "accessToken",
      "apiKey",
      "X-Api-Key",
      "Authorization",
      "code",
      "codeVerifier",
      "code_verifier",
      "sessionToken",
      "privateKey",
    ]
  ) assert(isRedactedKey(k), k);
  for (const k of ["countryCode", "zipCode", "name", "email", "tenantId", "value"]) {
    assert(!isRedactedKey(k), k);
  }
  assert(isRedactedKey("value", ["value"]));
  assert(isRedactedKey("Pass_Phrase", ["passphrase"]));

  const input = {
    user: "ana",
    nested: { password: "p", list: [{ token: "t", ok: 1 }] },
    value: "v",
    when: new Date(0),
  };
  const copy = structuredClone(input);
  assertEquals(redactParams(input, ["value"]), {
    user: "ana",
    nested: { password: REDACTED, list: [{ token: REDACTED, ok: 1 }] },
    value: REDACTED,
    when: new Date(0),
  });
  assertEquals(input, copy, "never changes what the function receives");
  assertEquals(Zen.Cloud.redact({ secret: 1 }), { secret: REDACTED });
  assertThrows(() => ZenCloud.define("x", () => 1, { redact: "value" as never }));
  assertThrows(() => ZenCloud.define("x", () => 1, { redact: [""] }));
});

Deno.test("redaction: request.log and _JobStatus never carry a sensitive param; the function still gets it", async () => {
  const e = await engine();
  const fn = `red${uid()}`;
  let got: Any;
  ZenCloud.define(fn, (req) => {
    got = req.params;
    req.log.info("storing", req.params);
    return "ok";
  }, { requireUser: true, redact: ["value"] });
  const k = await e.key(["functions:invoke"]);
  const { value: r, lines } = await quiet(() =>
    e.call("POST", `/functions/${fn}`, {
      key: k,
      body: { name: "db", value: "hunter2", auth: { password: "pw" } },
    })
  );
  assertEquals(r.status, 200);
  assertEquals(got.value, "hunter2");
  const logged = lines.join("\n");
  assert(!logged.includes("hunter2") && !logged.includes('"pw"'), logged);
  assert(logged.includes(REDACTED));

  const job = `job${uid()}`;
  ZenCloud.job(job, () => {});
  const started = await e.traits.cloud.startJob(job, { apiKey: "zk_live_x", n: 2 });
  await started.done;
  const status = e.db.rows["_JobStatus"].find((s: Any) => s.jobName === job);
  assertEquals(status.params, { apiKey: REDACTED, n: 2 });
  // POST /jobs records the same way.
  const viaHttp = await e.call("POST", `/jobs/${job}`, { ...MASTER, body: { password: "x" } });
  assertEquals(viaHttp.status, 200);
  await new Promise((res) => setTimeout(res, 5));
  const last = e.db.rows["_JobStatus"].filter((s: Any) => s.jobName === job).at(-1);
  assertEquals(last.params, { password: REDACTED });
});

// ─── Review fixes ─────────────────────────────────────────────────────────────

Deno.test("Zen.Cloud.run: inside a request without a customer, naming one needs master or membership (confused deputy)", async () => {
  const e = await engine();
  const fn = `cd${uid()}`;
  let seen: Any;
  ZenCloud.define(fn, (req) => void (seen = req));
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.traits.tenant.createTenant({ tenantId: "gone", name: "Gone", status: "suspended" });
  await e.traits.tenant.addMember("acme", "member1");
  const inRequest = (ctx: Any, opts: Any) =>
    e.asEngine(() =>
      zenithContext.run({ appId: APP, ...ctx }, () => ZenCloud.run(fn, {}, opts)).catch((x) => x)
    );

  // A stranger's session, an anonymous request and a key without customer: refused.
  for (
    const [what, ctx] of [
      ["a stranger", { auth: { userId: "stranger", roles: [] } }],
      ["anonymous", {}],
      ["a key", { principal: { kind: "apiKey", keyId: "k", scopes: ["*"], metadata: {} } }],
    ] as const
  ) {
    seen = undefined;
    const r = await inRequest(ctx, { tenantId: "acme" });
    assertEquals(r?.code, 119, what);
    assertEquals(seen, undefined, `${what}: the callee never runs`);
  }
  // A member of that customer, or master: allowed.
  assertEquals(
    await inRequest({ auth: { userId: "member1", roles: [] } }, { tenantId: "acme" }),
    undefined,
  );
  assertEquals(seen.tenantId, "acme");
  assertEquals(await inRequest({}, { tenantId: "acme", master: true }), undefined);
  // A request with a customer never switches, master or not.
  assertEquals(
    (await inRequest({ tenantId: "acme" }, { tenantId: "beta", master: true })).code,
    119,
  );
  // A job (no request) names its customer freely.
  assertEquals(await inRequest({ job: "nightly" }, { tenantId: "acme" }), undefined);
  // A suspended or unknown customer runs nothing.
  assertEquals((await inRequest({ job: "nightly" }, { tenantId: "gone" })).code, 119);
  assertEquals((await inRequest({ job: "nightly" }, { tenantId: "nope" })).code, 101);
});

Deno.test("Zen.Cloud.run: nesting stops at MAX_RUN_DEPTH; the role is the target's translation of the stored one", async () => {
  const e = await engine();
  const loop = `loop${uid()}`;
  let calls = 0;
  ZenCloud.define(loop, async () => {
    calls++;
    return await ZenCloud.run(loop, {});
  });
  const err = await ZenCloud.run(loop, {}).catch((x) => x);
  assertEquals(err.code, 141);
  assertEquals(calls, MAX_RUN_DEPTH);

  const a = `ra${uid()}`, b = `rb${uid()}`;
  ZenApps.define({ id: a, functions: `${a}_`, tenantRoles: { member: "agent" } });
  ZenApps.define({ id: b, functions: `${b}_`, tenantRoles: { owner: "admin" } });
  try {
    await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
    await e.license("acme", b);
    let seen: Any;
    ZenCloud.define(`${b}_t`, (req) => void (seen = req));
    const plain = `plain${uid()}`;
    ZenCloud.define(plain, (req) => void (seen = req));
    // The caller app already translated member → agent; the target's map has no "member".
    const principal = {
      kind: "user",
      userId: "u1",
      roles: [],
      tenantId: "acme",
      tenantRole: "agent",
      tenantRoleRaw: "member",
    };
    const run = (fn: string) =>
      e.asEngine(() =>
        zenithContext.run(
          { appId: APP, tenantId: "acme", principal } as Any,
          () => ZenCloud.run(fn, {}),
        )
      );
    await run(`${b}_t`);
    assertEquals([seen.principal.tenantRole, seen.principal.tenantRoleRaw], ["member", "member"]);
    await run(plain);
    assertEquals(seen.principal.tenantRole, "member", "outside a micro-app: the stored role");
  } finally {
    MICRO_APPS.delete(a);
    MICRO_APPS.delete(b);
  }
});

Deno.test("Zen.Cloud.run: a chain an API key started keeps its scopes at every depth; generic 119; asServer skips it", async () => {
  const e = await engine();
  const u = uid();
  const inv = `inv${u}_`, vault = `vault${u}_`;
  const ran: string[] = [];
  ZenCloud.define(`${vault}b`, async (req) => {
    ran.push("vault");
    // A call the target makes is checked again: asServer covered only the call into it.
    if (req.params.deeper) return await ZenCloud.run(`${vault}c`, {});
    return "secret";
  });
  ZenCloud.define(`${vault}c`, () => "deeper");
  ZenCloud.define(`${inv}a`, async (req) => {
    const opts = req.params.asServer
      ? { asServer: true as const }
      : req.params.master
      ? { master: true }
      : {};
    return await ZenCloud.run(`${vault}b`, { deeper: req.params.deeper }, opts);
  }, { requireUser: true, mcp: { description: "inv a" } });
  // Two levels: inv_outer (covered) → inv_a (covered) → vault_b (not covered).
  ZenCloud.define(`${inv}outer`, async () => await ZenCloud.run(`${inv}a`, {}), {
    requireUser: true,
  });
  // Probing: an unknown name answers as an uncovered one, unless the key covers it (141).
  ZenCloud.define(`${inv}probe`, async (req) => await ZenCloud.run(String(req.params.target), {}), {
    requireUser: true,
  });
  const call = (fn: string, key: string | undefined, body: unknown = {}, ctx?: Any) =>
    e.asEngine(() => quiet(() => e.call("POST", `/functions/${fn}`, { key, body, ctx })))
      .then((r) => r.value);

  const narrow = await e.key([`functions:invoke:${inv}*`]);
  let r = await call(`${inv}a`, narrow);
  assertEquals([r.status, r.body.code, r.body.error], [400, 119, KEY_SCOPE_REFUSAL]);
  assert(
    !JSON.stringify(r.body).includes(vault),
    "the hidden function's name never reaches the client",
  );
  assertEquals(ran, [], "the target never runs");
  r = await call(`${inv}outer`, narrow);
  assertEquals([r.status, r.body.code], [400, 119], "refused at depth 2 as well");
  r = await call(`${inv}a`, narrow, { master: true });
  assertEquals([r.status, r.body.code], [400, 119], "master: true does not skip the key's scopes");
  assertEquals(ran, []);
  r = await call(`${inv}probe`, narrow, { target: `nope${u}` });
  assertEquals([r.status, r.body.error], [400, KEY_SCOPE_REFUSAL], "unknown and uncovered: 119");
  r = await call(`${inv}probe`, narrow, { target: `${inv}nope` });
  assertEquals([r.status, r.body.code], [400, 141], "unknown but covered: 141");

  r = await call(`${inv}a`, narrow, { asServer: true });
  assertEquals([r.status, r.body.result], [200, "secret"]);
  r = await call(`${inv}a`, narrow, { asServer: true, deeper: true });
  assertEquals(
    [r.status, r.body.code],
    [400, 119],
    "asServer covers one call, not the target's calls",
  );

  for (
    const scopes of [["functions:invoke"], ["functions:*"], [
      `functions:invoke:${inv}*`,
      `functions:invoke:${vault}b`,
    ]]
  ) {
    r = await call(`${inv}a`, await e.key(scopes));
    assertEquals([r.status, r.body.result], [200, "secret"], scopes.join());
  }
  // The master key starts no chain.
  r = await call(`${inv}a`, undefined, {}, { masterKey: true });
  assertEquals([r.status, r.body.result], [200, "secret"]);
  // A key next to a session: HTTP checks the key's scopes, and so does the chain.
  const session = { auth: { userId: "u1", roles: [] }, user: { objectId: "u1", roles: [] } };
  r = await call(`${inv}a`, narrow, {}, session);
  assertEquals([r.status, r.body.code], [400, 119], "key + session: the key's scopes");
  r = await call(`${inv}a`, undefined, {}, session);
  assertEquals([r.status, r.body.result], [200, "secret"], "a session alone starts no chain");

  // MCP tools/call starts the same chain.
  const rpc = (k: string) =>
    e.asEngine(() =>
      quiet(() =>
        e.call("POST", "/mcp", {
          key: k,
          body: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: `${inv}a`, arguments: {} },
          },
        })
      )
    ).then((x) => x.value.body.result);
  let tool = await rpc(narrow);
  assertEquals(tool.isError, true);
  assert(String(tool.content[0].text).includes(KEY_SCOPE_REFUSAL), tool.content[0].text);
  tool = await rpc(await e.key([`functions:invoke:${inv}*`, `functions:invoke:${vault}*`]));
  assertEquals([tool.isError, tool.content[0].text], [false, '"secret"']);

  // Code in a key's request that no function the key invoked started: no chain, nothing to check. A job neither.
  const keyPrincipal = {
    kind: "apiKey",
    keyId: "k",
    scopes: [`functions:invoke:${inv}*`],
    metadata: {},
  };
  const inContext = (ctx: Any) =>
    e.asEngine(() =>
      zenithContext.run({ appId: APP, ...ctx }, () => ZenCloud.run(`${vault}b`, {})).catch((x) => x)
    );
  assertEquals(await inContext({ principal: keyPrincipal }), "secret");
  assertEquals(await inContext({ job: "nightly", principal: keyPrincipal }), "secret");
  assertEquals(
    (await inContext({ principal: keyPrincipal, keyChain: { scopes: keyPrincipal.scopes } })).code,
    119,
  );
  assertEquals(
    await inContext({ principal: keyPrincipal, keyChain: { scopes: ["*"] } }),
    "secret",
    "`*` covers every function",
  );
});

Deno.test("Zen.Cloud.run: a public target needs no function scope; a public entry starts no chain", async () => {
  const e = await engine();
  const u = uid();
  ZenCloud.define(`pubhelper${u}`, () => "helped", { public: true });
  ZenCloud.define(`pubouter${u}`, async () => await ZenCloud.run(`pubhelper${u}`, {}), {
    public: true,
  });
  ZenCloud.define(`inv${u}_x`, async () => await ZenCloud.run(`pubhelper${u}`, {}), {
    requireUser: true,
  });
  const call = (fn: string, key: string) =>
    e.asEngine(() => quiet(() => e.call("POST", `/functions/${fn}`, { key, body: {} })))
      .then((r) => r.value);
  const dataOnly = await e.key(["data:read"]);
  assertEquals((await call(`pubhelper${u}`, dataOnly)).body, { result: "helped" });
  assertEquals((await call(`pubouter${u}`, dataOnly)).body, { result: "helped" });
  const narrow = await e.key([`functions:invoke:inv${u}_*`]);
  assertEquals((await call(`inv${u}_x`, narrow)).body, { result: "helped" });

  // A public function called with a key starts no chain: it uses its master-only helpers (no validator) as it does
  // for an anonymous caller, over HTTP and over MCP.
  ZenCloud.define(`impl${u}`, () => "impl");
  ZenCloud.define(`pubimpl${u}`, async () => await ZenCloud.run(`impl${u}`, {}), {
    public: true,
    mcp: { description: "public with a helper" },
  });
  assertEquals((await call(`pubimpl${u}`, dataOnly)).body, { result: "impl" });
  const anon = await e.asEngine(() =>
    quiet(() => e.call("POST", `/functions/pubimpl${u}`, { body: {} }))
  );
  assertEquals(anon.value.body, { result: "impl" });
  // The MCP door needs some function scope; none covers the public tool or its helper.
  const mcpKey = await e.key(["functions:invoke:other_*"]);
  const tool = await e.asEngine(() =>
    quiet(() =>
      e.call("POST", "/mcp", {
        key: mcpKey,
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: `pubimpl${u}`, arguments: {} },
        },
      })
    )
  ).then((x) => x.value.body.result);
  assertEquals([tool.isError, tool.content[0].text], [false, '"impl"']);
  // Inside a chain the key's scope is checked, not the target's access: a covered master-only helper runs.
  ZenCloud.define(`inv${u}_y`, async () => await ZenCloud.run(`inv${u}_impl`, {}), {
    requireUser: true,
  });
  ZenCloud.define(`inv${u}_impl`, () => "covered helper");
  assertEquals((await call(`inv${u}_y`, narrow)).body, { result: "covered helper" });
});

Deno.test("Zen.Cloud.run: custom routes and triggers in a key's request start no chain", async () => {
  const u = uid();
  const vault = `vault${u}_`;
  ZenCloud.define(`${vault}b`, () => "secret");
  const path = `/kc${u}/run`;
  ZenAPI.defineRoute({
    method: "POST",
    path,
    access: "user",
    scope: "data:read",
    handler: async () => Response.json({ out: await ZenCloud.run(`${vault}b`, {}) }),
  });
  try {
    const e = await engine();
    const key = await e.key(["data:read", "data:write"]);
    const r = await e.asEngine(() => quiet(() => e.call("POST", path, { key, body: {} })))
      .then((x) => x.value);
    assertEquals([r.status, r.body], [200, { out: "secret" }], "a custom route");

    // A trigger of a key's /classes write.
    const cls = `Kc${u}`;
    e.traits.schema = schemaOf({ [cls]: { fields: { title: { type: "String" } } } });
    Object.assign(e.traits, (RestCrudTrait as Any).create({ traits: e.traits }));
    let fromTrigger: unknown;
    e.traits.cloud.beforeSave(cls, async () => {
      fromTrigger = await ZenCloud.run(`${vault}b`, {}).catch((x: Any) => x.code);
    });
    await e.asEngine(() =>
      zenithContext.run(
        {
          appId: APP,
          principal: { kind: "apiKey", keyId: "k", scopes: ["data:*"], metadata: {} },
        } as Any,
        () =>
          e.traits.crud.createObject(cls, { title: "t", ACL: { "*": { read: true } } }, {
            appId: APP,
            apiKey: { id: "k", scopes: ["data:*"] },
          }),
      )
    );
    assertEquals(fromTrigger, "secret", "a trigger");
  } finally {
    const at = customRouteTable.findIndex((x) => x.path === path);
    if (at >= 0) customRouteTable.splice(at, 1);
  }
});

Deno.test("Zen.Cloud.run: another app's event handler never inherits the emitter's key chain (in process and durable)", async () => {
  const e = await engine();
  const a = `ea${uid()}`, b = `eb${uid()}`;
  ZenApps.define({ id: a, functions: `${a}_` });
  ZenApps.define({ id: b, functions: `${b}_` });
  try {
    await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
    await e.license("acme", a);
    await e.license("acme", b);
    const jobs: Any[] = [];
    e.traits.queue = {
      enqueue: async (_t: string, data: unknown) => void jobs.push(structuredClone(data)),
    };
    const seen: Any[] = [];
    ZenCloud.define(`${b}_react`, () => "reacted");
    const off = Zen.Events.on(`${a}.stock.adjusted`, async (ev) => {
      seen.push({
        out: await ZenCloud.run(`${b}_react`, {}).catch((x) => x.code),
        scopes: (ev.principal as Any)?.scopes,
      });
    });
    ZenCloud.define(`${a}_adjust`, async (req) => {
      await Zen.Events.emit(`${a}.stock.adjusted`, {}, { durable: !!req.params.durable });
      return "ok";
    }, { requireUser: true });
    const k = await e.key([`functions:invoke:${a}_*`], "acme");
    const call = (durable: boolean) =>
      e.asEngine(() =>
        quiet(() => e.call("POST", `/functions/${a}_adjust`, { key: k, body: { durable } }))
      ).then((r) => r.value);
    try {
      assertEquals((await call(false)).body, { result: "ok" });
      await e.asEngine(() => zenEventsEngine.idle());
      assertEquals(seen[0]?.out, "reacted", "in process");

      assertEquals((await call(true)).body, { result: "ok" });
      assertEquals(jobs.length, 1);
      // Since: the key's scopes changed. The durable handler sees the key as it is now.
      const id = (await e.keys.listByApp(APP)).find((x: Any) => x.tenantId === "acme")!.id;
      await (e.keys as Any).store.update(id, {
        scopes: [`functions:invoke:${a}_*`, "data:read"],
      });
      await e.asEngine(() => zenEventsEngine.runStored(jobs[0]));
      assertEquals(seen[1]?.out, "reacted", "durable");
      assertEquals(seen[1]?.scopes, [`functions:invoke:${a}_*`, "data:read"]);
    } finally {
      off();
    }
  } finally {
    MICRO_APPS.delete(a);
    MICRO_APPS.delete(b);
  }
});

Deno.test("Zen.Cloud.run: metering counts calls into another micro-app once as fn:<name>; not same-app helpers, master or jobs", async () => {
  const e = await engine({ metering: true });
  const a = `ma${uid()}`, b = `mb${uid()}`;
  ZenApps.define({ id: a, functions: `${a}_` });
  ZenApps.define({ id: b, functions: `${b}_` });
  try {
    let targetRuns = 0;
    ZenCloud.define(`${b}_t`, (req) => {
      targetRuns++;
      if (req.params.fail) throw new ZenithError(141 as never, "failed");
      return "done";
    });
    ZenCloud.define(`${a}_helper`, () => "same app");
    ZenCloud.define(`${a}_caller`, async (req) => {
      const out = [await ZenCloud.run(`${a}_helper`, {})];
      for (let i = 0; i < Number(req.params.times ?? 1); i++) {
        out.push(await ZenCloud.run(`${b}_t`, { fail: req.params.fail }));
      }
      return out;
    }, { requireUser: true });
    await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
    await e.license("acme", a);
    await e.license("acme", b);
    const k = await e.key(["functions:invoke"], "acme");
    const call = (body: unknown, key: string | undefined = k) =>
      e.asEngine(() => quiet(() => e.call("POST", `/functions/${a}_caller`, { key, body })))
        .then((r) => r.value);
    const rows = (fn: string) =>
      e.traits.metering.pending().filter((c: Any) => c.operation === `fn:${fn}`);
    const total = (fn: string) =>
      rows(fn).reduce((n: number, c: Any) => n + c.ok + c.error + c.denied, 0);

    assertEquals((await call({ times: 2 })).status, 200);
    let target = rows(`${b}_t`);
    assertEquals(target.length, 1);
    assertEquals(
      [target[0].microApp, target[0].tenantId, target[0].appId, target[0].ok, target[0].error],
      [b, "acme", APP, 2, 0],
    );
    assert(String(target[0].subject).startsWith("key:"), target[0].subject);
    assertEquals(total(`${a}_helper`), 0, "a helper of the caller's own micro-app is not counted");
    // The outer call is the gate's, once: never counted again by Zen.Cloud.run.
    const outer = rows(`${a}_caller`);
    assertEquals([outer.length, outer[0].microApp, outer[0].ok], [1, a, 1]);

    assertEquals((await call({ fail: true })).status, 400);
    target = rows(`${b}_t`);
    assertEquals([target[0].ok, target[0].error, target[0].denied], [2, 1, 0]);

    // A refused call (the key does not cover the target) is counted as denied.
    const narrow = await e.key([`functions:invoke:${a}_*`], "acme");
    assertEquals((await call({}, narrow)).body.code, 119);
    const denied = rows(`${b}_t`).find((c: Any) => c.denied > 0);
    assertEquals([denied?.ok, denied?.denied], [0, 1]);

    // The target micro-app's quota applies to the nested call: 155, denied, the target never runs.
    e.traits.metering.setQuotaPolicy((q: Any) =>
      q.microApp === b && q.metric === "requestsPerMonth" ? 0 : null
    );
    const runsBefore = targetRuns;
    const over = await call({});
    assertEquals([over.status, over.body.code], [429, 155]);
    assertEquals(targetRuns, runsBefore, "the target does not run over the quota");
    e.traits.metering.setQuotaPolicy(null);

    // Metering that throws never fails the call.
    const { record, check } = e.traits.metering;
    e.traits.metering.record = () => {
      throw new Error("meter down");
    };
    e.traits.metering.check = () => Promise.reject(new Error("quota down"));
    try {
      const ok = await e.asEngine(() =>
        quiet(() =>
          zenithContext.run(
            {
              appId: APP,
              tenantId: "acme",
              principal: { kind: "apiKey", keyId: "k", scopes: ["*"], metadata: {} },
            } as Any,
            () => ZenCloud.run(`${b}_t`, {}),
          )
        )
      );
      assertEquals(ok.value, "done");
    } finally {
      Object.assign(e.traits.metering, { record, check });
    }

    // Master (no principal in Cloud Code) and jobs are not counted.
    const before = total(`${b}_t`);
    await e.asEngine(() =>
      zenithContext.run({ appId: APP, tenantId: "acme" } as Any, () => ZenCloud.run(`${b}_t`, {}))
    );
    await e.asEngine(() =>
      zenithContext.run(
        {
          appId: APP,
          tenantId: "acme",
          job: "nightly",
          principal: { kind: "apiKey", keyId: "k", scopes: ["*"], metadata: {} },
        } as Any,
        () => ZenCloud.run(`${b}_t`, {}),
      )
    );
    assertEquals(total(`${b}_t`), before);
  } finally {
    MICRO_APPS.delete(a);
    MICRO_APPS.delete(b);
  }
});

Deno.test("redaction: errors keep name, message, stack and a numeric code; cycles and shared objects stay cheap", () => {
  const err = Object.assign(new Error("boom"), { code: 141, token: "t0k3n" });
  const out = redactParams({ err, parse: { code: 101 }, oauth: { code: "abc123" } }) as Any;
  assertEquals(out.err.name, "Error");
  assertEquals(out.err.message, "boom");
  assert(String(out.err.stack).includes("boom"));
  assertEquals([out.err.code, out.err.token], [141, REDACTED]);
  assertEquals(out.parse.code, 101, "a Parse error code stays");
  assertEquals(out.oauth.code, REDACTED, "an OAuth code goes");

  const cyc: Any = { name: "a" };
  cyc.self = cyc;
  assertEquals(redactParams(cyc), { name: "a", self: "[circular]" });
  const m = new Map([["password", "x"]]);
  assertEquals((redactParams({ m }) as Any).m, m, "non-plain objects are not walked");

  // A wide DAG (2^30 paths if expanded) costs one visit per object.
  let node: Any = { leaf: 1 };
  for (let i = 0; i < 30; i++) node = { l: node, r: node };
  const t0 = performance.now();
  const r = JSON.stringify(redactParams(node));
  assert(performance.now() - t0 < 200, "bounded");
  assert(r.includes("[repeated]"));
  let deep: Any = {};
  const root = deep;
  for (let i = 0; i < 50_000; i++) deep = deep.n = {};
  assert(JSON.stringify(redactParams(root)).includes("[truncated]"));

  for (
    const k of [
      "pwd",
      "pass",
      "auth",
      "bearerToken",
      "jwt",
      "dsn",
      "connectionString",
      "privKey",
      "seed",
      "mnemonic",
      "otpCode",
      "mfa_secret",
      "totp",
    ]
  ) assert(isRedactedKey(k), k);
  for (const k of ["passenger", "author", "seedling", "compass"]) assert(!isRedactedKey(k), k);

  const secrets = sensitiveValues({
    user: "ana",
    password: "hunter22",
    nested: { apiKey: "zk_123456" },
  });
  assertEquals(
    scrubText("login ana with hunter22 / zk_123456", secrets),
    `login ana with ${REDACTED} / ${REDACTED}`,
  );
});

Deno.test("redaction: secrets repeated in free text (log strings, job messages, job errors) and a job's own redact list", async () => {
  const e = await engine();
  const fn = `txt${uid()}`;
  ZenCloud.define(fn, (req) => {
    req.log.info(`storing ${req.params.value} for ${req.params.name}`);
    return "ok";
  }, { requireUser: true, redact: ["value"] });
  const k = await e.key(["functions:invoke"]);
  const { lines } = await quiet(() =>
    e.call("POST", `/functions/${fn}`, { key: k, body: { name: "db", value: "hunter2x" } })
  );
  const logged = lines.join("\n");
  assert(!logged.includes("hunter2x") && logged.includes("for db"), logged);

  const job = `jr${uid()}`;
  ZenCloud.job(job, (req) => {
    req.message(`using ${req.params.dbPassword} and ${req.params.recovery}`);
    throw new Error(`login failed for ${req.params.recovery}`);
  }, { redact: ["recovery"] });
  const { lines: jl } = await quiet(async () => {
    const started = await e.traits.cloud.startJob(job, {
      dbPassword: "pw-123456",
      recovery: "word list here",
    });
    await started.done;
  });
  const status = e.db.rows["_JobStatus"].find((x: Any) => x.jobName === job);
  assertEquals(status.params, { dbPassword: REDACTED, recovery: REDACTED });
  assertEquals(status.status, "failed");
  assertEquals(status.message, `login failed for ${REDACTED}`);
  assert(!jl.join("\n").includes("word list here"), "the error log is scrubbed too");
  assertThrows(() => ZenCloud.job(`x${uid()}`, () => {}, { redact: [1 as never] }));
});

Deno.test("schedules: a stale owner never moves the record; the lease is renewed while a job runs", async () => {
  const db = fakeDb();
  let now = Date.UTC(2026, 0, 10, 10, 0, 0);
  const warns: string[] = [];
  const name = `cas${uid()}`;
  const s = parseSchedule(name, { every: "15m", job: "j" });
  let release!: () => void;
  let started!: () => void;
  const isRunning = new Promise<void>((r) => (started = r));
  const sch = createScheduler({
    db: () => db,
    now: () => now,
    warn: (m) => void warns.push(m),
    leaseMs: 60_000,
    renewMs: 5,
    schedules: () => [s],
    runJob: () => {
      started();
      return new Promise<boolean>((r) => (release = () => r(true)));
    },
    tenants: () => Promise.resolve([]),
    tenantActive: () => Promise.resolve(true),
  });
  await sch.tick(); // creates the record
  now = Date.UTC(2026, 0, 10, 10, 15, 1);
  const first = sch.tick();
  await isRunning;
  const rec = () => db.rows[SCHEDULE_CLASS].find((r) => r.name === name)!;
  const claimedLease = rec().leaseUntil;
  now += 30_000;
  await new Promise((r) => setTimeout(r, 30));
  assert(rec().leaseUntil > claimedLease, "renewed while running");
  assertEquals(await sch.tick(), [], "a schedule still running here is not started again");

  // Another instance took the record over (this one stalled past its lease): it bumps the claim token.
  rec().claims = rec().claims + 1;
  rec().leaseUntil = new Date(now + 600_000).toISOString();
  const before = structuredClone(rec());
  release();
  assertEquals(await first, [name]);
  assertEquals(
    rec().nextAttemptAt,
    before.nextAttemptAt,
    "the stale owner leaves the record alone",
  );
  assertEquals(rec().leaseUntil, before.leaseUntil);
  assert(warns.some((w) => w.includes("changed hands")));
});

Deno.test("schedules: one long schedule never holds back another", async () => {
  const db = fakeDb();
  let now = Date.UTC(2026, 0, 10, 10, 0, 0);
  const slow = parseSchedule(`slow${uid()}`, { every: "1m", job: "slow" });
  const fast = parseSchedule(`fast${uid()}`, { every: "1m", job: "fast" });
  const ran: string[] = [];
  let release!: () => void;
  const sch = createScheduler({
    db: () => db,
    now: () => now,
    schedules: () => [slow, fast],
    runJob: (s) => {
      ran.push(s.job);
      return s.job === "slow"
        ? new Promise<boolean>((r) => (release = () => r(true)))
        : Promise.resolve(true);
    },
    tenants: () => Promise.resolve([]),
    tenantActive: () => Promise.resolve(true),
  });
  await sch.tick();
  now += 60_000;
  const pending = sch.tick(); // slow blocks
  await new Promise((r) => setTimeout(r, 5));
  now += 60_000;
  assertEquals(await sch.tick(), [fast.name], "fast runs again while slow is still running");
  assertEquals(ran.filter((j) => j === "slow").length, 1);
  release();
  await pending;
});

Deno.test("schedules: tenant all skips customers without a licence for the job's micro-app", async () => {
  const db = fakeDb();
  const keys = new ApiKeyManager(new InMemoryStore());
  const traits: Record<string, Any> = { db, "api-key-manager": () => keys };
  Object.assign(traits, (CloudCodeTrait as Any).create({ traits }));
  Object.assign(traits, (TenantTrait as Any).create({ traits }));
  Object.assign(traits, (LicensesTrait as Any).create({ traits }));
  traits.cloud.configure({ appId: APP });
  const app = `sl${uid()}`;
  ZenApps.define({ id: app, functions: `${app}_` });
  for (const t of ["acme", "beta", "gamma"]) {
    await traits.tenant.createTenant({ tenantId: t, name: t });
  }
  await db.create("_License", { tenantId: "acme", app, plan: "p", status: "active" });
  const byPrefix = `${app}_sweep`, explicit = `other${uid()}`;
  const seen: Record<string, string[]> = { [byPrefix]: [], [explicit]: [] };
  ZenCloud.job(byPrefix, (req) => void seen[byPrefix].push(req.tenantId!));
  ZenCloud.job(explicit, (req) => void seen[explicit].push(req.tenantId!));
  const s1 = `s${uid()}`, s2 = `s${uid()}`;
  ZenCloud.schedule(s1, { every: "1m", job: byPrefix, tenant: "all" });
  ZenCloud.schedule(s2, { every: "1m", job: explicit, tenant: "all", app });
  try {
    await traits.cloud.runSchedules();
    for (const r of db.rows[SCHEDULE_CLASS]) {
      r.nextAttemptAt = new Date(Date.now() - 1000).toISOString();
    }
    await traits.cloud.runSchedules();
    assertEquals(seen[byPrefix], ["acme"], "app from the job's prefix");
    assertEquals(seen[explicit], ["acme"], "app given with `app`");
  } finally {
    _cloudCodeRegistry.unschedule(s1);
    _cloudCodeRegistry.unschedule(s2);
    MICRO_APPS.delete(app);
  }
  assertThrows(() => ZenCloud.schedule("x", { every: "1m", job: "j", app: "Bad App" }));
});

Deno.test("CRUD: a unique index refusal answers Parse's 137 without the index name or the value", async () => {
  const db: Any = queryDb({ Note: [{ objectId: "n1", title: "a" }] });
  const dup = Object.assign(
    new Error(
      'E11000 duplicate key error collection: app.Note index: secret_idx dup key: { email: "a@b.c" }',
    ),
    { code: 11000 },
  );
  db.create = () => Promise.reject(dup);
  db.update = () => Promise.reject(dup);
  const schema = schemaOf({ Note: { fields: { title: { type: "String" } } } });
  const { crud } = (RestCrudTrait as Any).create({ traits: { db, schema, cloud: cloudStub() } });
  for (
    const attempt of [
      () => crud.createObject("Note", { title: "b" }, masterCtx),
      () => crud.updateObject("Note", "n1", { title: "b" }, masterCtx),
    ]
  ) {
    const e = await attempt().catch((x: unknown) => x);
    assert(e instanceof ZenithError);
    assertEquals([e.code, e.httpStatus], [137, 400]);
    assert(!e.message.includes("secret_idx") && !e.message.includes("a@b.c"), e.message);
  }
  // Any other failure is not turned into 137.
  db.create = () => Promise.reject(new Error("network"));
  const other = await crud.createObject("Note", { title: "c" }, masterCtx).catch((x: unknown) => x);
  assertEquals(other.message, "network");
});

Deno.test("_JobSchedule is a system class: master only through /classes", async () => {
  const schema = (SchemaManagementTrait as Any).create({ traits: { db: fakeDb() } }).schema;
  assert(schema.systemClasses.includes("_JobSchedule"));
});
