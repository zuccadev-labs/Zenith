/**
 * Delivery records for webhooks (security/inbound-replay.ts): a delivery id is claimed once within its time to live,
 * scopes are apart, an expired claim is taken over atomically, a failed handler gives its claim back, the scope of
 * `Zen.Crypto` comes from the request (app, micro-app, customer), and signed timestamps outside the window fail.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  claimDelivery,
  INBOUND_DELIVERY_CLASS,
  onceDelivery,
  withinTolerance,
} from "../../src/security/inbound-replay.ts";
import { Zen, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { zenithContext } from "../../src/core/context.ts";
import { fakeDb } from "./_fake_db.ts";

Deno.test("claimDelivery: once per delivery and scope, again after it expires", async () => {
  const db = fakeDb() as any;
  const t0 = Date.UTC(2026, 11, 11);
  assert(await claimDelivery(db, "support:github", "d-1", { now: t0 }));
  assertEquals(await claimDelivery(db, "support:github", "d-1", { now: t0 + 1000 }), null);
  assert(await claimDelivery(db, "support:gitea", "d-1", { now: t0 }), "another scope is apart");
  assert(await claimDelivery(db, "support:github", "d-2", { now: t0 }));
  // One day by default: after it, the same id is new again.
  assertEquals(await claimDelivery(db, "support:github", "d-1", { now: t0 + 86_399_000 }), null);
  assert(await claimDelivery(db, "support:github", "d-1", { now: t0 + 86_401_000 }));
  assertEquals(db.rows[INBOUND_DELIVERY_CLASS].length, 3);
  // expiresAt is a date (what a TTL index needs).
  assertEquals(db.rows[INBOUND_DELIVERY_CLASS][0].expiresAt.__type, "Date");
});

Deno.test("claimDelivery: two replicas taking over one expired claim, only one wins", async () => {
  const db = fakeDb() as any;
  const t0 = Date.UTC(2026, 11, 11);
  await claimDelivery(db, "s", "d", { now: t0, ttlSeconds: 60 });
  const later = t0 + 120_000;
  // Both read the expired row before either writes.
  const slow = {
    ...db,
    read: async (c: string, id: string) => {
      const row = await db.read(c, id);
      await new Promise((r) => setTimeout(r, 5));
      return row;
    },
  };
  const wins = await Promise.all([
    claimDelivery(slow, "s", "d", { now: later }),
    claimDelivery(slow, "s", "d", { now: later }),
  ]);
  assertEquals(wins.filter(Boolean).length, 1);
  // A database without conditional updates cannot take one over: it fails closed.
  const { updateIf: _, ...plain } = db;
  await assertRejects(
    () => claimDelivery(plain, "s", "d", { now: later + 10 * 86_400_000 }),
    Error,
    "atomically",
  );
});

Deno.test("claimDelivery: release gives the delivery back, only the owner's claim", async () => {
  const db = fakeDb() as any;
  const t0 = Date.UTC(2026, 11, 11);
  const first = await claimDelivery(db, "s", "d", { now: t0, ttlSeconds: 60 });
  // Expired and taken over by another worker: the first one's release must not drop the new claim.
  const second = await claimDelivery(db, "s", "d", { now: t0 + 120_000 });
  assert(first && second);
  await first.release();
  assertEquals(await claimDelivery(db, "s", "d", { now: t0 + 121_000 }), null);
  await second.release();
  assert(await claimDelivery(db, "s", "d", { now: t0 + 122_000 }));
});

Deno.test("claimDelivery: one taken and given back between the read and the insert is free, not an error", async () => {
  const db = fakeDb() as any;
  let first = true;
  const busy = {
    ...db,
    create: async (cls: string, row: any) => {
      if (first) {
        first = false;
        throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
      }
      return await db.create(cls, row);
    },
  };
  assert(await claimDelivery(busy, "s", "d"));
  assertEquals(await claimDelivery(db, "s", "d"), null);
});

Deno.test("onceDelivery: a repeat does not run; a failure releases the claim for the retry", async () => {
  const db = fakeDb() as any;
  let runs = 0;
  await assertRejects(
    () =>
      onceDelivery(db, "s", "d", () => {
        runs++;
        throw new Error("downstream down");
      }),
    Error,
    "downstream down",
  );
  const ok = await onceDelivery(db, "s", "d", () => ++runs);
  assertEquals(ok, { first: true, result: 2 });
  assertEquals(await onceDelivery(db, "s", "d", () => ++runs), { first: false });
  assertEquals(runs, 2);
});

Deno.test("claimDelivery: bad input and a database that cannot record are errors (fail closed)", async () => {
  const db = fakeDb() as any;
  await assertRejects(() => claimDelivery(db, "", "x"), TypeError, "scope");
  await assertRejects(() => claimDelivery(db, "s", ""), TypeError, "deliveryId");
  await assertRejects(() => claimDelivery(db, "s", "x".repeat(300)), TypeError, "deliveryId");
  await assertRejects(
    () => claimDelivery(db, "s", "x", { ttlSeconds: 0 }),
    TypeError,
    "ttlSeconds",
  );
  await assertRejects(
    () => claimDelivery(db, "s", "x", { ttlSeconds: 31 * 86400 }),
    TypeError,
    "ttlSeconds",
  );
  const broken = { ...db, create: () => Promise.reject(new Error("down")) };
  await assertRejects(() => claimDelivery(broken, "s", "x"), Error, "could not be recorded");
  // A duplicate insert lost to another replica is a repeat, not an error.
  const raced = {
    ...db,
    read: (() => {
      let n = 0;
      return () =>
        Promise.resolve(
          n++ === 0
            ? null
            : { claim: "c", expiresAt: { __type: "Date", iso: "2999-01-01T00:00:00Z" } },
        );
    })(),
    create: () => Promise.reject(new Error("E11000 duplicate key")),
  };
  assertEquals(await claimDelivery(raced, "s", "x"), null);
});

Deno.test("claimDelivery: a TTL index on expiresAt is asked for once per database", async () => {
  const db = fakeDb() as any;
  const asked: unknown[] = [];
  db.createIndex = (...a: unknown[]) => (asked.push(a), Promise.resolve("ok"));
  await claimDelivery(db, "s", "a");
  await claimDelivery(db, "s", "b");
  assertEquals(asked, [[INBOUND_DELIVERY_CLASS, { expiresAt: 1 }, {
    name: "expiresAt_ttl",
    expireAfterSeconds: 0,
  }]]);
});

Deno.test("Zen.Crypto.claimDelivery: scoped to the request's app, micro-app and customer", async () => {
  const saved = ZENITH_ENGINE.current;
  const inbound = (tenantId: string, app = "support") => ({
    appId: "app1",
    tenantId,
    principal: { kind: "inbound" as const, app, tenantId },
  });
  try {
    ZENITH_ENGINE.current = null;
    await assertRejects(() => Zen.Crypto.claimDelivery("github", "d"), Error, "not started");
    ZENITH_ENGINE.current = { db: fakeDb() };
    // Outside a request, or inside tenantFrom (before there is a customer): refused.
    await assertRejects(() => Zen.Crypto.claimDelivery("github", "d"), Error, "only in a request");
    await assertRejects(
      () =>
        zenithContext.run(
          { appId: "app1", inboundUnverified: true },
          () => Zen.Crypto.claimDelivery("github", "d-9"),
        ),
      Error,
      "only in a request",
    );
    // An app's own webhook (no customer) claims in the app's namespace, apart from every customer's.
    assert(
      await zenithContext.run({ appId: "app1" }, () => Zen.Crypto.claimDelivery("github", "d-9")),
    );
    await assertRejects(
      () => zenithContext.run(inbound("acme"), () => Zen.Crypto.claimDelivery("a b", "d")),
      TypeError,
      "integration",
    );
    // Globex sends acme's next delivery id first: acme still gets its own.
    assert(
      await zenithContext.run(inbound("globex"), () => Zen.Crypto.claimDelivery("github", "d-9")),
    );
    assert(
      await zenithContext.run(inbound("acme"), () => Zen.Crypto.claimDelivery("github", "d-9")),
    );
    assertEquals(
      await zenithContext.run(inbound("acme"), () => Zen.Crypto.claimDelivery("github", "d-9")),
      null,
    );
    // Another micro-app of the same customer is apart too.
    assert(
      await zenithContext.run(
        inbound("acme", "billing"),
        () => Zen.Crypto.claimDelivery("github", "d-9"),
      ),
    );
    const r = await zenithContext.run(
      inbound("acme"),
      () => Zen.Crypto.onceDelivery("github", "d-10", () => "done"),
    );
    assertEquals(r, { first: true, result: "done" });
  } finally {
    ZENITH_ENGINE.current = saved;
  }
});

Deno.test("withinTolerance: signed timestamps in seconds, milliseconds or ISO", () => {
  const now = Date.now();
  assert(withinTolerance(Math.floor(now / 1000)));
  assert(withinTolerance(String(Math.floor(now / 1000) - 299), 300, now));
  assert(withinTolerance(now - 1000));
  assert(withinTolerance(new Date(now).toISOString()));
  assertEquals(withinTolerance(Math.floor(now / 1000) - 301, 300, now), false);
  assertEquals(withinTolerance(Math.floor(now / 1000) + 301, 300, now), false);
  assertEquals(withinTolerance("yesterday"), false);
  assertEquals(withinTolerance(null), false);
  assertEquals(Zen.Crypto.withinTolerance(Math.floor(now / 1000) - 50, 30), false);
});
