/**
 * Usage metering of features.saas (traits/billing/metering.ts and its call in core/server.trait.ts): requests are
 * counted per app, user and window, aggregated with increments, reported to Stripe as meter events with stable
 * identifiers, and a quota policy turns into 429. No network: Stripe is a fake fetch that records each request.
 */
import { assert, assertEquals } from "@std/assert";
import { createStripeAdapter } from "../../src/adapters/billing/stripe.adapter.ts";
import {
  createMeter,
  parseMeterEvents,
  USAGE_CLASS,
  windowId,
} from "../../src/traits/billing/metering.ts";
import { BillingTrait } from "../../src/traits/billing/billing.trait.ts";
import { withUsageMetering } from "../../src/core/server.trait.ts";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 30, 10, 15); // 10:15, inside the 10:00 window

/** In-memory db with what the meter uses: Increment, `$lte`, ordered and limited finds, caller-chosen ids. */
function memoryDb() {
  const rows: Record<string, Record<string, any>[]> = {};
  const table = (c: string) => (rows[c] ??= []);
  const match = (r: Record<string, any>, where: Record<string, any>) =>
    Object.entries(where).every(([k, v]) =>
      v && typeof v === "object" && "$lte" in v ? r[k] <= v.$lte : (r[k] ?? null) === (v ?? null)
    );
  const apply = (r: Record<string, any>, data: Record<string, any>) => {
    for (const [k, v] of Object.entries(data)) {
      r[k] = v?.__op === "Increment" ? (r[k] ?? 0) + v.amount : structuredClone(v);
    }
  };
  let seq = 0;
  const db = {
    rows,
    writes: 0,
    find: async (c: string, where: Record<string, any> = {}, opts: any = {}) => {
      let all = table(c).filter((r) => match(r, where));
      if (opts.order) all = [...all].sort((a, b) => a[opts.order] - b[opts.order]);
      return structuredClone(opts.limit ? all.slice(0, opts.limit) : all);
    },
    findOne: async (c: string, where: Record<string, any>) =>
      structuredClone(table(c).find((r) => match(r, where)) ?? null),
    read: async (c: string, id: string) =>
      structuredClone(table(c).find((r) => r.objectId === id) ?? null),
    create: async (c: string, data: Record<string, any>) => {
      const objectId = data.objectId ?? `o${++seq}`;
      if (table(c).some((r) => r.objectId === objectId)) throw new Error("E11000 duplicate key");
      db.writes++;
      table(c).push({ ...structuredClone(data), objectId });
      return { ...data, objectId };
    },
    updateIf: async (
      c: string,
      id: string,
      cond: Record<string, any>,
      data: Record<string, any>,
    ) => {
      const r = table(c).find((x) => x.objectId === id);
      if (!r || !match(r, cond)) return null;
      db.writes++;
      apply(r, data);
      return structuredClone(r);
    },
  };
  return db;
}

type Call = { url: string; headers: Headers; body: URLSearchParams };

function fakeStripe(responses: Array<() => Response> = []) {
  const calls: Call[] = [];
  const fetch = ((input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({
      url: String(input),
      headers: new Headers(init.headers),
      body: new URLSearchParams(String(init.body ?? "")),
    });
    const next = responses.shift();
    return Promise.resolve(next ? next() : Response.json({ object: "billing.meter_event" }));
  }) as typeof globalThis.fetch;
  const adapter = createStripeAdapter("sk_test_fixture_not_a_real_key", {
    fetch,
    maxRetries: 0,
    backoffMs: () => 0,
  });
  return { adapter, calls };
}

function setup(now = { t: T0 }) {
  const db = memoryDb();
  const stripe = fakeStripe();
  const meter = createMeter(db, () => stripe.adapter, {
    now: () => now.t,
    meterEvents: { api_requests: "api_calls" },
  });
  return { db, stripe, meter, now };
}

Deno.test("parseMeterEvents: metric=event pairs, ignoring blanks", () => {
  assertEquals(parseMeterEvents("api_requests=api_calls, bandwidth_bytes = bw ,,x="), {
    api_requests: "api_calls",
    bandwidth_bytes: "bw",
  });
  assertEquals(parseMeterEvents(undefined), {});
});

Deno.test("counting: buffered per app, user, metric and window; one document per window with increments", async () => {
  const { db, meter, now } = setup();
  await meter.consumeQuota("u1", "api_requests", 1, { appId: "a" });
  await meter.consumeQuota("u1", "api_requests", 1, { appId: "a" });
  await meter.consumeQuota("u1", "api_requests", 1, { appId: "b" });
  await meter.consumeQuota("u2", "bandwidth_bytes", 500, { appId: "a" });
  await meter.consumeQuota("u2", "bandwidth_bytes", 0, { appId: "a" }); // ignored
  assertEquals(db.rows[USAGE_CLASS], undefined); // nothing written during the request
  assertEquals(await meter.flush(), 3);

  const a1 = await db.read(
    USAGE_CLASS,
    await windowId({ appId: "a", userId: "u1" }, "api_requests", T0 - 15 * 60_000),
  );
  assertEquals([a1!.count, a1!.windowStart, a1!.windowEndMs], [
    2,
    "2026-11-30T10:00:00.000Z",
    Date.UTC(2026, 10, 30, 11),
  ]);

  // Another flush in the same window adds to the same document; the next window gets its own.
  await meter.consumeQuota("u1", "api_requests", 3, { appId: "a" });
  await meter.flush();
  now.t += HOUR;
  await meter.consumeQuota("u1", "api_requests", 1, { appId: "a" });
  await meter.flush();
  const docs = db.rows[USAGE_CLASS].filter((d) => d.appId === "a" && d.userId === "u1");
  assertEquals(docs.map((d) => d.count), [5, 1]);
});

Deno.test("two replicas add to the same window document (the second insert becomes an increment)", async () => {
  const db = memoryDb();
  const clock = () => T0;
  const one = createMeter(db, () => null, { now: clock });
  const two = createMeter(db, () => null, { now: clock });
  await one.consumeQuota("u1", "api_requests", 2, { appId: "a" });
  await two.consumeQuota("u1", "api_requests", 3, { appId: "a" });
  await Promise.all([one.flush(), two.flush()]);
  assertEquals(db.rows[USAGE_CLASS].length, 1);
  assertEquals(db.rows[USAGE_CLASS][0].count, 5);
});

Deno.test("a failed write goes back to the buffer and is written on the next flush", async () => {
  const { db, meter } = setup();
  const create = db.create;
  db.create = () => Promise.reject(new Error("mongo down"));
  const warn = console.warn;
  console.warn = () => {};
  await meter.consumeQuota("u1", "api_requests", 4, { appId: "a" });
  assertEquals(await meter.flush(), 0);
  console.warn = warn;
  assertEquals(meter.pending()[0].amount, 4);
  db.create = create;
  assertEquals(await meter.flush(), 1);
  assertEquals(db.rows[USAGE_CLASS][0].count, 4);
});

Deno.test("reporting: closed windows only, the delta as one meter event with a stable identifier", async () => {
  const { db, stripe, meter, now } = setup();
  await db.create("_BillingCustomer", { userId: "u1", stripeCustomerId: "cus_1" });
  await meter.consumeQuota("u1", "api_requests", 7, { appId: "a" });
  await meter.consumeQuota("u1", "bandwidth_bytes", 900, { appId: "a" }); // no meter: counted, not sent
  await meter.flush();
  assertEquals(await meter.report(), 0); // the window is still open
  assertEquals(stripe.calls.length, 0);

  now.t += HOUR;
  assertEquals(await meter.report(), 1);
  assertEquals(stripe.calls.length, 1);
  const call = stripe.calls[0];
  assert(call.url.endsWith("/v1/billing/meter_events"));
  assertEquals(call.body.get("event_name"), "api_calls");
  assertEquals(call.body.get("payload[stripe_customer_id]"), "cus_1");
  assertEquals(call.body.get("payload[value]"), "7");
  assertEquals(call.body.get("timestamp"), String(Date.UTC(2026, 10, 30, 11) / 1000 - 1));
  const w = db.rows[USAGE_CLASS].find((d) => d.metric === "api_requests")!;
  assertEquals(call.body.get("identifier"), `zenith_usage_${w.objectId}_7`);
  assertEquals(call.headers.get("Idempotency-Key"), `zenith_usage_${w.objectId}_7`);
  assertEquals([w.reported, w.unreported], [7, false]);
  const bw = db.rows[USAGE_CLASS].find((d) => d.metric === "bandwidth_bytes")!;
  assertEquals([bw.skipped, bw.unreported], ["no_meter", false]);

  // Nothing new: nothing sent. A late increment to the closed window sends only the delta.
  assertEquals(await meter.report(), 0);
  w.count += 2;
  w.unreported = true;
  assertEquals(await meter.report(), 1);
  assertEquals(stripe.calls[1].body.get("payload[value]"), "2");
  assertEquals(stripe.calls[1].body.get("identifier"), `zenith_usage_${w.objectId}_9`);
});

Deno.test("reporting: usage of a user without a Stripe customer is counted and skipped", async () => {
  const { db, stripe, meter, now } = setup();
  await meter.consumeQuota("u9", "api_requests", 3, { appId: "a" });
  await meter.flush();
  now.t += HOUR;
  assertEquals(await meter.report(), 0);
  assertEquals(stripe.calls.length, 0);
  assertEquals(db.rows[USAGE_CLASS][0].skipped, "no_customer");
});

Deno.test("reporting: a network failure leaves the window unreported; the retry sends the same identifier", async () => {
  const db = memoryDb();
  const now = { t: T0 };
  const failing = fakeStripe([() => {
    throw new TypeError("network down");
  }]);
  const meter = createMeter(db, () => failing.adapter, {
    now: () => now.t,
    meterEvents: { api_requests: "api_calls" },
  });
  await db.create("_BillingCustomer", { userId: "u1", stripeCustomerId: "cus_1" });
  await meter.consumeQuota("u1", "api_requests", 5, { appId: "a" });
  await meter.flush();
  now.t += HOUR;
  let failed = false;
  await meter.report().catch(() => (failed = true));
  assert(failed);
  assertEquals(db.rows[USAGE_CLASS][0].unreported, true);
  assertEquals(await meter.report(), 1);
  const ids = failing.calls.map((c) => c.body.get("identifier"));
  assertEquals(ids[0], ids[1]);
});

Deno.test("reporting: a Stripe rejection is retried up to the limit, then given up", async () => {
  const db = memoryDb();
  const now = { t: T0 };
  const reject = () =>
    new Response(
      JSON.stringify({ error: { type: "invalid_request_error", message: "no meter" } }),
      {
        status: 400,
      },
    );
  const stripe = fakeStripe([reject, reject]);
  const meter = createMeter(db, () => stripe.adapter, {
    now: () => now.t,
    meterEvents: { api_requests: "api_calls" },
    maxReportAttempts: 2,
  });
  await db.create("_BillingCustomer", { userId: "u1", stripeCustomerId: "cus_1" });
  await meter.consumeQuota("u1", "api_requests", 5, { appId: "a" });
  await meter.flush();
  now.t += HOUR;
  await meter.report();
  assertEquals(db.rows[USAGE_CLASS][0].reportAttempts, 1);
  await meter.report();
  const w = db.rows[USAGE_CLASS][0];
  assertEquals([w.skipped, w.unreported, w.lastError], ["rejected", false, "no meter"]);
});

Deno.test("reporting: without Stripe configured, usage is counted and nothing is sent", async () => {
  const db = memoryDb();
  const meter = createMeter(db, () => null, { now: () => T0 });
  await meter.consumeQuota("u1", "api_requests", 1, { appId: "a" });
  await meter.flush();
  assertEquals(await meter.report(), 0);
  assertEquals(db.rows[USAGE_CLASS][0].count, 1);
});

Deno.test("quotas: none by default; a policy limits a metric per window, counting the unflushed usage", async () => {
  const { meter, now } = setup();
  assertEquals((await meter.checkQuota("a", "u1", "api_requests")).allowed, true);
  meter.setQuotaPolicy(({ metric, userId }) =>
    metric === "api_requests" && userId !== "vip" ? 3 : undefined
  );
  for (let i = 0; i < 2; i++) await meter.consumeQuota("u1", "api_requests", 1, { appId: "a" });
  await meter.flush();
  await meter.consumeQuota("u1", "api_requests", 1, { appId: "a" });
  const q = await meter.checkQuota("a", "u1", "api_requests");
  assertEquals([q.allowed, q.used, q.limit], [false, 3, 3]);
  assertEquals((await meter.checkQuota("a", "vip", "api_requests")).allowed, true);
  assertEquals((await meter.checkQuota("b", "u1", "api_requests")).allowed, true); // another app
  now.t += HOUR; // a new window
  assertEquals((await meter.checkQuota("a", "u1", "api_requests")).allowed, true);
});

Deno.test("quotas: a restarted process reads the window's usage from MongoDB", async () => {
  const db = memoryDb();
  const first = createMeter(db, () => null, { now: () => T0 });
  await first.consumeQuota("u1", "api_requests", 5, { appId: "a" });
  await first.flush();
  const second = createMeter(db, () => null, { now: () => T0 });
  second.setQuotaPolicy(() => 5);
  assertEquals((await second.checkQuota("a", "u1", "api_requests")).allowed, false);
});

Deno.test("the billing trait provides billing-metering; the server meters signed-in requests and applies quotas", async () => {
  const db = memoryDb();
  const billing = (BillingTrait as any).create({ traits: { db } });
  const meter = billing["billing-metering"];
  assert(typeof meter.startBackground === "function");
  meter.configure({ now: () => T0 });

  let routed = 0;
  const dispatch = withUsageMetering(
    () => {
      routed++;
      return Promise.resolve(new Response("{}", { headers: { "Content-Length": "2" } }));
    },
    () => meter,
    "app1",
  );
  const req = new Request("http://x/classes/Note");
  const ana = { auth: { userId: "ana" } };
  await dispatch(req, ana);
  await dispatch(req, ana);
  await dispatch(req, {}); // anonymous and master requests are not metered
  assertEquals(
    meter.pending().map((p: any) => [p.appId, p.userId, p.metric, p.amount]),
    [["app1", "ana", "api_requests", 2], ["app1", "ana", "bandwidth_bytes", 4]],
  );

  meter.setQuotaPolicy(({ metric }: { metric: string }) =>
    metric === "api_requests" ? 2 : undefined
  );
  const refused = await dispatch(req, ana);
  assertEquals(refused.status, 429);
  assertEquals((await refused.json()).code, 155);
  assertEquals(routed, 3); // the refused request never reached the route
  assertEquals((await dispatch(req, { auth: { userId: "bob" } })).status, 200);

  // Without billing (features.saas off) the dispatch is untouched.
  const plain = withUsageMetering(() => Promise.resolve(new Response("ok")), () => undefined, "a");
  assertEquals(await (await plain(req, ana)).text(), "ok");
});
