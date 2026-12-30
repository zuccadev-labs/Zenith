/**
 * Metrics to remote_write and logs to Loki (ADR-006), wired: the observability piece reads
 * PROMETHEUS_REMOTE_WRITE_URL and LOKI_URL, starts with the background work and, when stopped, pushes a last
 * snapshot and flushes the logs. Against a fake receiver on localhost; the outbound rules (https only in
 * production, no credentials in the URL) refuse bad values at boot.
 */
import { decodeWriteRequest, snappyDecode } from "../../src/observability/remote-write-wire.ts";
import { assert, assertEquals, assertRejects } from "@std/assert";
import { configureShipping, metricsToTimeSeries } from "../../src/observability/shipping.ts";
import {
  currentTraceparent,
  MAX_QUEUE,
  parseTraceparent,
  traceExporter,
} from "../../src/observability/otlp-traces.ts";
import { safeFetch } from "../../src/security/outbound-http.ts";
import { ObservabilityTrait } from "../../src/traits/observability/observability.trait.ts";
import { LogBuffer } from "../../src/traits/observability/log-buffer.ts";
import { startBackground, stopBackground } from "../../src/core/lifecycle.ts";

const silent = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };

/** A receiver that records every request. */
function receiver() {
  const got: Array<{ path: string; headers: Headers; body: any }> = [];
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    got.push({
      path: new URL(req.url).pathname,
      headers: req.headers,
      // remote_write is protobuf + snappy; Loki takes JSON.
      body: req.headers.get("content-encoding") === "snappy"
        ? { timeseries: decodeWriteRequest(snappyDecode(new Uint8Array(await req.arrayBuffer()))) }
        : await req.json(),
    });
    return new Response(null, { status: 204 });
  });
  return { got, url: `http://127.0.0.1:${server.addr.port}`, close: () => server.shutdown() };
}

const emptyMetrics = () => ({ counters: new Map(), gauges: new Map(), histograms: new Map() });

Deno.test("shipping: nothing configured, nothing shipped", async () => {
  const s = await configureShipping({
    appId: "a",
    production: true,
    metrics: emptyMetrics(),
    logs: new LogBuffer(),
    env: () => undefined,
  });
  assertEquals(s.targets, []);
  s.start();
  await s.stop();
});

Deno.test("shipping: the outbound rules refuse bad values at boot", async () => {
  const base = { appId: "a", metrics: emptyMetrics(), logs: new LogBuffer(), logger: silent };
  const env = (vars: Record<string, string>) => (n: string) => vars[n];
  await assertRejects(
    () =>
      configureShipping({
        ...base,
        production: true,
        env: env({ PROMETHEUS_REMOTE_WRITE_URL: "http://mimir.internal" }),
      }),
    Error,
    "https",
  );
  await assertRejects(
    () =>
      configureShipping({
        ...base,
        production: true,
        env: env({ LOKI_URL: "https://user:pw@loki.example" }),
      }),
    Error,
    "credentials",
  );
  await assertRejects(
    () =>
      configureShipping({
        ...base,
        production: false,
        env: env({
          PROMETHEUS_REMOTE_WRITE_URL: "http://127.0.0.1:1",
          PROMETHEUS_BEARER_TOKEN: "t",
          PROMETHEUS_BASIC_AUTH: "u:p",
        }),
      }),
    Error,
    "mutually exclusive",
  );
  await assertRejects(
    () =>
      configureShipping({
        ...base,
        production: false,
        env: env({
          PROMETHEUS_REMOTE_WRITE_URL: "http://127.0.0.1:1",
          PROMETHEUS_PUSH_INTERVAL_MS: "5",
        }),
      }),
    Error,
    "PROMETHEUS_PUSH_INTERVAL_MS",
  );
});

Deno.test("shipping: metrics become sorted remote_write series, histograms with buckets", () => {
  const m = emptyMetrics();
  m.counters.set("c", { name: "http_requests_total", labels: { code: "200" }, value: 3 });
  m.histograms.set("h", {
    name: "lat",
    labels: {},
    count: 2,
    sum: 0.3,
    buckets: [0.1, 1],
    counts: [1, 2],
  });
  const ts = metricsToTimeSeries(m as any, { app: "a" }, 1000);
  const byName = (n: string) =>
    ts.filter((t) => t.labels.find((l) => l.name === "__name__")?.value === n);
  assertEquals(byName("http_requests_total")[0].labels.map((l) => l.name), [
    "__name__",
    "app",
    "code",
  ]);
  assertEquals(byName("http_requests_total")[0].value, 3);
  assertEquals(byName("lat_bucket").map((t) => t.value), [1, 2, 2]);
  assertEquals(byName("lat_count")[0].value, 2);
  assertEquals(byName("lat_sum")[0].value, 0.3);
});

Deno.test({
  name: "shipping: the observability piece ships metrics and logs, and flushes when stopped",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const rx = receiver();
    const vars: Record<string, string> = {
      PROMETHEUS_REMOTE_WRITE_URL: rx.url,
      PROMETHEUS_BEARER_TOKEN: "prom-token",
      PROMETHEUS_TENANT_ID: "tenant-1",
      LOKI_URL: `${rx.url}/custom/push`,
      LOKI_BASIC_AUTH: "loki-user:loki-pass",
    };
    const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, Deno.env.get(k)]));
    for (const [k, v] of Object.entries(vars)) Deno.env.set(k, v);
    const caps = (ObservabilityTrait as any).create({ traits: {} });
    const log = console.log, warn = console.warn, error = console.error;
    console.log = console.warn = console.error = () => {};
    try {
      const obs = caps.observability;
      assertEquals(await obs.configureShipping({ appId: "shop", production: false }), [
        "remoteWrite",
        "loki",
      ]);
      startBackground(caps);
      await new Promise((r) => setTimeout(r, 10));
      caps["metric-registry"].increment("orders_total", { kind: "web" }, 2);
      caps.logger.info("order placed", { id: 7 });
      caps.logger.child({ service: "billing" }).error("card declined");
      assertEquals(await stopBackground(caps), 1, "one object, published under several names");

      const prom = rx.got.find((r) => r.path === "/api/v1/push");
      assert(prom, "remote_write received the last snapshot");
      assertEquals(prom.headers.get("authorization"), "Bearer prom-token");
      assertEquals(prom.headers.get("x-scope-orgid"), "tenant-1");
      const series = prom.body.timeseries.find((t: any) =>
        t.labels.some((l: any) => l.name === "__name__" && l.value === "orders_total")
      );
      assertEquals(series.samples[0].value, 2);
      assert(series.labels.some((l: any) => l.name === "app" && l.value === "shop"));

      const loki = rx.got.find((r) => r.path === "/custom/push");
      assert(loki, "Loki received the logs");
      assertEquals(loki.headers.get("authorization"), `Basic ${btoa("loki-user:loki-pass")}`);
      const streams = loki.body.streams as Array<
        { stream: Record<string, string>; values: string[][] }
      >;
      const info = streams.find((s) => s.stream.level === "info")!;
      assertEquals(info.stream.job, "zenith");
      assertEquals(info.stream.app, "shop");
      assertEquals(JSON.parse(info.values[0][1]).msg, "order placed");
      const err = streams.find((s) => s.stream.level === "error")!;
      assertEquals(err.stream.service, "billing");
    } finally {
      console.log = log;
      console.warn = warn;
      console.error = error;
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) Deno.env.delete(k);
        else Deno.env.set(k, v);
      }
      await rx.close();
    }
  },
});

Deno.test("lifecycle: stopBackground waits for each stop once, and does not hang on a stuck one", async () => {
  let stops = 0;
  const shared = { startBackground() {}, stopBackground: async () => void stops++ };
  const stuck = { startBackground() {}, stopBackground: () => new Promise<void>(() => {}) };
  const warnings: string[] = [];
  const n = await stopBackground({ a: shared, b: shared, c: stuck }, {
    timeoutMs: 50,
    warn: (m) => warnings.push(m),
  });
  assertEquals([n, stops], [2, 1]);
  assert(warnings[0].includes("did not stop"));
});

Deno.test("shipping: a target DNS cannot resolve (only in /etc/hosts, or DNS down) does not stop the boot; metadata does", async () => {
  const base = { appId: "a", metrics: emptyMetrics(), logs: new LogBuffer(), logger: silent };
  const env = (vars: Record<string, string>) => (n: string) => vars[n];
  // `.invalid` never resolves through DNS (RFC 6761), as a name only in /etc/hosts does not for Deno.resolveDns.
  const s = await configureShipping({
    ...base,
    production: true,
    env: env({
      PROMETHEUS_REMOTE_WRITE_URL: "https://mimir.zenith-hosts-only.invalid/api/v1/push",
      LOKI_URL: "https://loki.zenith-hosts-only.invalid",
    }),
  });
  assertEquals(s.targets.length, 2);
  await s.stop();
  await assertRejects(
    () =>
      configureShipping({
        ...base,
        production: false,
        env: env({ LOKI_URL: "http://169.254.169.254/latest" }),
      }),
    Error,
  );
});

Deno.test("traces: a span per request in the caller's trace, by its route and without its URL, passed on to what it calls", async () => {
  const rx = receiver();
  const s = await configureShipping({
    appId: "shop",
    production: false,
    metrics: emptyMetrics(),
    logs: new LogBuffer(),
    logger: silent,
    env: (n) => ({ OTLP_URL: rx.url, OTLP_HEADERS: "authorization=Bearer%20t0k" } as any)[n],
  });
  assertEquals(s.targets, ["traces"]);
  const trace = "0af7651916cd43dd8448eb211c80319c";
  const ask = (traceparent: string | null, answer: () => Promise<Response>) =>
    s.traces!.request(
      new Request("http://x/classes/Order/s3cret?token=s3cret", {
        headers: { authorization: "s3cret", ...(traceparent ? { traceparent } : {}) },
      }),
      answer,
      () => "/classes/:className/:objectId",
    );
  try {
    assertEquals(currentTraceparent(), undefined);
    await ask(`00-${trace}-b7ad6b7169203331-01`, async () => {
      const res = await safeFetch(`${rx.url}/called`, { method: "POST", body: "{}" }, {
        allowHttp: true,
        allowPrivate: true,
      });
      await res.body?.cancel();
      return new Response("ok");
    });
    await ask("garbage", () => Promise.resolve(new Response("no", { status: 503 })));
    await assertRejects(() => ask(null, () => Promise.reject(new Error("s3cret"))));
    // The caller does not record this one: neither do we, and we pass that on.
    await ask(`00-${trace}-b7ad6b7169203331-00`, () => {
      assert(currentTraceparent()!.startsWith(`00-${trace}-`));
      assert(currentTraceparent()!.endsWith("-00"));
      return Promise.resolve(new Response("ok"));
    });
    await s.stop();

    const sent = rx.got.filter((r) => r.path === "/v1/traces");
    assertEquals(sent.length, 1, "one batch");
    assertEquals(sent[0].headers.get("authorization"), "Bearer t0k");
    assert(!JSON.stringify(sent[0].body).includes("s3cret"));
    const spans = sent[0].body.resourceSpans[0].scopeSpans[0].spans;
    assertEquals(spans.map((x: any) => [x.name, x.status.code ?? 0]), [
      ["GET /classes/:className/:objectId", 0],
      ["GET /classes/:className/:objectId", 2],
      ["GET /classes/:className/:objectId", 2],
    ]);
    assertEquals([spans[0].traceId, spans[0].parentSpanId], [trace, "b7ad6b7169203331"]);
    assert(/^[0-9a-f]{32}$/.test(spans[1].traceId) && spans[1].traceId !== trace);
    assertEquals(spans[1].parentSpanId, undefined);
    assert(BigInt(spans[0].endTimeUnixNano) >= BigInt(spans[0].startTimeUnixNano));
    assertEquals(
      rx.got.find((r) => r.path === "/called")!.headers.get("traceparent"),
      `00-${trace}-${spans[0].spanId}-01`,
    );
  } finally {
    await rx.close();
  }
});

Deno.test("traces: a collector that does not answer holds no request and no more than the queue", async () => {
  const warnings: string[] = [];
  const held = Promise.withResolvers<Response>();
  let bodies = 0;
  const t = traceExporter({
    url: "http://collector.invalid/v1/traces",
    headers: {},
    serviceName: "zenith",
    appId: "a",
    send: async (_url, init) => {
      bodies += JSON.parse(String(init.body)).resourceSpans[0].scopeSpans[0].spans.length;
      return await held.promise;
    },
    warn: (m) => warnings.push(m),
  });
  const extra = 1000;
  for (let i = 0; i < MAX_QUEUE + 512 + extra; i++) {
    const res = await t.request(
      new Request("http://x/"),
      () => Promise.resolve(new Response("ok")),
      () => "/",
    );
    assertEquals(res.status, 200);
  }
  assertEquals(bodies, 512, "one batch on its way, the rest waits");
  held.resolve(new Response(null, { status: 200 }));
  await t.stop();
  assertEquals(bodies, MAX_QUEUE + 512);
  assertEquals(warnings, []);
});

Deno.test("traces: a wrong traceparent starts a trace of its own; wrong headers stop the boot without repeating them", async () => {
  const id = "0af7651916cd43dd8448eb211c80319c", span = "b7ad6b7169203331";
  for (
    const bad of [
      null,
      "",
      `ff-${id}-${span}-01`,
      `00-${"0".repeat(32)}-${span}-01`,
      `00-${id}-${"0".repeat(16)}-01`,
      `00-${id}-${span}-01-more`,
      `00-${id.toUpperCase()}-${span}-01`,
    ]
  ) assertEquals(parseTraceparent(bad), null, String(bad));
  assertEquals(parseTraceparent(`01-${id}-${span}-03-more`)?.sampled, true);
  const e = await assertRejects(() =>
    configureShipping({
      appId: "a",
      production: false,
      metrics: emptyMetrics(),
      logs: new LogBuffer(),
      env: (n) => ({ OTLP_URL: "http://127.0.0.1:1", OTLP_HEADERS: "s3cret" } as any)[n],
    }), Error);
  assert(e.message.includes("OTLP_HEADERS") && !e.message.includes("s3cret"));
});
