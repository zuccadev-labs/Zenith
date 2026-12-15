/**
 * Parse data parity against MongoDB: Dates stored as BSON dates and queried with `{__type: "Date"}`, timestamps as
 * dates answered as ISO strings, migration 002 over data written before it, GeoPoint queries on a 2dsphere index,
 * Relations in `_Join` collections with `$relatedTo` behind the ACL, `$select`/`$dontSelect`, dotted `include`, counts, aggregate/distinct and
 * DELETE /schemas. The CRUD, schema and db layers are the real ones; users are plain callers (no engine-auth).
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999
 */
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
