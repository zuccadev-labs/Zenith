/**
 * Stripe client over fetch (adapters/billing/stripe.adapter.ts) and the billing trait's webhook.
 * No network: a fake fetch records each request. Signature vectors are computed here with WebCrypto,
 * independently of the code under test. The keys are test fixtures, not real ones.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  createStripeAdapter,
  createStripeClient,
  encodeStripeForm,
  resolveStripeConfig,
  STRIPE_API_VERSION,
  StripeError,
  verifyStripeSignature,
} from "../../src/adapters/billing/stripe.adapter.ts";
import { BillingTrait } from "../../src/traits/billing/billing.trait.ts";
import { fakeDb } from "./_fake_db.ts";

const KEY = "sk_test_fixture_not_a_real_key";
const SECRET = "whsec_fixture_secret_for_tests";

type Call = { url: string; method: string; headers: Headers; body: string };

function fakeFetch(responses: Array<Response | Error | (() => Response)>) {
  const calls: Call[] = [];
  const fn = ((input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({
      url: String(input),
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body: String(init.body ?? ""),
    });
    const next = responses.shift();
    if (!next) throw new Error("unexpected call");
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(typeof next === "function" ? next() : next);
  }) as typeof fetch;
  return { fn, calls };
}

const ok = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers });
const fail = (
  status: number,
  error: Record<string, unknown>,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify({ error }), {
    status,
    headers: { "request-id": "req_1", ...headers },
  });

/** Reference signature, computed here without the module's helpers. */
async function referenceSign(payload: string, secret: string, t: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${payload}`)),
  );
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.test("stripe form encoding: nested objects and arrays in bracket notation", () => {
  const form = new URLSearchParams(encodeStripeForm({
    customer: "cus_1",
    items: [{ price: "price_a" }, { price: "price_b" }],
    metadata: { zenithUserId: "u1" },
    skipped: undefined,
    flag: true,
  }));
  assertEquals(form.get("customer"), "cus_1");
  assertEquals(form.get("items[0][price]"), "price_a");
  assertEquals(form.get("items[1][price]"), "price_b");
  assertEquals(form.get("metadata[zenithUserId]"), "u1");
  assertEquals(form.get("flag"), "true");
  assertEquals(form.has("skipped"), false);
});

Deno.test("stripe client: POST is form-encoded, authenticated, versioned and idempotent", async () => {
  const f = fakeFetch([ok({ id: "cus_123" })]);
  const adapter = createStripeAdapter(KEY, { fetch: f.fn });
  const id = await adapter.createCustomer("u1", { email: "a@example.com" });
  assertEquals(id, "cus_123");
  const [c] = f.calls;
  assertEquals(c.url, "https://api.stripe.com/v1/customers");
  assertEquals(c.method, "POST");
  assertEquals(c.headers.get("authorization"), `Bearer ${KEY}`);
  assertEquals(c.headers.get("stripe-version"), STRIPE_API_VERSION);
  assertEquals(c.headers.get("content-type"), "application/x-www-form-urlencoded");
  assert(c.headers.get("idempotency-key")?.startsWith("zenith-"));
  const form = new URLSearchParams(c.body);
  assertEquals(form.get("email"), "a@example.com");
  assertEquals(form.get("metadata[zenithUserId]"), "u1");
});

Deno.test("stripe client: GET puts params in the query and sends no idempotency key", async () => {
  const f = fakeFetch([ok({
    object: "list",
    has_more: false,
    data: [{
      id: "in_1",
      status: "paid",
      currency: "usd",
      amount_due: 500,
      amount_paid: 500,
      created: 1,
    }],
  })]);
  const adapter = createStripeAdapter(KEY, { fetch: f.fn });
  const invoices = await adapter.listInvoices("cus_1");
  assertEquals(invoices[0].id, "in_1");
  assertEquals(invoices[0].amountPaid, 500);
  const url = new URL(f.calls[0].url);
  assertEquals(url.pathname, "/v1/invoices");
  assertEquals(url.searchParams.get("customer"), "cus_1");
  assertEquals(f.calls[0].headers.get("idempotency-key"), null);
});

Deno.test("stripe client: subscriptions read the period end from the item (clover)", async () => {
  const f = fakeFetch([ok({
    id: "sub_1",
    status: "trialing",
    items: { data: [{ current_period_end: 1_900_000_000 }] },
  })]);
  const sub = await createStripeAdapter(KEY, { fetch: f.fn }).createSubscription(
    "cus_1",
    "price_1",
    { trialDays: 7 },
  );
  assertEquals(sub.subscriptionId, "sub_1");
  assertEquals(sub.currentPeriodEnd?.getTime(), 1_900_000_000_000);
  const form = new URLSearchParams(f.calls[0].body);
  assertEquals(form.get("items[0][price]"), "price_1");
  assertEquals(form.get("trial_period_days"), "7");
});

Deno.test("stripe client: retries 5xx and network errors with the same idempotency key", async () => {
  const f = fakeFetch([
    fail(500, { type: "api_error", message: "boom" }),
    new TypeError("connection reset"),
    ok({ id: "cus_9" }),
  ]);
  const client = createStripeClient({ apiKey: KEY, fetch: f.fn, backoffMs: () => 0 });
  const res = await client.customers.create({ email: "x@example.com" });
  assertEquals(res.id, "cus_9");
  assertEquals(f.calls.length, 3);
  const keys = new Set(f.calls.map((c) => c.headers.get("idempotency-key")));
  assertEquals(keys.size, 1);
});

Deno.test("stripe client: a card error is not retried and maps to 402", async () => {
  const f = fakeFetch([
    fail(402, { type: "card_error", code: "card_declined", message: "Your card was declined." }),
  ]);
  const client = createStripeClient({ apiKey: KEY, fetch: f.fn, backoffMs: () => 0 });
  const err = await assertRejects(
    () => client.paymentIntents.create({ amount: 100, currency: "usd" }),
    StripeError,
  );
  assertEquals(err.code, "card_declined");
  assertEquals(err.requestId, "req_1");
  assertEquals(err.httpStatus, 402);
  assertEquals(f.calls.length, 1);
});

Deno.test("stripe client: a bad key is our configuration (502); Stripe-Should-Retry wins", async () => {
  const f = fakeFetch([
    fail(401, { type: "invalid_request_error", message: "Invalid API Key" }),
  ]);
  const client = createStripeClient({ apiKey: KEY, fetch: f.fn, backoffMs: () => 0 });
  const err = await assertRejects(() => client.customers.retrieve("cus_1"), StripeError);
  assertEquals(err.httpStatus, 502);

  const g = fakeFetch([
    fail(400, { type: "invalid_request_error", message: "lock" }, {
      "stripe-should-retry": "true",
    }),
    ok({ id: "cus_2" }),
  ]);
  const c2 = createStripeClient({ apiKey: KEY, fetch: g.fn, backoffMs: () => 0 });
  assertEquals((await c2.customers.retrieve("cus_2")).id, "cus_2");
});

Deno.test("stripe client: a timeout becomes a network StripeError (504)", async () => {
  const slow = ((_: unknown, init: RequestInit = {}) =>
    new Promise((_r, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal!.reason));
    })) as typeof fetch;
  const client = createStripeClient({ apiKey: KEY, fetch: slow, timeoutMs: 10, maxRetries: 0 });
  const err = await assertRejects(() => client.customers.retrieve("cus_1"), StripeError);
  assertEquals(err.type, "network_error");
  assertEquals(err.httpStatus, 504);
});

Deno.test("stripe adapter: usage is a billing meter event keyed by its identifier", async () => {
  const f = fakeFetch([ok({ object: "billing.meter_event" })]);
  await createStripeAdapter(KEY, { fetch: f.fn }).reportUsage("cus_1", "ai_tokens", 42, {
    identifier: "evt-abc",
  });
  const form = new URLSearchParams(f.calls[0].body);
  assertEquals(new URL(f.calls[0].url).pathname, "/v1/billing/meter_events");
  assertEquals(form.get("event_name"), "ai_tokens");
  assertEquals(form.get("payload[stripe_customer_id]"), "cus_1");
  assertEquals(form.get("payload[value]"), "42");
  assertEquals(f.calls[0].headers.get("idempotency-key"), "evt-abc");
});

Deno.test("stripe adapter: charge confirms off-session with the default payment method", async () => {
  const f = fakeFetch([
    ok({ id: "cus_1", invoice_settings: { default_payment_method: "pm_1" } }),
    ok({ id: "pi_1", status: "succeeded" }),
  ]);
  const id = await createStripeAdapter(KEY, { fetch: f.fn }).charge("cus_1", 1999, "USD", "Plan");
  assertEquals(id, "pi_1");
  const form = new URLSearchParams(f.calls[1].body);
  assertEquals(form.get("payment_method"), "pm_1");
  assertEquals(form.get("currency"), "usd");
  assertEquals(form.get("off_session"), "true");
  assertEquals(form.get("confirm"), "true");

  const g = fakeFetch([ok({ id: "cus_2", invoice_settings: {} })]);
  await assertRejects(
    () => createStripeAdapter(KEY, { fetch: g.fn }).charge("cus_2", 100, "usd"),
    StripeError,
    "default payment method",
  );
});

Deno.test("stripe signature: Stripe's scheme, tolerance and several v1", async () => {
  const body = '{"id":"evt_1","type":"invoice.paid"}';
  const t = 1_800_000_000;
  const now = t * 1000;
  const good = await referenceSign(body, SECRET, t);
  const other = await referenceSign(body, "whsec_other", t);

  assert(await verifyStripeSignature(body, `t=${t},v1=${good}`, SECRET, { nowMs: now }));
  // Several v1 (Stripe sends one per active secret) and a v0 that is ignored.
  assert(
    await verifyStripeSignature(body, `t=${t},v1=${other},v1=${good},v0=abc`, SECRET, {
      nowMs: now,
    }),
  );
  // Rotation on our side: any configured secret.
  assert(
    await verifyStripeSignature(body, `t=${t},v1=${other}`, [SECRET, "whsec_other"], {
      nowMs: now,
    }),
  );
  // Tampered body, wrong secret, missing parts.
  assertEquals(
    await verifyStripeSignature(body + " ", `t=${t},v1=${good}`, SECRET, { nowMs: now }),
    false,
  );
  assertEquals(
    await verifyStripeSignature(body, `t=${t},v1=${other}`, SECRET, { nowMs: now }),
    false,
  );
  assertEquals(await verifyStripeSignature(body, `v1=${good}`, SECRET, { nowMs: now }), false);
  assertEquals(await verifyStripeSignature(body, `t=${t}`, SECRET, { nowMs: now }), false);
  assertEquals(await verifyStripeSignature(body, null, SECRET, { nowMs: now }), false);
  assertEquals(await verifyStripeSignature(body, `t=${t},v1=${good}`, [], { nowMs: now }), false);
  // 300 s of tolerance, both ways.
  assert(await verifyStripeSignature(body, `t=${t},v1=${good}`, SECRET, { nowMs: now + 300_000 }));
  assertEquals(
    await verifyStripeSignature(body, `t=${t},v1=${good}`, SECRET, { nowMs: now + 301_000 }),
    false,
  );
  assertEquals(
    await verifyStripeSignature(body, `t=${t},v1=${good}`, SECRET, { nowMs: now - 301_000 }),
    false,
  );
});

Deno.test("stripe config: production needs both variables; development leaves billing off", () => {
  assertThrows(
    () => resolveStripeConfig({ apiKey: KEY }, true),
    Error,
    "STRIPE_WEBHOOK_SECRET",
  );
  assertThrows(
    () => resolveStripeConfig({}, true),
    Error,
    "STRIPE_API_KEY and STRIPE_WEBHOOK_SECRET",
  );
  const warnings: string[] = [];
  assertEquals(resolveStripeConfig({ apiKey: KEY }, false, (m) => warnings.push(m)), null);
  assertEquals(warnings.length, 1);
  assertEquals(
    resolveStripeConfig({ apiKey: KEY, webhookSecret: `${SECRET}, whsec_next` }, true),
    { apiKey: KEY, webhookSecrets: [SECRET, "whsec_next"] },
  );
});

function billing() {
  const db = fakeDb();
  const out = BillingTrait.create({ traits: { db } } as never) as Record<string, any>;
  const routes = out["billing-routes"] as Array<
    { method: string; path: string; access?: string; handler: (r: Request) => Promise<Response> }
  >;
  const route = (path: string) => routes.find((r) => r.path === path)!;
  return { db, api: out.billing, route };
}

async function webhookRequest(body: string, secret = SECRET, t = Math.floor(Date.now() / 1000)) {
  return new Request("http://localhost/billing/webhook", {
    method: "POST",
    headers: { "stripe-signature": `t=${t},v1=${await referenceSign(body, secret, t)}` },
    body,
  });
}

Deno.test("billing webhook: public route, verified on the raw body, each event once", async () => {
  const { db, api, route } = billing();
  const hook = route("/billing/webhook");
  assertEquals(hook.access, "public");
  assertEquals(route("/billing/customers").access, undefined); // master

  const body = JSON.stringify({ id: "evt_1", type: "invoice.paid", data: { object: {} } });
  // Without an adapter, billing is off.
  assertEquals((await hook.handler(await webhookRequest(body))).status, 503);

  api.useAdapter(createStripeAdapter(KEY, { webhookSecrets: [SECRET], fetch: fakeFetch([]).fn }));
  const seen: string[] = [];
  api.onEvent("invoice.paid", (e: { id: string }) => {
    seen.push(e.id);
  });

  // Bad signature: 400 and no handler runs.
  const forged = await webhookRequest(body, "whsec_attacker");
  assertEquals((await hook.handler(forged)).status, 400);
  const unsigned = new Request("http://localhost/billing/webhook", { method: "POST", body });
  assertEquals((await hook.handler(unsigned)).status, 400);
  assertEquals(seen, []);

  const res = await hook.handler(await webhookRequest(body));
  assertEquals(res.status, 200);
  assertEquals(await res.json(), { received: true });
  assertEquals(seen, ["evt_1"]);
  assertEquals(db.rows._BillingEvent.length, 1);

  // Stripe retries the same event: acknowledged, handlers not run again.
  const again = await hook.handler(await webhookRequest(body));
  assertEquals((await again.json()).duplicate, true);
  assertEquals(seen, ["evt_1"]);
});

Deno.test("billing webhook: two deliveries at once run the handlers once, and Stripe asks again for the other", async () => {
  const { db, api, route } = billing();
  api.useAdapter(createStripeAdapter(KEY, { webhookSecrets: [SECRET], fetch: fakeFetch([]).fn }));
  let runs = 0;
  let fails = true;
  api.onEvent("invoice.paid", async () => {
    runs++;
    await new Promise((r) => setTimeout(r, 20));
    if (fails) throw new Error("handler down");
  });
  const body = JSON.stringify({ id: "evt_3", type: "invoice.paid" });
  const deliver = async () => route("/billing/webhook").handler(await webhookRequest(body));

  const down = await Promise.allSettled([deliver(), deliver()]);
  assertEquals(runs, 1);
  assertEquals(
    down.map((d) => d.status === "fulfilled" ? d.value.status : d.reason.message).sort(),
    [409, "handler down"],
  );
  assertEquals(db.rows._BillingEvent ?? [], []);

  fails = false;
  const up = await Promise.all([deliver(), deliver()]);
  assertEquals(runs, 2, "the failed event was handled again, once");
  assertEquals(up.map((r) => r.status).sort(), [200, 409]);
  assertEquals((await (await deliver()).json()).duplicate, true);
});

Deno.test("billing webhook: a failing handler answers 500 and the event is not recorded", async () => {
  const { db, api, route } = billing();
  api.useAdapter(createStripeAdapter(KEY, { webhookSecrets: [SECRET], fetch: fakeFetch([]).fn }));
  api.onEvent("*", () => {
    throw new Error("handler down");
  });
  const body = JSON.stringify({ id: "evt_2", type: "customer.created" });
  const req = await webhookRequest(body);
  await assertRejects(() => route("/billing/webhook").handler(req), Error, "handler down");
  assertEquals(db.rows._BillingEvent ?? [], []);
});

Deno.test("billing routes: create a customer through Stripe and map Stripe errors", async () => {
  const { db, api, route } = billing();
  const f = fakeFetch([
    ok({ id: "cus_77" }),
    fail(400, {
      type: "invalid_request_error",
      code: "resource_missing",
      message: "No such price",
    }),
  ]);
  api.useAdapter(createStripeAdapter(KEY, { fetch: f.fn, backoffMs: () => 0 }));
  const res = await route("/billing/customers").handler(
    new Request("http://x/billing/customers", {
      method: "POST",
      body: JSON.stringify({ userId: "u1", email: "a@example.com" }),
    }),
  );
  assertEquals(res.status, 201);
  assertEquals((await res.json()).customerId, "cus_77");
  assertEquals(db.rows._BillingCustomer[0].stripeCustomerId, "cus_77");

  const sub = await route("/billing/subscriptions").handler(
    new Request("http://x/billing/subscriptions", {
      method: "POST",
      body: JSON.stringify({ customerId: "cus_77", priceId: "price_missing" }),
    }),
  );
  assertEquals(sub.status, 400);
  assertEquals((await sub.json()).provider.code, "resource_missing");
});
