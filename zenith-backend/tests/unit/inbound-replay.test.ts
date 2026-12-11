/**
 * Replay protection for webhooks (security/inbound-replay.ts): a delivery id is accepted once within its time to
 * live, scopes are apart, an expired claim can be claimed again, and signed timestamps outside the window fail.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  claimDelivery,
  INBOUND_DELIVERY_CLASS,
  withinTolerance,
} from "../../src/security/inbound-replay.ts";
import { Zen, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { fakeDb } from "./_fake_db.ts";

Deno.test("claimDelivery: once per delivery and scope, again after it expires", async () => {
  const db = fakeDb() as any;
  const t0 = Date.UTC(2026, 11, 11);
  assert(await claimDelivery(db, "support:github", "d-1", { now: t0 }));
  assertEquals(await claimDelivery(db, "support:github", "d-1", { now: t0 + 1000 }), false);
  assert(await claimDelivery(db, "support:gitea", "d-1", { now: t0 }), "another scope is apart");
  assert(await claimDelivery(db, "support:github", "d-2", { now: t0 }));
  // One day by default: after it, the same id is new again (and the signed timestamp check covers that gap).
  assertEquals(await claimDelivery(db, "support:github", "d-1", { now: t0 + 86_399_000 }), false);
  assert(await claimDelivery(db, "support:github", "d-1", { now: t0 + 86_401_000 }));
  assertEquals(db.rows[INBOUND_DELIVERY_CLASS].length, 3);
});

Deno.test("claimDelivery: bad input and a database that cannot record are errors (fail closed)", async () => {
  const db = fakeDb() as any;
  await assertRejects(() => claimDelivery(db, "", "x"), TypeError, "scope");
  await assertRejects(() => claimDelivery(db, "a b", "x"), TypeError, "scope");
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
  // A duplicate insert lost to another replica is a replay, not an error.
  const raced = {
    ...db,
    read: (() => {
      let n = 0;
      return () => Promise.resolve(n++ === 0 ? null : { expiresAt: "2999-01-01T00:00:00Z" });
    })(),
    create: () => Promise.reject(new Error("E11000 duplicate key")),
  };
  assertEquals(await claimDelivery(raced, "s", "x"), false);
});

Deno.test("Zen.Crypto.claimDelivery uses the engine's database; withinTolerance checks signed timestamps", async () => {
  const saved = ZENITH_ENGINE.current;
  try {
    ZENITH_ENGINE.current = null;
    await assertRejects(() => Zen.Crypto.claimDelivery("s", "d"), Error, "not started");
    ZENITH_ENGINE.current = { db: fakeDb() };
    assert(await Zen.Crypto.claimDelivery("s", "d"));
    assertEquals(await Zen.Crypto.claimDelivery("s", "d"), false);
  } finally {
    ZENITH_ENGINE.current = saved;
  }
  const now = Date.now();
  assert(withinTolerance(Math.floor(now / 1000)));
  assert(withinTolerance(String(Math.floor(now / 1000) - 299)));
  assert(withinTolerance(now - 1000));
  assert(withinTolerance(new Date(now).toISOString()));
  assertEquals(withinTolerance(Math.floor(now / 1000) - 301), false);
  assertEquals(withinTolerance(Math.floor(now / 1000) + 301), false);
  assertEquals(withinTolerance("yesterday"), false);
  assertEquals(withinTolerance(null), false);
  assertEquals(Zen.Crypto.withinTolerance(Math.floor(now / 1000) - 50, 30), false);
});
