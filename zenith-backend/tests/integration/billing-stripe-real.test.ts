/**
 * The billing piece against the real Stripe API, in test mode. Skipped without `ZENITH_TEST_STRIPE_KEY`, which must be
 * a test key (`sk_test_…` or `rk_test_…`): a live key is refused. No money moves.
 *
 * The test creates its own customers, product, prices and meter, and at the end deletes the customers and deactivates
 * the rest (Stripe does not delete a price or a meter). It never touches what was already in the account.
 *
 * Stripe cannot call a server on this machine, so the webhook events here are the real ones, read from `/v1/events` and
 * signed with a local secret.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  createStripeAdapter,
  signStripePayload,
  StripeError,
} from "../../src/adapters/billing/stripe.adapter.ts";
import { BillingTrait } from "../../src/traits/billing/billing.trait.ts";
import { memDb } from "../unit/_route_harness.ts";

const KEY = Deno.env.get("ZENITH_TEST_STRIPE_KEY");
if (!KEY) {
  console.warn("[skip] billing-stripe-real: set ZENITH_TEST_STRIPE_KEY to a Stripe test key");
} else if (!/^(sk|rk)_test_/.test(KEY)) {
  throw new Error("ZENITH_TEST_STRIPE_KEY is not a test key: this test never uses a live one.");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Repeats `read` until it gives something, for what Stripe settles later: metered usage took 32 to 66 s. */
async function until<T>(read: () => Promise<T | undefined | false>, what: string): Promise<T> {
  for (let i = 0; i < 120; i++) {
    const v = await read();
    if (v) return v;
    await sleep(1000);
  }
  throw new Error(`Stripe did not show ${what} within 120 s.`);
}

/** The in-memory database, keeping the ids it is given, as MongoDB does (the usage windows have theirs). */
function database() {
  const db = memDb();
  const create = db.create;
  return {
    ...db,
    create: async (cls: string, data: Record<string, any>) => {
      const row = await create(cls, data);
      if (!data.objectId) return row;
      db.rows[cls].find((r) => r.objectId === row.objectId)!.objectId = data.objectId;
      return { ...row, objectId: data.objectId };
    },
  };
}

Deno.test({
  name: "stripe, for real: customers, charges, subscriptions, invoices, usage and events",
  ignore: !KEY,
  fn: async (t) => {
    const secret = "whsec_local_test";
    const stripe = createStripeAdapter(KEY!, { webhookSecrets: [secret] });
    const { request } = stripe.client;
    const db = database();
    const billing = (BillingTrait as any).create({ traits: { db } }).billing;
    billing.useAdapter(stripe);

    const run = `zenith_${crypto.randomUUID().slice(0, 8)}`;
    const undo: Array<() => Promise<unknown>> = [];
    const customer = async (userId: string, card?: string) => {
      const { customerId } = await billing.createCustomer(userId, `${userId}@example.com`, run);
      undo.push(() => request("DELETE", `/v1/customers/${customerId}`));
      if (card) {
        const pm = await request("POST", `/v1/payment_methods/${card}/attach`, {
          customer: customerId,
        });
        await request("POST", `/v1/customers/${customerId}`, {
          invoice_settings: { default_payment_method: pm.id },
        });
      }
      return customerId as string;
    };

    try {
      const ann = await customer("ann", "pm_card_visa");
      const product = await request("POST", "/v1/products", { name: run });
      undo.push(() => request("POST", `/v1/products/${product.id}`, { active: false }));
      const price = async (extra: Record<string, any>) => {
        const p = await request("POST", "/v1/prices", {
          currency: "eur",
          product: product.id,
          ...extra,
        });
        undo.push(() => request("POST", `/v1/prices/${p.id}`, { active: false }));
        return p.id as string;
      };
      const monthly = await price({ unit_amount: 900, recurring: { interval: "month" } });

      await t.step("the customer carries the user it belongs to", async () => {
        const c = await stripe.client.customers.retrieve(ann);
        assertEquals([c.livemode, c.email, c.metadata.zenithUserId], [
          false,
          "ann@example.com",
          "ann",
        ]);
      });

      await t.step("a POST repeated with its key creates one customer", async () => {
        const idempotencyKey = `${run}_same`;
        const [a, b] = [
          await stripe.client.customers.create({ name: run }, { idempotencyKey }),
          await stripe.client.customers.create({ name: run }, { idempotencyKey }),
        ];
        undo.push(() => request("DELETE", `/v1/customers/${a.id}`));
        assertEquals(a.id, b.id);
      });

      await t.step("a charge to the saved card succeeds, a declined one is a 402", async () => {
        const id = await stripe.charge(ann, 1250, "EUR", run);
        const intent = await request("GET", `/v1/payment_intents/${id}`);
        assertEquals([intent.status, intent.amount_received, intent.currency], [
          "succeeded",
          1250,
          "eur",
        ]);
        const bob = await customer("bob", "pm_card_chargeCustomerFail");
        const declined = await assertRejects(
          () => stripe.charge(bob, 1250, "EUR", run),
          StripeError,
        );
        assertEquals([declined.httpStatus, declined.type, declined.code], [
          402,
          "card_error",
          "card_declined",
        ]);
        const eve = await customer("eve");
        const none = await assertRejects(() => stripe.charge(eve, 1250, "EUR", run), StripeError);
        assertEquals(none.code, "no_default_payment_method");
      });

      await t.step("errors keep Stripe's code and get our status", async () => {
        const missing = await assertRejects(
          () => stripe.createSubscription(ann, "price_does_not_exist"),
          StripeError,
        );
        assertEquals([missing.httpStatus, missing.code], [400, "resource_missing"]);
        assert(missing.requestId?.startsWith("req_"), "with the request id to look it up");
        const badKey = createStripeAdapter("sk_test_not_a_key");
        const refused = await assertRejects(() => badKey.createCustomer("x", {}), StripeError);
        assertEquals([refused.status, refused.httpStatus], [401, 502]);
      });

      let subscriptionId = "";
      await t.step("a paid subscription entitles the user, and its invoice is listed", async () => {
        const sub = await billing.createSubscription(ann, monthly);
        subscriptionId = sub.subscriptionId;
        assertEquals(sub.status, "active");
        const days = (sub.currentPeriodEnd.getTime() - Date.now()) / 86_400_000;
        assert(days > 27 && days < 32, `the period ends in ${days} days`);
        assertEquals(await billing.hasActiveSubscription("ann", { priceIds: [monthly] }), true);
        const [invoice] = await billing.listInvoices(ann);
        assertEquals([invoice.status, invoice.amountPaid, invoice.currency], ["paid", 900, "eur"]);
        assert(invoice.hostedInvoiceUrl?.startsWith("https://invoice.stripe.com/"));
      });

      await t.step(
        "a change of price keeps one price and its quantity, or nothing changes",
        async () => {
          const dearer = await price({ unit_amount: 1900, recurring: { interval: "month" } });
          const yearly = await price({ unit_amount: 9900, recurring: { interval: "year" } });
          const sue = await customer("sue", "pm_card_visa");
          const { subscriptionId: id } = await billing.createSubscription(sue, monthly);
          const itemsOf = async () =>
            (await stripe.client.subscriptions.retrieve(id)).items.data
              .map((i: any) => [i.price.id, i.quantity]);
          const [item] = (await stripe.client.subscriptions.retrieve(id)).items.data;
          await stripe.client.subscriptions.update(id, { items: [{ id: item.id, quantity: 3 }] });
          assertEquals((await billing.team.changePrice(id, dearer)).status, "active");
          assertEquals(await itemsOf(), [[dearer, 3]]);
          assertEquals(await billing.hasActiveSubscription("sue", { priceIds: [dearer] }), true);
          assertEquals(await billing.hasActiveSubscription("sue", { priceIds: [monthly] }), false);

          // The difference of three, 10 euros each, is paid now and not in the next invoice.
          const [last] = await billing.listInvoices(sue);
          assertEquals([last.status, last.amountPaid > 2900], ["paid", true]);

          // With a card that says no, everything stays as it was.
          const bad = await request(
            "POST",
            "/v1/payment_methods/pm_card_chargeCustomerFail/attach",
            {
              customer: sue,
            },
          );
          await request("POST", `/v1/customers/${sue}`, {
            invoice_settings: { default_payment_method: bad.id },
          });
          const refused = await assertRejects(
            () => billing.team.changePrice(id, yearly),
            StripeError,
          );
          assertEquals(refused.httpStatus, 402);
          assertEquals(await itemsOf(), [[dearer, 3]]);
          assertEquals(await billing.hasActiveSubscription("sue", { priceIds: [dearer] }), true);
          const pending = await request("GET", "/v1/invoiceitems", {
            customer: sue,
            pending: true,
          });
          assertEquals(pending.data.length, 0, "nor is the change left to be charged");

          // Down again: what is left is theirs, and no money moves.
          const paid = async () =>
            (await billing.listInvoices(sue)).reduce((n: number, i: any) => n + i.amountPaid, 0);
          const before = await paid();
          assertEquals((await billing.team.changePrice(id, monthly)).status, "active");
          assertEquals(await paid(), before);
          assert((await stripe.client.customers.retrieve(sue)).balance < 0, "kept as credit");
        },
      );

      await t.step("an invoice is given back in parts, never more than was paid", async () => {
        const [invoice] = await billing.listInvoices(ann);
        const back = (amount: number, refunded: number) =>
          billing.team.refund(subscriptionId, invoice.id, amount, refunded);
        assertEquals((await back(400, 0)).amountRefunded, 400);
        // The same click again: what it saw is no longer so.
        await assertRejects(() => back(400, 0), Error, "given back meanwhile");
        await assertRejects(() => back(501, 400), Error, "more than what is left");
        assertEquals((await back(500, 400)).amountRefunded, 900);
        const [now] = await billing.listInvoices(ann);
        assertEquals([now.status, now.amountPaid, now.amountRefunded], ["paid", 900, 900]);
        const { data } = await request("GET", "/v1/refunds", { limit: 10 });
        const mine = data.filter((r: any) => [400, 500].includes(r.amount)).slice(0, 2);
        assertEquals(mine.map((r: any) => [r.amount, r.status]), [[500, "succeeded"], [
          400,
          "succeeded",
        ]]);
        assertEquals(
          await billing.hasActiveSubscription("ann"),
          true,
          "they keep the subscription",
        );
      });

      await t.step("a trial starts in trialing and entitles too", async () => {
        const kim = await customer("kim");
        const sub = await billing.createSubscription(kim, monthly, { trialDays: 7 });
        assertEquals(sub.status, "trialing");
        assertEquals(await billing.hasActiveSubscription("kim"), true);
      });

      await t.step(
        "Stripe's own events move the mirror, once each and never backwards",
        async () => {
          await request("DELETE", `/v1/subscriptions/${subscriptionId}`);
          const events = await until(async () => {
            const { data } = await request("GET", "/v1/events", {
              type: "customer.subscription.*",
              limit: 50,
            });
            const mine = data.filter((e: any) => e.data.object.id === subscriptionId);
            return mine.some((e: any) => e.type.endsWith(".deleted")) && mine;
          }, "the cancellation event");
          const created = events.find((e: any) => e.type.endsWith(".created"));
          const deleted = events.find((e: any) => e.type.endsWith(".deleted"));
          const deliver = async (event: unknown) => {
            const body = JSON.stringify(event);
            const res = await billing.handleWebhook(body, await signStripePayload(body, secret));
            return [res.status, await res.json()];
          };
          assertEquals(await deliver(deleted), [200, { received: true }]);
          assertEquals(await billing.hasActiveSubscription("ann"), false);
          assertEquals(await deliver(deleted), [200, { received: true, duplicate: true }]);
          // Stripe does not promise the order: the creation, still active, may arrive last.
          assertEquals(await deliver(created), [200, { received: true }]);
          assertEquals(await billing.hasActiveSubscription("ann"), false);
        },
      );

      await t.step("the usage of a closed window reaches the meter, once", async () => {
        const meter = await request("POST", "/v1/billing/meters", {
          display_name: run,
          event_name: run,
          default_aggregation: { formula: "sum" },
        });
        undo.push(() => request("POST", `/v1/billing/meters/${meter.id}/deactivate`));
        const metered = await price({
          unit_amount: 2,
          recurring: { interval: "month", usage_type: "metered", meter: meter.id },
        });
        assertEquals((await billing.createSubscription(ann, metered)).status, "active");

        // The window closed a few minutes ago.
        let now = Date.now() - 300_000;
        billing.configureMetering({
          windowMs: 60_000,
          meterEvents: { api_requests: run },
          now: () => now,
        });
        await billing.meter.consumeQuota("ann", "api_requests", 40);
        await billing.meter.consumeQuota("ann", "api_requests", 2);
        await billing.meter.flush();
        now = Date.now();
        assertEquals(await billing.meter.report(), 1);
        assertEquals(await billing.meter.report(), 0, "nothing left to report");
        assertEquals(db.rows._UsageWindow[0].reported, 42);

        const day = 86_400;
        const start = Math.floor(now / 1000 / day) * day - day;
        const total = await until(async () => {
          const { data } = await request("GET", `/v1/billing/meters/${meter.id}/event_summaries`, {
            customer: ann,
            start_time: start,
            end_time: start + 2 * day,
          });
          return data.reduce((n: number, s: any) => n + s.aggregated_value, 0);
        }, "the usage");
        assertEquals(total, 42);
      });
    } finally {
      const failed: string[] = [];
      for (const f of undo.reverse()) await f().catch((e) => failed.push((e as Error).message));
      assertEquals(failed, [], "everything the test created is deleted or deactivated");
    }
  },
});
