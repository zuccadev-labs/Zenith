/**
 * One registry of classes: what Cloud Code defines with Zen.Cloud.defineSchema() appears in /schemas and the CRUD
 * knows it (closed to users unless its CLP opens it), with its defaults and required fields.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { fakeDb } from "./_fake_db.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import {
  applyFields,
  checkSchemaUpdate,
  defineSchema,
  getSchemaOptions,
} from "../../src/core/cloud-schema.ts";
import { ZenithError } from "../../src/core/errors.ts";

function setup() {
  const base = fakeDb();
  const db = {
    ...base,
    findOne: async (c: string, where: Record<string, unknown>) =>
      (await base.find(c, where))[0] ?? null,
    listClasses: async () => Object.keys(base.rows),
  };
  const { schema, "schema-routes": routes } = (SchemaManagementTrait as any).create({
    traits: { db },
  });
  const cloud = {
    runBeforeSave: async () => {},
    runAfterSave: async () => {},
    runBeforeFind: async () => {},
    runAfterFind: async () => {},
  };
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  const route = (m: string, p: string) => routes.find((r: any) => r.method === m && r.path === p);
  return { db, schema, crud, route };
}

const MASTER = { master: true };
const ANA = { user: { objectId: "ana", roles: [] } };

Deno.test("defineSchema: the class appears in /schemas, closed to users by default", async () => {
  defineSchema("PlgInvoice", {
    number: { type: "String", required: true },
    status: { type: "String", defaultValue: "draft" },
  });
  const { schema, route } = setup();
  const list = await (await route("GET", "/schemas").handler(new Request("http://x/schemas")))
    .json();
  const mine = list.results.find((s: any) => s.className === "PlgInvoice");
  assertEquals(mine.fields.number, { type: "String", required: true });
  assertEquals(mine.definedBy, "cloud");
  const one = await route("GET", "/schemas/:className").handler(
    new Request("http://x/schemas/PlgInvoice"),
  );
  assertEquals((await one.json()).fields.status.defaultValue, "draft");
  const resolved = await schema.resolve("PlgInvoice");
  assertEquals(resolved.clp.find, {});
  assertEquals(schema.checkCLP("PlgInvoice", "find", "ana", false), false);
});

Deno.test("defineSchema: the CRUD knows the class, with its CLP, defaults and required fields", async () => {
  defineSchema("PlgNote", {
    text: { type: "String", required: true },
    pinned: { type: "Boolean", defaultValue: false },
  }, { clp: { create: { requiresAuthentication: true }, get: { requiresAuthentication: true } } });
  defineSchema("PlgSecret", { v: { type: "String" } });
  const { crud } = setup();

  // Users: the CLP decides. Before, a class only Cloud Code defined did not exist for /classes.
  const created = await crud.createObject("PlgNote", { text: "hi" }, ANA);
  const note = await crud.getObject("PlgNote", created.objectId, {}, ANA);
  assertEquals([note.text, note.pinned], ["hi", false]);
  const err = await assertRejects(
    () => crud.createObject("PlgSecret", { v: "x" }, ANA),
    ZenithError,
  );
  assertEquals(err.code, 119);

  // The master key skips the CLP, not the definition.
  const missing = await assertRejects(
    () => crud.createObject("PlgNote", { pinned: true }, MASTER),
    ZenithError,
  );
  assertEquals(missing.code, 142);
  const m = await crud.createObject("PlgNote", { text: "x" }, MASTER);
  assertEquals((await crud.getObject("PlgNote", m.objectId, {}, MASTER)).pinned, false);
});

Deno.test("defineSchema: a column added through /schemas is kept; _SCHEMA takes precedence", async () => {
  defineSchema("PlgTag", { name: { type: "String" } }, { "x-database": "scylla" });
  assertEquals(getSchemaOptions("PlgTag"), { "x-database": "scylla" });
  const { schema } = setup();
  await schema.addColumn("PlgTag", "color", "String", { defaultValue: "red" });
  assertEquals(schema.getSchema("PlgTag").fields.color.defaultValue, "red");
  assertEquals((await schema.resolve("PlgTag")).fields.name, { type: "String" });
  assertEquals(schema.applyDefaults("PlgTag", {}), { color: "red" });
});

Deno.test("defineSchema: redefining a class with other fields warns", () => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...a: unknown[]) => void warnings.push(a.map(String).join(" "));
  try {
    defineSchema("PlgTwice", { a: { type: "String" } });
    defineSchema("PlgTwice", { a: { type: "String" } });
    assertEquals(warnings, []);
    defineSchema("PlgTwice", { b: { type: "Number", required: true } });
    assert(warnings[0].includes("PlgTwice"));
  } finally {
    console.warn = original;
  }
});

Deno.test("checkSchemaUpdate: an update may not clear a required field", () => {
  defineSchema("PlgReq", { name: { type: "String", required: true }, note: { type: "String" } });
  checkSchemaUpdate("PlgReq", { note: null });
  checkSchemaUpdate("PlgReq", { name: "other" });
  for (const bad of [{ name: null }, { name: undefined }, { name: { __op: "Delete" } }]) {
    assertThrows(() => checkSchemaUpdate("PlgReq", bad), ZenithError);
  }
  checkSchemaUpdate("NotRegistered", { name: null });
});

Deno.test("applyFields: a trait's own definition, without the global registry", () => {
  const fields = {
    qty: { type: "Number", defaultValue: 0 },
    sku: { type: "String", required: true },
  };
  assertEquals(applyFields("Local", fields, { sku: "a" }), { sku: "a", qty: 0 });
  assertThrows(() => applyFields("Local", fields, {}), ZenithError);
});
