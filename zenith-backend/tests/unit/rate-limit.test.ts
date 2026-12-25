/**
 * Request limits: the counter stores (security/rate-limit-store.ts), their choice at boot, the memory fallback
 * when MongoDB fails, and the pipeline's per-IP limit, which an API key no longer goes through (it has its own).
 * The MongoDB store against a real server is in tests/integration/rate-limit-mongo.test.ts.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  memoryRateLimitStore,
  type RateLimitStore,
  rateLimitStoreKind,
  requestsPerMinute,
  withMemoryFallback,
} from "../../src/security/rate-limit-store.ts";
import { applyRateLimit, storeLimiter } from "../../src/core/pipeline.ts";
import { PerKeyRateLimiter } from "../../src/security/api-keys/middleware.ts";
import { RateLimitTrait } from "../../src/traits/security/ratelimit.trait.ts";
import type { ApiKeyRecord } from "../../src/security/api-keys/types.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";

Deno.test("rate limit: the memory store counts per key and fixed window, and resets", async () => {
  const s = memoryRateLimitStore();
  const t0 = 1_000_000_040_000; // 20 s into a minute
  assertEquals(await s.hit("a", 60_000, t0), 1);
  assertEquals(await s.hit("a", 60_000, t0 + 1), 2);
  assertEquals(await s.hit("b", 60_000, t0), 1);
  assertEquals(await s.peek("a", 60_000, t0 + 2), 2);
  // The next window starts from zero.
  assertEquals(await s.hit("a", 60_000, t0 + 40_000), 1);
  await s.reset("a");
  assertEquals(await s.peek("a", 60_000, t0 + 40_001), 0);
  assertEquals(await s.peek("b", 60_000, t0 + 1), 1);
});

Deno.test("rate limit: store kind is the env, else the config, else mongo in production and memory otherwise", () => {
  assertEquals(rateLimitStoreKind(undefined, false, undefined), "memory");
  assertEquals(rateLimitStoreKind(undefined, true, undefined), "mongo");
  assertEquals(rateLimitStoreKind("memory", true, undefined), "memory");
  assertEquals(rateLimitStoreKind("memory", true, "mongo"), "mongo");
  assertThrows(() => rateLimitStoreKind("redis", false, undefined), Error, "memory");
});

function failing(kind: "mongo", how: "error" | "hang"): RateLimitStore {
  const fail = () =>
    how === "error"
      ? Promise.reject(new Error("connection refused"))
      : new Promise<never>(() => {});
  return { kind, hit: fail, peek: fail, reset: fail };
}

Deno.test("rate limit: a failing or silent store counts in memory (fail open) and warns once a minute", async () => {
  for (const how of ["error", "hang"] as const) {
    const logs: string[] = [];
    const s = withMemoryFallback(failing("mongo", how), memoryRateLimitStore(), {
      timeoutMs: 20,
      log: (m) => logs.push(m),
    });
    assertEquals(s.kind, "mongo");
    assertEquals(await s.hit("k", 60_000), 1);
    assertEquals(await s.hit("k", 60_000), 2);
    assertEquals(logs.length, 1, how);
    assert(logs[0].includes("memory"), logs[0]);
  }
});

Deno.test("rate limit: a working primary store is used as is", async () => {
  const primary = memoryRateLimitStore();
  const s = withMemoryFallback(primary, memoryRateLimitStore(), { log: () => {} });
  await s.hit("k", 60_000);
  assertEquals(await primary.peek("k", 60_000), 1);
});

Deno.test("rate limit: signing up on /classes/_User shares the strict limit of POST /users", async () => {
  const step = applyRateLimit(storeLimiter(memoryRateLimitStore()), 1000);
  const ask = (method: string, path: string) =>
    // deno-lint-ignore no-explicit-any
    step(
      new Request(`http://x${path}`, { method }),
      { appId: "a", clientIp: "203.0.113.9" } as any,
    );
  for (let i = 0; i < 10; i++) await ask("POST", i % 2 ? "/users" : "/classes/_User");
  await assertRejects(() => Promise.resolve(ask("POST", "/classes/_User")));
  await ask("GET", "/classes/_User");
});

const record = (rpm: number): ApiKeyRecord => ({
  id: "KEY00001",
  prefix: "sk",
  env: "live",
  appId: "app1",
  hash: "x",
  scopes: [],
  name: "k",
  createdAt: new Date().toISOString(),
  createdBy: "test",
  rateLimit: { requestsPerMinute: rpm },
  metadata: {},
});

Deno.test("rate limit: the per-key limit counts in the store when it has one", async () => {
  const store = memoryRateLimitStore();
  const limiter = new PerKeyRateLimiter(() => store);
  assertEquals(await limiter.check(record(2)), true);
  assertEquals(await limiter.check(record(2)), true);
  assertEquals(await limiter.check(record(2)), false);
  assertEquals(await store.peek("key:KEY00001", 60_000), 3);
  // 0 is no limit, and does not count.
  assertEquals(await limiter.check(record(0)), true);
});

const req = (path: string, method = "GET") => new Request(`http://x${path}`, { method });
const anon: ZenithRequestContext = { appId: "a", clientIp: "203.0.113.7" };
const withKey: ZenithRequestContext = {
  ...anon,
  apiKey: {
    id: "KEY00001",
    prefix: "pk",
    env: "live",
    appId: "a",
    name: "web",
    scopes: ["data:read"],
    rateLimit: { requestsPerMinute: 1000 },
  },
};

async function status(
  step: ReturnType<typeof applyRateLimit>,
  r: Request,
  ctx: ZenithRequestContext,
) {
  try {
    await step(r, ctx);
    return 200;
  } catch (e) {
    return (e as { httpStatus: number }).httpStatus;
  }
}

Deno.test("rate limit: an API key is not held to the per-IP limit, except on log-in and sign-up", async () => {
  const store = memoryRateLimitStore();
  const step = applyRateLimit(storeLimiter(store));
  // 150 requests with a key from one address: the per-IP 100 does not apply.
  for (let i = 0; i < 150; i++) {
    assertEquals(await status(step, req("/classes/Note"), withKey), 200);
  }
  assertEquals(await store.peek("api:203.0.113.7", 60_000), 0);
  // Without a key the 101st is a 429.
  for (let i = 0; i < 100; i++) assertEquals(await status(step, req("/classes/Note"), anon), 200);
  assertEquals(await status(step, req("/classes/Note"), anon), 429);
  // Log-in keeps its per-address limit with a key: a publishable key ships in every client.
  for (let i = 0; i < 10; i++) {
    assertEquals(await status(step, req("/login", "POST"), withKey), 200);
  }
  assertEquals(await status(step, req("/login", "POST"), withKey), 429);
  // The master key is not limited.
  assertEquals(await status(step, req("/login", "POST"), { ...anon, masterKey: true }), 200);
});

Deno.test("rate limit: the trait counts in the store the boot gives it; its admin routes read and reset it", async () => {
  const caps = (RateLimitTrait as any).create({ traits: {} });
  const rl = caps["ratelimit"];
  const shared = memoryRateLimitStore();
  rl.useStore(shared);
  const step = applyRateLimit(rl);
  await status(step, req("/classes/Note"), anon);
  await status(step, req("/classes/Note"), anon);
  assertEquals(await shared.peek("api:203.0.113.7", 60_000), 2);

  const [get, del] = caps["ratelimit-routes"];
  const res = await get.handler(req("/ratelimit/api%3A203.0.113.7"));
  assertEquals((await res.json()).count, 2);
  assertEquals((await del.handler(req("/ratelimit/api%3A203.0.113.7", "DELETE"))).status, 204);
  assertEquals(await shared.peek("api:203.0.113.7", 60_000), 0);
});

Deno.test("rate limit: without a limiter the pipeline fails closed", async () => {
  await assertRejects(() => applyRateLimit(undefined)(req("/x"), anon));
});

Deno.test("rate limit: EMQX with the shared MQTT secret is not held to the per-IP limit; without it, it is", async () => {
  Deno.env.set("ZENITH_IOT_MQTT_SECRET", "s".repeat(32));
  try {
    const step = applyRateLimit(storeLimiter(memoryRateLimitStore()));
    const mqtt = (secret?: string) => {
      const r = req("/iot/mqtt/auth", "POST");
      if (secret) r.headers.set("Zen-MQTT-Secret", secret);
      return r;
    };
    for (let i = 0; i < 150; i++) assertEquals(await status(step, mqtt("s".repeat(32)), anon), 200);
    for (let i = 0; i < 100; i++) assertEquals(await status(step, mqtt("wrong"), anon), 200);
    assertEquals(await status(step, mqtt("wrong"), anon), 429);
  } finally {
    Deno.env.delete("ZENITH_IOT_MQTT_SECRET");
  }
});

Deno.test("rate limit: requestsPerMinute raises the per-address limit, never the one of sign-in", async () => {
  const step = applyRateLimit(storeLimiter(memoryRateLimitStore()), 250);
  for (let i = 0; i < 250; i++) assertEquals(await status(step, req("/classes/Note"), anon), 200);
  assertEquals(await status(step, req("/classes/Note"), anon), 429);
  for (let i = 0; i < 10; i++) assertEquals(await status(step, req("/login", "POST"), anon), 200);
  assertEquals(await status(step, req("/login", "POST"), anon), 429);
});

Deno.test("rate limit: requestsPerMinute comes from the environment, then the configuration; a bad one throws", () => {
  assertEquals(requestsPerMinute(undefined, undefined), 100);
  assertEquals(requestsPerMinute(600, undefined), 600);
  assertEquals(requestsPerMinute(600, "50"), 50);
  for (const bad of [0, -1, 1.5, NaN, 2_000_000]) {
    assertThrows(() => requestsPerMinute(bad, undefined), Error, "requestsPerMinute");
  }
  assertThrows(() => requestsPerMinute(undefined, "many"), Error, "requestsPerMinute");
});
