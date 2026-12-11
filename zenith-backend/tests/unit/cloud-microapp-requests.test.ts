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
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { createScheduler, SCHEDULE_CLASS } from "../../src/traits/cloud/scheduler.ts";
import { codeIndexSpecs, SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import {
  _cloudCodeRegistry,
  Zen,
  ZenAppRegistry,
  ZenCloud,
  ZenDB,
  ZENITH_ENGINE,
} from "../../src/core/cloud.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";
import { nextRun, parseSchedule } from "../../src/core/cloud-schedule.ts";
import { zenithContext } from "../../src/core/context.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { fakeDb } from "./_fake_db.ts";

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
async function engine() {
  const db = fakeDb();
  const keys = new ApiKeyManager(new InMemoryStore());
  const traits: Record<string, Any> = { db, "api-key-manager": () => keys };
  Object.assign(traits, (CloudCodeTrait as Any).create({ traits }));
  Object.assign(traits, (TenantTrait as Any).create({ traits }));
  Object.assign(traits, (LicensesTrait as Any).create({ traits }));
  Object.assign(traits, (McpTrait as Any).create({ traits }));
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
  for (
    const bad of [
      [],
      { "bad name": { a: 1 } },
      { _id_: { a: 1 } },
      { x: {} },
      { x: { a: 2 } },
      { x: { "$where": 1 } },
      { x: { fields: { a: 1 }, unique: "yes" } },
      { x: { fields: { a: 1 }, sparse: true } },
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
      oneFqdn: { fields: { fqdn: 1 }, unique: true },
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
    [{ fqdn: 1 }, { name: "oneFqdn", unique: true }],
  ]);
  await schema.ensureCodeIndexes(warn);
  assertEquals(warns.filter((w) => w.includes(cls)), [], "the same indexes again: no change");

  // /schemas shows them as Parse does: { name: { field: 1 } }.
  assertEquals(schema.getSchema(cls).indexes, {
    byTenant: { tenantId: 1, updatedAt: -1 },
    oneFqdn: { fqdn: 1 },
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

Deno.test("schedules: fixed intervals and daily HH:MM UTC; anything else is refused when declared", () => {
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
      ["s", { cron: "0 0 * * 1", job: "j" }],
      ["s", { cron: "*/5 2 * * *", job: "j" }],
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
    assertEquals([r.status, r.body.code], [400, 119]);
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
