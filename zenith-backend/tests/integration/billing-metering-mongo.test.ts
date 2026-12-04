/**
 * Usage metering (traits/billing/metering.ts) and the ERP order class migration (traits/erp/erp-migrations.ts)
 * against a real MongoDB, through the `db` layer the traits use: concurrent replicas incrementing one window
 * document, the closed-window query, the conditional marks, and moving documents with their objectId.
 *
 * Runs only with ZENITH_TEST_MONGO_URI (for example mongodb://127.0.0.1:27017). Stripe is a fake fetch.
 */
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createStripeAdapter } from "../../src/adapters/billing/stripe.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { createMeter, USAGE_CLASS } from "../../src/traits/billing/metering.ts";
import {
  ERP_ORDER_CLASS,
  moveErpOrders,
  restoreErpOrders,
} from "../../src/traits/erp/erp-migrations.ts";

const mongoUri = Deno.env.get("ZENITH_TEST_MONGO_URI");
const T0 = Date.UTC(2026, 10, 30, 10, 15);
const HOUR = 3_600_000;

async function withDb(run: (db: ReturnType<typeof createDb>) => Promise<void>) {
  const client = new MongoClient(mongoUri!);
  await client.connect();
  const mdb = client.db(`zenith_test_${crypto.randomUUID().slice(0, 8)}`);
  try {
    const adapter = createMongoAdapter(mdb as any);
    await run(createDb(() => adapter as any));
  } finally {
    await mdb.dropDatabase();
    await client.close();
  }
}

Deno.test({
  name: "mongo - metering: replicas add to one window document; closed windows go to Stripe once",
  ignore: !mongoUri,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: () =>
    withDb(async (db) => {
      const now = { t: T0 };
      const sent: URLSearchParams[] = [];
      const stripe = createStripeAdapter("sk_test_fixture_not_a_real_key", {
        maxRetries: 0,
        fetch: ((_: unknown, init: RequestInit = {}) => {
          sent.push(new URLSearchParams(String(init.body)));
          return Promise.resolve(Response.json({ object: "billing.meter_event" }));
        }) as typeof fetch,
      });
      const options = { now: () => now.t, meterEvents: { api_requests: "api_calls" } };
      const replicas = Array.from({ length: 4 }, () => createMeter(db, () => stripe, options));
      for (const [i, m] of replicas.entries()) {
        for (let n = 0; n <= i; n++) await m.consumeQuota("u1", "api_requests", 1, { appId: "a" });
      }
      await Promise.all(replicas.map((m) => m.flush()));
      const windows = await db.find(USAGE_CLASS, {});
      assertEquals(windows.length, 1);
      assertEquals(windows[0].count, 10);

      await db.create("_BillingCustomer", { userId: "u1", stripeCustomerId: "cus_1" });
      assertEquals(await replicas[0].report(), 0); // still open
      now.t += HOUR;
      const counts = await Promise.all(replicas.map((m) => m.report()));
      // Every replica may send it, with one identifier: Stripe keeps one event.
      assertEquals(new Set(sent.map((b) => b.get("identifier"))).size, 1);
      assertEquals(sent[0].get("payload[value]"), "10");
      assertEquals(counts.reduce((a, b) => a + b, 0) >= 1, true);
      const [w] = await db.find(USAGE_CLASS, {});
      assertEquals([w.reported, w.unreported], [10, false]);
      assertEquals(await replicas[1].report(), 0);
    }),
});

Deno.test({
  name:
    "mongo - the ERP order migration moves ERP orders to ErpOrder with their objectId, and back",
  ignore: !mongoUri,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: () =>
    withDb(async (db) => {
      const erp = await db.create("Order", { type: "sale", status: "draft", items: [{ qty: 1 }] });
      const shop = await db.create("Order", {
        status: "paid",
        paymentMethod: "card",
        shippingAddress: { country: "ES" },
      });
      assertEquals(await moveErpOrders(db as any), { moved: 1, conflicts: 0 });
      assertEquals((await db.read(ERP_ORDER_CLASS, erp.objectId))?.items, [{ qty: 1 }]);
      assertEquals(await db.read("Order", erp.objectId), null);
      assertEquals((await db.read("Order", shop.objectId))?.paymentMethod, "card");
      assertEquals(await moveErpOrders(db as any), { moved: 0, conflicts: 0 });
      assertEquals(await restoreErpOrders(db as any), { moved: 1, conflicts: 0 });
      assertEquals((await db.read("Order", erp.objectId))?.type, "sale");
      assertEquals((await db.find(ERP_ORDER_CLASS, {})).length, 0);
    }),
});
