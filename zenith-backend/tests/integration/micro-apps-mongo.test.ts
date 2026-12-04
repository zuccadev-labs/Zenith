/**
 * Micro-apps (ADR-022) against a real MongoDB, through the `db` layer: metering replicas adding to the same day
 * counters with atomic increments, the month total a fresh replica reads back for quotas, two customers of the
 * same micro-app kept apart, and the indexes the pieces create.
 *
 * Runs only with ZENITH_TEST_MONGO_URI (for example mongodb://127.0.0.1:27017).
 */
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { MeteringTrait, USAGE_DAY_CLASS } from "../../src/traits/metering/metering.trait.ts";
import { LICENSE_CLASS, LicensesTrait } from "../../src/traits/licenses/licenses.trait.ts";
import { TENANT_CLASS, TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import type { GateContext } from "../../src/core/gates.ts";

const mongoUri = Deno.env.get("ZENITH_TEST_MONGO_URI");

async function withDb(run: (db: ReturnType<typeof createDb>, mdb: any) => Promise<void>) {
  const client = new MongoClient(mongoUri!);
  await client.connect();
  const mdb = client.db(`zenith_test_${crypto.randomUUID().slice(0, 8)}`);
  try {
    const adapter = createMongoAdapter(mdb as any);
    await run(createDb(() => adapter as any), mdb);
  } finally {
    await mdb.dropDatabase();
    await client.close();
  }
}

const gate = (tenantId: string, keyId: string, fn: string): GateContext => ({
  req: new Request("http://x/functions/" + fn, { method: "POST" }),
  ctx: {
    appId: "a",
    tenantId,
    microApp: "memory",
    principal: { kind: "apiKey", keyId, tenantId, scopes: [], metadata: {} },
  },
  route: { method: "POST", path: "/functions/:functionName", access: "public" },
  functionName: fn,
});

Deno.test({
  name:
    "mongo - metering: replicas add to one counter; a fresh replica reads the month back; customers apart",
  ignore: !mongoUri,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: () =>
    withDb(async (db, mdb) => {
      MICRO_APPS.clear();
      ZenApps.define({ id: "memory", functions: "memory_", plans: { s: { requestsPerMonth: 7 } } });
      const tenant = (TenantTrait as any).create({ traits: { db } }).tenant;
      await tenant.startBackground();
      await tenant.createTenant({ tenantId: "acme", name: "Acme" });
      await tenant.createTenant({ tenantId: "globex", name: "Globex" });

      const replicas = Array.from({ length: 3 }, () =>
        (MeteringTrait as any).create({ traits: { db } }).metering);
      await replicas[0].startBackground();
      for (const [i, m] of replicas.entries()) {
        for (let n = 0; n <= i; n++) {
          m.record(gate("acme", "k1", "memory_search"), "ok");
        }
        m.record(gate("acme", "k1", "memory_search"), "denied");
      }
      replicas[0].record(gate("globex", "k9", "memory_search"), "error");
      await Promise.all(replicas.map((m) =>
        m.flush()
      ));
      await Promise.all(replicas.map((m) => m.stopBackground()));

      const rows = await db.find(USAGE_DAY_CLASS, { tenantId: "acme" });
      assertEquals(
        rows.length,
        1,
        "one counter per customer, micro-app, subject, operation and day",
      );
      assertEquals([rows[0].ok, rows[0].error, rows[0].denied], [6, 0, 3]);
      const month = new Date().toISOString().slice(0, 7);
      const acme = await replicas[1].usage("a", month, "acme");
      assertEquals(acme.totals, { ok: 6, error: 0, denied: 3, billable: 6 });
      assertEquals(Object.keys(acme.bySubject), ["key:k1"], "globex's usage is not in acme's");

      // A fresh replica with the licenses' quota: 6 billable of 7, one more passes, then 429.
      const fresh = (MeteringTrait as any).create({ traits: { db } });
      (LicensesTrait as any).create({ traits: { db, tenant, metering: fresh.metering } });
      await db.create(LICENSE_CLASS, {
        tenantId: "acme",
        app: "memory",
        plan: "s",
        status: "active",
      });
      assertEquals(
        await fresh["metering-gate"].before(gate("acme", "k1", "memory_search")),
        undefined,
      );
      fresh.metering.record(gate("acme", "k1", "memory_search"), "ok");
      const over = await fresh["metering-gate"].before(gate("acme", "k1", "memory_search"));
      assertEquals(over?.status, 429);
      await fresh.metering.stopBackground();

      const indexes = (await mdb.collection(TENANT_CLASS).indexes()).map((i: any) => i.key);
      assertEquals(indexes.some((k: any) => k.tenantId === 1), true);
    }),
});
