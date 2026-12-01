/**
 * /ready asks each dependency (observability.trait.ts): the database adapter's ping, or a cheap read
 * when it has none, and an external cache adapter. /health stays a liveness answer.
 */
import { assert, assertEquals } from "@std/assert";
import {
  ObservabilityTrait,
  runReadyChecks,
} from "../../src/traits/observability/observability.trait.ts";

type Route = { method: string; path: string; access?: string; handler: () => Promise<Response> };

function observability(traits: Record<string, unknown>) {
  const out = (ObservabilityTrait as any).create({ traits });
  // Quiet: failed checks are logged as warnings.
  out.logger.warn = () => {};
  const routes = out["observability-routes"] as Route[];
  return {
    ready: routes.find((r) => r.path === "/ready")!,
    health: routes.find((r) => r.path === "/health")!,
  };
}

Deno.test("ready: 200 when the database pings and the external cache answers", async () => {
  let pings = 0;
  const { ready } = observability({
    "database-crud": { ping: async () => void pings++ },
    cache: { adapter: { get: async () => null } },
  });
  assertEquals(ready.access, "public");
  const res = await ready.handler();
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.status, "ready");
  assertEquals(body.checks.database.status, "ok");
  assertEquals(body.checks.cache.status, "ok");
  assertEquals(pings, 1);
});

Deno.test("ready: 503 with the failing component when the database is down", async () => {
  const { ready, health } = observability({
    "database-crud": {
      ping: () => Promise.reject(new Error("connect ECONNREFUSED 10.0.0.5:27017")),
    },
  });
  const res = await ready.handler();
  assertEquals(res.status, 503);
  const body = await res.json();
  assertEquals(body.status, "unavailable");
  assertEquals(body.checks.database, {
    status: "fail",
    latencyMs: body.checks.database.latencyMs,
    error: "error",
  });
  // The error text (hosts, ports) does not leave the server: /ready is public.
  assert(!JSON.stringify(body).includes("ECONNREFUSED"));
  // The in-memory cache has nothing to reach: not checked.
  assertEquals(body.checks.cache, undefined);
  // Liveness does not depend on the database.
  assertEquals((await health.handler()).status, 200);
});

Deno.test("ready: without ping, a one-row read; a hung dependency fails by timeout", async () => {
  const reads: unknown[] = [];
  const { ready } = observability({
    "database-crud": { find: async (c: string, q: unknown) => void reads.push([c, q]) },
  });
  assertEquals((await ready.handler()).status, 200);
  assertEquals(reads, [["_SCHEMA", { where: {}, limit: 1 }]]);

  const report = await runReadyChecks({
    database: () => new Promise(() => {}),
    cache: async () => {},
  }, { timeoutMs: 20 });
  assertEquals(report.status, "unavailable");
  assertEquals(report.checks.database.error, "timeout");
  assertEquals(report.checks.cache.status, "ok");
});
