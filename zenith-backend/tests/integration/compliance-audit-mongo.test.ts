/**
 * The audit trail of the compliance piece on a real MongoDB: another instance of the piece (a restart, or another
 * replica) reads what the first one wrote, newest first, by dates, and the signature still matches.
 *
 * Runs only with ZENITH_TEST_MONGO_URI (for example mongodb://127.0.0.1:27017/?directConnection=true).
 */
import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { ComplianceTrait } from "../../src/traits/compliance/compliance.trait.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";

const mongoUri = Deno.env.get("ZENITH_TEST_MONGO_URI");
/** A replica set, for the transactions. */
const setUri = Deno.env.get("MONGO_TEST_URI");
const KEY = "audit-test-key-0123456789abcdef";

Deno.test({
  name: "audit trail on MongoDB: another instance reads it, ordered, filtered and signed",
  ignore: !mongoUri,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    Deno.env.set("AUDIT_SIGNING_KEY", KEY);
    const client = new MongoClient(mongoUri!);
    await client.connect();
    const mdb = client.db(`zenith_audit_${crypto.randomUUID().slice(0, 8)}`);
    try {
      const boot = () =>
        (ComplianceTrait as any).create({
          traits: { db: createDb(() => createMongoAdapter(mdb) as any) },
        }).compliance;
      const writer = boot();
      const times: string[] = [];
      for (const resourceId of ["r1", "r2", "r3"]) {
        const e = await writer.recordAudit({
          actor: resourceId === "r2" ? "luis" : "ana",
          action: "delete",
          resource: "Invoice",
          resourceId,
          metadata: { reason: "test" },
        });
        times.push(e.timestamp);
        await new Promise((r) => setTimeout(r, 5));
      }
      const reader = boot();
      const ids = async (f: any) => (await reader.queryAudit(f)).map((e: any) => e.resourceId);
      assertEquals(await ids({}), ["r3", "r2", "r1"]);
      assertEquals(await ids({ actor: "ana" }), ["r3", "r1"]);
      assertEquals(await ids({ from: times[1] }), ["r3", "r2"]);
      assertEquals(await ids({ to: times[0], limit: 5 }), ["r1"]);

      const [e] = await reader.queryAudit({ limit: 1 });
      assertEquals(await reader.verifyAudit(e), "valid");
      assertEquals(await reader.verifyAudit({ ...e, metadata: { reason: "another" } }), "altered");
    } finally {
      await mdb.dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name: "audit trail: a deleted entry leaves a hole, wherever it was and whoever deleted it",
  ignore: !mongoUri,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    Deno.env.set("AUDIT_SIGNING_KEY", KEY);
    const client = new MongoClient(mongoUri!);
    await client.connect();
    const mdb = client.db(`zenith_audit_${crypto.randomUUID().slice(0, 8)}`);
    const boot = () => {
      const db = createDb(() => createMongoAdapter(mdb) as any);
      return { db, audit: (ComplianceTrait as any).create({ traits: { db } }).compliance };
    };
    const entry = { actor: "ana", action: "delete", resource: "Invoice", resourceId: "r" };
    const log = mdb.collection("_AuditLog"), head = mdb.collection("_AuditHead");
    try {
      // From before the numbers: it does not count as missing.
      await log.insertOne({ timestamp: "2026-01-01T00:00:00.000Z", ...entry });
      const replicas = [boot(), boot(), boot()];
      const { audit, db } = replicas[0];
      assertEquals((await audit.checkAudit()).last, 0);
      // Three replicas at once: no number is repeated or skipped.
      await Promise.all(
        Array.from({ length: 30 }, (_, i) => replicas[i % 3].audit.recordAudit(entry)),
      );
      const whole = {
        last: 30,
        keptFrom: 1,
        counter: "valid",
        checked: 30,
        missing: [],
        altered: [],
      };
      assertEquals(await audit.checkAudit(), whole);
      assertEquals(await audit.missingAudit(), 0);

      const oldHead = (await head.findOne({}))!;
      await log.deleteMany({ seq: { $in: [1, 7, 8, 30] } });
      await log.updateOne({ seq: 12 }, { $set: { actor: "eva" } });
      const holes = [{ from: 1, to: 1 }, { from: 7, to: 8 }, { from: 30, to: 30 }];
      let found = await audit.checkAudit();
      assertEquals([found.missing, found.altered, found.checked], [holes, [12], 26]);
      assertEquals(await audit.missingAudit(), 4);
      assertEquals((await audit.checkAudit(9)).missing, [{ from: 30, to: 30 }]);

      // The last one is still missing after another one is written, and a copy of one does not fill a hole.
      assertEquals((await audit.recordAudit(entry)).seq, 31);
      const { _id, ...copy } = (await log.findOne({ seq: 9 }))!;
      await log.insertOne({ ...copy, seq: 7 });
      await log.insertOne(copy);
      found = await audit.checkAudit();
      assertEquals(found.missing, [{ from: 1, to: 1 }, { from: 8, to: 8 }, { from: 30, to: 30 }]);
      assertEquals(found.altered, [7, 9, 12]);

      // Lowering the counter, or deleting it, shows for good.
      await head.updateOne({}, { $set: { seq: 5 } });
      assertEquals((await audit.checkAudit()).counter, "altered");
      await head.deleteMany({});
      assertEquals((await audit.checkAudit()).counter, "altered");
      assertEquals((await audit.recordAudit(entry)).seq, 32);
      assertEquals((await audit.recordAudit(entry)).seq, 33);
      assertEquals((await audit.checkAudit()).counter, "restarted");
      // An old counter put back: the numbers already taken are passed over.
      await head.replaceOne({}, { ...oldHead } as any);
      assertEquals((await audit.recordAudit(entry)).seq, 34);
    } finally {
      await mdb.dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name: "audit trail: a transaction that is undone leaves the entry, and no hole",
  ignore: !setUri,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    Deno.env.set("AUDIT_SIGNING_KEY", KEY);
    const client = new MongoClient(setUri!);
    await client.connect();
    const mdb = client.db(`zenith_audit_${crypto.randomUUID().slice(0, 8)}`);
    try {
      const adapter = createMongoAdapter(mdb) as any;
      const db = createDb(() => adapter);
      const { compliance } = (ComplianceTrait as any).create({ traits: { db } });
      const entry = { actor: "ana", action: "pay", resource: "Order", resourceId: "o" };
      const undone = () =>
        assertRejects(
          () =>
            db.transaction(async () => {
              await db.create("Order", { total: 1 });
              await compliance.recordAudit(entry);
              throw new Error("undone");
            }),
          Error,
          "undone",
        );
      await Promise.all([undone(), undone(), undone(), compliance.recordAudit(entry)]);
      assertEquals(await db.count("Order"), 0);
      const { last, missing, checked } = await compliance.checkAudit();
      assertEquals([last, checked, missing], [4, 4, []]);
    } finally {
      await mdb.dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name:
    "audit trail: retentionDays deletes the old entries without leaving a hole, and never on a changed date",
  ignore: !mongoUri,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    Deno.env.set("AUDIT_SIGNING_KEY", KEY);
    const client = new MongoClient(mongoUri!);
    await client.connect();
    const mdb = client.db(`zenith_audit_${crypto.randomUUID().slice(0, 8)}`);
    const boot = () => {
      const { compliance } = (ComplianceTrait as any).create({
        traits: { db: createDb(() => createMongoAdapter(mdb) as any) },
      });
      compliance.configure({ retentionDays: 30 });
      return compliance;
    };
    const DAY = 86_400_000, now = Date.now();
    const log = mdb.collection("_AuditLog");
    const entry = { actor: "ana", action: "delete", resource: "Invoice", resourceId: "r" };
    const at = (days: number) => ({
      ...entry,
      timestamp: new Date(now - days * DAY).toISOString(),
    });
    try {
      assertThrows(() => boot().configure({ retentionDays: 0 }), Error, "whole number");
      await log.insertMany([at(90), at(2)]); // from before the numbers
      const [a, b] = [boot(), boot()];
      for (const days of [90, 60, 40, 3, 2]) await a.recordAudit(at(days));

      // A recent entry with an old date would take the ones before with it.
      await log.updateOne({ seq: 4 }, { $set: { timestamp: at(50).timestamp } });
      await assertRejects(() => a.expireAudit(), Error, "entry 4 was altered");
      assertEquals(await log.countDocuments(), 7);
      await log.updateOne({ seq: 4 }, { $set: { timestamp: at(3).timestamp } });

      // Two replicas at once, while others write.
      const writes = Array.from({ length: 10 }, (_, i) => [a, b][i % 2].recordAudit(entry));
      const [x, y] = await Promise.all([a.expireAudit(), b.expireAudit(), ...writes]);
      assertEquals(x + y, 4);
      const check = await b.checkAudit();
      assertEquals([check.keptFrom, check.counter, check.missing, check.altered], [
        4,
        "valid",
        [],
        [],
      ]);
      assertEquals(await b.missingAudit(), 0);
      const traces = await a.queryAudit({ actor: "zenith" });
      assertEquals(traces.reduce((n: number, e: any) => n + e.metadata.deleted, 0), 4);

      // What somebody deletes still shows, and so does moving the mark by hand.
      await log.deleteOne({ seq: 5 });
      assertEquals((await a.checkAudit()).missing, [{ from: 5, to: 5 }]);
      await mdb.collection("_AuditHead").updateOne({}, { $set: { keptFrom: 6 } });
      const forged = await a.checkAudit();
      assertEquals([forged.counter, forged.missing[0]], ["altered", { from: 1, to: 3 }]);
      assertEquals(await a.expireAudit(), 0);
    } finally {
      await mdb.dropDatabase();
      await client.close();
    }
  },
});
