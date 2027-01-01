/**
 * Against a real MongoDB: the `Zen.DB` operators Cloud Code relies on (and that must behave as in Parse), `tenant:<id>`
 * ACL entries through `/classes` with the tenant gate, the customers' members routes, and durable `Zen.Events` through
 * the durable queue. The Mongo adapter, the `db` layer, the router and the pipeline step, as the server composes them.
 *
 * Runs only with ZENITH_TEST_MONGO_URI (for example mongodb://127.0.0.1:27017/?directConnection=true).
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { buildDynamicRouter } from "../../src/core/router.ts";
import { extractContext } from "../../src/core/pipeline.ts";
import { MICRO_APPS } from "../../src/core/micro-apps.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { createJobQueueTrait } from "../../src/traits/queue/job.queue.trait.ts";
import {
  Zen,
  ZenAppRegistry,
  ZenDB,
  zenEventsEngine,
  ZENITH_ENGINE,
} from "../../src/core/cloud.ts";
import { EVENT_JOB_TYPE } from "../../src/core/cloud-events.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";
import { zenithContext } from "../../src/core/context.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { createLiveQueryServer } from "../../src/traits/realtime/livequery.ts";
import { serve, wsClient } from "./_ws.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const mongoUri = Deno.env.get("ZENITH_TEST_MONGO_URI");
const APP = "tdapp";
const uid = () => crypto.randomUUID().slice(0, 8);
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const { log, warn, error } = console;
  console.log = console.warn = console.error = () => {};
  try {
    return await fn();
  } finally {
    Object.assign(console, { log, warn, error });
  }
};

async function withEngine(run: (e: Awaited<ReturnType<typeof compose>>) => Promise<void>) {
  const client = new MongoClient(mongoUri!);
  await client.connect();
  const mdb = client.db(`zenith_td_${uid()}`);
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
  Object.assign(traits, (createJobQueueTrait({ intervalMs: 50 }) as Any).create({ traits }));
  traits.cloud.configure({ appId: APP });
  ZenAppRegistry.set(APP, { db: adapter, crud: traits.crud });
  const router = await quiet(() => Promise.resolve(buildDynamicRouter({ traits })));
  const dispatch = router.dispatch();
  const ctxStep = extractContext({
    apiKeyManager: keys,
    audit: false,
    appId: APP,
    configMasterKey: "integration-master-key-000000000000",
  });
  const call = async (
    method: string,
    path: string,
    init: {
      key?: string;
      body?: unknown;
      ctx?: Record<string, unknown>;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const req = new Request(`http://localhost${path}`, {
      method,
      headers: {
        "X-Parse-Application-Id": APP,
        "content-type": "application/json",
        ...(init.key ? { Authorization: `Bearer ${init.key}` } : {}),
        ...(init.headers ?? {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    (req as Any).__socketAddr = { hostname: "203.0.113.5" };
    try {
      const base = await ctxStep(req.clone(), { appId: APP } as never);
      const res = await quiet(() => dispatch(req, { ...base, ...(init.ctx ?? {}) } as never));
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

const it = (name: string, fn: () => Promise<void>) =>
  Deno.test({ name, ignore: !mongoUri, sanitizeOps: false, sanitizeResources: false, fn });
const master = <T>(fn: () => Promise<T>) => zenithContext.run({ appId: APP, masterKey: true }, fn);
const asUser = <T>(userId: string, fn: () => Promise<T>) =>
  zenithContext.run({ appId: APP, auth: { userId, roles: [] } as Any }, fn);
const date = (iso: string) => ({ __type: "Date", iso });
const ptr = (objectId: string) => ({ __type: "Pointer", className: "_User", objectId });

// ─── Zen.DB operators ────────────────────────────────────────────────────────

it("mongo - Zen.DB operators: $in, $nin, anchored $regex, $exists, $ne, dates, multi-field order, limit and skip", () =>
  withEngine(async () => {
    const cls = `Op${uid()}`;
    const rows = [
      { name: "bolt", cat: "a", qty: 5, due: date("2026-01-10T00:00:00.000Z"), note: "x" },
      { name: "Bolt XL", cat: "a", qty: 9, due: date("2026-02-10T00:00:00.000Z") },
      { name: "nut", cat: "b", qty: 5, due: date("2026-03-10T00:00:00.000Z"), note: null },
      { name: "screw", cat: "b", qty: 1, due: date("2026-04-10T00:00:00.000Z") },
      { name: "washer", cat: "a", qty: 0 },
    ];
    await master(async () => {
      for (const r of rows) await ZenDB.insert(cls, r);
    });
    const names = async (q: Any) =>
      (await master(() => ZenDB.find(cls, q))).map((o: Any) => o.name);
    assertEquals((await names({ where: { name: { $in: ["nut", "screw", "nope"] } } })).sort(), [
      "nut",
      "screw",
    ]);
    assertEquals((await names({ where: { cat: { $nin: ["a"] } } })).sort(), ["nut", "screw"]);
    assertEquals(await names({ where: { name: { $regex: "^bo" } } }), ["bolt"], "anchored, case");
    assertEquals(
      (await names({ where: { name: { $regex: "^bo", $options: "i" } } })).sort(),
      ["Bolt XL", "bolt"],
    );
    assertEquals(await names({ where: { name: { $regex: "XL$" } } }), ["Bolt XL"]);
    // $exists: Parse treats a stored null as existing, as MongoDB does.
    assertEquals((await names({ where: { note: { $exists: true } } })).sort(), ["bolt", "nut"]);
    assertEquals(await names({ where: { due: { $exists: false } } }), ["washer"]);
    assertEquals((await names({ where: { qty: { $ne: 5 } } })).sort(), [
      "Bolt XL",
      "screw",
      "washer",
    ]);
    assertEquals((await names({ where: { cat: { $ne: "a" }, qty: { $gte: 1 } } })).sort(), [
      "nut",
      "screw",
    ]);
    // Dates: Parse Dates compare as dates, and come back as Date objects.
    assertEquals(
      (await names({
        where: {
          due: { $gte: date("2026-02-01T00:00:00.000Z"), $lt: date("2026-04-01T00:00:00.000Z") },
        },
      })).sort(),
      ["Bolt XL", "nut"],
    );
    const [first] = await master(() => ZenDB.find(cls, { where: { name: "bolt" } }));
    assert(first.due instanceof Date);
    assertEquals(typeof first.createdAt, "string");
    // createdAt compares with an ISO string or a Parse Date.
    const all = await names({
      where: { createdAt: { $lte: new Date(Date.now() + 1000).toISOString() } },
    });
    assertEquals(all.length, 5);
    assertEquals(
      (await names({ where: { createdAt: { $gt: date("2000-01-01T00:00:00.000Z") } } })).length,
      5,
    );
    // Order by several fields: cat ascending, then qty descending, then name.
    assertEquals(await names({ order: "cat,-qty,name" }), [
      "Bolt XL",
      "bolt",
      "washer",
      "nut",
      "screw",
    ]);
    assertEquals(await names({ order: "-qty,name", limit: 2 }), ["Bolt XL", "bolt"]);
    assertEquals(await names({ order: "-qty,name", limit: 2, skip: 2 }), ["nut", "screw"]);
    // No default limit and no cap in Cloud Code (Zen.DB is the server): every row.
    const many = `Many${uid()}`;
    await master(async () => {
      await (ZenAppRegistry.get(APP)!.db as Any).insert(many, { i: -1 });
    });
    await master(async () => {
      for (let i = 0; i < 1050; i++) await ZenDB.insert(many, { i });
    });
    assertEquals((await master(() => ZenDB.find(many, {}))).length, 1051);
    assertEquals((await master(() => ZenDB.find(many, { limit: 1000 }))).length, 1000);
    assertEquals(await master(() => ZenDB.count(many, {})), 1051);
  }));

it("mongo - Zen.DB: pointers match whatever key order Cloud Code wrote them in; $in of pointers; dotted fields", () =>
  withEngine(async () => {
    const cls = `Ptr${uid()}`;
    await master(async () => {
      // Written in another key order than the SDKs send: stored canonically.
      await ZenDB.insert(cls, {
        title: "a",
        owner: { objectId: "u1", className: "_User", __type: "Pointer" },
        meta: { color: "red", rank: 2 },
      });
      await ZenDB.insert(cls, { title: "b", owner: ptr("u2"), meta: { color: "blue", rank: 1 } });
      await ZenDB.insert(cls, { title: "c", owner: ptr("u1"), meta: { color: "red", rank: 3 } });
    });
    const titles = async (q: Any) =>
      (await master(() => ZenDB.find(cls, q))).map((o: Any) => o.title).sort();
    assertEquals(await titles({ where: { owner: ptr("u1") } }), ["a", "c"]);
    assertEquals(
      await titles({ where: { owner: { objectId: "u1", className: "_User", __type: "Pointer" } } }),
      ["a", "c"],
      "a query in another key order matches too",
    );
    assertEquals(await titles({ where: { owner: { $in: [ptr("u2"), ptr("zz")] } } }), ["b"]);
    assertEquals(await titles({ where: { "owner.objectId": "u2" } }), ["b"]);
    assertEquals(await titles({ where: { "meta.color": "red" } }), ["a", "c"]);
    const ordered = (await master(() => ZenDB.find(cls, { order: "-meta.rank" }))).map((o: Any) =>
      o.title
    );
    assertEquals(ordered, ["c", "a", "b"]);
  }));

it("mongo - Zen.DB: updateIf is atomic; Increment and Add apply on insert; ACL in the Parse shape is enforced", () =>
  withEngine(async () => {
    const cls = `Upd${uid()}`;
    const stock = await master(() =>
      ZenDB.insert(cls, {
        sku: "s1",
        qty: { __op: "Increment", amount: 2 },
        tags: { __op: "Add", objects: ["x"] },
      })
    );
    assertEquals([stock.qty, stock.tags], [2, ["x"]], "operations become their values on insert");
    const take = () =>
      master(() =>
        ZenDB.updateIf(cls, stock.objectId, { qty: { $gte: 1 } }, {
          qty: { __op: "Increment", amount: -1 },
        })
      );
    assert(await take());
    assert(await take());
    assertEquals(await take(), null, "the third take finds no stock");
    const [row] = await master(() => ZenDB.find(cls, { where: { sku: "s1" } }));
    assertEquals(row.qty, 0);

    // An ACL written in the Parse shape ({read, write}) is stored as the CRUD stores it and enforced.
    const doc = await master(() =>
      ZenDB.insert(cls, { sku: "private", ACL: { ana: { read: true, write: true } } })
    );
    assertEquals(
      (await asUser("ana", () => ZenDB.find(cls, { where: { sku: "private" } }))).length,
      1,
    );
    assertEquals(
      (await asUser("bob", () => ZenDB.find(cls, { where: { sku: "private" } }))).length,
      0,
    );
    await master(() =>
      ZenDB.update(cls, doc.objectId, { ACL: { bob: { read: true }, ana: { read: true } } })
    );
    assertEquals(
      (await asUser("bob", () => ZenDB.find(cls, { where: { sku: "private" } }))).length,
      1,
    );
    const denied = await asUser(
      "bob",
      () => ZenDB.update(cls, doc.objectId, { sku: "stolen" }).then(() => null, (e) => e),
    );
    assert(denied instanceof Error, "bob may read but not write");
    const stored = await (ZenAppRegistry.get(APP)!.db as Any).findOne(cls, {
      where: { objectId: doc.objectId },
    });
    assertEquals(stored.ACL, { bob: { r: true }, ana: { r: true } });
    // What Parse refuses, cannot be stored or is no permission at all is a 123; anything else is kept, and a
    // permission that is not `true` grants nothing.
    for (
      const acl of [
        { "*unresolved": { read: true } },
        { "a.b": { read: true } },
        { odd: "x" },
        "x",
        [],
      ]
    ) {
      const bad = await master(() =>
        ZenDB.update(cls, doc.objectId, { ACL: acl }).then(() => null, (e) => e)
      );
      assertEquals((bad as ZenithError).code, 123, JSON.stringify(acl));
    }
    const loose = await master(() =>
      ZenDB.insert(cls, {
        sku: "loose",
        ACL: {
          "role:Content Editors": { read: true },
          "user@legacy-id": { write: true },
          "*": { read: "yes" },
        },
      })
    );
    const looseRow = await (ZenAppRegistry.get(APP)!.db as Any).findOne(cls, {
      where: { objectId: loose.objectId },
    });
    assertEquals(looseRow.ACL, {
      "role:Content Editors": { r: true },
      "user@legacy-id": { w: true },
    });
    // {__op: "Delete"} removes the ACL (public again, as in Parse); on insert it is left out.
    await master(() => ZenDB.update(cls, loose.objectId, { ACL: { __op: "Delete" } }));
    const unset = await (ZenAppRegistry.get(APP)!.db as Any).findOne(cls, {
      where: { objectId: loose.objectId },
    });
    assertEquals(unset.ACL, undefined);
    const noAcl = await master(() => ZenDB.insert(cls, { sku: "n", ACL: { __op: "Delete" } }));
    assertEquals(noAcl.ACL, undefined);
  }));

it("mongo - Zen.DB: pointers stored in any key order before this release still match ($in, $ne, $nin, Remove)", () =>
  withEngine(async (e) => {
    const cls = `Legacy${uid()}`;
    // As older releases stored them: whatever order Cloud Code wrote.
    await e.mdb.collection(cls).insertMany([
      { _id: "l1", title: "a", owner: { objectId: "u1", className: "_User", __type: "Pointer" } },
      { _id: "l2", title: "b", owner: { className: "_User", objectId: "u2", __type: "Pointer" } },
      {
        _id: "l3",
        title: "c",
        owner: ptr("u3"),
        watchers: [{ objectId: "u1", __type: "Pointer", className: "_User" }, ptr("u2")],
      },
    ] as Any);
    const titles = async (where: Any) =>
      (await master(() => ZenDB.find(cls, { where }))).map((o: Any) => o.title).sort();
    assertEquals(await titles({ owner: ptr("u1") }), ["a"]);
    assertEquals(await titles({ owner: { $in: [ptr("u1"), ptr("u2")] } }), ["a", "b"]);
    assertEquals(await titles({ owner: { $ne: ptr("u1") } }), ["b", "c"]);
    assertEquals(await titles({ owner: { $nin: [ptr("u1"), ptr("u3")] } }), ["b"]);
    assertEquals(await titles({ owner: { $eq: ptr("u2") } }), ["b"]);
    assertEquals(await titles({ watchers: ptr("u1") }), ["c"], "an array of pointers");
    await master(() =>
      ZenDB.update(cls, "l3", { watchers: { __op: "Remove", objects: [ptr("u1")] } })
    );
    const [c] = await master(() => ZenDB.find(cls, { where: { title: "c" } }));
    assertEquals(c.watchers, [ptr("u2")], "Remove takes the old order out too");
    // Through /classes, as the SDKs query.
    defineSchema(cls, { title: { type: "String" } }, { clp: { find: { "*": true } } });
    try {
      const r = await e.call(
        "GET",
        `/classes/${cls}?where=${encodeURIComponent(JSON.stringify({ owner: ptr("u2") }))}`,
        {
          ctx: { masterKey: true },
        },
      );
      assertEquals(r.body.results.map((o: Any) => o.title), ["b"]);
    } finally {
      defineSchema(cls, {}, {});
    }
  }));

it("mongo - tenant-scoped classes: writes take the request's customer and cannot name another (CRUD and Zen.DB)", () =>
  withEngine(async (e) => {
    const cls = `Ts${uid()}`;
    defineSchema(cls, { tenantId: { type: "String" }, title: { type: "String" } }, {
      tenantScoped: true,
      clp: {
        create: { "*": true },
        update: { "*": true },
        find: { "*": true },
        get: { "*": true },
      },
    });
    try {
      await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
      await e.traits.tenant.createTenant({ tenantId: "globex", name: "Globex" });
      await e.traits.tenant.addMember("acme", "ana", "member");
      const ana = {
        ctx: { auth: { userId: "ana", roles: [] } },
        headers: { "Zen-Tenant-Id": "acme" },
      };
      let r = await e.call("POST", `/classes/${cls}`, { ...ana, body: { title: "mine" } });
      assertEquals(r.status, 201);
      const mine = r.body.objectId;
      let row = await e.db.read(cls, mine);
      assertEquals(row!.tenantId, "acme", "stamped with the request's customer");
      r = await e.call("POST", `/classes/${cls}`, {
        ...ana,
        body: { title: "x", tenantId: "globex" },
      });
      assertEquals([r.status, r.body.code], [403, 119], "another customer's id is refused");
      r = await e.call("PUT", `/classes/${cls}/${mine}`, { ...ana, body: { tenantId: "globex" } });
      assertEquals(
        [r.status, r.body.code],
        [403, 119],
        "an object cannot move to another customer",
      );
      r = await e.call("PUT", `/classes/${cls}/${mine}`, {
        ...ana,
        body: { tenantId: { __op: "Delete" } },
      });
      assertEquals(r.status, 403, "nor lose its customer");
      // Without a customer, a user cannot claim one.
      r = await e.call("POST", `/classes/${cls}`, {
        ctx: { auth: { userId: "ana", roles: [] } },
        body: { title: "y", tenantId: "acme" },
      });
      assertEquals(r.status, 403);
      // The customer's key: stamped with its customer.
      const k = await e.key(["data:*"], "acme");
      r = await e.call("POST", `/classes/${cls}`, {
        key: k,
        body: { title: "k", ACL: { "*": { read: true } } },
      });
      assertEquals(r.status, 201);
      row = await e.db.read(cls, r.body.objectId);
      assertEquals(row!.tenantId, "acme");
      // The master key writes any customer.
      r = await e.call("POST", `/classes/${cls}`, {
        ctx: { masterKey: true },
        body: { title: "m", tenantId: "globex", ACL: {} },
      });
      assertEquals(r.status, 201);
      // Zen.DB in a member's request: the same rules; a job or useMasterKey writes as the server.
      const inAcme = <T>(fn: () => Promise<T>) =>
        zenithContext.run({
          appId: APP,
          auth: { userId: "ana", roles: [] } as Any,
          tenantId: "acme",
        }, fn);
      const z = await inAcme(() => ZenDB.insert(cls, { title: "z" }));
      assertEquals(z.tenantId, "acme");
      const refused = await inAcme(() =>
        ZenDB.insert(cls, { title: "z2", tenantId: "globex" }).then(() => null, (err) => err)
      );
      assertEquals((refused as ZenithError).code, 119);
      const moved = await inAcme(() =>
        ZenDB.update(cls, z.objectId, { tenantId: "globex" }, { useMasterKey: false }).then(
          () => null,
          (err) => err,
        )
      );
      assertEquals((moved as ZenithError).code, 119);
      const asJob = await zenithContext.run(
        { appId: APP, job: "nightly" },
        () => ZenDB.insert(cls, { title: "j", tenantId: "globex" }),
      );
      assertEquals(asJob.tenantId, "globex");
      const withMaster = await inAcme(() =>
        ZenDB.insert(cls, { title: "mk", tenantId: "globex" }, { useMasterKey: true })
      );
      assertEquals(withMaster.tenantId, "globex");
    } finally {
      defineSchema(cls, {}, {});
    }
  }));

it("mongo - tenant-scoped classes are isolated: reads, updates and deletes see only the request's customer", () =>
  withEngine(async (e) => {
    const cls = `Iso${uid()}`;
    const open = { "*": true };
    defineSchema(cls, { tenantId: { type: "String" }, title: { type: "String" } }, {
      tenantScoped: true,
      clp: { create: open, update: open, delete: open, find: open, get: open, count: open },
    });
    const pub = { "*": { read: true, write: true } };
    try {
      await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
      await e.traits.tenant.createTenant({ tenantId: "globex", name: "Globex" });
      await e.traits.tenant.addMember("acme", "ana", "member");
      const A = (await master(() => ZenDB.insert(cls, { title: "a", tenantId: "acme", ACL: pub })))
        .objectId;
      const G = (await master(() =>
        ZenDB.insert(cls, { title: "g", tenantId: "globex", ACL: pub })
      ))
        .objectId;
      await master(() => ZenDB.insert(cls, { title: "u", ACL: pub })); // untagged (master only)
      const ana = {
        ctx: { auth: { userId: "ana", roles: [] } },
        headers: { "Zen-Tenant-Id": "acme" },
      };
      const noCustomer = { ctx: { auth: { userId: "ana", roles: [] } } };
      // Reads: only acme's row, despite the public ACLs.
      let r = await e.call("GET", `/classes/${cls}?count=1`, ana);
      assertEquals(r.body.results.map((o: Any) => o.title), ["a"]);
      assertEquals(r.body.count, 1);
      r = await e.call("GET", `/classes/${cls}/${G}`, ana);
      assertEquals([r.status, r.body.code], [404, 101], "another customer's row is not found");
      // Updates and deletes of another customer's row: 101, and the row is untouched.
      r = await e.call("PUT", `/classes/${cls}/${G}`, { ...ana, body: { title: "hacked" } });
      assertEquals([r.status, r.body.code], [404, 101]);
      r = await e.call("DELETE", `/classes/${cls}/${G}`, ana);
      assertEquals([r.status, r.body.code], [404, 101]);
      assertEquals((await e.db.read(cls, G))!.title, "g");
      // Through /batch too.
      r = await e.call("POST", "/batch", {
        ...ana,
        body: {
          requests: [
            { method: "PUT", path: `/classes/${cls}/${G}`, body: { title: "b" } },
            { method: "DELETE", path: `/classes/${cls}/${G}` },
            { method: "PUT", path: `/classes/${cls}/${A}`, body: { title: "a2" } },
          ],
        },
      });
      assertEquals(r.body.map((x: Any) => x.error?.code ?? "ok"), [101, 101, "ok"]);
      assertEquals((await e.db.read(cls, G))!.title, "g");
      assertEquals((await e.db.read(cls, A))!.title, "a2");
      // A request without a customer sees none and writes none (119).
      r = await e.call("GET", `/classes/${cls}`, noCustomer);
      assertEquals(r.body.results, []);
      r = await e.call("PUT", `/classes/${cls}/${A}`, { ...noCustomer, body: { title: "x" } });
      assertEquals([r.status, r.body.code], [403, 119]);
      r = await e.call("DELETE", `/classes/${cls}/${A}`, noCustomer);
      assertEquals([r.status, r.body.code], [403, 119]);
      r = await e.call("POST", `/classes/${cls}`, { ...noCustomer, body: { title: "x" } });
      assertEquals([r.status, r.body.code], [403, 119], "no untagged rows");
      // N2: no operation on tenantId, relations included.
      const rel = {
        __op: "AddRelation",
        objects: [{ __type: "Pointer", className: "_User", objectId: "ana" }],
      };
      r = await e.call("POST", `/classes/${cls}`, { ...ana, body: { title: "r", tenantId: rel } });
      assertEquals([r.status, r.body.code], [403, 119]);
      r = await e.call("PUT", `/classes/${cls}/${A}`, { ...ana, body: { tenantId: rel } });
      assertEquals([r.status, r.body.code], [403, 119]);
      // The master key is unchanged: every row.
      r = await e.call("GET", `/classes/${cls}`, { ctx: { masterKey: true } });
      assertEquals(r.body.results.length, 3);

      // Zen.DB in a member's request: the same isolation.
      const inAcme = <T>(fn: () => Promise<T>) =>
        zenithContext.run({
          appId: APP,
          auth: { userId: "ana", roles: [] } as Any,
          tenantId: "acme",
        }, fn);
      const err = (p: Promise<unknown>) => p.then(() => null, (x) => (x as ZenithError).code);
      assertEquals((await inAcme(() => ZenDB.find(cls, {}))).map((o: Any) => o.title), ["a2"]);
      assertEquals(await inAcme(() => ZenDB.count(cls, {})), 1);
      assertEquals(await inAcme(() => ZenDB.findOne(cls, { where: { objectId: G } })), null);
      assertEquals(await inAcme(() => err(ZenDB.update(cls, G, { title: "z" }))), 101);
      assertEquals(await inAcme(() => err(ZenDB.delete(cls, G))), 101);
      assertEquals(await inAcme(() => ZenDB.updateIf(cls, G, {}, { title: "z" })), null);
      assertEquals((await e.db.read(cls, G))!.title, "g");
      await inAcme(() => ZenDB.update(cls, A, { title: "a3" }));
      assertEquals((await e.db.read(cls, A))!.title, "a3");
      assertEquals(
        await inAcme(() => err(ZenDB.insert(cls, { title: "r", tenantId: rel }))),
        119,
        "a relation op on tenantId in Zen.DB insert",
      );
      const noTenant = <T>(fn: () => Promise<T>) =>
        zenithContext.run({ appId: APP, auth: { userId: "ana", roles: [] } as Any }, fn);
      assertEquals(await noTenant(() => ZenDB.find(cls, {})), []);
      assertEquals(await noTenant(() => err(ZenDB.update(cls, A, { title: "z" }))), 119);
      assertEquals(await noTenant(() => err(ZenDB.delete(cls, A))), 119);
      assertEquals(await noTenant(() => err(ZenDB.insert(cls, { title: "z" }))), 119);
      // useMasterKey and jobs are unchanged.
      assertEquals((await noTenant(() => ZenDB.find(cls, {}, { useMasterKey: true }))).length, 3);
      assertEquals(
        (await zenithContext.run({ appId: APP, job: "nightly" }, () => ZenDB.find(cls, {}))).length,
        3,
      );
      // The write itself is conditional: a row that moved customers between the check and the write is not touched.
      const { updateInTenant, deleteInTenant } = await import("../../src/security/tenant-acl.ts");
      assertEquals(await updateInTenant(e.adapter, cls, G, "acme", { title: "late" }), false);
      assertEquals(await deleteInTenant(e.adapter, cls, G, "acme"), false);
      assertEquals((await e.db.read(cls, G))!.title, "g");
      assertEquals(await deleteInTenant(e.adapter, cls, G, "globex"), true);
    } finally {
      defineSchema(cls, {}, {});
    }
  }));

it("mongo - pointers: $all matches any key order; AddUnique keeps one copy whatever order was stored", () =>
  withEngine(async (e) => {
    const cls = `All${uid()}`;
    await e.mdb.collection(cls).insertMany([
      {
        _id: "w1",
        title: "a",
        watchers: [{ objectId: "u1", __type: "Pointer", className: "_User" }, ptr("u2")],
      },
      { _id: "w2", title: "b", watchers: [ptr("u1")] },
    ] as Any);
    const titles = async (where: Any) =>
      (await master(() => ZenDB.find(cls, { where }))).map((o: Any) => o.title).sort();
    assertEquals(await titles({ watchers: { $all: [ptr("u1"), ptr("u2")] } }), ["a"]);
    assertEquals(await titles({ watchers: { $all: [ptr("u1")] } }), ["a", "b"]);
    // AddUnique of a pointer stored in another order: one copy, in the SDKs' order.
    await master(() =>
      ZenDB.update(cls, "w1", { watchers: { __op: "AddUnique", objects: [ptr("u1"), ptr("u3")] } })
    );
    const raw = await e.mdb.collection(cls).findOne({ _id: "w1" } as Any) as Any;
    assertEquals(raw.watchers.length, 3, JSON.stringify(raw.watchers));
    assertEquals(
      raw.watchers.map((w: Any) => [Object.keys(w).join(), w.objectId]).sort(),
      [
        ["__type,className,objectId", "u1"],
        ["__type,className,objectId", "u2"],
        ["__type,className,objectId", "u3"],
      ],
    );
  }));

it("mongo - Zen.DB update/updateIf publish the whole row: a LiveQuery subscriber who cannot read it hears nothing", () =>
  withEngine(async (e) => {
    const cls = `Lq${uid()}`;
    const users: Record<string, Any> = {
      "t-ana": { master: false, user: { objectId: "ana", roles: [] } },
      "t-bob": { master: false, user: { objectId: "bob", roles: [] } },
    };
    const lq = createLiveQueryServer({
      schema: { resolve: async (c: string) => (c === cls ? { className: c } : null) },
      authenticate: async (t: string) => users[t] ?? null,
      runTrigger: async () => ({ ran: false }),
      log: () => {},
    } as Any);
    const srv = serve((req) => lq.handleUpgrade(req, { appId: APP } as Any));
    ZenAppRegistry.set(APP, { db: e.adapter, liveQuery: lq } as Any);
    const client = async (token: string) => {
      const c = await wsClient(srv.url(`/livequery?appId=${APP}`));
      c.send({ op: "connect", applicationId: APP, sessionToken: token });
      await c.nextOf("connected");
      c.send({ op: "subscribe", requestId: 1, query: { className: cls, where: {} } });
      await c.nextOf("subscribed");
      return c;
    };
    try {
      const ana = await client("t-ana");
      const bob = await client("t-bob");
      const acl = { ana: { read: true, write: true } };
      const obj = await master(() => ZenDB.insert(cls, { title: "a", n: 1, ACL: acl }));
      assertEquals((await ana.nextOf("create")).object.objectId, obj.objectId);
      assert(await bob.silent(), "bob cannot read it");
      // An update: the published object is the row read back (with its ACL), never the partial change.
      const out = await master(() =>
        ZenDB.update(cls, obj.objectId, { title: "secret", n: { __op: "Increment", amount: 2 } })
      );
      assertEquals([out.title, out.n, out.ACL !== undefined], ["secret", 3, true]);
      const upd = await ana.nextOf("update");
      assertEquals([upd.object.title, upd.object.n], ["secret", 3]);
      assert(await bob.silent(), "no enter for a subscriber who cannot read the object");
      // updateIf the same.
      const won = await master(() => ZenDB.updateIf(cls, obj.objectId, { n: 3 }, { title: "s2" }));
      assertEquals(won.title, "s2");
      assertEquals((await ana.nextOf("update")).object.title, "s2");
      assert(await bob.silent());
      // A delete reaches only those who could read it.
      await master(() => ZenDB.delete(cls, obj.objectId));
      assertEquals((await ana.nextOf("delete")).object.objectId, obj.objectId);
      assert(await bob.silent());
      await Promise.all([ana.close(), bob.close()]);
    } finally {
      ZenAppRegistry.set(APP, { db: e.adapter } as Any);
      lq.closeAll();
      await srv.server.shutdown();
    }
  }));

it("mongo - Zen.DB: _Role.users written with AddRelation (insert and update) gives the role", () =>
  withEngine(async () => {
    const role = await master(() =>
      ZenDB.insert("_Role", {
        name: `staff${uid()}`,
        ACL: { "*": { read: true } },
        users: { __op: "AddRelation", objects: [ptr("u1")] },
      })
    );
    assertEquals(role.users, { __type: "Relation", className: "_User" });
    let roles = await master(() => ZenDB._getUserRoles("u1"));
    assert(roles.includes(`role:${role.name}`), JSON.stringify(roles));
    await master(() =>
      ZenDB.update("_Role", role.objectId, {
        users: { __op: "AddRelation", objects: [ptr("u2")] },
      })
    );
    roles = await master(() => ZenDB._getUserRoles("u2"));
    assert(roles.includes(`role:${role.name}`));
    // A role-only object is read by the role's members through Zen.DB.
    const cls = `Rl${uid()}`;
    await master(() => ZenDB.insert(cls, { v: 1, ACL: { [`role:${role.name}`]: { read: true } } }));
    assertEquals((await asUser("u2", () => ZenDB.find(cls, {}))).length, 1);
    assertEquals((await asUser("u3", () => ZenDB.find(cls, {}))).length, 0);
  }));

it("mongo - Zen.DB writes through the CRUD: CLP, default ACL and triggers, as the user or as the server", () =>
  withEngine(async (e) => {
    const cls = `Zp${uid()}`;
    defineSchema(cls, { title: { type: "String" } }, {
      clp: {
        find: { requiresAuthentication: true },
        get: { requiresAuthentication: true },
        create: { requiresAuthentication: true },
        update: { requiresAuthentication: true },
        delete: {},
      },
    });
    const seen: string[] = [];
    e.traits.cloud.beforeSave(cls, (r: Any) => {
      seen.push(`beforeSave:${r.user?.objectId ?? "-"}:${r.master}`);
      r.object.title = String(r.object.title).trim();
    });
    e.traits.cloud.afterSave(cls, async (r: Any) => {
      seen.push("afterSave");
      // Saving the object it guards does not start another afterSave.
      await ZenDB.update(cls, r.object.objectId, { saved: true }, { useMasterKey: true });
    });
    e.traits.cloud.afterDelete(cls, () => void seen.push("afterDelete"));
    try {
      const mine = await asUser("ana", () => ZenDB.insert(cls, { title: " a " }));
      assertEquals(mine.title, "a");
      const [row] = await master(() => ZenDB.find(cls, { where: { objectId: mine.objectId } }));
      assertEquals(row.ACL, { ana: { r: true, w: true } });
      assertEquals(row.saved, true);
      assertEquals(seen, ["beforeSave:ana:false", "afterSave"]);
      // Not ana's: 101. The CLP closes deletes to users: 119; the server deletes, and the triggers run.
      const err = (p: Promise<unknown>) => p.then(() => null, (x: Any) => x.code);
      assertEquals(
        await asUser("bob", () => err(ZenDB.update(cls, mine.objectId, { title: "x" }))),
        101,
      );
      assertEquals(await asUser("ana", () => err(ZenDB.delete(cls, mine.objectId))), 119);
      await asUser("ana", () => ZenDB.delete(cls, mine.objectId, { useMasterKey: true }));
      assertEquals(seen.at(-1), "afterDelete");
      assertEquals(await master(() => ZenDB.count(cls, {})), 0);
    } finally {
      defineSchema(cls, {}, {});
    }
  }));

// ─── tenant:<id> through /classes ─────────────────────────────────────────────

it("mongo - tenant ACL: /classes shows tenant:<id> objects to that customer's members and keys only", () =>
  withEngine(async (e) => {
    const cls = `Td${uid()}`;
    defineSchema(cls, { tenantId: { type: "String" }, title: { type: "String" } }, {
      clp: { find: { "*": true }, get: { "*": true }, count: { "*": true } },
    });
    try {
      await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
      await e.traits.tenant.createTenant({ tenantId: "globex", name: "Globex" });
      await e.traits.tenant.addMember("acme", "ana", "member");
      await e.traits.tenant.addMember("globex", "bob", "member");
      await e.traits.tenant.addMember("acme", "eve", "member");
      await e.traits.tenant.addMember("globex", "eve", "member");
      const shared = await master(() =>
        ZenDB.insert(cls, {
          title: "acme plan",
          tenantId: "acme",
          ACL: { "tenant:acme": { read: true } },
        })
      );
      const session = (userId: string) => ({ ctx: { auth: { userId, roles: [] } } });
      const inTenant = (t: string) => ({ headers: { "Zen-Tenant-Id": t } });
      const list = async (init: Any) => {
        const r = await e.call("GET", `/classes/${cls}`, init);
        return [r.status, (r.body?.results ?? []).map((o: Any) => o.title)];
      };
      assertEquals(await list({ ...session("ana"), ...inTenant("acme") }), [200, ["acme plan"]]);
      assertEquals(await list(session("ana")), [200, []], "a member that chose no customer");
      assertEquals(
        await list({ ...session("eve"), ...inTenant("globex") }),
        [200, []],
        "acting elsewhere",
      );
      assertEquals(await list({ ...session("eve"), ...inTenant("acme") }), [200, ["acme plan"]]);
      assertEquals(
        (await list({ ...session("bob"), ...inTenant("acme") }))[0],
        403,
        "not a member",
      );
      assertEquals(await list({ ...session("bob"), ...inTenant("globex") }), [200, []]);
      assertEquals(await list({}), [200, []], "the anonymous");
      const acmeKey = await e.key(["data:read"], "acme");
      const globexKey = await e.key(["data:read"], "globex");
      const freeKey = await e.key(["data:read"]);
      assertEquals(await list({ key: acmeKey }), [200, ["acme plan"]], "the customer's key");
      assertEquals(await list({ key: globexKey }), [200, []]);
      assertEquals(await list({ key: freeKey }), [200, []], "a key of no customer");
      // GET by id: 404 to whoever does not hold the entry.
      const one = (init: Any) => e.call("GET", `/classes/${cls}/${shared.objectId}`, init);
      assertEquals((await one({ ...session("ana"), ...inTenant("acme") })).status, 200);
      assertEquals((await one({ ...session("bob"), ...inTenant("globex") })).status, 404);
      // Zen.DB in a member's request applies the same entry.
      const asMember = (userId: string, tenantId: string, role?: string) =>
        zenithContext.run({
          appId: APP,
          auth: { userId, roles: [] } as Any,
          tenantId,
          principal: {
            kind: "user",
            userId,
            roles: [],
            tenantId,
            ...(role ? { tenantRole: role, tenantRoleRaw: role } : {}),
          },
        }, () => ZenDB.find(cls, {}));
      assertEquals((await asMember("ana", "acme", "member")).length, 1);
      assertEquals((await asMember("ana", "acme")).length, 0, "no gate-checked membership");
      assertEquals((await asMember("bob", "globex", "member")).length, 0);
      // A client writes a tenant:<id> entry like any other; a malformed one is 123.
      const bad = await e.call("POST", `/classes/${cls}`, {
        ctx: { masterKey: true },
        body: { title: "x", ACL: { "tenant:../x": { read: true } } },
      });
      assertEquals(bad.body.code, 123);
    } finally {
      defineSchema(cls, { tenantId: { type: "String" } }, {});
    }
  }));

it("mongo - tenant invitations: invite by email, accept with a verified session (claimed once), roles, removal", () =>
  withEngine(async (e) => {
    MICRO_APPS.clear();
    await e.traits.tenant.startBackground();
    await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
    await e.mdb.collection("_User").insertOne(
      { _id: "ana1", username: "ana", email: "ana@acme.test", emailVerified: true } as Any,
    );
    const admin = await e.key(["tenant:admin"], "acme");
    let r = await e.call("POST", "/t/acme/members", {
      key: admin,
      body: { email: "ANA@acme.test" },
    });
    assertEquals(r.status, 202);
    const inv = r.body.invitationId;
    const unknown = await e.call("POST", "/t/acme/members", {
      key: admin,
      body: { email: "ghost@nowhere.test" },
    });
    assertEquals(unknown.status, 202, "the same answer for an email nobody has");
    r = await e.call("POST", "/t/acme/members", { key: admin, body: { userId: "ana1" } });
    assertEquals(r.status, 400, "a customer cannot add a user by id");
    const session = { ctx: { auth: { userId: "ana1", roles: [] } } };
    // Two accepts at once: one joins, the other finds it used.
    const [a, b] = await Promise.all([
      e.call("POST", `/zen/tenant-invitations/${inv}/accept`, session),
      e.call("POST", `/zen/tenant-invitations/${inv}/accept`, session),
    ]);
    assertEquals([a.status, b.status].sort(), [200, 404].sort((x, y) => x - y));
    assertEquals(await e.mdb.collection("_TenantMember").countDocuments({ tenantId: "acme" }), 1);
    r = await e.call("PUT", "/t/acme/members/ana1", { key: admin, body: { role: "admin" } });
    assertEquals(r.status, 200);
    r = await e.call("GET", "/t/acme/members", { key: admin });
    assertEquals(r.body.results.map((m: Any) => [m.userId, m.role, m.email]), [
      ["ana1", "admin", "ana@acme.test"],
    ]);
    r = await e.call("DELETE", "/t/acme/members/ana1", { key: admin });
    assertEquals(r.status, 200);
    assertEquals(await e.mdb.collection("_TenantMember").countDocuments({ tenantId: "acme" }), 0);
  }));

// ─── Durable events through the durable queue ─────────────────────────────────

it("mongo - Zen.Events durable: stored as a _Job, run by the queue in the emitter's customer, retried until it succeeds", () =>
  withEngine(async (e) => {
    e.traits.queue.registerWorker(EVENT_JOB_TYPE, (d: unknown) => zenEventsEngine.runStored(d));
    // The worker checks the customer again when it runs the event: it must exist and be active.
    await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
    let failures = 1;
    const seen: Any[] = [];
    const name = `it${uid()}.order.placed`;
    const off = Zen.Events.on(name, (ev) => {
      if (failures-- > 0) throw new Error("not yet");
      seen.push({ payload: ev.payload, tenantId: zenithContext.getStore()?.tenantId, id: ev.id });
    });
    try {
      const out = await e.asEngine(() =>
        zenithContext.run(
          { appId: APP, tenantId: "acme" },
          () => Zen.Events.emit(name, { orderId: 7 }, { durable: true }),
        )
      );
      const [job] = await e.mdb.collection("_Job").find({ type: EVENT_JOB_TYPE }).toArray();
      assertEquals(job.idempotencyKey, out.id);
      assertEquals(job.data.tenantId, "acme");
      await quiet(() => e.traits.queue.processDue());
      assertEquals(seen.length, 0, "the first attempt failed");
      const retried = await e.mdb.collection("_Job").findOne({ _id: job._id });
      assertEquals([retried!.status, retried!.attempts], ["pending", 1]);
      // Make it due now and run it again.
      await e.mdb.collection("_Job").updateOne({ _id: job._id }, {
        $set: { nextAttemptAt: new Date(0).toISOString() },
      });
      await quiet(() => e.traits.queue.processDue());
      assertEquals(seen, [{ payload: { orderId: 7 }, tenantId: "acme", id: out.id }]);
      const done = await e.mdb.collection("_Job").findOne({ _id: job._id });
      assertEquals(done!.status, "completed");
    } finally {
      off();
    }
  }));
