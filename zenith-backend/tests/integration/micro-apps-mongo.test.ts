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

Deno.test({
  name:
    "mongo - inbound route: a signed webhook is licensed and metered under its customer; unsigned or unlicensed ones are not",
  ignore: !mongoUri,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: () =>
    withDb(async (db) => {
      const { buildDynamicRouter } = await import("../../src/core/router.ts");
      const { CloudCodeTrait } = await import("../../src/traits/cloud/cloudcode.trait.ts");
      const { customRouteTable, Zen } = await import("../../src/core/cloud.ts");
      const { signHmac } = await import("../../src/security/inbound-signature.ts");
      MICRO_APPS.clear();
      customRouteTable.length = 0;
      ZenApps.define({
        id: "support",
        routes: ["/support/"],
        plans: { basic: { requestsPerMonth: 100 } },
      });
      // The integrations live in the database, as a micro-app keeps them.
      await db.create("SupportIntegration", {
        objectId: "intacme",
        tenantId: "acme",
        secret: "acme-secret",
      });
      await db.create("SupportIntegration", {
        objectId: "intglobex",
        tenantId: "globex",
        secret: "globex-secret",
      });
      const log = console.log;
      console.log = () => {};
      try {
        Zen.API.defineRoute({
          method: "POST",
          path: "/support/hooks/:id",
          access: "public",
          app: "support",
          tenantFrom: async (req, ctx) => {
            const it = await db.read("SupportIntegration", ctx.params.id);
            if (!it) return null;
            const ok = await Zen.Crypto.verifyHmac(
              "sha256",
              it.secret,
              req.rawBody,
              req.headers.get("x-hub-signature-256"),
            );
            return ok ? { tenantId: it.tenantId, context: { integration: it.objectId } } : null;
          },
          handler: (_req, ctx) => Response.json({ tenant: ctx.inbound.tenantId }),
        });
      } finally {
        console.log = log;
      }
      // deno-lint-ignore no-explicit-any
      const traits: Record<string, any> = { db };
      Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
      Object.assign(traits, (TenantTrait as any).create({ traits }));
      Object.assign(traits, (MeteringTrait as any).create({ traits }));
      Object.assign(traits, (LicensesTrait as any).create({ traits }));
      await traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
      await traits.tenant.createTenant({ tenantId: "globex", name: "Globex" });
      await db.create(LICENSE_CLASS, {
        tenantId: "acme",
        app: "support",
        plan: "basic",
        status: "active",
      });
      console.log = () => {};
      const dispatch = buildDynamicRouter({ traits }).dispatch();
      console.log = log;
      const post = async (id: string, body: string, sig?: string) => {
        const res = await dispatch(
          new Request(`http://x/support/hooks/${id}`, {
            method: "POST",
            body,
            headers: sig ? { "x-hub-signature-256": sig } : {},
          }),
          { appId: "a" } as never,
        );
        return { status: res.status, body: await res.json() };
      };
      const body = JSON.stringify({ action: "opened" });
      const sig = (secret: string) => signHmac("sha256", secret, body).then((h) => `sha256=${h}`);

      assertEquals(await post("intacme", body, await sig("acme-secret")), {
        status: 200,
        body: { tenant: "acme" },
      });
      assertEquals((await post("intacme", body, await sig("globex-secret"))).status, 401);
      assertEquals((await post("intacme", body)).status, 401);
      const unlicensed = await post("intglobex", body, await sig("globex-secret"));
      assertEquals([unlicensed.status, unlicensed.body.code], [403, 119]);

      await traits.metering.flush();
      await traits.metering.stopBackground();
      const rows = await db.find(USAGE_DAY_CLASS, {});
      const byTenant = Object.fromEntries(
        rows.map((r: any) => [r.tenantId, [r.subject, r.microApp, r.ok, r.denied]]),
      );
      assertEquals(byTenant, {
        acme: ["inbound:support", "support", 1, 0],
        globex: ["inbound:support", "support", 0, 1],
      });
    }),
});

Deno.test({
  name:
    "mongo - webhook deliveries: concurrent claims and takeovers, one winner; TTL index on a BSON date; release",
  ignore: !mongoUri,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: () =>
    withDb(async (db, mdb) => {
      const { claimDelivery, INBOUND_DELIVERY_CLASS } = await import(
        "../../src/security/inbound-replay.ts"
      );
      const claims = await Promise.all(
        Array.from({ length: 10 }, () => claimDelivery(db as any, "support:github", "delivery-1")),
      );
      assertEquals(claims.filter(Boolean).length, 1);
      assertEquals(await claimDelivery(db as any, "support:github", "delivery-1"), null);
      assertEquals(!!(await claimDelivery(db as any, "support:gitea", "delivery-1")), true);
      // Expired: ten replicas take it over at once, one wins.
      const later = Date.now() + 2 * 86_400_000;
      const takeovers = await Promise.all(
        Array.from(
          { length: 10 },
          () => claimDelivery(db as any, "support:github", "delivery-1", { now: later }),
        ),
      );
      assertEquals(takeovers.filter(Boolean).length, 1);
      // Released: the sender's retry claims it again.
      await takeovers.find(Boolean)!.release();
      assertEquals(
        !!(await claimDelivery(db as any, "support:github", "delivery-1", { now: later })),
        true,
      );
      // A stale owner's release (its claim was taken over) leaves the new claim: one atomic conditional delete.
      const stale = await claimDelivery(db as any, "support:github", "delivery-2", {
        ttlSeconds: 1,
      });
      const fresh = await claimDelivery(db as any, "support:github", "delivery-2", { now: later });
      assertEquals(!!stale && !!fresh, true);
      await stale!.release();
      assertEquals(
        await claimDelivery(db as any, "support:github", "delivery-2", { now: later }),
        null,
      );
      assertEquals(db.supports("deleteIf"), true);
      // MongoDB drops expired rows itself: a TTL index on expiresAt, stored as a date.
      let ttl: any;
      for (let i = 0; i < 50 && !ttl; i++) {
        const idx = await mdb.collection(INBOUND_DELIVERY_CLASS).indexes();
        ttl = idx.find((x: any) => x.name === "expiresAt_ttl");
        if (!ttl) await new Promise((r) => setTimeout(r, 20));
      }
      assertEquals([ttl?.key, ttl?.expireAfterSeconds], [{ expiresAt: 1 }, 0]);
      const row = await mdb.collection(INBOUND_DELIVERY_CLASS).findOne({});
      assertEquals(row.expiresAt instanceof Date, true);
    }),
});
