/**
 * The MongoDB rate limit store against a real server (ZENITH_TEST_MONGO): two "replicas" share one count, a
 * burst of concurrent hits loses none, the TTL index exists, and a store whose server is gone counts in memory.
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import {
  memoryRateLimitStore,
  mongoRateLimitStore,
  withMemoryFallback,
} from "../../src/security/rate-limit-store.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "rate limit (mongo): replicas share the count, concurrent hits are all counted, TTL index",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const client = new MongoClient(MONGO!);
    await client.connect();
    const db = client.db(`zenith_ratelimit_${Date.now()}`);
    try {
      const a = mongoRateLimitStore(db);
      const b = mongoRateLimitStore(db);
      const now = Date.now();
      assertEquals(await a.hit("api:203.0.113.7", 60_000, now), 1);
      assertEquals(await b.hit("api:203.0.113.7", 60_000, now), 2);
      assertEquals(await a.peek("api:203.0.113.7", 60_000, now), 2);

      // 50 at once from both replicas, starting a fresh key (concurrent upserts of one window).
      // Several rounds: an upsert loses counts on FerretDB in most of them, not in all.
      for (let round = 1; round <= 10; round++) {
        const counts = await Promise.all(
          Array.from({ length: 50 }, (_, i) => (i % 2 ? a : b).hit(`key:K${round}`, 60_000, now)),
        );
        assertEquals(counts.sort((x, y) => x - y), Array.from({ length: 50 }, (_, i) => i + 1));
      }

      const ttl = (await db.collection("_RateLimit").indexes()).find((i) => i.key?.expiresAt === 1);
      assertEquals(ttl?.expireAfterSeconds, 0);

      await b.reset("key:K1");
      assertEquals(await a.peek("key:K1", 60_000, now), 0);
      assertEquals(await a.peek("api:203.0.113.7", 60_000, now), 2);
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name: "rate limit (mongo): with the server gone the requests count in memory instead of failing",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    // A closed client: every operation fails at once.
    const client = new MongoClient(MONGO!, { serverSelectionTimeoutMS: 200 });
    await client.connect();
    const db = client.db(`zenith_ratelimit_down_${Date.now()}`);
    await client.close();
    const logs: string[] = [];
    const s = withMemoryFallback(mongoRateLimitStore(db), memoryRateLimitStore(), {
      timeoutMs: 500,
      log: (m) => logs.push(m),
    });
    assertEquals(await s.hit("api:x", 60_000), 1);
    assertEquals(await s.hit("api:x", 60_000), 2);
    assertEquals(logs.length, 1);
    assert(logs[0].includes("mongo"), logs[0]);
  },
});
