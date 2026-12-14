/**
 * Writes are checked against the field types a class declares, as Parse Server's SchemaController does: every Parse
 * type (String, Number, Boolean, Date, Object, Array, Pointer, Relation, GeoPoint, Polygon, File, Bytes, ACL) and
 * every operation (`Increment` only on Number, `Add`/`AddUnique`/`Remove` only on Array, relation operations only on
 * a Relation of the same class, `Delete` on anything). A mismatch is 111 with Parse's "schema mismatch" message; a
 * missing required field stays 142. Values already stored are not checked: an object with an old mismatched value
 * can still be read and have its other fields changed.
 */
import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { fakeDb } from "./_fake_db.ts";
import {
  parseTypeOf,
  SchemaManagementTrait,
  schemaMismatch,
} from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";

type Doc = Record<string, any>;

const ptr = (className: string, objectId = "x1") => ({ __type: "Pointer", className, objectId });
const date = { __type: "Date", iso: "2026-01-02T03:04:05.000Z" };
const geo = { __type: "GeoPoint", latitude: 40.4, longitude: -3.7 };
const polygon = { __type: "Polygon", coordinates: [[0, 0], [0, 1], [1, 1]] };
const file = { __type: "File", name: "a.png", url: "https://files.example/a.png" };
const bytes = { __type: "Bytes", base64: "aGk=" };
const relation = { __type: "Relation", className: "Tag" };

const FIELDS: Doc = {
  s: { type: "String" },
  n: { type: "Number" },
  b: { type: "Boolean" },
  d: { type: "Date" },
  o: { type: "Object" },
  a: { type: "Array" },
  p: { type: "Pointer", targetClass: "Author" },
  r: { type: "Relation", targetClass: "Tag" },
  g: { type: "GeoPoint" },
  poly: { type: "Polygon" },
  f: { type: "File" },
  by: { type: "Bytes" },
  perms: { type: "ACL" },
  custom: { type: "Vector" },
};

/** One value that fits each declared field. */
const GOOD: Doc = {
  s: "text",
  n: 3.5,
  b: false,
  d: date,
  o: { nested: [1, "x"] },
  a: [1, "two", { three: 3 }],
  p: ptr("Author"),
  r: relation,
  g: geo,
  poly: polygon,
  f: file,
  by: bytes,
  perms: { "*": { read: true } },
  custom: [0.1, 0.2],
};

/** For each field, a value of another type and the type Parse names in its message. */
const BAD: Array<[string, unknown, string, string]> = [
  ["s", 1, "String", "Number"],
  ["n", "1", "Number", "String"],
  ["b", "true", "Boolean", "String"],
  ["d", "2026-01-02", "Date", "String"],
  ["d", 1767323045000, "Date", "Number"],
  ["o", [1], "Object", "Array"],
  ["a", { x: 1 }, "Array", "Object"],
  ["p", ptr("Other"), "*Author", "*Other"],
  ["p", "x1", "*Author", "String"],
  ["r", { __type: "Relation", className: "Other" }, "relation<Tag>", "relation<Other>"],
  ["g", [40.4, -3.7], "GeoPoint", "Array"],
  ["poly", geo, "Polygon", "GeoPoint"],
  ["f", "a.png", "File", "String"],
  ["by", "aGk=", "Bytes", "String"],
  ["perms", "public", "ACL", "String"],
];

function setup(fields: Doc = FIELDS, rows: Record<string, Doc[]> = {}) {
  const base = fakeDb();
  for (const [c, list] of Object.entries(rows)) base.rows[c] = structuredClone(list);
  const db = {
    ...base,
    findOne: async (c: string, where: Record<string, unknown>) =>
      (await base.find(c, where))[0] ?? null,
    listClasses: async () => Object.keys(base.rows),
  };
  const { schema } = (SchemaManagementTrait as any).create({ traits: { db } });
  const before: Array<(o: Doc) => void> = [];
  const cloud = {
    runBeforeSave: async (_c: string, req: { object: Doc }) => before.forEach((f) => f(req.object)),
    runAfterSave: async () => {},
    runBeforeFind: async () => {},
    runAfterFind: async () => {},
  };
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  schema.registerSystemClass("Typed", {
    objectId: { type: "String" },
    createdAt: { type: "Date" },
    updatedAt: { type: "Date" },
    ACL: { type: "ACL" },
    ...fields,
  });
  return { db, schema, crud, before };
}

const MASTER = { master: true };

const rejected = async (p: () => Promise<unknown>) => {
  const e = await assertRejects(p, ZenithError);
  return [e.code, e.message];
};

Deno.test("parseTypeOf reads values and operations as Parse Server's getType", () => {
  const t = (v: unknown) => parseTypeOf(v);
  assertEquals(t("x"), { type: "String" });
  assertEquals(t(0), { type: "Number" });
  assertEquals(t(true), { type: "Boolean" });
  assertEquals(t(date), { type: "Date" });
  assertEquals(t(new Date()), { type: "Date" });
  assertEquals(t({ a: 1 }), { type: "Object" });
  assertEquals(t([]), { type: "Array" });
  assertEquals(t(ptr("A")), { type: "Pointer", targetClass: "A" });
  assertEquals(t(relation), { type: "Relation", targetClass: "Tag" });
  assertEquals(t(geo), { type: "GeoPoint" });
  assertEquals(t(polygon), { type: "Polygon" });
  assertEquals(t(file), { type: "File" });
  assertEquals(t(bytes), { type: "Bytes" });
  assertEquals(t(null), null);
  assertEquals(t(undefined), null);
  assertEquals(t({ __op: "Increment", amount: 1 }), { type: "Number" });
  assertEquals(t({ __op: "Delete" }), null);
  for (const op of ["Add", "AddUnique", "Remove"]) {
    assertEquals(t({ __op: op, objects: [1] }), { type: "Array" });
  }
  for (const op of ["AddRelation", "RemoveRelation"]) {
    assertEquals(t({ __op: op, objects: [ptr("Tag")] }), {
      type: "Relation",
      targetClass: "Tag",
    });
  }
  assertEquals(
    t({ __op: "Batch", ops: [{ __op: "AddRelation", objects: [ptr("Tag")] }] }),
    { type: "Relation", targetClass: "Tag" },
  );
});

Deno.test("parseTypeOf: a typed value without its parts, or an unknown __type or __op, is 111", () => {
  for (
    const v of [
      { __type: "Pointer", className: "A" },
      { __type: "Date" },
      { __type: "GeoPoint", latitude: 1 },
      { __type: "File" },
      { __type: "Bytes" },
      { __type: "Polygon" },
      { __type: "Whatever" },
      { __op: "Multiply", amount: 2 },
    ]
  ) {
    const e = assertThrows(() => parseTypeOf(v), ZenithError);
    assertEquals(e.code, 111, JSON.stringify(v));
  }
});

Deno.test("schemaMismatch: every Parse type takes its own values and refuses the others", () => {
  for (const [field, value] of Object.entries(GOOD)) {
    assertEquals(schemaMismatch("Typed", field, FIELDS[field], value), null, field);
    assertEquals(schemaMismatch("Typed", field, FIELDS[field], null), null, `${field}: null`);
  }
  for (const [field, value, expected, got] of BAD) {
    assertEquals(
      schemaMismatch("Typed", field, FIELDS[field], value),
      `schema mismatch for Typed.${field}; expected ${expected} but got ${got}`,
    );
  }
  // Unlike Parse, a Date field takes an ISO 8601 string with time and zone (how the Zenith SDK sends a Date).
  assertEquals(schemaMismatch("Typed", "d", FIELDS.d, "2026-01-02T03:04:05.000Z"), null);
  assertEquals(schemaMismatch("Typed", "d", FIELDS.d, "2026-01-02T03:04:05+01:00"), null);
  // Undeclared fields and types Parse does not know are not checked.
  assertEquals(schemaMismatch("Typed", "free", undefined, 1), null);
  assertEquals(schemaMismatch("Typed", "custom", FIELDS.custom, "anything"), null);
  // A Pointer or Relation without targetClass takes any class.
  assertEquals(schemaMismatch("Typed", "p", { type: "Pointer" }, ptr("Any")), null);
});

Deno.test("schemaMismatch: operations must fit the field type; Delete fits anything", () => {
  const inc = { __op: "Increment", amount: 1 };
  const add = { __op: "Add", objects: [1] };
  assertEquals(schemaMismatch("Typed", "n", FIELDS.n, inc), null);
  assertEquals(
    schemaMismatch("Typed", "s", FIELDS.s, inc),
    "schema mismatch for Typed.s; expected String but got Number",
  );
  for (const op of ["Add", "AddUnique", "Remove"]) {
    assertEquals(schemaMismatch("Typed", "a", FIELDS.a, { ...add, __op: op }), null);
    assertEquals(
      schemaMismatch("Typed", "n", FIELDS.n, { ...add, __op: op }),
      "schema mismatch for Typed.n; expected Number but got Array",
    );
  }
  for (const field of Object.keys(FIELDS)) {
    assertEquals(schemaMismatch("Typed", field, FIELDS[field], { __op: "Delete" }), null);
  }
  const addRel = (c: string) => ({ __op: "AddRelation", objects: [ptr(c)] });
  assertEquals(schemaMismatch("Typed", "r", FIELDS.r, addRel("Tag")), null);
  assertEquals(
    schemaMismatch("Typed", "r", FIELDS.r, addRel("Other")),
    "schema mismatch for Typed.r; expected relation<Tag> but got relation<Other>",
  );
  assertEquals(
    schemaMismatch("Typed", "a", FIELDS.a, addRel("Tag")),
    "schema mismatch for Typed.a; expected Array but got relation<Tag>",
  );
});

Deno.test("validate: a type mismatch is 111, a missing required field 142, only for the keys given", () => {
  const { schema } = setup({ ...FIELDS, must: { type: "String", required: true } });
  assertEquals(schema.validate("Typed", { ...GOOD, must: "x" }).valid, true);
  const bad = schema.validate("Typed", { must: "x", n: "1" });
  assertEquals([bad.valid, bad.code], [false, 111]);
  assertEquals(bad.errors, ["schema mismatch for Typed.n; expected Number but got String"]);
  const missing = schema.validate("Typed", { n: 1 });
  assertEquals([missing.valid, missing.code], [false, 142]);
  // A stored value outside `keys` is not checked.
  assertEquals(schema.validate("Typed", { must: "x", n: "old", s: "new" }, ["s"]).valid, true);
  // A class without a schema is not checked.
  assertEquals(schema.validate("Nope", { n: "1" }).valid, true);
});

Deno.test("CRUD create: each declared type is checked; a mismatch is 111 and nothing is stored", async () => {
  const { crud, db } = setup();
  const created = await crud.createObject("Typed", { ...GOOD, free: { any: "thing" } }, MASTER);
  assertEquals(created.n, 3.5);
  for (const [field, value, expected, got] of BAD) {
    assertEquals(
      await rejected(() => crud.createObject("Typed", { [field]: value }, MASTER)),
      [111, `schema mismatch for Typed.${field}; expected ${expected} but got ${got}`],
    );
  }
  assertEquals(db.rows.Typed.length, 1);
  // On create, operations are checked before they become values.
  assertEquals(
    await rejected(() =>
      crud.createObject("Typed", { s: { __op: "Increment", amount: 1 } }, MASTER)
    ),
    [111, "schema mismatch for Typed.s; expected String but got Number"],
  );
  assertEquals(
    (await crud.createObject("Typed", { n: { __op: "Increment", amount: 2 } }, MASTER)).n,
    2,
  );
});

Deno.test("CRUD update: operations are checked against the field type", async () => {
  const { crud } = setup(FIELDS, { Typed: [{ objectId: "t1", n: 1, a: [1], s: "x" }] });
  const upd = (body: Doc) => crud.updateObject("Typed", "t1", body, MASTER);
  assertEquals((await upd({ n: { __op: "Increment", amount: 2 } })).n, 3);
  assertEquals((await upd({ a: { __op: "Add", objects: [2] } })).a, [1, 2]);
  assertEquals(
    await rejected(() => upd({ a: { __op: "Increment", amount: 1 } })),
    [111, "schema mismatch for Typed.a; expected Array but got Number"],
  );
  for (const op of ["Add", "AddUnique", "Remove"]) {
    assertEquals(
      await rejected(() => upd({ n: { __op: op, objects: [1] } })),
      [111, "schema mismatch for Typed.n; expected Number but got Array"],
    );
  }
  assertEquals(
    await rejected(() => upd({ r: { __op: "AddRelation", objects: [ptr("Other")] } })),
    [111, "schema mismatch for Typed.r; expected relation<Tag> but got relation<Other>"],
  );
  assertEquals(
    await rejected(() => upd({ n: { __op: "Multiply", amount: 2 } })),
    [111, "unexpected op: Multiply"],
  );
  // Delete fits any type (the in-memory db stores the operation as is).
  await upd({ s: { __op: "Delete" } });
  assertEquals(
    await rejected(() => upd({ d: "yesterday" })),
    [111, "schema mismatch for Typed.d; expected Date but got String"],
  );
});

Deno.test("CRUD: an object stored with a mismatched value is still read and its other fields still saved", async () => {
  const { crud } = setup(FIELDS, { Typed: [{ objectId: "old", n: "seven", b: "yes" }] });
  const read = await crud.getObject("Typed", "old", {}, MASTER);
  assertEquals([read.n, read.b], ["seven", "yes"]);
  const saved = await crud.updateObject("Typed", "old", { s: "fine" }, MASTER);
  assertEquals([saved.s, saved.n], ["fine", "seven"]);
  // Writing the mismatched field itself is checked.
  assertEquals(
    (await rejected(() => crud.updateObject("Typed", "old", { n: "eight" }, MASTER)))[0],
    111,
  );
  assertEquals((await crud.updateObject("Typed", "old", { n: 8 }, MASTER)).n, 8);
});

Deno.test("CRUD: what a beforeSave trigger writes is checked too", async () => {
  const { crud, before } = setup(FIELDS, { Typed: [{ objectId: "t1", n: 1 }] });
  before.push((o) => {
    if (o.s === "break") o.n = "not a number";
  });
  assertEquals(
    await rejected(() => crud.createObject("Typed", { s: "break" }, MASTER)),
    [111, "schema mismatch for Typed.n; expected Number but got String"],
  );
  assertEquals(
    await rejected(() => crud.updateObject("Typed", "t1", { s: "break" }, MASTER)),
    [111, "schema mismatch for Typed.n; expected Number but got String"],
  );
  assertEquals((await crud.updateObject("Typed", "t1", { s: "ok" }, MASTER)).s, "ok");
});

Deno.test("_Role users and roles also take arrays of Pointers (security/roles.ts reads both forms)", () => {
  const { schema } = setup();
  const users = [ptr("_User")];
  assertEquals(schema.typeErrors("_Role", { users, roles: [ptr("_Role")] }), []);
  assertEquals(schema.typeErrors("_Role", { users: { __op: "AddUnique", objects: users } }), []);
  assertEquals(schema.typeErrors("_Role", { users: "ana" }), [
    "schema mismatch for _Role.users; expected relation<_User> but got String",
  ]);
  assertEquals(schema.typeErrors("_Role", { name: 1 }), [
    "schema mismatch for _Role.name; expected String but got Number",
  ]);
});
