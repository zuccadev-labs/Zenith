/**
 * The micro-apps' Cloud Code requests (Zen.DB.count, defineSchema indexes, scheduled jobs, Zen.Cloud.run across
 * micro-apps) against a real MongoDB: the Mongo adapter, the `db` layer, the router and the pipeline step, as the
 * server composes them. Sessions are given as the pipeline leaves them (`ctx.auth`); keys go through the pipeline.
 *
 * Runs only with ZENITH_TEST_MONGO_URI (for example mongodb://127.0.0.1:27017/?directConnection=true).
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { buildDynamicRouter } from "../../src/core/router.ts";
import { extractContext } from "../../src/core/pipeline.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { createScheduler, SCHEDULE_CLASS } from "../../src/traits/cloud/scheduler.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { LICENSE_CLASS, LicensesTrait } from "../../src/traits/licenses/licenses.trait.ts";
import {
  _cloudCodeRegistry,
  ZenAppRegistry,
  ZenCloud,
  ZenDB,
  ZENITH_ENGINE,
} from "../../src/core/cloud.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";
import { parseSchedule } from "../../src/core/cloud-schedule.ts";
import { zenithContext } from "../../src/core/context.ts";
import { ZenithError } from "../../src/core/errors.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const mongoUri = Deno.env.get("ZENITH_TEST_MONGO_URI");
const APP = "itapp";
const uid = () => crypto.randomUUID().slice(0, 8);
const silent = async <T>(fn: () => Promise<T>): Promise<T> => {
  const { log, warn, error } = console;
  console.log = console.warn = console.error = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, { log, warn, error });
  }
};

/** A fresh database with the Mongo adapter, the `db` layer and the engine's pieces over the router. */
async function withEngine(run: (e: Awaited<ReturnType<typeof compose>>) => Promise<void>) {
  const client = new MongoClient(mongoUri!);
  await client.connect();
  const mdb = client.db(`zenith_it_${uid()}`);
  try {
    await run(await compose(mdb));
  } finally {
    ZenAppRegistry.delete(APP);
    await mdb.dropDatabase();
    await client.close();
  }
}

async function compose(mdb: Any) {
  const adapter = createMongoAdapter(mdb);
  const db = createDb(() => adapter as Any);
  const keys = new ApiKeyManager(new InMemoryStore());
  const traits: Record<string, Any> = { db, "api-key-manager": () => keys };
  Object.assign(traits, (SchemaManagementTrait as Any).create({ traits }));
  Object.assign(traits, (CloudCodeTrait as Any).create({ traits }));
  Object.assign(traits, (RestCrudTrait as Any).create({ traits }));
  Object.assign(traits, (TenantTrait as Any).create({ traits }));
  Object.assign(traits, (LicensesTrait as Any).create({ traits }));
  traits.cloud.configure({ appId: APP });
  ZenAppRegistry.set(APP, { db: adapter, crud: traits.crud });
  const router = await silent(() => Promise.resolve(buildDynamicRouter({ traits })));
  const dispatch = router.dispatch();
  const ctxStep = extractContext({
    configMasterKey: "",
    apiKeyManager: keys,
    audit: false,
    appId: APP,
  });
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
  /** Zen.* sees this engine, as after boot. */
  const asEngine = async <T>(fn: () => Promise<T>): Promise<T> => {
    const before = ZENITH_ENGINE.current;
    ZENITH_ENGINE.current = traits;
    try {
      return await fn();
    } finally {
      ZENITH_ENGINE.current = before;
    }
  };
  return { mdb, adapter, db, traits, call, key, asEngine };
}

const MASTER = { ctx: { masterKey: true } };
const it = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore: !mongoUri, sanitizeOps: false, sanitizeResources: false, fn });

// ─── 1. Zen.DB.count ─────────────────────────────────────────────────────────

it("mongo - Zen.DB.count: counted by MongoDB with the read ACL, equal to find for every caller", () =>
  withEngine(async (_e) => {
    const cls = `Cnt${uid()}`;
    const rows = [
      { status: "open", ACL: { u1: { r: true, w: true } } },
      { status: "open", ACL: { u2: { r: true, w: true } } },
      { status: "open", ACL: { "*": { r: true } } },
      { status: "closed", ACL: { u1: { r: true } } },
      { status: "open" }, // no ACL: public
      { status: "open", ACL: { "role:staff": { r: true } } },
    ];
    await zenithContext.run({ appId: APP }, async () => {
      for (const r of rows) await ZenDB.insert(cls, r, { useMasterKey: true });
    });
    const as = <T>(userId: string | undefined, fn: () => Promise<T>) =>
      zenithContext.run(
        { appId: APP, ...(userId ? { auth: { userId, roles: [] } as Any } : {}) },
        fn,
      );
    for (const who of [undefined, "u1", "u2"]) {
      for (const where of [{}, { status: "open" }, { status: { $in: ["closed"] } }]) {
        const [n, found] = await as(who, async () => [
          await ZenDB.count(cls, { where }),
          (await ZenDB.find(cls, { where })).length,
        ]);
        assertEquals(n, found, `${who ?? "anonymous"} ${JSON.stringify(where)}`);
      }
    }
    assertEquals(await as("u1", () => ZenDB.count(cls, { where: { status: "open" } })), 3);
    assertEquals(await as(undefined, () => ZenDB.count(cls, { where: { status: "open" } })), 2);
    assertEquals(
      await as(
        undefined,
        () => ZenDB.count(cls, { where: { status: "open" } }, { useMasterKey: true }),
      ),
      5,
    );
    const bad = await as("u1", () => ZenDB.count(cls, { status: "open" } as Any).catch((x) => x));
    assertEquals(bad.code, 102);
  }));

// ─── 2. defineSchema indexes ─────────────────────────────────────────────────

it("mongo - defineSchema indexes: compound and unique created, idempotent; duplicates stop the boot; sparse and partial; 137 on /classes", () =>
  withEngine(async (e) => {
    const cls = `Idx${uid()}`;
    const warn = () => {};
    defineSchema(cls, { tenantId: { type: "String" }, fqdn: { type: "String" } }, {
      clp: {
        find: { "*": true },
        get: { "*": true },
        create: { "*": true },
        update: { "*": true },
      },
      indexes: {
        byTenant: { tenantId: 1, updatedAt: -1 },
        oneFqdn: { fields: { tenantId: 1, fqdn: 1 }, unique: true },
        oneEmail: {
          fields: { tenantId: 1, email: 1 },
          unique: true,
          partialFilterExpression: { email: { $exists: true } },
        },
        oneCode: { fields: { code: 1 }, unique: true, sparse: true },
      },
    });
    try {
      const schema = e.traits.schema;
      await schema.ensureCodeIndexes(warn);
      const byName = async () =>
        Object.fromEntries((await e.mdb.collection(cls).indexes()).map((i: Any) => [i.name, i]));
      let idx = await byName();
      assertEquals(idx.byTenant.key, { tenantId: 1, updatedAt: -1 });
      assertEquals([idx.oneFqdn.key, idx.oneFqdn.unique], [{ tenantId: 1, fqdn: 1 }, true]);
      assertEquals(idx.oneEmail.partialFilterExpression, { email: { $exists: true } });
      assertEquals([idx.oneCode.sparse, idx.oneCode.unique], [true, true]);
      // A second boot: same indexes, no error, nothing new.
      await schema.ensureCodeIndexes(warn);
      idx = await byName();
      assertEquals(Object.keys(idx).sort(), ["_id_", "byTenant", "oneCode", "oneEmail", "oneFqdn"]);

      // /classes: create and update hitting the unique index answer 137 without its name or the value.
      const create = (body: Any) => e.call("POST", `/classes/${cls}`, { ...MASTER, body });
      assertEquals((await create({ tenantId: "acme", fqdn: "a.example" })).status, 201);
      assertEquals(
        (await create({ tenantId: "beta", fqdn: "a.example" })).status,
        201,
        "per customer",
      );
      const dup = await create({ tenantId: "acme", fqdn: "a.example" });
      assertEquals([dup.status, dup.body.code], [400, 137]);
      assert(
        !dup.body.error.includes("oneFqdn") && !dup.body.error.includes("a.example"),
        dup.body.error,
      );
      const other = await create({ tenantId: "acme", fqdn: "b.example" });
      const upd = await e.call("PUT", `/classes/${cls}/${other.body.objectId}`, {
        ...MASTER,
        body: { fqdn: "a.example" },
      });
      assertEquals([upd.status, upd.body.code], [400, 137]);
      assert(!upd.body.error.includes("oneFqdn"));

      // Partial: many without an email, one per email; sparse: many without a code, one per code.
      for (let i = 0; i < 3; i++) {
        assertEquals((await create({ tenantId: "acme", fqdn: `n${i}.example` })).status, 201);
      }
      assertEquals((await create({ tenantId: "acme", fqdn: "e1", email: "x@y" })).status, 201);
      assertEquals((await create({ tenantId: "acme", fqdn: "e2", email: "x@y" })).body.code, 137);
      assertEquals((await create({ tenantId: "acme", fqdn: "c1", code: "Z" })).status, 201);
      assertEquals((await create({ tenantId: "beta", fqdn: "c2", code: "Z" })).body.code, 137);

      // A unique index over existing duplicates: the boot stops.
      const dupCls = `Dup${uid()}`;
      await e.mdb.collection(dupCls).insertMany(
        [{ _id: "d1", sku: "s" }, { _id: "d2", sku: "s" }] as Any,
      );
      defineSchema(dupCls, { sku: { type: "String" } }, {
        indexes: { oneSku: { fields: { sku: 1 }, unique: true } },
      });
      try {
        await assertRejects(() => schema.ensureCodeIndexes(warn), Error, "unique index oneSku");
      } finally {
        defineSchema(dupCls, { sku: { type: "String" } }, {});
      }
    } finally {
      defineSchema(cls, { tenantId: { type: "String" } }, {});
    }
  }));

// ─── 3. Scheduled jobs ───────────────────────────────────────────────────────

it("mongo - schedules: two instances, one run per tick; lease renewed on a long run; a stale owner never overwrites", () =>
  withEngine(async (e) => {
    const second = (CloudCodeTrait as Any).create({ traits: { db: e.db } }).cloud;
    second.configure({ appId: APP });
    const job = `itjob${uid()}`;
    let runs = 0;
    let release: (() => void) | undefined;
    let started: (() => void) | undefined;
    ZenCloud.job(job, async () => {
      runs++;
      started?.();
      if (release === undefined) return;
      await new Promise<void>((r) => (release = r));
    });
    const s = parseSchedule(`it${uid()}`, { every: "15m", job });
    let now = Date.UTC(2026, 0, 10, 10, 0, 0);
    const warns: string[] = [];
    const instance = (cloud: Any) =>
      createScheduler({
        db: () => e.db,
        now: () => now,
        warn: (m) => void warns.push(m),
        leaseMs: 60_000,
        renewMs: 20,
        schedules: () => [s],
        runJob: async (sched) => {
          const r = await cloud.startJob(sched.job, {}, {
            source: "schedule",
            schedule: sched.name,
          });
          if (!r) return false;
          await r.done;
          return true;
        },
        tenants: () => Promise.resolve([]),
        tenantActive: () => Promise.resolve(true),
      });
    const [a, b] = [instance(e.traits.cloud), instance(second)];
    // The unique index on _JobSchedule.name, as the engine creates it at boot.
    await e.traits.cloud.startBackground();
    e.traits.cloud.stopBackground();
    await Promise.all([a.tick(), b.tick()]);
    assertEquals((await e.db.find(SCHEDULE_CLASS, { name: s.name })).length, 1, "one record");

    // Five due ticks, both instances at once: one run each.
    for (let i = 1; i <= 5; i++) {
      now = Date.UTC(2026, 0, 10, 10, 15 * i, 1);
      const ran = (await Promise.all([a.tick(), b.tick()])).flat();
      assertEquals(ran.length, 1, `tick ${i}`);
    }
    assertEquals(runs, 5);
    const rec = async () => (await e.db.find(SCHEDULE_CLASS, { name: s.name }))[0];
    assertEquals((await rec()).claims, 5, "the claims counter");
    const statuses = await e.db.find("_JobStatus", { jobName: job });
    assertEquals(statuses.filter((x: Any) => x.source === "schedule").length, 5);

    // A long run: the lease moves forward while it runs.
    now = Date.UTC(2026, 0, 10, 11, 30, 1);
    release = () => {};
    const isRunning = new Promise<void>((r) => (started = r));
    const long = a.tick();
    await isRunning;
    const leased = (await rec()).leaseUntil;
    now += 30_000;
    await new Promise((r) => setTimeout(r, 120));
    assert((await rec()).leaseUntil > leased, "renewed");
    assertEquals(await b.tick(), [], "the other instance does not take a leased record");

    // The owner stalls past its lease and another instance takes over: the stale owner leaves the record alone.
    const taken = await rec();
    await e.db.update(SCHEDULE_CLASS, taken.objectId, {
      claims: taken.claims + 1,
      leaseUntil: new Date(now + 600_000).toISOString(),
    });
    const before = await rec();
    release!();
    assertEquals(await long, [s.name]);
    const after = await rec();
    assertEquals([after.nextAttemptAt, after.leaseUntil, after.claims], [
      before.nextAttemptAt,
      before.leaseUntil,
      before.claims,
    ]);
    assert(warns.some((w) => w.includes("changed hands")));
  }));

it("mongo - schedules: without the unique index, duplicate records still give one run per tick", () =>
  withEngine(async (e) => {
    const job = `itdup${uid()}`;
    let runs = 0;
    ZenCloud.job(job, () => void runs++);
    const s = parseSchedule(`it${uid()}`, { every: "1m", job });
    let now = Date.UTC(2026, 0, 10, 10, 0, 0);
    const instance = () =>
      createScheduler({
        db: () => e.db,
        now: () => now,
        warn: () => {},
        schedules: () => [s],
        runJob: async (sched) => {
          const r = await e.traits.cloud.startJob(sched.job, {}, { source: "schedule" });
          await r.done;
          return true;
        },
        tenants: () => Promise.resolve([]),
        tenantActive: () => Promise.resolve(true),
      });
    const several = [instance(), instance(), instance()];
    // Racing instances on a database without the index each create a record (or, if one won, add another).
    await Promise.all(several.map((x) => x.tick()));
    const records = await e.db.find(SCHEDULE_CLASS, { name: s.name });
    if (records.length < 2) {
      await e.db.create(SCHEDULE_CLASS, {
        ...records[0],
        objectId: undefined,
        createdAt: undefined,
      });
    }
    assert((await e.db.find(SCHEDULE_CLASS, { name: s.name })).length >= 2);
    for (let i = 1; i <= 3; i++) {
      now += 60_000;
      assertEquals((await Promise.all(several.map((x) => x.tick()))).flat().length, 1, `tick ${i}`);
    }
    assertEquals(runs, 3);
  }));

it("mongo - schedules: tenant all runs for licensed, active customers only", () =>
  withEngine(async (e) => {
    const app = `itl${uid()}`;
    ZenApps.define({ id: app, functions: `${app}_` });
    for (const t of ["acme", "beta"]) await e.traits.tenant.createTenant({ tenantId: t, name: t });
    await e.traits.tenant.createTenant({ tenantId: "gone", name: "gone", status: "suspended" });
    await e.db.create(LICENSE_CLASS, { tenantId: "acme", app, plan: "p", status: "active" });
    await e.db.create(LICENSE_CLASS, { tenantId: "gone", app, plan: "p", status: "active" });
    const job = `${app}_sweep`;
    const seen: string[] = [];
    ZenCloud.job(job, (req) => void seen.push(req.tenantId!));
    const name = `it${uid()}`;
    ZenCloud.schedule(name, { every: "1m", job, tenant: "all" });
    try {
      await e.traits.cloud.startBackground(); // the unique index on _JobSchedule.name
      e.traits.cloud.stopBackground();
      await e.traits.cloud.runSchedules();
      const [rec] = await e.db.find(SCHEDULE_CLASS, { name });
      await e.db.update(SCHEDULE_CLASS, rec.objectId, {
        nextAttemptAt: new Date(Date.now() - 1000).toISOString(),
      });
      await e.traits.cloud.runSchedules();
      assertEquals(seen, ["acme"]);
      const idx = await e.mdb.collection(SCHEDULE_CLASS).indexes();
      assert(idx.some((i: Any) => i.key.name === 1 && i.unique));
    } finally {
      _cloudCodeRegistry.unschedule(name);
      MICRO_APPS.delete(app);
    }
  }));

// ─── 4. Zen.Cloud.run through HTTP ───────────────────────────────────────────

it("mongo - Zen.Cloud.run over HTTP: the target's licence (119), and no acting for a customer the caller is not in", () =>
  withEngine(async (e) => {
    const a = `ia${uid()}`, b = `ib${uid()}`;
    ZenApps.define({ id: a, functions: `${a}_` });
    ZenApps.define({ id: b, functions: `${b}_` });
    try {
      const seen: Any[] = [];
      ZenCloud.define(`${b}_target`, (req) => {
        seen.push({ tenantId: req.tenantId, kind: req.principal?.kind });
        return "ok";
      }, { requireUser: true });
      // Calls the target for the request's customer, or for one named in the params (the confused deputy).
      const caller = `${a}_call`;
      ZenCloud.define(caller, async (req) =>
        await ZenCloud.run(
          `${b}_target`,
          {},
          req.params.org ? { tenantId: String(req.params.org) } : {},
        ), { requireUser: true });
      const forward = `fwd${uid()}`;
      ZenCloud.define(
        forward,
        async (req) => await ZenCloud.run(`${b}_target`, {}, { tenantId: String(req.params.org) }),
        {
          requireUser: true,
        },
      );
      for (const t of ["acme", "beta"]) {
        await e.traits.tenant.createTenant({ tenantId: t, name: t });
      }
      await e.traits.tenant.addMember("beta", "member1");
      const lic = (t: string, app: string) =>
        e.call("POST", "/licenses", { ...MASTER, body: { tenantId: t, app, plan: "p" } });
      await lic("acme", a);
      const acmeKey = await e.key(["functions:invoke"], "acme");
      const run = (fn: string, init: Any) =>
        e.asEngine(() => silent(() => e.call("POST", `/functions/${fn}`, init)));

      // The caller's app is licensed, the target's is not: 119, the target never runs.
      let r = await run(caller, { key: acmeKey, body: {} });
      assertEquals([r.status, r.body.code, r.body.error], [400, 119, `license required: ${b}`]);
      assertEquals(seen.length, 0);
      await lic("acme", b);
      r = await run(caller, { key: acmeKey, body: {} });
      assertEquals([r.status, r.body.result], [200, "ok"]);
      assertEquals(seen.at(-1), { tenantId: "acme", kind: "apiKey" });

      // A customer's key naming another customer: 119.
      r = await run(caller, { key: acmeKey, body: { org: "beta" } });
      assertEquals([r.status, r.body.code], [400, 119]);

      // A request without a customer forwarding params.org: a key or a stranger's session are refused, a member
      // of that customer passes (then the target's licence decides).
      const appKey = await e.key(["functions:invoke"]);
      const n = seen.length;
      for (
        const [what, init] of [
          ["an app key", { key: appKey, body: { org: "acme" } }],
          ["a stranger's session", {
            ctx: { auth: { userId: "stranger", roles: [] } },
            body: { org: "acme" },
          }],
        ] as const
      ) {
        r = await run(forward, init);
        assertEquals([r.status, r.body.code], [400, 119], what);
      }
      assertEquals(seen.length, n, "the target never ran for them");
      r = await run(forward, {
        ctx: { auth: { userId: "member1", roles: [] } },
        body: { org: "beta" },
      });
      assertEquals(
        [r.status, r.body.error],
        [400, `license required: ${b}`],
        "beta has no licence",
      );
      await lic("beta", b);
      r = await run(forward, {
        ctx: { auth: { userId: "member1", roles: [] } },
        body: { org: "beta" },
      });
      assertEquals([r.status, r.body.result], [200, "ok"]);
      assertEquals(seen.at(-1).tenantId, "beta");
    } finally {
      MICRO_APPS.delete(a);
      MICRO_APPS.delete(b);
    }
  }));
