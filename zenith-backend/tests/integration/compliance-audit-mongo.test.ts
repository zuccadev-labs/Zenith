/**
 * The audit trail of the compliance piece on a real MongoDB: another instance of the piece (a restart, or another
 * replica) reads what the first one wrote, newest first, by dates, and the signature still matches.
 *
 * Runs only with ZENITH_TEST_MONGO_URI (for example mongodb://127.0.0.1:27017/?directConnection=true).
 */
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { hmacSha256Hex } from "../../src/core/crypto.ts";
import { ComplianceTrait } from "../../src/traits/compliance/compliance.trait.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";

const mongoUri = Deno.env.get("ZENITH_TEST_MONGO_URI");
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
      const signed = {
        objectId: e.objectId,
        timestamp: e.timestamp,
        actor: e.actor,
        action: e.action,
        resource: e.resource,
        resourceId: e.resourceId,
        metadata: e.metadata,
      };
      assertEquals(e.signature, await hmacSha256Hex(KEY, JSON.stringify(signed)));
    } finally {
      await mdb.dropDatabase();
      await client.close();
    }
  },
});
