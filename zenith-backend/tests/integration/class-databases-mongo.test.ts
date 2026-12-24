/**
 * The classDatabases piece on MongoDB, with three real databases: where each class is stored, what goes on working
 * across databases (include, subqueries, relations, LiveQuery, CLP and ACL, the tenant scope, sealed fields,
 * migrations, personal data export), what is refused (a pipeline that joins two databases), what stops a boot, and
 * readiness and shutdown. Needs ZENITH_TEST_MONGO_URI.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { type Db, MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";
import { mongoTarget } from "../../src/core/mongo-uri.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";
import { zenithContext } from "../../src/core/context.ts";
import { ZenDB } from "../../src/core/cloud.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { ClassDatabasesTrait } from "../../src/traits/databases/databases.trait.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { SegmentationTrait } from "../../src/traits/users/segmentation.trait.ts";
import { FieldEncryptionTrait } from "../../src/traits/fieldencryption/field-encryption.trait.ts";
import { isEncrypted, TENANT_KEY_CLASS } from "../../src/traits/fieldencryption/field-crypto.ts";
import { keyWrapDouble, TEST_KEYRING } from "../unit/_keywrap_double.ts";
import { serve, wsClient } from "./_ws.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const MONGO = Deno.env.get("ZENITH_TEST_MONGO_URI");
const OPEN = Object.fromEntries(
  ["find", "count", "get", "create", "update", "delete"].map((op) => [op, { "*": true }]),
);
const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });
const uid = () => crypto.randomUUID().slice(0, 8);

const uriOf = (database: string) => {
  const u = new URL(MONGO!);
  u.pathname = `/${database}`;
  return u.href;
};

/** Three databases of their own, dropped at the end. */
async function withDatabases(
  fn: (d: { names: Record<"main" | "ai" | "stats", string>; main: Db; ai: Db; stats: Db }) => Any,
) {
  const id = uid();
  const names = { main: `zit_${id}`, ai: `zit_${id}_ai`, stats: `zit_${id}_stats` };
  const client = await new MongoClient(MONGO!).connect();
  const [main, ai, stats] = Object.values(names).map((n) => client.db(n));
  try {
    await fn({ names, main, ai, stats });
  } finally {
    for (const d of [main, ai, stats]) await d.dropDatabase();
    await client.close();
  }
}

const it = (name: string, fn: Parameters<typeof withDatabases>[0]) =>
  Deno.test({
    name: `class databases (mongo): ${name}`,
    ignore: !MONGO,
    sanitizeResources: false,
    sanitizeOps: false,
    fn: () => withDatabases(fn),
  });

const collections = async (d: Db) =>
  (await d.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).sort();

/** Runs `fn` with what it writes to the console kept instead of shown. */
async function captured<T>(fn: () => Promise<T>): Promise<{ out: T; logs: string }> {
  const { log, warn, error } = console;
  const lines: string[] = [];
  console.log = console.warn = console.error = (...a: unknown[]) =>
    void lines.push(a.map((x) => x instanceof Error ? `${x.stack}` : String(x)).join(" "));
  try {
    return { out: await fn(), logs: lines.join("\n") };
  } finally {
    Object.assign(console, { log, warn, error });
  }
}

const MASTER = crypto.randomUUID() + crypto.randomUUID();

/** A whole app over `mainName`, with `databases`. */
async function boot(mainName: string, databases: unknown, more: Record<string, unknown> = {}) {
  const appId = `cdb${uid()}`;
  const config = {
    appId,
    masterKey: MASTER,
    serverURL: "http://localhost:1/parse",
    port: 1,
    databaseURI: uriOf(mainName),
    features: { classDatabases: true },
    ...(databases ? { databases } : {}),
    ...more,
  };
  const { out: { engine, handler }, logs } = await captured(() => createZenithApp(config as Any));
  const call = async (method: string, path: string, body?: unknown) => {
    const req = new Request(`http://zenith.test${path}`, {
      method,
      headers: {
        "X-Parse-Application-Id": appId,
        "X-Parse-Master-Key": MASTER,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    (req as Any).__socketAddr = { hostname: "127.0.0.1" };
    const r = await handler!(req);
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const query = (path: string, q: Record<string, unknown>) =>
    call(
      "GET",
      `${path}?${new URLSearchParams(
        Object.entries(q).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]),
      )}`,
    );
  return { appId, engine: engine as Any, handler: handler!, logs, call, query };
}

it("an app stores each class in its database, and queries cross them", async (d) => {
  const app = await boot(d.names.main, {
    ai: { uri: uriOf(d.names.ai), classes: ["Doc"] },
    stats: { uri: uriOf(d.names.stats), classes: ["Hit"] },
  });
  try {
    for (const c of ["Author", "Doc", "Hit"]) {
      const r = await app.call("POST", `/schemas/${c}`, {
        fields: c === "Doc"
          ? { place: { type: "GeoPoint" }, readers: { type: "Relation", targetClass: "Author" } }
          : {},
        classLevelPermissions: OPEN,
      });
      assertEquals(r.status, 200, JSON.stringify(r.body));
    }
    const create = async (c: string, body: unknown) => {
      const r = await app.call("POST", `/classes/${c}`, body);
      assertEquals(r.status, 201, JSON.stringify(r.body));
      return r.body.objectId as string;
    };
    const ana = await create("Author", { name: "Ana" });
    const bob = await create("Author", { name: "Bob" });
    const a = await create("Doc", { t: "a", n: 1, author: ptr("Author", ana) });
    const b = await create("Doc", { t: "b", n: 2, author: ptr("Author", bob) });
    await create("Hit", { doc: ptr("Doc", a) });
    await app.call("PUT", `/classes/Doc/${a}`, {
      readers: { __op: "AddRelation", objects: [ptr("Author", bob)] },
    });

    // Each class, its indexes and the join collection of its relation in one database; server classes in the main one.
    const [main, ai, stats] = await Promise.all([d.main, d.ai, d.stats].map(collections));
    assertEquals(ai, ["Doc", "_Join:readers:Doc"]);
    assertEquals(stats, ["Hit"]);
    assert(main.includes("Author") && main.includes("_SCHEMA"));
    assert(!main.some((c) => c.endsWith("Doc") || c === "Hit"), main.join());
    assert((await d.ai.collection("Doc").indexes()).some((i) => i.key.place === "2dsphere"));

    const titles = (r: { body: Any }) => r.body.results.map((x: Any) => x.t);
    const include = await app.query("/classes/Doc", { include: "author", order: "-n" });
    assertEquals(include.body.results.map((x: Any) => x.author.name), ["Bob", "Ana"]);
    const nested = await app.query("/classes/Hit", { include: "doc.author" });
    assertEquals(nested.body.results[0].doc.author.name, "Ana");
    const inQuery = await app.query("/classes/Doc", {
      where: { author: { $inQuery: { className: "Author", where: { name: "Ana" } } } },
    });
    assertEquals(titles(inQuery), ["a"]);
    const notIn = await app.query("/classes/Doc", {
      where: { author: { $notInQuery: { className: "Author", where: { name: "Ana" } } } },
    });
    assertEquals(titles(notIn), ["b"]);
    const select = await app.query("/classes/Doc", {
      where: {
        t: { $select: { key: "name", query: { className: "Author", where: {} } } },
      },
    });
    assertEquals(titles(select), []);
    const related = await app.query("/classes/Author", {
      where: { $relatedTo: { object: ptr("Doc", a), key: "readers" } },
    });
    assertEquals(related.body.results.map((x: Any) => x.name), ["Bob"]);
    const count = await app.query("/classes/Doc", { count: "1", limit: "0" });
    assertEquals(count.body.count, 2);

    // A pipeline runs inside one database; one that joins two is refused, from either side, not answered empty.
    const group = await app.query("/aggregate/Doc", {
      pipeline: [{ $group: { objectId: null, sum: { $sum: "$n" } } }],
    });
    assertEquals(group.body.results[0].sum, 3);
    for (const [c, from] of [["Doc", "Author"], ["Author", "Doc"], ["Hit", "Doc"]]) {
      const r = await app.query(`/aggregate/${c}`, {
        pipeline: [{ $lookup: { from, localField: "x", foreignField: "_id", as: "y" } }],
      });
      assertEquals([r.status, r.body.code], [400, 102], JSON.stringify(r.body));
      assertStringIncludes(r.body.error, "different databases");
    }

    // Zen.DB (Cloud Code) goes through the same routing, its atomic increment too.
    await zenithContext.run({ appId: app.appId, masterKey: true } as Any, async () => {
      const row = await ZenDB.insert("Hit", { n: 0 });
      assertEquals(await ZenDB.increment("Hit", row.objectId, "n", 5), 5);
      assertEquals((await ZenDB.find("Doc", { where: { t: "b" } })).length, 1);
    });
    assertEquals(await d.stats.collection("Hit").countDocuments(), 2);

    // An empty class goes with its joins, from its own database.
    for (const id of [a, b]) await app.call("DELETE", `/classes/Doc/${id}`);
    assertEquals((await app.call("DELETE", "/schemas/Doc")).status, 200);
    assertEquals(await collections(d.ai), []);
  } finally {
    await stopBackground(app.engine);
  }
});

it("LiveQuery announces the changes of a routed class", async (d) => {
  const app = await boot(d.names.main, { ai: { uri: uriOf(d.names.ai), classes: ["Doc"] } });
  const srv = serve((req) => {
    (req as Any).__socketAddr = { hostname: "127.0.0.1" };
    return app.handler(req);
  });
  try {
    await app.call("POST", "/schemas/Doc", { fields: {}, classLevelPermissions: OPEN });
    const c = await wsClient(srv.url(`/livequery?appId=${app.appId}`), {
      "X-Parse-Master-Key": MASTER,
    });
    c.send({ op: "connect", applicationId: app.appId });
    await c.nextOf("connected");
    c.send({ op: "subscribe", requestId: 1, query: { className: "Doc", where: { t: "a" } } });
    await c.nextOf("subscribed");
    await app.call("POST", "/classes/Doc", { t: "a", ACL: { "*": { read: true } } });
    assertEquals((await c.nextOf("create", 5000)).object.t, "a");
    await c.close();
  } finally {
    await stopBackground(app.engine);
    await srv.server.shutdown();
  }
});

it("readiness covers every database and the log names the one that fails; shutdown closes them", async (d) => {
  // The extra database answers through a proxy the test can cut.
  const target = new URL(MONGO!);
  const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const open = new Set<Deno.Conn>();
  const accepting = (async () => {
    for await (const conn of listener) {
      const up = await Deno.connect({ hostname: target.hostname, port: Number(target.port) });
      for (const c of [conn, up]) open.add(c);
      conn.readable.pipeTo(up.writable).catch(() => {});
      up.readable.pipeTo(conn.writable).catch(() => {});
    }
  })().catch(() => {});
  const uri = new URL(uriOf(d.names.ai));
  uri.port = String((listener.addr as Deno.NetAddr).port);
  const app = await boot(d.names.main, { ai: { uri: uri.href, classes: ["Doc"] } });
  try {
    assertEquals((await app.call("GET", "/ready")).status, 200);
    listener.close();
    await accepting;
    for (const c of open) {
      try {
        c.close();
      } catch { /* already closed */ }
    }
    const { out } = await captured(() => app.call("GET", "/ready"));
    assertEquals(out.status, 503);
    assertEquals(out.body.checks.database.status, "fail");
    assert(!JSON.stringify(out.body).includes('"ai"'), "the public answer does not name it");
    const failed = await app.engine["database-crud"].ping().then(() => "", (e: Error) => e.message);
    assertStringIncludes(failed, 'database "ai"');
    assertEquals((await app.query("/classes/_Role", {})).status, 200, "the main database answers");
  } finally {
    await stopBackground(app.engine);
  }

  const direct = await boot(d.names.main, {
    ai: { uri: uriOf(d.names.ai), classes: ["Doc"] },
  });
  const crud = direct.engine["database-crud"];
  await crud.find("Doc", { where: {} });
  await stopBackground(direct.engine);
  await assertRejects(() => crud.find("Doc", { where: {} }), Error, "must be connected");
});

it("a bad declaration, or objects left in another database, stop the boot", async (d) => {
  const ai = (classes: string[], uri = uriOf(d.names.ai)) => ({ ai: { uri, classes } });
  const refused = async (databases: unknown, message: string, more = {}) => {
    const { out } = await captured(() =>
      boot(d.names.main, databases, more).then(
        async (app) => (await stopBackground(app.engine), "booted"),
        (e: Error) => e.message,
      )
    );
    assertStringIncludes(out, message);
  };
  await refused(ai(["_User"]), "_User is a server class");
  await refused(ai(["Doc"]), "features.classDatabases", { features: {} });
  await refused(ai(["Doc"], uriOf(d.names.main)), "the same database as main");
  await refused(
    { ...ai(["Doc"]), two: { uri: uriOf(d.names.ai), classes: ["Hit"] } },
    "the same database as ai",
  );
  await refused(
    ai(["Doc"], "mongodb://svc:s3cr3t@127.0.0.1:1/ai?serverSelectionTimeoutMS=300"),
    "databases.ai: cannot connect",
  );

  await d.main.collection("Doc").insertOne({ t: "old" });
  await refused(ai(["Doc"]), "Doc still has objects in the main database");
  await d.main.collection("Doc").deleteMany({});
  await d.main.collection("_Join:readers:Doc").insertOne({ owningId: "a", relatedId: "b" });
  await refused(ai(["Doc"]), "_Join:readers:Doc still has objects in the main database");
  await d.main.collection("_Join:readers:Doc").drop();
  // An emptied collection does not stop it, and a listed class nobody defines is warned of.
  const app = await boot(d.names.main, ai(["Doc"]));
  assertStringIncludes(app.logs, "databases.ai lists Doc, which is not a defined class");
  await stopBackground(app.engine);
});

it("no log or error of a boot carries a connection string", async (d) => {
  const secret = "s3cr3t-Pass";
  for (
    const uri of [
      `mongodb://svc:${secret}@127.0.0.1:1/ai?serverSelectionTimeoutMS=300`,
      `mongodb://svc:${secret}@127.0.0.1:1/ai?nonsense=${secret}`,
      `mongodb://svc:${secret}%ZZ@127.0.0.1:1/ai`,
    ]
  ) {
    const { out, logs } = await captured(() =>
      createZenithApp({
        appId: `cdb${uid()}`,
        masterKey: MASTER,
        databaseURI: uriOf(d.names.main),
        features: { classDatabases: true },
        databases: { ai: { uri, classes: ["Doc"] } },
      } as Any).then(() => "booted", (e: Error) => `${e.stack} ${Deno.inspect(e)}`)
    );
    assertStringIncludes(out, "databases.ai");
    assert(!out.includes(secret), out);
    assert(!logs.includes(secret), logs);
  }
});

it("without the piece, or with it and no databases, everything stays in the main database", async (d) => {
  for (const features of [{}, { classDatabases: true }]) {
    const app = await boot(d.names.main, undefined, { features });
    await app.call("POST", "/classes/Doc", { t: "a" });
    await stopBackground(app.engine);
  }
  assertEquals(await d.main.collection("Doc").countDocuments(), 2);
  assertEquals(await collections(d.ai), []);
});

/** The layers of an app over the routing, field encryption included, for the callers of an app with sessions. */
async function layers(d: { names: Any; main: Db }, classes: string[]) {
  const client = await new MongoClient(MONGO!).connect();
  const traits: Any = {};
  const layer = (ClassDatabasesTrait as Any).create({ traits })["database-layer"];
  const routed = (await captured(() =>
    layer.wrapDatabase(
      createMongoAdapter(d.main),
      { ai: { uri: uriOf(d.names.ai), classes } },
      { target: mongoTarget(client, d.names.main) },
    )
  )).out as Any;
  let adapter = routed;
  traits.db = createDb(() => adapter);
  Object.assign(traits, (SchemaManagementTrait as Any).create({ traits }));
  const fe = (FieldEncryptionTrait as Any).create({ traits })["field-encryption"];
  traits["field-encryption"] = fe;
  fe.configure({ appId: "app", config: { keyring: TEST_KEYRING } });
  fe.useProvider(keyWrapDouble());
  await fe.load();
  adapter = fe.wrapAdapter(routed);
  const none = async () => {};
  traits.cloud = {
    runBeforeSave: none,
    runAfterSave: none,
    runBeforeFind: none,
    runAfterFind: none,
    runBeforeDelete: none,
    runAfterDelete: none,
  };
  Object.assign(traits, (RestCrudTrait as Any).create({ traits }));
  const close = async () => {
    await layer.closeConnections();
    await client.close();
  };
  return { traits, db: traits.db, crud: traits.crud, schema: traits.schema, close };
}

it("CLP, ACL and the tenant scope hold on a routed class", async (d) => {
  const scoped = `Memo${uid()}`;
  const { crud, schema, close } = await layers(d, ["Doc", scoped]);
  try {
    const ana = { user: { objectId: "u1", roles: [] } };
    const ben = { user: { objectId: "u2", roles: [] } };
    await schema.defineClass("Doc", {}, { clp: { ...OPEN, delete: {} } });
    const mine = await crud.createObject("Doc", { t: "mine" }, ana);
    assertEquals((await crud.listClass("Doc", {}, ana)).results.length, 1);
    assertEquals((await crud.listClass("Doc", {}, ben)).results.length, 0);
    const code = (p: Promise<unknown>) => p.then(() => 0, (e: ZenithError) => e.code);
    assertEquals(await code(crud.getObject("Doc", mine.objectId, {}, ben)), 101);
    assertEquals(await code(crud.updateObject("Doc", mine.objectId, { t: "x" }, ben)), 101);
    assertEquals(await code(crud.deleteObject("Doc", mine.objectId, ana)), 119);

    defineSchema(scoped, { tenantId: { type: "String" }, t: { type: "String" } }, {
      tenantScoped: true,
      clp: OPEN,
    });
    const at = (tenantId: string) => ({ ...ana, tenantId });
    const memo = await crud.createObject(scoped, { t: "acme" }, at("acme"));
    assertEquals(
      (await d.ai.collection(scoped).findOne({}))!.tenantId,
      "acme",
      "stamped with the request's customer",
    );
    assertEquals((await crud.listClass(scoped, {}, at("acme"))).results.length, 1);
    assertEquals((await crud.listClass(scoped, {}, at("globex"))).results.length, 0);
    assertEquals(
      await code(crud.updateObject(scoped, memo.objectId, { t: "x" }, at("globex"))),
      101,
    );
    assertEquals((await d.ai.collection(scoped).findOne({}))!.t, "acme");
    assertEquals(await collections(d.main), ["_SCHEMA"]);
  } finally {
    await close();
  }
});

it("sensitive fields of a routed class are sealed; the keys stay in the main database", async (d) => {
  const { crud, schema, close } = await layers(d, ["Patient"]);
  try {
    await schema.defineClass("Patient", {
      ssn: { type: "String", sensitive: true, searchable: true },
    }, { clp: OPEN });
    await crud.createObject("Patient", { ssn: "ssn-111-a" }, { master: true });
    const stored = (await d.ai.collection("Patient").findOne({}))!;
    assert(isEncrypted(stored.ssn));
    const found = await crud.listClass("Patient", { where: { ssn: "ssn-111-a" } }, {
      master: true,
    });
    assertEquals(found.results[0].ssn, "ssn-111-a");
    assertEquals(await d.main.collection(TENANT_KEY_CLASS).countDocuments(), 1);
    assertEquals(await collections(d.ai), ["Patient"]);
  } finally {
    await close();
  }
});

it("migrations and personal data reach a routed class, and nothing else in its database", async (d) => {
  const { traits, db, close } = await layers(d, ["Doc"]);
  try {
    // Another program's collection in the same database.
    await d.ai.collection("Foreign").insertOne({ createdAt: "2025-05-05T05:05:05.005Z" });
    await d.ai.collection("Doc").insertOne({
      createdAt: "2025-05-05T05:05:05.005Z",
      userId: "u1",
      t: "old",
    });
    await db.normalizeStoredValues();
    assert((await d.ai.collection("Doc").findOne({}))!.createdAt instanceof Date);
    assertEquals(typeof (await d.ai.collection("Foreign").findOne({}))!.createdAt, "string");

    await db.insert("_User", { objectId: "u1", username: "ana" });
    assertEquals((await db.listClasses()).includes("Foreign"), false);
    const { segmentation } = (SegmentationTrait as Any).create({ traits });
    const data = await segmentation.exportUserData("u1");
    assertEquals(data.relatedObjects.Doc.map((x: Any) => x.t), ["old"]);
    assertEquals((await segmentation.deleteUserData("u1")).deletedFrom, ["_User", "Doc"]);
    assertEquals(await d.ai.collection("Doc").countDocuments(), 0);
  } finally {
    await close();
  }
});
