/**
 * The ACL migrations of the business pieces (traits/rest/owned-records-migration.ts): old CRM, ERP, calendar and
 * email records get the ACL of their owner, records without one stay the master key's, a second run changes
 * nothing, and the rollback removes only what the migration wrote.
 */
import { assertEquals } from "@std/assert";
import { memDb } from "./_route_harness.ts";
import { MigrationTrait } from "../../src/traits/migration/migration.trait.ts";
import { crmOwnerAclMigration, CRMTrait } from "../../src/traits/crm/crm.trait.ts";
import { erpCustomerAclMigration } from "../../src/traits/erp/erp-migrations.ts";
import { calendarOwnerAclMigration } from "../../src/traits/calendar/calendar.sync.trait.ts";
import { emailOwnerAclMigration } from "../../src/traits/email/email.sync.trait.ts";
import { userIdOf } from "../../src/traits/rest/owned-records-migration.ts";

const userPtr = (objectId: string) => ({ __type: "Pointer", className: "_User", objectId });
const quiet = async (fn: () => Promise<unknown>) => {
  const log = console.log;
  console.log = () => {};
  try {
    await fn();
  } finally {
    console.log = log;
  }
};
const aclOf = (db: any, cls: string) =>
  Object.fromEntries((db.rows[cls] ?? []).map((d: any) => [d.objectId, d.ACL ?? null]));

Deno.test("userIdOf: a pointer, an id or Parse Server's _p_ field", () => {
  assertEquals(userIdOf({ owner: userPtr("u1") }, "owner"), "u1");
  assertEquals(userIdOf({ owner: "u2" }, "owner"), "u2");
  assertEquals(userIdOf({ _p_owner: "_User$u3" }, "owner"), "u3");
  assertEquals(userIdOf({}, "owner"), undefined);
});

Deno.test("crm migration: ACL from the owner; no owner stays master-only; idempotent; reversible", async () => {
  const db = memDb();
  db.rows.Contact = [
    { objectId: "c1", owner: userPtr("u1") },
    { objectId: "c2" },
    { objectId: "c3", owner: userPtr("u1"), ACL: { u9: { r: true } } },
  ];
  db.rows.Lead = [{ objectId: "l1", _p_owner: "_User$u2" }];
  await quiet(() => crmOwnerAclMigration.up(db as any, null as any));
  assertEquals(aclOf(db, "Contact"), {
    c1: { u1: { r: true, w: true } },
    c2: null,
    c3: { u9: { r: true } },
  });
  assertEquals(aclOf(db, "Lead"), { l1: { u2: { r: true, w: true } } });

  // A second run changes nothing; a record changed meanwhile is not overwritten.
  db.rows.Contact[0].ACL = { u1: { r: true } };
  await quiet(() => crmOwnerAclMigration.up(db as any, null as any));
  assertEquals(aclOf(db, "Contact").c1, { u1: { r: true } });

  await quiet(() => crmOwnerAclMigration.down(db as any, null as any));
  assertEquals(aclOf(db, "Contact"), { c1: null, c2: null, c3: { u9: { r: true } } });
  assertEquals(aclOf(db, "Lead"), { l1: null });
  assertEquals(db.rows.Contact.some((d: any) => "_aclMigrated" in d), false);
});

Deno.test("erp migration: customers and suppliers read their orders and invoices", async () => {
  const db = memDb();
  db.rows.ErpOrder = [
    { objectId: "o1", customer: userPtr("c1") },
    { objectId: "o2", supplier: userPtr("s1") },
    { objectId: "o3" },
  ];
  db.rows.Invoice = [{ objectId: "i1", customer: userPtr("c1") }];
  await quiet(() => erpCustomerAclMigration.up(db as any, null as any));
  assertEquals(aclOf(db, "ErpOrder"), {
    o1: { c1: { r: true } },
    o2: { s1: { r: true } },
    o3: null,
  });
  assertEquals(aclOf(db, "Invoice"), { i1: { c1: { r: true } } });
  await quiet(() => erpCustomerAclMigration.down(db as any, null as any));
  assertEquals(aclOf(db, "ErpOrder"), { o1: null, o2: null, o3: null });
});

Deno.test("calendar and email migrations: channels from createdBy, the rest from their channel", async () => {
  const db = memDb();
  db.rows.CalendarChannel = [{ objectId: "k1", createdBy: userPtr("u1") }, { objectId: "k2" }];
  db.rows.CalendarEvent = [
    { objectId: "e1", channelId: "k1" },
    { objectId: "e2", channelId: "k2" },
    { objectId: "e3", channelId: "gone" },
  ];
  db.rows.CalendarSlot = [{ objectId: "s1", channelId: "k1" }];
  db.rows.EmailChannel = [{ objectId: "m1", createdBy: userPtr("u2") }];
  db.rows.MessageThread = [{ objectId: "t1", channelId: "m1" }];
  db.rows.EmailMessage = [{ objectId: "x1", channelId: "m1" }];
  await quiet(() => calendarOwnerAclMigration.up(db as any, null as any));
  await quiet(() => emailOwnerAclMigration.up(db as any, null as any));
  const rw = (id: string) => ({ [id]: { r: true, w: true } });
  assertEquals(aclOf(db, "CalendarChannel"), { k1: rw("u1"), k2: null });
  assertEquals(aclOf(db, "CalendarEvent"), { e1: rw("u1"), e2: null, e3: null });
  assertEquals(aclOf(db, "CalendarSlot"), { s1: rw("u1") });
  assertEquals(aclOf(db, "MessageThread"), { t1: rw("u2") });
  assertEquals(aclOf(db, "EmailMessage"), { x1: rw("u2") });
  await quiet(() => emailOwnerAclMigration.down(db as any, null as any));
  assertEquals(aclOf(db, "EmailMessage"), { x1: null });
  assertEquals(aclOf(db, "CalendarEvent").e1, rw("u1"));
});

Deno.test("the CRM trait registers its migration with the migration trait", async () => {
  const db = memDb();
  db.rows.Deal = [{ objectId: "d1", owner: userPtr("u1") }];
  const { migrations } = (MigrationTrait as any).create({ traits: { db, schema: {} } });
  (CRMTrait as any).create({ traits: { db, migrations } });
  await quiet(() => migrations.migrate());
  assertEquals(db.rows._Migration.map((m: any) => m.name), ["crm_001_owner_acl"]);
  assertEquals(aclOf(db, "Deal"), { d1: { u1: { r: true, w: true } } });
  // One of the engine's own: a rollback leaves it; reverting it is an explicit call.
  await quiet(() => migrations.rollback(1));
  assertEquals(aclOf(db, "Deal"), { d1: { u1: { r: true, w: true } } });
  await quiet(() => migrations.runDown("crm_001_owner_acl"));
  assertEquals(aclOf(db, "Deal"), { d1: null });
});
