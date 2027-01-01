/**
 * Parse data parity against MongoDB: Dates stored as BSON dates and queried with `{__type: "Date"}`, timestamps as
 * dates answered as ISO strings, migration 002 over data written before it, GeoPoint queries on a 2dsphere index,
 * Relations in `_Join` collections with `$relatedTo` behind the ACL, `$select`/`$dontSelect`, dotted `include`, counts, aggregate/distinct and
 * DELETE /schemas. The CRUD, schema and db layers are the real ones; users are plain callers (no engine-auth).
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999
 */
import { isMongo } from "./_mongo.ts";
import { assert, assertEquals, assertInstanceOf, assertRejects } from "@std/assert";
import { type Db, MongoClient, ObjectId } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { cloudStub } from "../unit/_query_db.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const ana = { user: { objectId: "u1", roles: [] } };
const ben = { user: { objectId: "u2", roles: [] } };
const master = { master: true };
const PUBLIC = { "*": { read: true }, u1: { read: true, write: true } };
const date = (iso: string) => ({ __type: "Date", iso });
const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });

async function withStack(
  fn: (s: { mdb: Db; db: any; schema: any; crud: any }) => Promise<void>,
) {
  const client = await new MongoClient(MONGO!).connect();
  const mdb = client.db(`zenith_parity_${Date.now()}_${Math.floor(Math.random() * 1e6)}`);
  try {
    const adapter = createMongoAdapter(mdb);
    const db = createDb(() => adapter as any);
    const { schema } = (SchemaManagementTrait as any).create({ traits: { db } });
    const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud: cloudStub() } });
    await fn({ mdb, db, schema, crud });
  } finally {
    await mdb.dropDatabase();
    await client.close();
  }
}

const test = (name: string, fn: Parameters<typeof withStack>[0]) =>
  Deno.test({
    name: `parse parity (mongo): ${name}`,
    ignore: !MONGO,
    sanitizeResources: false,
    sanitizeOps: false,
    fn: () => withStack(fn),
  });

const ids = (r: { results: any[] }) => r.results.map((x) => x.objectId).sort();

test("Dates are BSON dates, queried with {__type: Date}; timestamps answered as strings", async ({ mdb, schema, crud }) => {
  await schema.defineClass("Event", { due: { type: "Date" } });
  const mk = (iso: string) => crud.createObject("Event", { due: date(iso), ACL: PUBLIC }, ana);
  const a = await mk("2026-01-10T00:00:00.000Z");
  const b = await mk("2026-02-10T00:00:00.000Z");
  assertEquals(typeof a.createdAt, "string");

  const raw = await mdb.collection("Event").findOne({ _id: new ObjectId(a.objectId) });
  assertInstanceOf(raw!.createdAt, Date);
  assertInstanceOf(raw!.updatedAt, Date);
  assertInstanceOf(raw!.due, Date);

  const got = await crud.getObject("Event", a.objectId, {}, ben);
  assertEquals(got.due, date("2026-01-10T00:00:00.000Z"));
  assertEquals(got.createdAt, a.createdAt);

  const q = (where: unknown) => crud.listClass("Event", { where }, ben);
  assertEquals(ids(await q({ due: { $lt: date("2026-02-01T00:00:00.000Z") } })), [a.objectId]);
  assertEquals(ids(await q({ due: { $gte: date("2026-02-01T00:00:00.000Z") } })), [b.objectId]);
  assertEquals(ids(await q({ due: { $in: [date("2026-02-10T00:00:00.000Z")] } })), [b.objectId]);
  assertEquals(ids(await q({ due: date("2026-01-10T00:00:00.000Z") })), [a.objectId]);
  assertEquals(
    ids(await q({ createdAt: { $lte: date(new Date(Date.now() + 60_000).toISOString()) } })).length,
    2,
  );
  assertEquals(ids(await q({ createdAt: { $gt: date("2999-01-01T00:00:00.000Z") } })), []);

  const upd = await crud.updateObject("Event", a.objectId, {
    due: date("2027-01-01T00:00:00.000Z"),
  }, ana);
  assertEquals(typeof upd.updatedAt, "string");
  assertEquals(upd.due, date("2027-01-01T00:00:00.000Z"));
  const after = await mdb.collection("Event").findOne({ _id: new ObjectId(a.objectId) });
  assertInstanceOf(after!.updatedAt, Date);
  assertInstanceOf(after!.due, Date);
});

test("migration 002 turns data written before it into BSON dates and GeoJSON; reads are the same", async ({ mdb, db, schema, crud }) => {
  // Data of older versions of Zenith is only in MongoDB.
  if (!(await isMongo(mdb))) return;
  await schema.defineClass("Legacy", {});
  const old = {
    createdAt: "2025-05-05T05:05:05.005Z",
    updatedAt: "2025-05-06T05:05:05.005Z",
    due: date("2025-06-01T00:00:00.000Z"),
    place: { __type: "GeoPoint", latitude: 40.4, longitude: -3.7 },
    label: "not a date",
  };
  const { insertedId } = await mdb.collection("Legacy").insertOne({ ...old });
  const id = insertedId.toString();
  const before = await crud.getObject("Legacy", id, {}, master);

  await db.normalizeStoredValues();
  await db.normalizeStoredValues(); // idempotent
  const raw = await mdb.collection("Legacy").findOne({ _id: insertedId });
  assertInstanceOf(raw!.createdAt, Date);
  assertInstanceOf(raw!.updatedAt, Date);
  assertInstanceOf(raw!.due, Date);
  assertEquals(raw!.place, { type: "Point", coordinates: [-3.7, 40.4] });
  assertEquals(raw!.label, "not a date");

  const after = await crud.getObject("Legacy", id, {}, master);
  assertEquals(after, before);
  assertEquals(after.createdAt, old.createdAt);
  assertEquals(after.due, old.due);
  assertEquals(after.place, old.place);
});

test("GeoPoints: $nearSphere sorts by distance and creates its 2dsphere index; $within and count work", async ({ mdb, schema, crud }) => {
  await schema.defineClass("Place", { at: { type: "GeoPoint" } });
  const gp = (latitude: number, longitude: number) => ({ __type: "GeoPoint", latitude, longitude });
  const madrid = await crud.createObject("Place", {
    name: "Madrid",
    at: gp(40.4168, -3.7038),
    ACL: PUBLIC,
  }, ana);
  const toledo = await crud.createObject("Place", {
    name: "Toledo",
    at: gp(39.8628, -4.0273),
    ACL: PUBLIC,
  }, ana);
  const paris = await crud.createObject("Place", {
    name: "Paris",
    at: gp(48.8566, 2.3522),
    ACL: PUBLIC,
  }, ana);
  // The index the schema declared; dropped to see the query create it again.
  await mdb.collection("Place").dropIndexes();

  const near = await crud.listClass("Place", {
    where: { at: { $nearSphere: gp(40.0, -3.9), $maxDistanceInKilometers: 200 } },
  }, ben);
  assertEquals(near.results.map((r: any) => r.name), ["Toledo", "Madrid"]);
  assertEquals(near.results[0].at, gp(39.8628, -4.0273));
  const idx = await mdb.collection("Place").indexes();
  assert(idx.some((i) => i.key.at === "2dsphere"), "index created on demand");

  const all = await crud.listClass(
    "Place",
    { where: { at: { $nearSphere: gp(40.0, -3.9) } } },
    ben,
  );
  assertEquals(all.results.map((r: any) => r.objectId), [
    toledo.objectId,
    madrid.objectId,
    paris.objectId,
  ]);

  const box = await crud.listClass("Place", {
    where: { at: { $within: { $box: [gp(39, -5), gp(41, -3)] } } },
  }, ben);
  assertEquals(ids(box), [madrid.objectId, toledo.objectId].sort());

  const counted = await crud.listClass("Place", {
    where: { at: { $nearSphere: gp(40.0, -3.9), $maxDistanceInMiles: 125 } },
    count: "1",
    limit: "0",
  }, ben);
  assertEquals(counted.count, 2);
});

test("Relations in _Join collections; $relatedTo filters by the ACL of members and owner", async ({ mdb, schema, crud }) => {
  await schema.defineClass("Post", {});
  await schema.defineClass("Comment", {});
  const post = await crud.createObject("Post", { title: "p", ACL: PUBLIC }, ana);
  const secret = await crud.createObject("Post", { title: "secret" }, ana);
  const c1 = await crud.createObject("Comment", { text: "public", ACL: PUBLIC }, ana);
  const c2 = await crud.createObject("Comment", { text: "ana only" }, ana);
  await crud.updateObject("Post", post.objectId, {
    likes: {
      __op: "AddRelation",
      objects: [ptr("Comment", c1.objectId), ptr("Comment", c2.objectId)],
    },
  }, master);
  await crud.updateObject("Post", secret.objectId, {
    likes: { __op: "AddRelation", objects: [ptr("Comment", c1.objectId)] },
  }, ana);
  assertEquals(await mdb.collection("_Join:likes:Post").countDocuments(), 3);

  const rel = (owner: string) => ({
    where: { $relatedTo: { object: ptr("Post", owner), key: "likes" } },
  });
  assertEquals(
    ids(await crud.listClass("Comment", rel(post.objectId), ana)),
    [c1.objectId, c2.objectId].sort(),
  );
  assertEquals(ids(await crud.listClass("Comment", rel(post.objectId), ben)), [c1.objectId]);
  const hidden = await assertRejects(
    () => crud.listClass("Comment", rel(secret.objectId), ben),
    ZenithError,
  );
  assertEquals(hidden.code, 101);
  assertEquals((await crud.getObject("Post", post.objectId, {}, ben)).likes, {
    __type: "Relation",
    className: "Comment",
  });

  await crud.updateObject("Post", post.objectId, {
    likes: { __op: "RemoveRelation", objects: [ptr("Comment", c1.objectId)] },
  }, ana);
  assertEquals(ids(await crud.listClass("Comment", rel(post.objectId), ana)), [c2.objectId]);
});

test("$select / $dontSelect: key values of the objects the caller may read, Dates and Pointers too", async ({ schema, crud }) => {
  await schema.defineClass("Team", { founded: { type: "Date" } });
  await schema.defineClass("Fan", { since: { type: "Date" } });
  await schema.defineClass("Coach", {});
  const coach = await crud.createObject("Coach", { name: "c", ACL: PUBLIC }, ana);
  await crud.createObject("Team", {
    city: "Bogota",
    founded: date("1990-01-01T00:00:00.000Z"),
    coach: ptr("Coach", coach.objectId),
    ACL: PUBLIC,
  }, ana);
  await crud.createObject("Team", { city: "Lima", founded: date("2000-01-01T00:00:00.000Z") }, ana);
  const f1 = await crud.createObject("Fan", {
    hometown: "Bogota",
    since: date("1990-01-01T00:00:00.000Z"),
    coach: ptr("Coach", coach.objectId),
    ACL: PUBLIC,
  }, ana);
  const f2 = await crud.createObject("Fan", {
    hometown: "Lima",
    since: date("2000-01-01T00:00:00.000Z"),
    ACL: PUBLIC,
  }, ana);
  const f3 = await crud.createObject("Fan", { hometown: "Cali", ACL: PUBLIC }, ana);

  const sel = (field: string, key: string, op = "$select", where: unknown = {}) => ({
    where: { [field]: { [op]: { query: { className: "Team", where }, key } } },
  });
  const q = (query: unknown, caller: unknown) => crud.listClass("Fan", query, caller);
  assertEquals(ids(await q(sel("hometown", "city"), ana)), [f1.objectId, f2.objectId].sort());
  assertEquals(ids(await q(sel("hometown", "city"), ben)), [f1.objectId], "Lima is ana's only");
  assertEquals(ids(await q(sel("hometown", "city", "$select", { city: "Lima" }), ben)), []);
  assertEquals(ids(await q(sel("hometown", "city", "$dontSelect"), ana)), [f3.objectId]);
  assertEquals(
    ids(await q(sel("hometown", "city", "$dontSelect"), ben)),
    [f2.objectId, f3.objectId].sort(),
    "a hidden Team excludes nothing",
  );
  assertEquals(ids(await q(sel("since", "founded"), ana)), [f1.objectId, f2.objectId].sort());
  assertEquals(ids(await q(sel("coach", "coach"), ben)), [f1.objectId]);
  const err = await assertRejects(
    () => q({ where: { hometown: { $select: { query: { className: "Team" } } } } }, ben),
    ZenithError,
  );
  assertEquals(err.code, 102);
});

test("include with dotted paths and arrays; count by the database", async ({ schema, crud }) => {
  for (const c of ["Author", "Post", "Shelf"]) await schema.defineClass(c, {});
  const a = await crud.createObject("Author", { name: "Ana", ACL: PUBLIC }, ana);
  const p1 = await crud.createObject("Post", {
    title: "one",
    author: ptr("Author", a.objectId),
    ACL: PUBLIC,
  }, ana);
  const p2 = await crud.createObject(
    "Post",
    { title: "mine", author: ptr("Author", a.objectId) },
    ana,
  );
  await crud.createObject("Shelf", {
    posts: [ptr("Post", p1.objectId), ptr("Post", p2.objectId)],
    ACL: PUBLIC,
  }, ana);
  const [shelf] = (await crud.listClass("Shelf", { include: "posts.author" }, ben)).results;
  assertEquals(shelf.posts[0].author.name, "Ana");
  assertEquals(shelf.posts[1], ptr("Post", p2.objectId), "ben cannot read p2");

  const counted = await crud.listClass("Post", { count: "1", limit: "0" }, ben);
  assertEquals(counted, { results: [], count: 1 });
});

test("aggregate and distinct, master key only", async ({ schema, crud }) => {
  await schema.defineClass("Score", {});
  for (const [player, points] of [["a", 1], ["a", 2], ["b", 5]] as const) {
    await crud.createObject("Score", { player, points, ACL: PUBLIC }, ana);
  }
  const d = await crud.aggregate("Score", { distinct: "player" }, master);
  assertEquals(d.results.sort(), ["a", "b"]);
  const g = await crud.aggregate("Score", {
    pipeline: JSON.stringify([
      { match: { points: { $gt: 1 } } },
      { group: { objectId: "$player", total: { $sum: "$points" } } },
      { sort: { objectId: 1 } },
    ]),
  }, master);
  assertEquals(g.results, [{ objectId: "a", total: 2 }, { objectId: "b", total: 5 }]);
  await assertRejects(() => crud.aggregate("Score", { distinct: "player" }, ana), ZenithError);
  await assertRejects(
    () => crud.aggregate("Score", { pipeline: [{ $out: "Copy" }] }, master),
    ZenithError,
  );
});

test("DELETE /schemas: 255 with objects; an empty class leaves _SCHEMA and its collection", async ({ mdb, schema, crud }) => {
  await schema.defineClass("Temp", {});
  const o = await crud.createObject("Temp", { x: 1, ACL: PUBLIC }, ana);
  const e = await assertRejects(() => schema.deleteClass("Temp"), ZenithError);
  assertEquals(e.code, 255);
  await crud.deleteObject("Temp", o.objectId, ana);
  assertEquals(await schema.deleteClass("Temp"), {});
  assertEquals(await mdb.collection("_SCHEMA").countDocuments({ className: "Temp" }), 0);
  const names = (await mdb.listCollections().toArray()).map((c) => c.name);
  assert(!names.includes("Temp"));
});

test("AddRelation through db (traits) uses _Join too; migration 002 moves ones stored as the operation", async ({ mdb, db }) => {
  const deal = await db.create("Deal", { title: "d" });
  await db.update("Deal", deal.objectId, {
    contacts: { __op: "AddRelation", objects: [ptr("Contact", "c1")] },
  });
  assertEquals((await db.read("Deal", deal.objectId)).contacts, {
    __type: "Relation",
    className: "Contact",
  });
  assertEquals(await mdb.collection("_Join:contacts:Deal").countDocuments(), 1);

  // As the CRM left it before: the operation stored as the value.
  const { insertedId } = await mdb.collection("Deal").insertOne({
    contacts: { __op: "AddRelation", objects: [ptr("Contact", "c2"), ptr("Contact", "c3")] },
  });
  await db.normalizeStoredValues();
  const raw = await mdb.collection("Deal").findOne({ _id: insertedId });
  assertEquals(raw!.contacts, { __type: "Relation", className: "Contact" });
  assertEquals(
    (await mdb.collection("_Join:contacts:Deal").find({ owningId: insertedId.toString() })
      .toArray())
      .map((r) => r.relatedId).sort(),
    ["c2", "c3"],
  );
});

test("field types: writes are checked against the schema (111); stored mismatches stay readable", async ({ mdb, schema, crud }) => {
  await schema.defineClass("Typed", {
    n: { type: "Number" },
    a: { type: "Array" },
    d: { type: "Date" },
    g: { type: "GeoPoint" },
    p: { type: "Pointer", targetClass: "_User" },
    s: { type: "String" },
  });
  const code = async (p: Promise<unknown>) =>
    (await assertRejects(() => p, ZenithError) as ZenithError).code;
  const geo = { __type: "GeoPoint", latitude: 40.4, longitude: -3.7 };
  const t = await crud.createObject("Typed", {
    n: 1,
    a: ["x"],
    d: date("2026-01-10T00:00:00.000Z"),
    g: geo,
    p: ptr("_User", "u1"),
    ACL: PUBLIC,
  }, ana);
  // Stored values read back as Date and GeoJSON still pass when the object is saved again.
  const upd = await crud.updateObject("Typed", t.objectId, {
    n: { __op: "Increment", amount: 2 },
    a: { __op: "AddUnique", objects: ["y"] },
  }, ana);
  assertEquals([upd.n, upd.a, upd.g], [3, ["x", "y"], geo]);
  assertEquals(await code(crud.updateObject("Typed", t.objectId, { n: "4" }, ana)), 111);
  assertEquals(
    await code(
      crud.updateObject("Typed", t.objectId, { a: { __op: "Increment", amount: 1 } }, ana),
    ),
    111,
  );
  assertEquals(
    await code(crud.createObject("Typed", { p: ptr("Other", "x"), ACL: PUBLIC }, ana)),
    111,
  );
  assertEquals(await code(crud.createObject("Typed", { g: [40.4, -3.7], ACL: PUBLIC }, ana)), 111);
  assertEquals((await crud.getObject("Typed", t.objectId, {}, ben)).n, 3);

  // A row written before the check, with a mismatched value: read, and its other fields saved.
  const { insertedId } = await mdb.collection("Typed").insertOne({
    n: "seven",
    _acl: { "*": { r: true }, u1: { r: true, w: true } },
    _rperm: ["*", "u1"],
    _wperm: ["u1"],
    createdAt: new Date(),
    updatedAt: new Date(),
  } as any);
  const id = insertedId.toString();
  assertEquals((await crud.getObject("Typed", id, {}, master)).n, "seven");
  assertEquals((await crud.updateObject("Typed", id, { s: "ok" }, master)).n, "seven");
  assertEquals(await code(crud.updateObject("Typed", id, { n: "eight" }, master)), 111);
});

// The answers below were compared with a Parse Server 9.11.0 on the same data.
const code = async (p: Promise<unknown>): Promise<unknown> => {
  const e = await assertRejects(() => p, ZenithError);
  return [e.code, e.httpStatus];
};
const term = ($term: string, more = {}) => ({ $text: { $search: { $term, ...more } } });
const names = (r: { results: any[] }) => r.results.map((x) => x.name);

test("$containedBy: no value outside the list, with the other conditions of the field", async ({ schema, crud }) => {
  await schema.defineClass("Box", {
    name: { type: "String" },
    tags: { type: "Array" },
    days: { type: "Array" },
    who: { type: "Array" },
  });
  const d = (n: number) => date(`2026-01-0${n}T00:00:00.000Z`);
  for (
    const row of [
      { name: "ab", tags: ["a", "b"], days: [d(1)], who: [ptr("T", "x1"), ptr("T", "x2")] },
      { name: "a", tags: ["a"], who: [ptr("T", "x1")] },
      { name: "ac", tags: ["a", "c"] },
      { name: "empty", tags: [] },
      { name: "none" },
    ]
  ) await crud.createObject("Box", { ...row, ACL: PUBLIC }, ana);
  await crud.createObject("Box", { name: "hidden", tags: ["a"], ACL: { u2: { read: true } } }, ben);
  const find = async (where: unknown) =>
    names(await crud.listClass("Box", { where, order: "createdAt" }, ana));
  assertEquals(await find({ tags: { $containedBy: ["a", "b"] } }), ["ab", "a", "empty", "none"]);
  assertEquals(await find({ tags: { $containedBy: ["a", "b"], $all: ["b"] } }), ["ab"]);
  assertEquals(await find({ tags: { $containedBy: [], $exists: true } }), ["empty"]);
  assertEquals(await find({ days: { $exists: true, $containedBy: [d(1), d(2)] } }), ["ab"]);
  assertEquals(await find({ days: { $exists: true, $containedBy: [d(2)] } }), []);
  assertEquals(await find({ who: { $exists: true, $containedBy: [ptr("T", "x1")] } }), ["a"]);
  assertEquals(
    await find({ $nor: [{ name: "a" }], tags: { $containedBy: ["a"], $ne: [] } }),
    ["none"],
  );
  const counted = await crud.listClass("Box", {
    where: { tags: { $containedBy: ["a", "b"] } },
    count: 1,
    limit: 0,
  }, ana);
  assertEquals(counted.count, 4);
  for (const who of [ana, master]) {
    assertEquals(
      await code(crud.listClass("Box", { where: { tags: { $containedBy: "a" } } }, who)),
      [107, 400],
    );
  }
  assertEquals(
    await code(crud.listClass("Box", { where: { tags: { $containedBy: [{ $gt: 1 }] } } }, ana)),
    [102, 400],
  );
});

test("$geoIntersects: a Polygon is GeoJSON, also the ones from before migration 004", async ({ mdb, db, schema, crud }) => {
  await schema.defineClass("Zone", { name: { type: "String" }, area: { type: "Polygon" } });
  const square = (a: number, b: number) => ({
    __type: "Polygon",
    coordinates: [[a, a], [a, b], [b, b], [b, a]],
  });
  const shut = (a: number, b: number) => ({
    __type: "Polygon",
    coordinates: [[a, a], [a, b], [b, b], [b, a], [a, a]],
  });
  const point = (latitude: number, longitude: number) => ({
    $geoIntersects: { $point: { __type: "GeoPoint", latitude, longitude } },
  });
  const one = await crud.createObject("Zone", { name: "1", area: square(0, 10), ACL: PUBLIC }, ana);
  await crud.createObject("Zone", { name: "2", area: square(5, 15), ACL: PUBLIC }, ana);
  await crud.createObject("Zone", { name: "3", ACL: PUBLIC }, ana);
  const raw = await mdb.collection("Zone").findOne({ name: "1" });
  assertEquals(raw!.area, {
    __type: "Polygon",
    type: "Polygon",
    coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]],
  });
  assertEquals((await crud.getObject("Zone", one.objectId, {}, ana)).area, shut(0, 10));

  const old = { name: "old", area: square(20, 30), ACL: { "*": { r: true } } };
  await mdb.collection("Zone").insertMany([old, {
    name: "broken",
    area: { __type: "Polygon", coordinates: [[1, 1]] },
  }]);
  const find = async (lat: number, lng: number) =>
    names(await crud.listClass("Zone", { where: { area: point(lat, lng) }, order: "name" }, ana));
  assertEquals(await find(25, 25), []);
  await db.normalizeStoredValues();
  await db.normalizeStoredValues(); // idempotent
  assertEquals(await find(25, 25), ["old"]);
  assertEquals((await mdb.collection("Zone").findOne({ name: "broken" }))!.area.type, undefined);
  // GeoJSON of the app's own is not a Parse Polygon.
  await schema.defineClass("Shape", { geo: { type: "Object" } });
  const geo = { type: "Polygon", coordinates: [[[1, 2], [3, 4], [5, 6], [1, 2]]] };
  const shape = await crud.createObject("Shape", { geo, ACL: PUBLIC }, ana);
  assertEquals((await crud.getObject("Shape", shape.objectId, {}, ana)).geo, geo);
  assertEquals(await find(7, 7), ["1", "2"]);
  assertEquals(await find(50, 50), []);
  // Latitude and longitude are not swapped.
  await crud.createObject("Zone", {
    name: "tall",
    area: { __type: "Polygon", coordinates: [[40, 100], [40, 101], [60, 101], [60, 100]] },
    ACL: PUBLIC,
  }, ana);
  assertEquals(await find(55, 100.5), ["tall"]);

  for (
    const bad of [{}, { $point: [1, 2] }, {
      $point: { __type: "GeoPoint", latitude: 100, longitude: 0 },
    }]
  ) {
    assertEquals(
      await code(crud.listClass("Zone", { where: { area: { $geoIntersects: bad } } }, ana)),
      [107, 400],
    );
  }
  for (const coordinates of [[[0, 0], [1, 1]], [[0, 0], [95, 0], [0, 1]], "x"]) {
    assertEquals(
      await code(
        crud.createObject("Zone", { area: { __type: "Polygon", coordinates }, ACL: PUBLIC }, ana),
      ),
      [111, 400],
    );
  }
  // With its own index, a polygon whose sides cross is refused, not a 500.
  await mdb.collection("Zone").deleteOne({ name: "broken" });
  await db.createIndex("Zone", { area: "2dsphere" });
  assertEquals(
    await code(crud.createObject("Zone", {
      area: { __type: "Polygon", coordinates: [[0, 0], [10, 10], [0, 10], [10, 0]] },
      ACL: PUBLIC,
    }, ana)),
    [111, 400],
  );
});

test("$text: makes its index, scores, and says what it cannot do", async ({ mdb, db, schema, crud }) => {
  await schema.defineClass("Page", {
    name: { type: "String" },
    title: { type: "String" },
    body: { type: "String" },
    n: { type: "Number" },
    at: { type: "GeoPoint" },
  });
  for (
    const row of [
      { name: "bike", title: "Red bicycle", body: "coffee", n: 0 },
      { name: "table", title: "Café table", n: 1 },
      { name: "pot", title: "Coffee pot", n: 2 },
      { name: "chair", title: "cafe chair", n: 3 },
    ]
  ) await crud.createObject("Page", { ...row, ACL: PUBLIC }, ana);
  await crud.createObject(
    "Page",
    { name: "mine", title: "cafe", ACL: { u2: { read: true } } },
    ben,
  );
  const list = (query: Record<string, unknown>, who: unknown = ana) =>
    crud.listClass("Page", { order: "name", ...query }, who);
  const find = async (where: unknown) => names(await list({ where }));

  // Several at once, on two fields: one of them has its index, and the other is told.
  const race = await Promise.allSettled(
    [1, 2, 3].flatMap(() => [
      list({ where: { title: term("bicycles") } }),
      list({ where: { title: term("bicycles") } }, master),
    ]),
  );
  for (const r of race) {
    assertEquals(r.status === "fulfilled" ? names(r.value) : r.reason, ["bike"]);
  }
  assertEquals((await db.listIndexes("Page")).map((i: any) => i.name).includes("title_text"), true);

  // PostgreSQL's search tells "café" from "cafe" and scores another way (docs/users/77-postgresql.md).
  if (!(await isMongo(mdb))) return;
  assertEquals(await find({ title: term("cafe") }), ["chair", "table"], "ben's is not told");
  assertEquals(await find({ title: term("café", { $diacriticSensitive: true }) }), ["table"]);
  assertEquals(await find({ title: term("coffee", { $caseSensitive: true }) }), []);
  assertEquals(await find({ title: term("bicycles", { $language: "none" }) }), []);
  assertEquals(await find({ title: { ...term("cafe"), $regex: "^cafe" } }), ["chair"]);
  assertEquals(await find({ $and: [{ title: term("cafe") }, { n: { $gt: 1 } }] }), ["chair"]);
  const counted = await list({ where: { title: term("cafe") }, count: 1, limit: 1 });
  assertEquals([counted.count, counted.results.length], [2, 1]);

  const best = await list({
    where: { title: term("coffee cafe pot") },
    keys: "$score,name",
    order: "$score,name",
  });
  assertEquals(best.results.map((x: any) => [x.name, x.score, x.title]), [
    ["pot", 1.5, undefined],
    ["chair", 0.75, undefined],
    ["table", 0.75, undefined],
  ]);
  assertEquals("score" in (await list({ where: { title: term("pot") } })).results[0], false);
  // In a subquery, a distinct and a pipeline too.
  const same = {
    $select: { query: { className: "Page", where: { title: term("pot") } }, key: "n" },
  };
  assertEquals(await find({ n: same }), ["pot"]);
  const agg = (q: unknown) => crud.aggregate("Page", q, master);
  assertEquals(
    (await agg({ distinct: "name", where: JSON.stringify({ title: term("pot") }) })).results,
    ["pot"],
  );
  assertEquals(
    (await agg({ pipeline: JSON.stringify([{ $match: { title: term("pot") } }]) })).results.length,
    1,
  );

  const near = { __type: "GeoPoint", latitude: 1, longitude: 1 };
  for (
    const where of [
      { body: term("coffee") }, // the index is of another field
      { title: term("a"), body: term("b") },
      { $or: [{ title: term("cafe") }, { body: "x" }] },
      { $nor: [{ title: term("cafe") }] },
      { title: term("cafe"), at: { $nearSphere: near } },
      { title: term("x", { $language: "klingon" }) },
      { title: term("x".repeat(1001)) },
      { nope: term("x") },
      { n: term("x") },
    ]
  ) assertEquals(await code(list({ where })), [102, 400], JSON.stringify(where).slice(0, 80));
  for (const more of [{ order: "$score" }, { keys: "$score" }]) {
    assertEquals(await code(list({ where: { n: 1 }, ...more })), [102, 400]);
  }
  for (
    const $text of [{}, { $search: "x" }, { $search: { $term: 1 } }, {
      $search: { $term: "x", $language: 1 },
    }, { $search: { $term: "x", $caseSensitive: "y" } }]
  ) {
    for (const who of [ana, master]) {
      assertEquals(await code(list({ where: { title: { $text } } }, who)), [107, 400]);
    }
  }
  await mdb.collection("Page").dropIndex("title_text");
  await db.createIndex("Page", { title: "text", body: "text" }, { name: "words" });
  assertEquals(await find({ body: term("coffee") }), ["bike", "pot"], "the index has both fields");
});

test("$text: never on a field the caller may not read, nor with an index read-only access makes", async ({ db, schema, crud }) => {
  const readOnly = { master: true, readOnly: true };
  const open = Object.fromEntries(
    ["find", "count", "get", "create", "update", "delete"].map((op) => [op, { "*": true }]),
  );
  const fields = {
    title: { type: "String" },
    notes: { type: "String" },
    extra: { type: "Object" },
  };
  await schema.defineClass("Client", fields, {
    clp: { ...open, protectedFields: { "*": ["notes"] } },
  });
  await crud.createObject("Client", { title: "Acme", notes: "bankrupt", ACL: PUBLIC }, master);
  const list = (where: unknown, who: unknown = ana) =>
    crud.listClass("Client", { where }, who).then((r: any) => r.results.length);
  assertEquals(await code(list({ title: term("acme") }, readOnly)), [102, 400]);
  assertEquals((await db.listIndexes("Client")).length, 1, "nothing was made");
  assertEquals(await code(list({ notes: term("bankrupt") })), [119, 403]);
  assertEquals((await db.listIndexes("Client")).length, 1);
  assertEquals(await list({ title: term("acme") }), 1);

  // An index with the hidden field too: matching through the other would tell it.
  const reindex = async (spec: Record<string, "text">) => {
    const text = (await db.listIndexes("Client")).find((i: any) =>
      Object.values(i.fields).includes("text")
    );
    await db.dropIndex("Client", text.name);
    await db.createIndex("Client", spec, { name: "words" });
  };
  await reindex({ title: "text", notes: "text" });
  assertEquals(await code(list({ title: term("bankrupt") })), [119, 403]);
  assertEquals(await list({ title: term("bankrupt") }, master), 1);
  assertEquals(await list({ title: term("bankrupt") }, readOnly), 1);
  await reindex({ "$**": "text" });
  for (const who of [ana, readOnly]) {
    assertEquals(await code(list({ title: term("bankrupt") }, who)), [119, 403]);
  }
  assertEquals(await list({ title: term("bankrupt") }, master), 1);
  await reindex({ title: "text", "extra.token": "text" });
  assertEquals(await code(list({ title: term("acme") }, readOnly)), [119, 403]);
  // Without the CLP's permission there is no search, and no index.
  await schema.defineClass("Closed", fields, { clp: { ...open, find: {} } });
  assertEquals(await code(crud.listClass("Closed", { where: { title: term("x") } }, ana)), [
    119,
    403,
  ]);
  assertEquals((await db.listIndexes("Closed")).length <= 1, true);
});
