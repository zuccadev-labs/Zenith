/**
 * A month with more counters than one read may bring: the totals, the quota and the CSV count every one of them, and
 * a replica learns what the others counted. On a real MongoDB, which adds them up.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient, ObjectId } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { MeteringTrait, USAGE_DAY_CLASS } from "../../src/traits/metering/metering.trait.ts";
import { fakeDb } from "../unit/_fake_db.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const MONTH = "2026-12";
const row = (i: number) => ({
  appId: "app",
  tenantId: `t${i % 3}`,
  microApp: "crm",
  subject: i % 10 === 0 ? "operator:root" : `user:u${i % 1000}`,
  operation: `fn:f${i % 7}`,
  day: `${MONTH}-${String(1 + (i % 31)).padStart(2, "0")}`,
  month: MONTH,
  ok: 2,
  error: 1,
  denied: 1,
});
const check = async (
  // deno-lint-ignore no-explicit-any
  metering: any,
  n: number,
) => {
  const all = await metering.usage("app", MONTH);
  const operator = Math.ceil(n / 10) * 3;
  assertEquals(all.totals, {
    ok: 2 * n,
    error: n,
    denied: n,
    billable: 3 * n - operator,
    operator,
  });
  assertEquals(Object.keys(all.byTenant), ["t0", "t1", "t2"]);
  assertEquals(Object.keys(all.byDay).length, 31);
  const lines = (await metering.csv("app", MONTH)).trimEnd().split("\n").slice(1);
  assertEquals(lines.length, n);
  assertEquals(new Set(lines.map((l: string) => l.slice(0, 10))).size, 31);
};

Deno.test("metering: a month of several pages is added up whole without database aggregates", async () => {
  const db = fakeDb();
  const n = 12_000;
  db.rows[USAGE_DAY_CLASS] = Array.from({ length: n }, (_, i) => ({
    objectId: String(i).padStart(24, "0"),
    ...row(i),
  }));
  // deno-lint-ignore no-explicit-any
  await check((MeteringTrait as any).create({ traits: { db } }).metering, n);
});

Deno.test({
  name: "metering on MongoDB: 120,000 counters are all billed, and replicas see each other's",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const database = client.db(`metering${Date.now()}`);
    try {
      const n = 120_000;
      for (let i = 0; i < n; i += 20_000) {
        await database.collection(USAGE_DAY_CLASS).insertMany(
          Array.from({ length: 20_000 }, (_, j) => ({ _id: new ObjectId(), ...row(i + j) })),
        );
      }
      const adapter = createMongoAdapter(database);
      const db = createDb(() => adapter as never);
      let now = Date.parse(`${MONTH}-24T12:00:00Z`);
      const replica = () => {
        // deno-lint-ignore no-explicit-any
        const t = (MeteringTrait as any).create({ traits: { db } });
        t.metering.configure({ now: () => now });
        return t;
      };
      const [a, b] = [replica(), replica()];
      const started = performance.now();
      await check(a.metering, n);
      assert(performance.now() - started < 20_000);

      const mine = (await a.metering.usage("app", MONTH, "t0")).totals.billable;
      const g = {
        functionName: "f1",
        route: { method: "POST", path: "/functions/:name" },
        ctx: {
          appId: "app",
          tenantId: "t0",
          microApp: "crm",
          principal: { kind: "user", userId: "u1" },
        },
      };
      for (const r of [a, b]) {
        r.metering.setQuotaPolicy((q: { metric: string }) =>
          q.metric === "requestsPerMonth" ? mine + 5 : undefined
        );
        assertEquals(await r["metering-gate"].before(g), undefined);
      }
      for (let i = 0; i < 5; i++) a.metering.record(g, "ok");
      assertEquals((await a["metering-gate"].before(g)).status, 429);
      await a.metering.flush();
      // The other replica still has its own total; a minute later it reads again, without holding the request.
      assertEquals(await b["metering-gate"].before(g), undefined);
      now += 61_000;
      assertEquals(await b["metering-gate"].before(g), undefined);
      await b.metering.flush();
      assertEquals((await b["metering-gate"].before(g)).status, 429);
    } finally {
      await database.dropDatabase();
      await client.close();
    }
  },
});
