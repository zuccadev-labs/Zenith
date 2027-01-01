import { assert, assertEquals, assertRejects } from "@std/assert";
import { LogBuffer, parseLogQuery } from "../../src/traits/observability/log-buffer.ts";
import { ObservabilityTrait } from "../../src/traits/observability/observability.trait.ts";
import { ENGINE_MIGRATIONS, MigrationTrait } from "../../src/traits/migration/migration.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { fakeDb } from "./_fake_db.ts";

type Route = { method: string; path: string; access?: string; handler: (req: Request) => any };

const route = (routes: Route[], method: string, path: string) => {
  const r = routes.find((x) => x.method === method && x.path === path);
  if (!r) throw new Error(`no route ${method} ${path}`);
  return r;
};

Deno.test("log buffer: keeps the last N entries, filters by minimum level, service and seq", () => {
  const b = new LogBuffer(3);
  b.push("debug", "a");
  b.push("info", "b", [], "crm");
  b.push("warn", "c");
  b.push("error", "d", [new Error("boom")]);
  const all = b.query();
  assertEquals(all.map((e) => e.message), ["b", "c", "d"], "the oldest left");
  assertEquals(b.query({ level: "warn" }).map((e) => e.message), ["c", "d"]);
  assertEquals(b.query({ service: "crm" }).map((e) => e.message), ["b"]);
  assertEquals(b.query({ limit: 1 }).map((e) => e.message), ["d"]);
  assertEquals(b.query({ afterSeq: all[1].seq }).map((e) => e.message), ["d"]);
  assertEquals(all[2].args, [{ name: "Error", message: "boom" }], "errors become JSON");
});

Deno.test("log buffer: bad filters are an error, not ignored", () => {
  assertEquals(typeof parseLogQuery(new URL("http://x/?level=loud")), "string");
  assertEquals(typeof parseLogQuery(new URL("http://x/?limit=0")), "string");
  assertEquals(typeof parseLogQuery(new URL("http://x/?limit=1001")), "string");
  assertEquals(typeof parseLogQuery(new URL("http://x/?since=yesterday")), "string");
  assertEquals(parseLogQuery(new URL("http://x/?level=WARN&limit=5")), { level: "warn", limit: 5 });
});

function observability() {
  const out = (ObservabilityTrait as any).create({ traits: {} });
  return {
    telemetry: out.telemetry,
    logger: out.logger,
    routes: out["observability-routes"] as Route[],
    buffer: out["log-buffer"] as LogBuffer,
  };
}

Deno.test("GET /zen/logs: master only, returns what the logger wrote", async () => {
  const { telemetry, logger, routes } = observability();
  const r = route(routes, "GET", "/zen/logs");
  assertEquals(r.access, undefined, "no access declared: master");
  const quiet = console.log, quietWarn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    telemetry.info("boot done");
    logger.child({ service: "billing" }).warn("card declined", { id: 1 });
  } finally {
    console.log = quiet;
    console.warn = quietWarn;
  }
  const res = await r.handler(new Request("http://x/zen/logs?level=warn"));
  const body = await res.json();
  assertEquals(body.count, 1);
  assertEquals(body.results[0].message, "card declined");
  assertEquals(body.results[0].service, "billing");
  assertEquals(body.results[0].args, [{ id: 1 }]);
  let err: unknown;
  try {
    await r.handler(new Request("http://x/zen/logs?level=loud"));
  } catch (e) {
    err = e;
  }
  assert(err instanceof ZenithError && err.httpStatus === 400);
});

Deno.test("GET /zen/logs/stream: backlog then live entries as SSE; cancel unsubscribes", async () => {
  const { telemetry, routes, buffer } = observability();
  const r = route(routes, "GET", "/zen/logs/stream");
  const quiet = console.log, quietErr = console.error, quietDebug = console.debug;
  console.log = () => {};
  console.error = () => {};
  console.debug = () => {};
  try {
    telemetry.info("before");
    const ctl = new AbortController();
    const res: Response = r.handler(
      new Request("http://x/zen/logs/stream?level=info", { signal: ctl.signal }),
    );
    assertEquals(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    const first = dec.decode((await reader.read()).value);
    assert(first.includes('"message":"before"'), first);
    telemetry.debug("filtered out");
    telemetry.error("after");
    const second = dec.decode((await reader.read()).value);
    assert(second.startsWith("id: "), second);
    assert(second.includes('"message":"after"'), second);
    assertEquals(buffer.subscribers, 1);
    await reader.cancel();
    assertEquals(buffer.subscribers, 0, "a closed stream stops listening");
  } finally {
    console.log = quiet;
    console.error = quietErr;
    console.debug = quietDebug;
  }
});

function migrations() {
  const db = fakeDb();
  const out = (MigrationTrait as any).create({ traits: { db, schema: {} } });
  return { db, runner: out.migrations, routes: out["migration-routes"] as Route[] };
}

const silently = async <T>(fn: () => Promise<T>): Promise<T> => {
  const log = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
  }
};

Deno.test("migrations: status, run in name order, rollback; all master only", async () => {
  const { runner, routes } = migrations();
  for (const r of routes) assertEquals(r.access, undefined, `${r.path} is master only`);
  const order: string[] = [];
  for (const name of ["002_b", "001_a"]) {
    runner.register({
      name,
      up: async () => void order.push(`up ${name}`),
      down: async () => void order.push(`down ${name}`),
    });
  }
  const status = route(routes, "GET", "/zen/migrations/status");
  let st = await (await status.handler(new Request("http://x"))).json();
  assertEquals(st.total, 2);
  assertEquals(st.pending, 2);

  const run = route(routes, "POST", "/zen/migrations/run");
  const ran = await silently(async () =>
    await (await run.handler(new Request("http://x", { method: "POST" }))).json()
  );
  assertEquals(ran.applied, 2);
  assertEquals(order, ["up 001_a", "up 002_b"]);
  st = await (await status.handler(new Request("http://x"))).json();
  assertEquals(st.pending, 0);
  assert(st.migrations.every((m: any) => m.status === "applied" && m.appliedAt));

  const again = await silently(async () =>
    await (await run.handler(new Request("http://x", { method: "POST" }))).json()
  );
  assertEquals(again.applied, 0, "nothing pending");

  const rollback = route(routes, "POST", "/zen/migrations/rollback");
  const rb = await silently(async () =>
    await (await rollback.handler(
      new Request("http://x", { method: "POST", body: JSON.stringify({ steps: 1 }) }),
    )).json()
  );
  assertEquals(rb.migrations, [{ name: "002_b", status: "reverted" }]);
  st = await (await status.handler(new Request("http://x"))).json();
  assertEquals(st.pending, 1);

  const bad = await rollback.handler(
    new Request("http://x", { method: "POST", body: JSON.stringify({ steps: 0 }) }),
  );
  assertEquals(bad.status, 400);
});

Deno.test("migrations: rollback undoes the project's last applied one, never the engine's", async () => {
  const { db, runner, routes } = migrations();
  const undone: string[] = [];
  const names = ["20260101000000_first", "20250101000000_late", "old_one", "erp_002_customer_acl"];
  for (const name of names) {
    runner.register({
      name,
      up: async () => {},
      down: async () => void undone.push(name),
    });
  }
  const at = (day: string) => `${day}T00:00:00.000Z`;
  db.rows._Migration = [
    { name: names[0], appliedAt: at("2026-01-02") },
    { name: names[1], appliedAt: at("2026-03-01") },
    // A record without `appliedAt` counts from when it was written.
    { name: names[2], createdAt: at("2026-02-01") },
    { name: names[3], appliedAt: at("2026-12-01") },
  ];

  const st = await (await route(routes, "GET", "/zen/migrations/status").handler(
    new Request("http://x"),
  )).json();
  assertEquals(
    st.migrations.filter((m: any) => m.engine).map((m: any) => m.name),
    ["erp_002_customer_acl"],
  );
  assert(st.migrations.every((m: any) => m.appliedAt));

  assertEquals((await silently(() => runner.rollback(1)) as any).reverted, 1);
  assertEquals(undone, [names[1]], "the last one applied, whatever its name");
  assertEquals((await silently(() => runner.rollback(100)) as any).reverted, 2);
  assertEquals(undone, [names[1], names[2], names[0]]);
  assertEquals([...runner.appliedMigrations], ["erp_002_customer_acl"]);
});

Deno.test("migrations: ENGINE_MIGRATIONS lists every one the engine registers", async () => {
  const found = new Set<string>();
  const read = async (dir: URL): Promise<void> => {
    for await (const e of Deno.readDir(dir)) {
      const at = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
      if (e.isDirectory) await read(at);
      else if (e.name.endsWith(".ts") && e.name !== "migration.trait.ts") {
        const source = await Deno.readTextFile(at);
        for (const m of source.matchAll(/^\s+(?:name: )?"((?:[a-z]+_)?\d{3}_[a-z_]+)",$/gm)) {
          found.add(m[1]);
        }
      }
    }
  };
  await read(new URL("../../src/", import.meta.url));
  // A project registers this one itself, under the name of its own file.
  assert(found.delete("ecommerce_001_owner_id"));
  assertEquals([...found].sort(), [...ENGINE_MIGRATIONS].sort());
});

Deno.test("migrations: a failed run is reported and does not count as applied", async () => {
  const { runner, routes } = migrations();
  runner.register({
    name: "001_broken",
    up: async () => {
      throw new Error("no such column");
    },
    down: async () => {},
  });
  const run = route(routes, "POST", "/zen/migrations/run");
  const res = await run.handler(new Request("http://x", { method: "POST" }));
  assertEquals(res.status, 500);
  assert((await res.json()).error.includes("no such column"));
  const st = await (await route(routes, "GET", "/zen/migrations/status").handler(
    new Request("http://x"),
  )).json();
  assertEquals(st.pending, 1, "the failed record is not 'applied'");
  await assertRejects(() => runner.runUp("missing"));
});
