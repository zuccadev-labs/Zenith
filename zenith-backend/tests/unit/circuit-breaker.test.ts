/** The circuit breaker of the resilience piece: it opens, fails fast, probes and closes again. */
import { assertEquals, assertRejects } from "@std/assert";
import { CircuitBreakerTrait } from "../../src/traits/resilience/circuit.breaker.trait.ts";

const breaker = () => (CircuitBreakerTrait as any).create({ traits: {} }).resilience;
const options = { threshold: 3, resetTimeoutMs: 1000 };
const down = () => Promise.reject(new Error("service down"));
const up = () => Promise.resolve("ok");

Deno.test("circuit breaker: consecutive failures open it, and then nothing is called", async () => {
  const b = breaker();
  for (let i = 0; i < 3; i++) {
    await assertRejects(() => b.execute("api", down, options), Error, "down");
  }
  let called = false;
  const call = () => (called = true, up());
  await assertRejects(() => b.execute("api", call, options), Error, "circuit breaker open");
  assertEquals(called, false);
  assertEquals(await b.execute("api", call, { ...options, fallback: () => "cached" }), "cached");
  assertEquals(await b.execute("other", up, options), "ok");
});

Deno.test("circuit breaker: a success in between resets the count", async () => {
  const b = breaker();
  for (const fn of [down, down, up, down, down]) {
    await b.execute("api", fn, options).catch(() => {});
  }
  assertEquals(b.getState("api").state, "closed");
});

Deno.test("circuit breaker: after the wait it probes; two successes close it, one failure reopens it", async () => {
  const realNow = Date.now;
  let skipped = 0;
  Date.now = () => realNow() + skipped;
  using _clock = { [Symbol.dispose]: () => void (Date.now = realNow) };
  const b = breaker();
  const open = async () => {
    for (let i = 0; i < 3; i++) await b.execute("api", down, options).catch(() => {});
    assertEquals(b.getState("api").state, "open");
    skipped += 1001;
  };
  await open();
  await b.execute("api", down, options).catch(() => {});
  assertEquals(b.getState("api").state, "open");
  skipped += 1001;
  await b.execute("api", up, options);
  assertEquals(b.getState("api").state, "half-open");
  await b.execute("api", up, options);
  assertEquals(b.getState("api").state, "closed");
});
