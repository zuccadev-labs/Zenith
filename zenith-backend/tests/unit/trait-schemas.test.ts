/**
 * The classes engine traits keep their data in (defineTraitSchema, traits/schema/schema.trait.ts): they appear in
 * /schemas as `trait:<name>`, closed through /classes unless the trait opens them, and a class with two owners
 * (two traits, or a trait and Cloud Code or a plugin) stops the boot. Before, the traits called a
 * `cloud.defineSchema` that does not exist, so none of this happened.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { fakeDb } from "./_fake_db.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { NotificationsTrait } from "../../src/traits/notifications/notifications.trait.ts";
import { defineSchema, SchemaConflictError, traitClassOwner } from "../../src/core/cloud-schema.ts";
import { defineTraitClasses } from "../../src/core/trait-utils.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { selectTraits } from "../../src/mod.ts";
import { composeZenith } from "../../src/core/compose.ts";
import type { ZenithConfig } from "../../src/core/types.ts";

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
  crud.configure({ allowClientClassCreation: true });
  const route = (m: string, p: string) => routes.find((r: any) => r.method === m && r.path === p);
  return { db, schema, crud, route };
}

const ANA = { user: { objectId: "ana", roles: [] } };
const MASTER = { master: true };

Deno.test("a trait's classes appear in /schemas as trait:<name>, closed to users", async () => {
  const { db, schema, crud, route } = setup();
  (NotificationsTrait as any).create({ traits: { db, schema } });

  const list = await (await route("GET", "/schemas").handler(new Request("http://x/schemas")))
    .json();
  const notification = list.results.find((s: any) => s.className === "Notification");
  assertEquals(notification.definedBy, "trait:ZenithNotifications");
  assertEquals(notification.clp.find, {});
  assertEquals(schema.checkCLP("Notification", "find", "ana", false), false);
  assertEquals(traitClassOwner("Notification"), "ZenithNotifications");

  // Through /classes: a user cannot read it nor, with allowClientClassCreation, adopt it with an open CLP.
  const read = await assertRejects(() => crud.listClass("Notification", {}, ANA), ZenithError);
  assertEquals(read.code, 119);
  const create = await assertRejects(
    () => crud.createObject("Notification", { title: "x" }, ANA),
    ZenithError,
  );
  assertEquals(create.code, 119);
  // The master key still reaches it.
  assert(Array.isArray(await (await crud.listClass("Notification", {}, MASTER)).results));
});

Deno.test("a trait opens its class with options.clp; { fields, options } and plain fields both work", async () => {
  const { schema } = setup();
  defineTraitClasses({ traits: { schema } }, "TestOpenTrait", {
    TstOpenBoard: {
      fields: { title: { type: "String", required: true } },
      options: { clp: { find: { requiresAuthentication: true } } },
    },
    TstPlainBoard: { fields: { type: "Array" }, title: { type: "String" } },
  });
  assertEquals(schema.checkCLP("TstOpenBoard", "find", "ana", false), true);
  assertEquals(schema.checkCLP("TstOpenBoard", "create", "ana", false), false);
  assertEquals(schema.getSchema("TstOpenBoard").fields.title.required, true);
  // A class with a field called "fields" is a plain field map.
  assertEquals(schema.getSchema("TstPlainBoard").fields.fields, { type: "Array" });
});

Deno.test("two traits defining one class stop the boot; the same trait again (another app) does not", () => {
  const { schema } = setup();
  schema.defineTraitSchema("TraitA", "TstShared", { a: { type: "String" } });
  schema.defineTraitSchema("TraitA", "TstShared", { a: { type: "String" } });
  const { schema: other } = setup();
  other.defineTraitSchema("TraitA", "TstShared", { a: { type: "String" } });
  assertThrows(
    () => schema.defineTraitSchema("TraitB", "TstShared", { b: { type: "String" } }),
    SchemaConflictError,
    'defined by two traits, "TraitA" and "TraitB"',
  );
});

Deno.test("a trait class and Zen.Cloud.defineSchema() of the same class: whichever comes second throws", () => {
  const { schema } = setup();
  schema.defineTraitSchema("TraitC", "TstTraitFirst", { a: { type: "String" } });
  assertThrows(
    () => defineSchema("TstTraitFirst", { a: { type: "String" } }),
    SchemaConflictError,
    'belongs to the trait "TraitC"',
  );
  defineSchema("TstCloudFirst", { a: { type: "String" } });
  assertThrows(
    () => schema.defineTraitSchema("TraitC", "TstCloudFirst", { a: { type: "String" } }),
    SchemaConflictError,
    "Zen.Cloud.defineSchema()",
  );
  assertThrows(() => schema.defineTraitSchema("TraitC", "_Secret", {}), Error, "system class");
});

Deno.test("a stored definition (POST /schemas) still takes precedence over the trait's", async () => {
  const { schema } = setup();
  schema.defineTraitSchema("TraitD", "TstStored", { a: { type: "String" } });
  await schema.defineClass("TstStored", { a: { type: "String" } }, {
    clp: { find: { "*": true } },
  });
  assertEquals((await schema.resolve("TstStored")).clp.find, { "*": true });
});

Deno.test("the default composition registers every trait class once, with no clash with the store plugin", () => {
  const log = console.log;
  console.log = () => {};
  let engine: Record<string, any>;
  try {
    engine = composeZenith(
      selectTraits({ appId: "tst", masterKey: "m", databaseURI: "", features: {} } as ZenithConfig),
    ).traits as Record<string, any>;
  } finally {
    console.log = log;
  }
  const byClass = new Map<string, string>(
    engine.schema.listSchemas().map((s: any) => [s.className, s.definedBy]),
  );
  for (
    const [cls, trait] of [
      ["ErpOrder", "ZenithERPTrait"],
      ["Product", "ZenithERPTrait"],
      ["Contact", "ZenithCRMTrait"],
      ["Note", "ZenithCollaboration"],
      ["Notification", "ZenithNotifications"],
      ["ZenithWebhook", "ZenithWebhookManager"],
      ["BlogPost", "ZenithBlogForum"],
      ["ZenithView", "ZenithViews"],
      ["Favorite", "ZenithFavoritesTags"],
      ["WorkspaceMember", "ZenithWorkspace"],
      ["CalendarEvent", "ZenithCalendarSync"],
      ["EmailMessage", "ZenithEmailSync"],
    ]
  ) assertEquals(byClass.get(cls), `trait:${trait}`, cls);
  // `Order` is the store's (Zen.Cloud.defineSchema in the e-commerce plugin), no longer the ERP's.
  assertEquals(traitClassOwner("Order"), undefined);
});

Deno.test("the master key's first object makes its class, closed to everybody else", async () => {
  const { db, schema, crud } = setup();
  crud.configure({ allowClientClassCreation: false });
  const { objectId } = await crud.createObject("TstInvoice", { total: 3 }, MASTER);
  const { clp } = await schema.resolve("TstInvoice");
  assertEquals([clp.find, clp.create], [{}, {}]);
  for (
    const refused of [
      () => crud.listClass("TstInvoice", {}, ANA),
      () => crud.createObject("TstInvoice", { total: 1 }, ANA),
      () => crud.updateObject("TstInvoice", objectId, { total: 1 }, ANA),
    ]
  ) assertEquals((await assertRejects(refused, ZenithError)).code, 119);

  // A collection that was there before is not adopted: it may be a piece's own.
  await db.create("tst_internal", { secret: 1 });
  await crud.createObject("tst_internal", { secret: 2 }, MASTER);
  assertEquals(await schema.resolve("tst_internal"), null);
});
