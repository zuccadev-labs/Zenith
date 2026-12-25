/** Feature flags: stored, stable percentages, targeting, and what a client may and may not see. */
import { assert, assertEquals } from "@std/assert";
import { Zen, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { zenithContext } from "../../src/core/context.ts";
import {
  FeatureFlagsTrait,
  rolloutBucket,
} from "../../src/traits/featureflags/featureflags.trait.ts";
import { ZenithErrors } from "../../src/core/errors.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

function piece(db: Any = memDb(), traits: Any = {}) {
  const caps = (FeatureFlagsTrait as Any).create({ traits: { db, ...traits } });
  return { db, flags: caps.featureflags, call: routerFor(caps["featureflags-routes"]) };
}
/** A role, with its members and child roles as Parse Relations. */
async function named(db: Any, name: string, users: string[], roles: string[] = []) {
  const { objectId: owningId } = await db.create("_Role", { name });
  for (const relatedId of users) await db.create("_Join:users:_Role", { owningId, relatedId });
  for (const relatedId of roles) await db.create("_Join:roles:_Role", { owningId, relatedId });
  return { objectId: owningId };
}

Deno.test("flags: only the master key manages them", async () => {
  const { call } = piece();
  for (const ctx of [anon, user("u"), keyOnly]) {
    for (
      const [m, p] of [
        ["GET", "/zen/flags"],
        ["POST", "/zen/flags"],
        ["GET", "/zen/flags/x"],
        ["PUT", "/zen/flags/x"],
        ["DELETE", "/zen/flags/x"],
        ["GET", "/zen/flags/x/evaluate"],
      ]
    ) {
      const { status } = await call(ctx, m, p, m === "GET" ? undefined : {});
      assert(status === 401 || status === 403, `${m} ${p}: ${status}`);
    }
  }
});

Deno.test("flags: created, changed and deleted at runtime, and still there in a new process", async () => {
  const { db, call, flags } = piece();
  const { status, body } = await call(master, "POST", "/zen/flags", { name: "checkout" });
  assertEquals([status, body.enabled, body.rolloutPercentage, body.clientVisible], [
    201,
    false,
    100,
    false,
  ]);
  assertEquals(await flags.evaluate("checkout", { userId: "u" }), {
    enabled: false,
    reason: "off",
  });
  await call(master, "PUT", "/zen/flags/checkout", { enabled: true });
  assertEquals((await flags.evaluate("checkout", { userId: "u" })).reason, "everyone");
  const other = piece(db);
  assertEquals((await other.flags.evaluate("checkout")).enabled, true);
  assertEquals((await call(master, "GET", "/zen/flags")).body.results.length, 1);
  assertEquals((await call(master, "POST", "/zen/flags", { name: "checkout" })).body.code, 137);
  assertEquals((await call(master, "DELETE", "/zen/flags/checkout")).body, {});
  assertEquals((await call(master, "GET", "/zen/flags/checkout")).status, 404);
  assertEquals(await flags.evaluate("checkout"), { enabled: false, reason: "unknown" });
});

Deno.test("flags: a percentage is stable per user, near its size, and raising it only adds people", async () => {
  const { flags } = piece();
  const ids = Array.from({ length: 600 }, (_, i) => `user${i}`);
  const on = async (name: string) => {
    const out: string[] = [];
    for (const userId of ids) {
      if ((await flags.evaluate(name, { userId })).enabled) out.push(userId);
    }
    return out;
  };
  await flags.create({ name: "a", enabled: true, rolloutPercentage: 20 });
  await flags.create({ name: "b", enabled: true, rolloutPercentage: 20 });
  const at20 = await on("a");
  assert(at20.length > 80 && at20.length < 160, `${at20.length} of 600`);
  assertEquals(await on("a"), at20);
  const other = new Set(await on("b"));
  assert(at20.filter((x) => other.has(x)).length < 60, "each flag picks its own people");
  await flags.update("a", { rolloutPercentage: 50 });
  const at50 = new Set(await on("a"));
  assert(at20.every((x) => at50.has(x)) && at50.size > at20.length);
  // The place is the same in every version of the engine: a change here moves people between groups.
  assertEquals(await rolloutBucket("a", "user1"), 69.26);
  // Nobody to place: a partial flag is off. An installation is placed as a user is.
  assertEquals((await flags.evaluate("a")).enabled, false);
  const device = await flags.evaluate("a", { installationId: "user1" });
  assertEquals(device.enabled, at50.has("user1"));
  await flags.update("a", { rolloutPercentage: 0 });
  assertEquals(await on("a"), []);
});

Deno.test("flags: targeting by user, inherited role, segment and beta channel", async () => {
  const db = memDb();
  const staff = await named(db, "staff", ["ana"]);
  await named(db, "everyone-in", [], [staff.objectId]);
  await named(db, "testers", ["bea"]);
  const { flags } = piece(db, {
    segmentation: {
      isMember: (name: string, id: string) => {
        if (name === "gone") return Promise.reject(ZenithErrors.notFound("Segment", name));
        return Promise.resolve(name === "vip" && id === "carl");
      },
    },
    "apps-catalog": { betaRole: () => "testers" },
  });
  const who = async (targeting: Any) => {
    await flags.remove("t").catch(() => {});
    await flags.create({ name: "t", enabled: true, targeting });
    const out: string[] = [];
    for (const userId of ["ana", "bea", "carl", "dan"]) {
      const r = await flags.evaluate("t", { userId });
      if (r.enabled) out.push(`${userId}:${r.reason}`);
    }
    return out;
  };
  assertEquals(await who({ users: ["dan"] }), ["dan:target"]);
  assertEquals(await who({ roles: ["everyone-in"] }), ["ana:target"]);
  assertEquals(await who({ beta: true }), ["bea:target"]);
  assertEquals(await who({ segments: ["gone", "vip"], roles: ["staff"] }), [
    "ana:target",
    "carl:target",
  ]);
  // Targeting never turns on a flag that is off, and nobody without a session is targeted.
  await flags.update("t", { enabled: false });
  assertEquals((await flags.evaluate("t", { userId: "carl" })).reason, "off");
  await flags.update("t", { enabled: true });
  assertEquals((await flags.evaluate("t", { installationId: "carl" })).enabled, false);
});

Deno.test("flags: a client gets its answers, never a rule nor the name of a hidden flag", async () => {
  const { flags, call } = piece();
  await flags.create({
    name: "shown",
    description: "for ana",
    enabled: true,
    clientVisible: true,
    targeting: { users: ["ana"] },
  });
  await flags.create({ name: "secret-launch", enabled: true });
  assertEquals((await call(user("ana"), "GET", "/flags")).body, { flags: { shown: true } });
  assertEquals((await call(user("bob"), "GET", "/flags")).body, { flags: { shown: false } });
  // Asking for another user does not work.
  assertEquals((await call(anon, "GET", "/flags?userId=ana")).body, { flags: { shown: false } });
  assertEquals((await call(master, "GET", "/zen/flags/shown/evaluate?userId=ana")).body, {
    name: "shown",
    enabled: true,
    reason: "target",
  });
});

Deno.test("flags: a definition that makes no sense is refused", async () => {
  const { call, db } = piece();
  for (
    const change of [
      { name: "a b" },
      { rolloutPercentage: 101 },
      { rolloutPercentage: "20" },
      { enabled: "yes" },
      { targeting: { users: "ana" } },
      { targeting: { plan: ["pro"] } },
      { targeting: { segments: ["vip"] } }, // the piece is off here
      { other: 1 },
    ]
  ) {
    const r = await call(master, "POST", "/zen/flags", { name: "x", ...change });
    assertEquals([r.status, r.body.code], [400, 142], JSON.stringify(change));
  }
  assertEquals(db.rows._FeatureFlag ?? [], []);
});

Deno.test("Zen.Flags answers for the user of the request, or the one given", async () => {
  const { flags } = piece();
  await flags.create({ name: "x", enabled: true, targeting: { users: ["ana"] } });
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = { featureflags: flags } as Any;
  try {
    assertEquals(await Zen.Flags.isEnabled("x"), false);
    assertEquals(await Zen.Flags.isEnabled("x", { userId: "ana" }), true);
    await zenithContext.run({ appId: "a", auth: { userId: "ana", roles: [] } } as Any, async () => {
      assertEquals(await Zen.Flags.isEnabled("x"), true);
      assertEquals(await Zen.Flags.all(), { x: true });
    });
  } finally {
    ZENITH_ENGINE.current = before;
  }
});
