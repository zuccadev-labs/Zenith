/**
 * ScyllaAdapter with a fake cassandra client that records each statement and answers like the
 * database would (`[applied]` and, on a failed IF, the current values of its columns). There is no
 * ScyllaDB in CI: these tests check the CQL. tests/integration/scylla-adapter.test.ts runs the adapter
 * against a real node (ZENITH_TEST_SCYLLA).
 */
import { assert, assertEquals, assertInstanceOf, assertRejects } from "@std/assert";
import cassandra from "cassandra-driver";
import {
  type CqlClient,
  createScyllaAdapter,
  MAX_SCAN,
  scyllaTable,
} from "../../src/adapters/database/scylla.adapter.ts";
import { EngineAuthFacade } from "../../src/traits/auth/engine-auth.ts";

type Stmt = { cql: string; params: unknown[] };

function fakeClient(answers: Array<Record<string, unknown>[]>) {
  const log: Stmt[] = [];
  const client = {
    execute: (cql: string, params: unknown[] = []) => {
      log.push({ cql, params });
      return Promise.resolve({ rows: answers.shift() ?? [] });
    },
  } as unknown as CqlClient;
  return { client, log };
}

/** The `updatedAt` the adapter stamps on every update, as one placeholder. */
const NOW = "<now>";
const stamped = (params: unknown[]) => params.map((p) => (p instanceof Date ? NOW : p));

Deno.test("scylla updateIf: an LWT with the conditions, applied → the updated object", async () => {
  const { client, log } = fakeClient([[{ "[applied]": true }]]);
  const db = createScyllaAdapter(client);
  const now = 1_800_000_000_000;
  const out = await db.updateIf!("_Session", "s1", {
    tokenHash: "h",
    leaseUntil: { $lt: now },
  }, { leaseUntil: now + 30_000 });
  assertEquals(out, { objectId: "s1", leaseUntil: now + 30_000 });
  assertEquals(
    log[0].cql,
    'UPDATE "_Session" SET "leaseUntil" = ?, "updatedAt" = ? WHERE id = ? IF "tokenHash" = ? AND "leaseUntil" < ?',
  );
  assertEquals(stamped(log[0].params), [now + 30_000, NOW, "s1", "h", now]);
});

Deno.test("scylla updateIf: not applied → null; null and $exists compare with null", async () => {
  const { client, log } = fakeClient([[{ "[applied]": false, status: "done" }]]);
  const db = createScyllaAdapter(client);
  const out = await db.updateIf!("Job", "j1", {
    status: "pending",
    leaseUntil: null,
    owner: { $exists: false },
  }, { leaseUntil: "2026-12-01T00:00:00.000Z", note: { __op: "Delete" } });
  assertEquals(out, null);
  assertEquals(
    log[0].cql,
    'UPDATE "Job" SET "leaseUntil" = ?, "note" = null, "updatedAt" = ? WHERE id = ? IF "status" = ? AND "leaseUntil" = null AND "owner" = null',
  );
  assertEquals(stamped(log[0].params), ["2026-12-01T00:00:00.000Z", NOW, "j1", "pending"]);
});

Deno.test("scylla updateIf: without conditions it still needs the row (IF EXISTS)", async () => {
  const { client, log } = fakeClient([[{ "[applied]": false }]]);
  assertEquals(await createScyllaAdapter(client).updateIf!("Cart", "c1", {}, { a: 1 }), null);
  assertEquals(log[0].cql, 'UPDATE "Cart" SET "a" = ?, "updatedAt" = ? WHERE id = ? IF EXISTS');
});

Deno.test("scylla updateIf: Increment reads, guards the read value and retries a lost race", async () => {
  const { client, log } = fakeClient([
    [{ stockQty: 5 }], // read
    [{ "[applied]": false, stockQty: 4 }], // someone else took one; $gte 2 still holds
    [{ stockQty: 4 }], // read again
    [{ "[applied]": true }],
  ]);
  const db = createScyllaAdapter(client);
  const out = await db.updateIf!("Product", "p1", { stockQty: { $gte: 2 } }, {
    stockQty: { __op: "Increment", amount: -2 },
  });
  assertEquals(out, { objectId: "p1", stockQty: 2 });
  assertEquals(log.map((s) => s.cql), [
    'SELECT "stockQty" FROM "Product" WHERE id = ?',
    'UPDATE "Product" SET "stockQty" = ?, "updatedAt" = ? WHERE id = ? IF "stockQty" >= ? AND "stockQty" = ?',
    'SELECT "stockQty" FROM "Product" WHERE id = ?',
    'UPDATE "Product" SET "stockQty" = ?, "updatedAt" = ? WHERE id = ? IF "stockQty" >= ? AND "stockQty" = ?',
  ]);
  assertEquals(stamped(log[1].params), [3, NOW, "p1", 2, 5]);
  assertEquals(stamped(log[3].params), [2, NOW, "p1", 2, 4]);
});

Deno.test("scylla updateIf: Increment whose condition no longer holds → null, no retry", async () => {
  const { client, log } = fakeClient([
    [{ stockQty: 2 }],
    [{ "[applied]": false, stockQty: 1 }],
  ]);
  const out = await createScyllaAdapter(client).updateIf!("Product", "p1", {
    stockQty: { $gte: 2 },
  }, { stockQty: { __op: "Increment", amount: -2 } });
  assertEquals(out, null);
  assertEquals(log.length, 2);
});

Deno.test("scylla updateIf: refuses what CQL cannot express safely", async () => {
  const db = createScyllaAdapter(fakeClient([]).client);
  await assertRejects(
    () => db.updateIf!("Post", "p", {}, { tags: { __op: "AddUnique", objects: ["a"] } }),
    Error,
    "AddUnique",
  );
  await assertRejects(
    () => db.updateIf!("Post; DROP TABLE x", "p", {}, { a: 1 }),
    Error,
    "not a valid CQL identifier",
  );
  await assertRejects(
    () => db.updateIf!("Post", "p", { a: { $regex: "x" } }, { a: 1 }),
    Error,
    "$regex",
  );
});

Deno.test("scylla: objectId is the id column, in queries, inserts and results", async () => {
  const { client, log } = fakeClient([
    [{ id: { toString: () => "u-1" }, name: "Ada" }],
    [],
    [{ "[applied]": true }],
  ]);
  const db = createScyllaAdapter(client);
  assertEquals(await db.findOne("Person", { where: { objectId: "u-1" } }), {
    objectId: "u-1",
    name: "Ada",
  });
  assertEquals(log[0].cql, 'SELECT * FROM "Person" WHERE id = ? LIMIT 1');
  await db.find("Person", { where: { name: "Ada", age: { $gte: 18 } }, limit: 10 });
  assertEquals(
    log[1].cql,
    'SELECT * FROM "Person" WHERE "name" = ? AND "age" >= ? LIMIT 10 ALLOW FILTERING',
  );
  const created = await db.insert("Person", { name: "Bob", skip: undefined } as never);
  assertEquals(typeof created.objectId, "string");
  assertEquals(log[2].cql, 'INSERT INTO "Person" (id, "name") VALUES (?, ?) IF NOT EXISTS');
  assertEquals(log[2].params, [created.objectId, "Bob"]);
});

Deno.test("scylla: a query CQL would answer wrong is refused with 102, and nothing runs", async () => {
  const { client, log } = fakeClient([]);
  const db = createScyllaAdapter(client);
  for (
    const where of [
      { a: null }, // `"a" = null` in a WHERE matches no row, without an error
      { a: { $exists: false } },
      { a: { $lt: null } },
      { a: { $in: ["x", null] } },
      { a: { $ne: 1 } },
      { $or: [{ a: 1 }] },
      { "a.b": 1 },
      { a: { $text: { $search: { $term: "x" } } } },
      { a: { $containedBy: ["x"] } },
      { a: { $geoIntersects: { $point: { __type: "GeoPoint", latitude: 1, longitude: 1 } } } },
    ]
  ) {
    const e = await assertRejects(() => db.find("T", { where }));
    assertEquals((e as { code?: number }).code, 102, JSON.stringify(where));
  }
  assertEquals(log, []);
});

Deno.test("scylla: an INSERT without rows in its answer, as the driver gives it, is not an error", async () => {
  const client = { execute: () => Promise.resolve({}) } as unknown as CqlClient;
  await createScyllaAdapter(client).insert(
    "_Join:users:_Role",
    { owningId: "r", relatedId: "u" } as never,
  );
});

Deno.test("scylla updateIf: a condition that also holds without the row looks for the row first", async () => {
  const gone = fakeClient([[]]);
  assertEquals(
    await createScyllaAdapter(gone.client).updateIf!("T", "x", { a: null }, { b: 1 }),
    null,
  );
  assertEquals(gone.log.map((s) => s.cql), ['SELECT "updatedAt" FROM "T" WHERE id = ?']);
  const { client, log } = fakeClient([[{ updatedAt: new Date() }], [{ "[applied]": true }]]);
  await createScyllaAdapter(client).updateIf!("T", "x", { a: null }, { b: 1 });
  assertEquals(
    log[1].cql,
    'UPDATE "T" SET "b" = ?, "updatedAt" = ? WHERE id = ? IF "a" = null AND "updatedAt" != null',
  );
});

Deno.test("scylla: the engine-auth facade boots on the Scylla adapter (it has updateIf)", () => {
  const db = createScyllaAdapter(fakeClient([]).client);
  // Before, a database adapter without updateIf made this constructor throw.
  new EngineAuthFacade(
    {
      issuer: "https://auth.example.test",
      clientId: "zenith",
      audience: "zenith",
      sessionKey: btoa(String.fromCharCode(...new Uint8Array(32))),
    },
    db as never,
    { feature: {} as never, log: () => {} },
  );
});

const { Tuple, Long } = cassandra.types;
const ISO = "2026-03-01T10:00:00.000Z";

Deno.test("scylla values: dates as timestamps, GeoPoints as tuples, both read back as with MongoDB", async () => {
  const { client, log } = fakeClient([
    [{ "[applied]": true }],
    [{
      id: "e1",
      createdAt: new Date(ISO),
      updatedAt: new Date(ISO),
      due: new Date(ISO),
      place: new Tuple(40.4, -3.7),
      owner: { __type: "Pointer", className: "_User", objectId: "u1" },
      seats: Long.fromNumber(12),
      note: null, // a column the row never set
    }],
  ]);
  const db = createScyllaAdapter(client);
  await db.insert("Event", {
    createdAt: ISO,
    updatedAt: ISO,
    due: { __type: "Date", iso: ISO },
    place: { __type: "GeoPoint", latitude: 40.4, longitude: -3.7 },
  } as never);
  const [, createdAt, updatedAt, due, place] = log[0].params as [
    unknown,
    Date,
    Date,
    Date,
    unknown,
  ];
  assertInstanceOf(createdAt, Date);
  assertEquals([createdAt, updatedAt, due].map((d) => d.toISOString()), [ISO, ISO, ISO]);
  assertInstanceOf(place, Tuple);
  assertEquals((place as InstanceType<typeof Tuple>).values(), [40.4, -3.7]);

  const read = await db.findOne("Event", { where: { objectId: "e1" } });
  assertEquals(read, {
    objectId: "e1",
    createdAt: ISO,
    updatedAt: ISO,
    due: new Date(ISO),
    place: { __type: "GeoPoint", latitude: 40.4, longitude: -3.7 },
    owner: { __type: "Pointer", className: "_User", objectId: "u1" },
    seats: 12,
  });
});

Deno.test("scylla values: a Parse Date in a where is a timestamp parameter", async () => {
  const { client, log } = fakeClient([[]]);
  await createScyllaAdapter(client).find("Event", {
    where: { due: { $lt: { __type: "Date", iso: ISO } } },
  });
  assertEquals(log[0].cql, 'SELECT * FROM "Event" WHERE "due" < ? ALLOW FILTERING');
  assertEquals((log[0].params[0] as Date).toISOString(), ISO);
});

Deno.test("scylla update: stamps updatedAt, never writes createdAt or the one it is given", async () => {
  const { client, log } = fakeClient([[]]);
  await createScyllaAdapter(client).update("Event", "e1", {
    title: "x",
    createdAt: "2000-01-01T00:00:00.000Z",
    updatedAt: "2000-01-01T00:00:00.000Z",
  });
  assertEquals(
    log[0].cql,
    'UPDATE "Event" SET "title" = ?, "updatedAt" = ? WHERE id = ? IF EXISTS',
  );
  const stamp = log[0].params[1] as Date;
  assertInstanceOf(stamp, Date);
  assert(Date.now() - stamp.getTime() < 5_000);
});

Deno.test("scylla relations: _Join collections map to a CQL table, one per (field, class)", () => {
  assertEquals(scyllaTable("_Join:users:_Role"), "_Join_5_users__Role");
  assertEquals(scyllaTable("Post"), "Post");
  // The length prefix keeps fields and classes with underscores apart.
  assert(scyllaTable("_Join:a__b:C") !== scyllaTable("_Join:a:b__C"));
});

Deno.test("scylla relations: the join table is created once; AddRelation and RemoveRelation write it", async () => {
  const { client, log } = fakeClient([[{ "[applied]": true }]]);
  const db = createScyllaAdapter(client);
  await db.update("Course", "c1", {
    students: {
      __op: "Batch",
      ops: [
        {
          __op: "AddRelation",
          objects: [{ __type: "Pointer", className: "Student", objectId: "s1" }],
        },
        {
          __op: "RemoveRelation",
          objects: [{ __type: "Pointer", className: "Student", objectId: "s2" }],
        },
      ],
    },
  });
  await db.find("_Join:students:Course", { where: { owningId: "c1" } });
  const join = '"_Join_8_students_Course"';
  assertEquals(log.map((s) => s.cql), [
    'UPDATE "Course" SET "students" = ?, "updatedAt" = ? WHERE id = ? IF EXISTS',
    `CREATE TABLE IF NOT EXISTS ${join} (id text PRIMARY KEY, "owningId" text, "relatedId" text)`,
    `CREATE INDEX IF NOT EXISTS ON ${join} ("owningId")`,
    `CREATE INDEX IF NOT EXISTS ON ${join} ("relatedId")`,
    `INSERT INTO ${join} (id, "owningId", "relatedId") VALUES (?, ?, ?)`,
    `DELETE FROM ${join} WHERE id = ?`,
    `SELECT * FROM ${join} WHERE "owningId" = ? ALLOW FILTERING`,
  ]);
  assertEquals(log[0].params[0], { __type: "Relation", className: "Student" });
  assertEquals(log[4].params, ['["c1","s1"]', "c1", "s1"]);
  assertEquals(log[5].params, ['["c1","s2"]']);
});

Deno.test("scylla relations: a join row inserted by the CRUD has one id per member", async () => {
  const { client, log } = fakeClient([]);
  const out = await createScyllaAdapter(client).insert("_Join:users:_Role", {
    owningId: "r1",
    relatedId: "u1",
  } as never);
  assertEquals(out.objectId, '["r1","u1"]');
  assertEquals(
    log.at(-1)!.cql,
    'INSERT INTO "_Join_5_users__Role" (id, "owningId", "relatedId") VALUES (?, ?, ?)',
  );
});

const at = (id: string, latitude: number, longitude: number) => ({
  id,
  place: new Tuple(latitude, longitude),
});

Deno.test("scylla geo: $nearSphere narrows to a band of latitudes, checks the distance and sorts", async () => {
  const madrid = { __type: "GeoPoint", latitude: 40.4168, longitude: -3.7038 };
  const { client, log } = fakeClient([[
    at("far", 41.0, 2.17), // Barcelona: ~500 km
    at("near", 40.45, -3.69), // ~4 km
    at("nearest", 40.417, -3.704),
  ]]);
  const out = await createScyllaAdapter(client).find("Shop", {
    where: { place: { $nearSphere: madrid, $maxDistanceInKilometers: 10 }, open: true },
    limit: 5,
  });
  assertEquals(out.map((o) => o.objectId), ["nearest", "near"]);
  assertEquals(
    log[0].cql,
    `SELECT * FROM "Shop" WHERE "open" = ? AND "place" >= ? AND "place" <= ? LIMIT ${
      MAX_SCAN + 1
    } ALLOW FILTERING`,
  );
  const [, lo, hi] = log[0].params as InstanceType<typeof Tuple>[];
  const deg = 10 / 6371 * 180 / Math.PI;
  assertEquals(lo.values(), [madrid.latitude - deg, -180]);
  assertEquals(hi.values(), [madrid.latitude + deg, 180]);
});

Deno.test("scylla geo: $within $box and $geoWithin ($polygon, $centerSphere)", async () => {
  const rows = () => [[at("in", 1, 1), at("out", 5, 5)]];
  const box = {
    $within: {
      $box: [
        { __type: "GeoPoint", latitude: 0, longitude: 0 },
        { __type: "GeoPoint", latitude: 2, longitude: 2 },
      ],
    },
  };
  const polygon = {
    $geoWithin: {
      $polygon: [[0, 0], [0, 3], [3, 3], [3, 0]].map(([la, lo]) => ({
        __type: "GeoPoint",
        latitude: la,
        longitude: lo,
      })),
    },
  };
  const sphere = {
    $geoWithin: { $centerSphere: [[1, 1], 0.01] }, // ~64 km around (lng 1, lat 1)
  };
  for (const cond of [box, polygon, sphere]) {
    const { client } = fakeClient(rows());
    const out = await createScyllaAdapter(client).find("Shop", { where: { place: cond } });
    assertEquals(out.map((o) => o.objectId), ["in"]);
  }
});

Deno.test("scylla geo: a malformed condition or a scan past the cap is a 102", async () => {
  const db = createScyllaAdapter(fakeClient([]).client);
  const err = await assertRejects(() =>
    db.find("Shop", { where: { place: { $within: { $box: [1] } } } })
  );
  assertEquals((err as { code?: number }).code, 102);
  const lone = await assertRejects(() =>
    db.find("Shop", { where: { place: { $maxDistance: 1 } } })
  );
  assertEquals((lone as { code?: number }).code, 102);

  const many = Array.from({ length: MAX_SCAN + 1 }, (_, i) => at(`s${i}`, 0, 0));
  const big = createScyllaAdapter(fakeClient([many]).client);
  const cap = await assertRejects(() =>
    big.find("Shop", {
      where: { place: { $nearSphere: { __type: "GeoPoint", latitude: 0, longitude: 0 } } },
    })
  );
  assertEquals((cap as { code?: number }).code, 102);
});

const ids = (rows: Array<{ objectId?: string }>) => rows.map((o) => o.objectId);

Deno.test("scylla order: every match is read, sorted in the adapter and cut after the sort", async () => {
  // The table's own order, as Scylla answers it: a LIMIT 2 in CQL would have kept d and a.
  const rows = () => [[
    { id: "d", score: 1, name: "z" },
    { id: "a", score: 5, name: "b" },
    { id: "c", name: "x" }, // no score
    { id: "b", score: 5, name: "a" },
    { id: "e", score: null, name: "y" },
  ]];
  const { client, log } = fakeClient(rows());
  const top = await createScyllaAdapter(client).find("Game", {
    where: { open: true },
    order: "-score,name",
    limit: 2,
  });
  assertEquals(ids(top), ["b", "a"]);
  assertEquals(
    log[0].cql,
    `SELECT * FROM "Game" WHERE "open" = ? LIMIT ${MAX_SCAN + 1} ALLOW FILTERING`,
  );
  const run = (query: Record<string, unknown>) =>
    createScyllaAdapter(fakeClient(rows()).client).find("Game", query);
  // Without a value first when ascending, last when descending; ties by objectId.
  assertEquals(ids(await run({ order: "score" })), ["c", "e", "d", "a", "b"]);
  assertEquals(ids(await run({ order: "-score" })), ["a", "b", "d", "c", "e"]);
  assertEquals(ids(await run({ order: "-objectId", limit: 1 })), ["e"]);
  assertEquals(ids(await run({ order: "score", skip: 2, limit: 2 })), ["d", "a"]);
  const one = await createScyllaAdapter(fakeClient(rows()).client).findOne("Game", {
    order: "name",
  });
  assertEquals(one?.objectId, "b");
});

Deno.test("scylla order: dates by time, createdAt too, and geo results by the order asked for", async () => {
  const day = (n: number) => new Date(Date.UTC(2026, 0, n));
  const rows = () => [[
    { id: "b", due: day(9), createdAt: day(1), place: new Tuple(0, 0) },
    { id: "a", due: day(10), createdAt: day(3), place: new Tuple(0, 0.1) },
    { id: "c", due: day(2), createdAt: day(2), place: new Tuple(0, 0.2) },
  ]];
  const run = (query: Record<string, unknown>) =>
    createScyllaAdapter(fakeClient(rows()).client).find("Task", query);
  assertEquals(ids(await run({ order: "due" })), ["c", "b", "a"]);
  assertEquals(ids(await run({ order: "-createdAt" })), ["a", "c", "b"]);
  const near = { place: { $nearSphere: { __type: "GeoPoint", latitude: 0, longitude: 0 } } };
  assertEquals(ids(await run({ where: near })), ["b", "a", "c"]);
  assertEquals(ids(await run({ where: near, order: "due" })), ["c", "b", "a"]);
  assertEquals(ids(await run({ where: near, skip: 1, limit: 1 })), ["a"]);
});

Deno.test("scylla skip: without an order it cuts the page; skip rows are read, not returned", async () => {
  const { client, log } = fakeClient([[{ id: "a" }, { id: "b" }, { id: "c" }]]);
  assertEquals(ids(await createScyllaAdapter(client).find("T", { skip: 1, limit: 2 })), ["b", "c"]);
  assertEquals(log[0].cql, 'SELECT * FROM "T" LIMIT 3');
  const all = fakeClient([[{ id: "a" }, { id: "b" }, { id: "c" }]]);
  assertEquals(ids(await createScyllaAdapter(all.client).find("T", { skip: 2 })), ["c"]);
  assertEquals(all.log[0].cql, `SELECT * FROM "T" LIMIT ${MAX_SCAN + 1}`);
});

Deno.test("scylla order and skip: past the cap they are refused (102), never answered in part", async () => {
  const many = () => [Array.from({ length: MAX_SCAN + 1 }, (_, i) => ({ id: `s${i}`, n: i }))];
  for (const query of [{ order: "n", limit: 1 }, { order: "-n" }, { skip: 5 }]) {
    const db = createScyllaAdapter(fakeClient(many()).client);
    const e = await assertRejects(() => db.find("T", query));
    assertEquals((e as { code?: number }).code, 102, JSON.stringify(query));
  }
  const { client, log } = fakeClient([]);
  const deep = await assertRejects(() =>
    createScyllaAdapter(client).find("T", { skip: MAX_SCAN, limit: 1 })
  );
  assertEquals((deep as { code?: number }).code, 102);
  assertEquals(log.length, 0, "refused before reading");
  // Exactly the cap is answered.
  const full = createScyllaAdapter(fakeClient([many()[0].slice(1)]).client);
  assertEquals(ids(await full.find("T", { order: "-n", limit: 1 })), [`s${MAX_SCAN}`]);
});

Deno.test("scylla reads: every page of the driver, not only the first one (5000 rows)", async () => {
  const pages: Record<string, { rows: unknown[]; pageState?: string }> = {
    first: { rows: [{ id: "a", n: 1 }], pageState: "p2" },
    p2: { rows: [{ id: "b", n: 9 }], pageState: "p3" },
    p3: { rows: [{ id: "c", n: 5 }] },
  };
  const client = {
    execute: (_cql: string, _params: unknown[], o: { pageState?: string }) =>
      Promise.resolve(pages[o.pageState ?? "first"]),
  } as unknown as CqlClient;
  const db = createScyllaAdapter(client);
  assertEquals(ids(await db.find("T", { order: "-n", limit: 1 })), ["b"]);
  assertEquals((await db.find("T", {})).length, 3);
});
