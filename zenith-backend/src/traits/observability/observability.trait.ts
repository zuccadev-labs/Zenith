// deno-lint-ignore-file no-unused-vars
/**
 * OpenTelemetry traces, structured JSON logs, Prometheus-compatible metrics (with remote_write and Loki shipper for Phase 1.G). Telemetry middleware for inbound HTTP/WS/gRPC.
 */
import {
  content,
  describeAnswers,
  listOf,
  mapOf,
  object,
  oneOf,
  results,
} from "../../core/openapi-body.ts";
import { ZENITH_VERSION } from "../../version.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import {
  isLogLevel,
  LogBuffer,
  type LogEntry,
  type LogLevel,
  type LogQuery,
  logStream,
  parseLogQuery,
  parseScriptLogQuery,
} from "./log-buffer.ts";
import { captureConsole, uncaptured } from "../../observability/console-capture.ts";
import { processSecrets, redactLogValue } from "./log-redaction.ts";
import { LogStore } from "./log-store.ts";
import type { ZenithConfig } from "../../core/types.ts";
import { configureShipping, type Shipping } from "../../observability/shipping.ts";

/** Request duration buckets (seconds): Prometheus' defaults. */
export const HTTP_DURATION_BUCKETS = [
  0.005,
  0.01,
  0.025,
  0.05,
  0.1,
  0.25,
  0.5,
  1,
  2.5,
  5,
  10,
] as const;

/** Routes whose 404 means "no such object", not "no such route" (after any mount prefix, as /parse). */
const OBJECT_ROUTES = /\/(classes|users|sessions|roles|installations|files|queue|webhooks)\//;

const ID_SEGMENT = /^(?=.*\d)[A-Za-z0-9_-]{6,}$|^[0-9a-f]{24}$|^[0-9a-f-]{32,36}$/i;

/**
 * A low-cardinality label for a request path: object ids become `:id` (`/classes/GameScore/:id`), and long
 * paths are cut, so metrics keep one series per route, not per object.
 */
export function routeLabel(pathname: string): string {
  const seg = pathname.split("/");
  const out = seg.map((s, i) => {
    if (!s) return s;
    if (i >= 3 && seg[i - 2] === "classes") return ":id";
    if (ID_SEGMENT.test(s)) return ":id";
    return s.length > 40 ? ":long" : s;
  });
  return out.length > 7 ? `${out.slice(0, 6).join("/")}/…` : out.join("/");
}

/** Time each readiness check may take before it counts as failed. */
export const READY_CHECK_TIMEOUT_MS = 1500;

export type ReadyCheck = { status: "ok" | "fail"; latencyMs: number; error?: "timeout" | "error" };

/**
 * Runs readiness checks in parallel, each with its own timeout. The report says which component
 * failed and whether by timeout or error, never the error text: `/ready` is public. Errors go to `log`.
 */
export async function runReadyChecks(
  checks: Record<string, () => Promise<unknown>>,
  options: { timeoutMs?: number; log?: (component: string, e: unknown) => void } = {},
): Promise<{ status: "ready" | "unavailable"; checks: Record<string, ReadyCheck> }> {
  const timeoutMs = options.timeoutMs ?? READY_CHECK_TIMEOUT_MS;
  const entries = await Promise.all(
    Object.entries(checks).map(async ([name, check]): Promise<[string, ReadyCheck]> => {
      const start = performance.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
      });
      try {
        const r = await Promise.race([check().then(() => "ok" as const), timeout]);
        const latencyMs = Math.round(performance.now() - start);
        if (r === "timeout") {
          options.log?.(name, new Error(`no answer within ${timeoutMs} ms`));
          return [name, { status: "fail", latencyMs, error: "timeout" }];
        }
        return [name, { status: "ok", latencyMs }];
      } catch (e) {
        options.log?.(name, e);
        return [name, {
          status: "fail",
          latencyMs: Math.round(performance.now() - start),
          error: "error",
        }];
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  const report = Object.fromEntries(entries);
  return {
    status: entries.every(([, c]) => c.status === "ok") ? "ready" : "unavailable",
    checks: report,
  };
}

/**
 * @barrits-trait ZenithObservability
 * @barrits-summary ZenithObservability
 * @barrits-provides observability-routes, observability, tracer, logger, metric-registry, telemetry, log-buffer
 * @barrits-consumes
 * @barrits-tags uses:database-crud, uses:cache
 * @barrits-state tracer, logger, metrics
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const ObservabilityTrait = createTraitDescriptor({
  name: "ZenithObservability",
  provides: [
    "observability-routes",
    "observability",
    "tracer",
    "logger",
    "metric-registry",
    "telemetry",
    "log-buffer",
  ],
  consumes: [],
  tags: ["uses:database-crud", "uses:cache"],
  state: ["tracer", "logger", "metrics"],
  runtimes: ["deno"],
  summary:
    "OpenTelemetry traces, structured JSON logs, Prometheus-compatible metrics (with remote_write and Loki shipper for Phase 1.G). Telemetry middleware for inbound HTTP/WS/gRPC.",
  create: (deps: Record<string, any>) => {
    const noopAsyncFn = () => Promise.resolve();
    const noopFn = () => undefined;
    class OtelResource {
      constructor(_attrs: any) {}
    }
    class NodeTracerProvider {
      constructor(_cfg: any) {}
      addSpanProcessor = noopFn;
      register = noopFn;
    }
    class BatchSpanProcessor {
      constructor(_e: any) {}
      onEnd = noopFn;
      shutdown = noopAsyncFn;
      forceFlush = noopAsyncFn;
    }
    class ConsoleSpanExporter {}
    class PeriodicExportingMetricReader {
      constructor(_cfg: any) {}
      shutdown = noopAsyncFn;
    }
    class OTLPTraceExporter {
      constructor(_cfg: any) {}
      export = noopAsyncFn;
    }
    class PrometheusExporter {
      constructor(_cfg: any) {}
      collect = noopAsyncFn;
      shutdown = noopAsyncFn;
    }
    const otel = {
      trace: {
        setGlobalTracerProvider: noopFn,
        getTracer: (_n: string) => ({
          startSpan: (_n: string) => ({
            end: noopFn,
            setAttribute: noopFn,
            recordException: noopFn,
            setStatus: noopFn,
          }),
        }),
      },
      metrics: {
        setGlobalMeterProvider: noopFn,
        getMeter: (_n: string) => ({
          createCounter: () => ({ add: noopFn }),
          createHistogram: () => ({ record: noopFn }),
          createUpDownCounter: () => ({ add: noopFn }),
        }),
      },
      context: { active: () => ({}), with: (_c: any, fn: () => any) => fn() },
      propagation: { traceContext: { extract: () => ({}) } },
      resources: { Resource: OtelResource },
      sdk: {
        trace: { NodeTracerProvider, BatchSpanProcessor, ConsoleSpanExporter },
        metrics: { PeriodicExportingMetricReader },
        export: { OTLPTraceExporter },
      },
      exporter: { PrometheusExporter },
      semconv: { VERSION_1_27_0: "1.27.0" },
    };

    // What the logger and the console write also goes to a bounded in-memory buffer, redacted: /scriptlog, /zen/logs
    // and its stream (`zen logs`) read it, or the database with `logs.store`. stdout stays as it was.
    const logBuffer = new LogBuffer();
    let secrets = processSecrets();
    let store: LogStore | null = null;
    let logs: { appId: string; captureConsole: boolean } | null = null;
    let release = () => {};
    const keep = (level: LogLevel, msg: unknown, args: unknown[], service?: string): LogEntry =>
      logBuffer.push(
        level,
        redactLogValue(msg, secrets),
        args.map((a) => redactLogValue(a, secrets)),
        service,
      );
    const queryLogs = async (q: LogQuery): Promise<LogEntry[]> => {
      if (!store) return logBuffer.query(q);
      const rows = await store.query(q);
      // Without `order`, `/zen/logs` gives the newest ones, oldest first.
      return q.order ? rows : rows.reverse();
    };
    const writers: Record<LogLevel, (line: string) => void> = {
      debug: (l) => console.debug(l),
      info: (l) => console.log(l),
      warn: (l) => console.warn(l),
      error: (l) => console.error(l),
    };
    const emit = (level: LogLevel, msg: unknown, args: unknown[], service?: string) => {
      const entry = keep(level, msg, args, service);
      uncaptured(() =>
        writers[level](
          JSON.stringify({
            level,
            timestamp: entry.timestamp,
            msg,
            ...(service ? { service } : {}),
            ...(args.length ? { args } : {}),
          }),
        )
      );
    };
    const makeLogger = (service?: string): any => ({
      info: (msg: string, ...args: any[]) => emit("info", msg, args, service),
      warn: (msg: string, ...args: any[]) => emit("warn", msg, args, service),
      error: (msg: string, ...args: any[]) => emit("error", msg, args, service),
      debug: (msg: string, ...args: any[]) => emit("debug", msg, args, service),
      child: (bindings: Record<string, any>) =>
        makeLogger(typeof bindings?.service === "string" ? bindings.service : service),
      log: (msg: string) => emit("info", msg, [], service),
    });
    const logger = makeLogger();

    // Prometheus text exposition (0.0.4): one TYPE line per metric, one series per label set. Before,
    // labels were dropped (series of the same metric came out as duplicated lines, which Prometheus
    // rejects) and histograms kept every value forever.
    type Series = { name: string; labels: Record<string, string> };
    const keyOf = (name: string, labels: Record<string, string>) =>
      `${name}|${
        JSON.stringify(Object.fromEntries(
          Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)),
        ))
      }`;
    const escape = (v: string) =>
      v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
    const labelText = (labels: Record<string, string>) => {
      const e = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
      return e.length ? `{${e.map(([k, v]) => `${k}="${escape(String(v))}"`).join(",")}}` : "";
    };
    const metrics = {
      counters: new Map<string, Series & { value: number }>(),
      histograms: new Map<
        string,
        Series & { count: number; sum: number; buckets?: number[]; counts?: number[] }
      >(),
      gauges: new Map<string, Series & { value: number }>(),
      increment: (name: string, labels: Record<string, string> = {}, value: number = 1) => {
        const key = keyOf(name, labels);
        const c = metrics.counters.get(key);
        if (c) c.value += value;
        else metrics.counters.set(key, { name, labels: { ...labels }, value });
      },
      gauge: (name: string, value: number, labels: Record<string, string> = {}) => {
        metrics.gauges.set(keyOf(name, labels), { name, labels: { ...labels }, value });
      },
      /**
       * With `buckets` (upper bounds, ascending) it is a real Prometheus histogram (`_bucket{le}`), as
       * histogram_quantile needs; without them, count and sum only.
       */
      histogram: (
        name: string,
        value: number,
        labels: Record<string, string> = {},
        buckets?: readonly number[],
      ) => {
        const key = keyOf(name, labels);
        let h = metrics.histograms.get(key);
        if (!h) {
          h = {
            name,
            labels: { ...labels },
            count: 0,
            sum: 0,
            ...(buckets ? { buckets: [...buckets], counts: buckets.map(() => 0) } : {}),
          };
          metrics.histograms.set(key, h);
        }
        h.count++;
        h.sum += value;
        h.buckets?.forEach((le, i) => {
          if (value <= le) h!.counts![i]++;
        });
      },
      snapshot: () => ({
        counters: [...metrics.counters.values()].map(({ name, labels, value }) => ({
          name,
          labels,
          value,
        })),
        gauges: [...metrics.gauges.values()].map(({ name, labels, value }) => ({
          name,
          labels,
          value,
        })),
        histograms: [...metrics.histograms.values()].map(({ name, labels, count, sum }) => ({
          name,
          labels,
          count,
          sum,
        })),
      }),
      toPrometheus: () => {
        const lines: string[] = [];
        const emit = (
          type: (s: any) => string,
          series: Iterable<Series & Record<string, any>>,
          values: (s: any) => Array<[string, number, Record<string, string>?]>,
        ) => {
          const byName = new Map<string, Array<Series & Record<string, any>>>();
          for (const s of series) byName.set(s.name, [...(byName.get(s.name) ?? []), s]);
          for (const [name, list] of byName) {
            lines.push(`# TYPE ${name} ${type(list[0])}`);
            for (const s of list) {
              for (const [suffix, v, extra] of values(s)) {
                lines.push(`${name}${suffix}${labelText({ ...s.labels, ...(extra ?? {}) })} ${v}`);
              }
            }
          }
        };
        emit(() => "counter", metrics.counters.values(), (s) => [["", s.value]]);
        emit(() => "gauge", metrics.gauges.values(), (s) => [["", s.value]]);
        // With buckets: a histogram (cumulative _bucket{le}, +Inf = count). Without: a summary with no
        // quantiles (count and sum).
        emit(
          (s) => (s.buckets ? "histogram" : "summary"),
          metrics.histograms.values(),
          (s) => [
            ...((s.buckets ?? []) as number[]).map((
              le,
              i,
            ): [string, number, Record<string, string>] => [
              "_bucket",
              s.counts[i],
              { le: String(le) },
            ]),
            ...(s.buckets
              ? [["_bucket", s.count, { le: "+Inf" }] as [string, number, Record<string, string>]]
              : []),
            ["_count", s.count],
            ["_sum", s.sum],
          ],
        );
        return lines.join("\n") + (lines.length ? "\n" : "");
      },
    };

    const tracer = {
      startSpan: (name: string, attributes: Record<string, any> = {}) => ({
        name,
        attributes,
        end: () => {},
        setAttribute: (k: string, v: any) => {},
        recordException: (_e: any) => {},
        setStatus: (_s: any) => {},
        spanContext: () => ({ traceId: "0000000000000000", spanId: "00000000" }),
      }),
      withSpan: async <T>(_name: string, fn: () => Promise<T>) => await fn(),
    };

    // remote_write and Loki (ADR-006): configured at boot from the environment, started with the
    // background work, stopped with a last flush.
    let shipping: Shipping | null = null;

    const traitApi: any = {
      otel,

      /** Reads PROMETHEUS_REMOTE_WRITE_URL and LOKI_URL (observability/shipping.ts); throws on a bad value. */
      configureShipping: async (options: { appId: string; production: boolean }) => {
        await shipping?.stop();
        shipping = await configureShipping({ ...options, metrics, logs: logBuffer });
        return shipping.targets;
      },
      /**
       * The `logs` of the config: whether the console is captured and the log stored. `secrets`: values blanked
       * wherever they appear, besides those of the environment.
       */
      configureLogs: (
        config: ZenithConfig["logs"],
        app: { appId: string; secrets: readonly (string | undefined)[] },
      ) => {
        const { store: stored = false, ttlDays = 7, level = "info", captureConsole = true } =
          config ??
            {};
        if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 365) {
          throw new Error("logs.ttlDays: an integer from 1 to 365.");
        }
        if (!isLogLevel(level)) throw new Error("logs.level: debug, info, warn or error.");
        secrets = processSecrets(app.secrets);
        logs = { appId: app.appId, captureConsole };
        store = stored ? new LogStore(deps.traits["db"], { ttlDays, level }) : null;
        if (store) {
          const to = store;
          logBuffer.subscribe((entry) => to.add(entry));
        }
      },
      /** Whether `/scriptlog` answers for every replica and past a restart. */
      logsStored: () => store !== null,
      /** A page of the log, newest first, and how many entries match. */
      pageLogs: async (q: LogQuery) => {
        const results = await queryLogs({ ...q, order: "desc" });
        return { results, count: await (store ?? logBuffer).count(q) };
      },
      startBackground: async () => {
        if (logs?.captureConsole) {
          release();
          release = captureConsole(
            logs.appId,
            (level, [first, ...rest]) => void keep(level, first, rest),
          );
        }
        shipping?.start();
        await store?.start();
      },
      stopBackground: async () => {
        release();
        release = () => {};
        await Promise.all([shipping?.stop(), store?.stop()]);
      },
      logger,
      metrics,
      tracer,
      log: (...args: any[]) => (logger.info as (...a: any[]) => void)(...args),
      error: (...args: any[]) => (logger.error as (...a: any[]) => void)(...args),

      /**
       * HTTP metrics around a request. `routeOf` (the router's) gives the route template for the `route` label;
       * without it, ids are folded by routeLabel() and a 404 outside the object routes is "unmatched".
       */
      middleware: async (
        req: Request,
        next: () => Promise<Response>,
        routeOf?: (method: string, pathname: string) => string | undefined,
      ) => {
        const start = Date.now();
        const method = req.method;
        const path = new URL(req.url).pathname;
        const span = tracer.startSpan(`${method} ${path}`, {
          "http.method": method,
          "http.url": req.url,
        });
        try {
          const response = await next();
          // Prometheus conventions: `code` for the status, seconds for durations, and the route (a bounded
          // set) instead of the raw path, which carried object ids and made one series per object.
          // A 404 outside the object routes is a path nobody serves (scanners, typos): one series for all.
          const route = routeOf
            ? routeOf(method, path) ?? "unmatched"
            : response.status === 404 && !OBJECT_ROUTES.test(path)
            ? "unmatched"
            : routeLabel(path);
          metrics.increment("http_requests_total", {
            method,
            route,
            code: String(response.status),
          });
          metrics.histogram(
            "http_request_duration_seconds",
            (Date.now() - start) / 1000,
            { method, route },
            HTTP_DURATION_BUCKETS,
          );
          span.setAttribute("http.status_code", response.status);
          return response;
        } catch (e: any) {
          metrics.increment("http_requests_total", {
            method,
            route: routeOf ? routeOf(method, path) ?? "unmatched" : routeLabel(path),
            code: "500",
          });
          span.recordException(e);
          throw e;
        } finally {
          span.end();
        }
      },

      health: async () => {
        const snapshot = metrics.snapshot();
        return {
          status: "ok",
          uptime: process.uptime?.() || 0,
          timestamp: new Date().toISOString(),
          metrics: {
            counters: snapshot.counters.length,
            gauges: snapshot.gauges.length,
            histograms: snapshot.histograms.length,
          },
        };
      },

      // Readiness: a real round trip to each dependency the app was composed with. The in-memory
      // cache has nothing to reach, so only an external cache adapter (Redis, LuxDB) is checked.
      ready: async () => {
        const checks: Record<string, () => Promise<unknown>> = {};
        const crud = deps.traits?.["database-crud"];
        if (crud) {
          checks.database = () =>
            typeof crud.ping === "function"
              ? crud.ping()
              : crud.find("_SCHEMA", { where: {}, limit: 1 });
        }
        const cache = deps.traits?.["cache"];
        if (cache?.adapter) {
          checks.cache = () =>
            typeof cache.adapter.ping === "function"
              ? cache.adapter.ping()
              : cache.adapter.get("__zenith_ready__");
        }
        return await runReadyChecks(checks, {
          log: (component, e) =>
            logger.warn(`[ready] ${component} check failed: ${(e as Error)?.message ?? e}`),
        });
      },
    };

    const observability_routes = [
      {
        method: "GET" as const,
        access: "public" as const,
        path: "/health",
        readOnly: true,
        _openapi: { summary: "Sonda de vida (liveness)" },
        handler: async () =>
          new Response(JSON.stringify(await traitApi.health()), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      },
      {
        method: "GET" as const,
        access: "public" as const,
        path: "/ready",
        readOnly: true,
        _openapi: { summary: "Sonda de disponibilidad (readiness)" },
        handler: async () => {
          const r = await traitApi.ready();
          return new Response(JSON.stringify(r), {
            status: r.status === "ready" ? 200 : 503,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "GET" as const,
        path: "/metrics",
        readOnly: "as-is" as const,
        _openapi: { summary: "Métricas para Prometheus" },
        handler: async () =>
          new Response(metrics.toPrometheus(), {
            status: 200,
            headers: { "content-type": "text/plain; version=0.0.4" },
          }),
      },
      {
        method: "GET" as const,
        access: "public" as const,
        path: "/version",
        readOnly: true,
        _openapi: { summary: "Versión del servicio" },
        handler: async () =>
          new Response(
            // The published version; the runtime's version is not disclosed. Before: a fixed "1.0.0".
            JSON.stringify({ name: "zenith-backend", version: ZENITH_VERSION }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
      {
        method: "GET" as const,
        path: "/zen/logs",
        // What Cloud Code writes is free text: nothing in it says which part is a secret.
        readOnly: false,
        _openapi: {
          tag: "Observability",
          summary: "Últimas entradas del log",
          description:
            "Lo que escriben el motor y Cloud Code. En memoria y de este proceso, o de todas las réplicas con logs.store.",
          parameters: [
            {
              name: "level",
              in: "query",
              schema: { type: "string", enum: ["debug", "info", "warn", "error"] },
            },
            { name: "service", in: "query", schema: { type: "string" } },
            { name: "since", in: "query", schema: { type: "string", format: "date-time" } },
            { name: "until", in: "query", schema: { type: "string", format: "date-time" } },
            { name: "search", in: "query", schema: { type: "string", maxLength: 200 } },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 1000 } },
          ],
        },
        handler: async (req: Request) => {
          const q = parseLogQuery(new URL(req.url));
          if (typeof q === "string") {
            throw ZenithErrors.invalidQuery(q);
          }
          const results = await queryLogs(q);
          return Response.json({ results, count: results.length });
        },
      },
      {
        method: "GET" as const,
        path: "/scriptlog",
        // What Cloud Code writes is free text: it may hold a sensitive value under no name.
        readOnly: false,
        _openapi: {
          tag: "Observability",
          summary: "Log del servidor, como en Parse",
          description:
            "Un array de { level, message, timestamp }. level es el nivel mínimo. search es de Zenith.",
          parameters: [
            {
              name: "level",
              in: "query",
              schema: { type: "string", enum: ["debug", "info", "warn", "error"], default: "info" },
            },
            { name: "from", in: "query", schema: { type: "string", format: "date-time" } },
            { name: "until", in: "query", schema: { type: "string", format: "date-time" } },
            {
              name: "size",
              in: "query",
              schema: { type: "integer", minimum: 1, maximum: 1000, default: 100 },
            },
            {
              name: "order",
              in: "query",
              schema: { type: "string", enum: ["desc", "asc"], default: "desc" },
            },
            { name: "search", in: "query", schema: { type: "string", maxLength: 200 } },
          ],
        },
        handler: async (req: Request) => {
          const q = parseScriptLogQuery(new URL(req.url));
          if (typeof q === "string") throw ZenithErrors.invalidQuery(q);
          return Response.json(
            (await queryLogs(q)).map(({ level, message, timestamp, args, service, host }) => ({
              level,
              message: args?.length
                ? [message, ...args.map((a) => typeof a === "string" ? a : JSON.stringify(a))].join(
                  " ",
                )
                : message,
              timestamp,
              ...(service ? { service } : {}),
              ...(host ? { host } : {}),
            })),
          );
        },
      },
      {
        method: "GET" as const,
        path: "/zen/logs/stream",
        // A stream leaves without the redaction of JSON answers.
        readOnly: false,
        _openapi: {
          tag: "Observability",
          summary: "Log del motor en directo (SSE)",
          description:
            "Primero las entradas guardadas que cumplen el filtro y luego cada entrada nueva.",
          parameters: [
            {
              name: "level",
              in: "query",
              schema: { type: "string", enum: ["debug", "info", "warn", "error"] },
            },
            { name: "service", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 1000 } },
          ],
        },
        handler: (req: Request) => {
          const q = parseLogQuery(new URL(req.url));
          if (typeof q === "string") {
            throw ZenithErrors.invalidQuery(q);
          }
          return logStream(logBuffer, q, req.signal);
        },
      },
    ];

    const level = oneOf(["debug", "info", "warn", "error"]);
    const entry = {
      level,
      message: "string!",
      timestamp: "date!",
      service: "string",
      host: "string La réplica que la escribió, con logs.store",
    };
    const report = object({
      status: oneOf(["ready", "unavailable"]),
      checks: mapOf(
        object({ status: oneOf(["ok", "fail"]), latencyMs: "integer!", error: "string" }),
        "Cada dependencia: database, cache",
      ),
    }, { required: ["status", "checks"] });
    describeAnswers(observability_routes, {
      "GET /health": object({
        status: "string!",
        uptime: "number! Segundos",
        timestamp: "date!",
        metrics: object({
          counters: "integer!",
          gauges: "integer!",
          histograms: "integer!",
        }),
      }),
      "GET /ready": { 200: report, 503: report },
      "GET /metrics": content("text/plain"),
      "GET /version": object({ name: "string!", version: "string!" }),
      "GET /zen/logs": results(object({ seq: "integer!", ...entry, args: "array" }), {
        count: "integer!",
      }),
      "GET /scriptlog": listOf(object(entry)),
      "GET /zen/logs/stream": content("text/event-stream"),
    });

    return {
      "observability-routes": observability_routes,
      "log-buffer": logBuffer,
      "observability": traitApi,
      "tracer": tracer,
      "logger": logger,
      "metric-registry": metrics,
      // What the other traits log and trace through: log/info/warn/error/debug and
      // withSpan(name, attributes?, fn).
      "telemetry": {
        log: (msg: string, ...args: any[]) => logger.info(msg, ...args),
        info: (msg: string, ...args: any[]) => logger.info(msg, ...args),
        warn: (msg: string, ...args: any[]) => logger.warn(msg, ...args),
        error: (msg: string, ...args: any[]) => logger.error(msg, ...args),
        debug: (msg: string, ...args: any[]) => logger.debug(msg, ...args),
        withSpan: async <T>(
          _name: string,
          attrsOrFn: Record<string, unknown> | (() => Promise<T>),
          fn?: () => Promise<T>,
        ): Promise<T> => await (typeof attrsOrFn === "function" ? attrsOrFn : fn!)(),
        metrics,
      },
    };
  },
});
