/**
 * @module @zenith/observability/shipping
 *
 * Sends an app's metrics to a Prometheus `remote_write` receiver, its structured logs to Loki (ADR-006) and its traces
 * to an OpenTelemetry collector (otlp-traces.ts), when the environment names them. The observability piece configures it at boot, starts it with the
 * background work and stops it (with a last flush) on shutdown.
 *
 * | Variable | Use |
 * |---|---|
 * | `PROMETHEUS_REMOTE_WRITE_URL` | Receiver base (`https://mimir.example`, path `/api/v1/push`) or full URL |
 * | `PROMETHEUS_BEARER_TOKEN`, `PROMETHEUS_BASIC_AUTH` (`user:password`), `PROMETHEUS_TENANT_ID` | Auth, `X-Scope-OrgID` |
 * | `PROMETHEUS_PUSH_INTERVAL_MS` | How often a snapshot is pushed (15 000 by default) |
 * | `LOKI_URL` | Loki base (`https://loki.example`, path `/loki/api/v1/push`) or full URL |
 * | `LOKI_BEARER_TOKEN`, `LOKI_BASIC_AUTH` (`user:password`), `LOKI_TENANT_ID` | Auth, `X-Scope-OrgID` |
 * | `OTLP_URL` | Collector base (`https://otel.example:4318`, path `/v1/traces`) or full URL |
 * | `OTLP_HEADERS` | Its credentials, as OpenTelemetry writes them: `name=value,name=value`, values percent-encoded |
 * | `OTEL_SERVICE_NAME` | `service.name` of the traces (`zenith` by default) |
 *
 * Outbound rules (security/outbound-http.ts): `https:` only in production (`http:` is accepted in
 * development), no credentials in the URL, redirects not followed, a timeout per request. Private addresses
 * are allowed: these receivers are the operator's own services, usually inside the cluster. A bad value
 * throws at boot instead of shipping nothing.
 */
import { checkOutboundUrl, safeFetch } from "../security/outbound-http.ts";
import type { Label, TimeSeries } from "./metric-registry.ts";
import { type LoggerLike, PrometheusRemoteWriter } from "./prometheus-remote-write.ts";
import { LokiShipper } from "./loki-shipper.ts";
import { type TraceExporter, traceExporter } from "./otlp-traces.ts";

/** The observability trait's metrics store, as far as shipping reads it. */
export interface MetricsSource {
  counters: Map<string, { name: string; labels: Record<string, string>; value: number }>;
  gauges: Map<string, { name: string; labels: Record<string, string>; value: number }>;
  histograms: Map<
    string,
    {
      name: string;
      labels: Record<string, string>;
      count: number;
      sum: number;
      buckets?: number[];
      counts?: number[];
    }
  >;
}

/** The log buffer, as far as shipping reads it. */
export interface LogSource {
  subscribe(
    listener: (
      entry: {
        timestamp: string;
        level: string;
        message: string;
        service?: string;
        args?: unknown[];
      },
    ) => void,
  ): () => void;
}

export interface Shipping {
  /** What is configured. Empty when the environment names nothing. */
  readonly targets: readonly ("remoteWrite" | "loki" | "traces")[];
  /** The span of each request, with `OTLP_URL`. */
  readonly traces: TraceExporter | null;
  start(): void;
  /** Pushes a last snapshot, flushes the log buffer and stops. */
  stop(): Promise<void>;
}

/** Prometheus labels: `__name__` plus the series labels and `extra`, sorted by name as remote_write asks. */
function series(name: string, labels: Record<string, string>, extra: Record<string, string>) {
  const all: Label[] = Object.entries({ ...extra, ...labels }).map(([n, v]) => ({
    name: n,
    value: String(v),
  }));
  all.push({ name: "__name__", value: name });
  return all.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** A snapshot of the metrics as remote_write time series (histograms as `_bucket`, `_count` and `_sum`). */
export function metricsToTimeSeries(
  metrics: MetricsSource,
  extra: Record<string, string> = {},
  now = Date.now(),
): TimeSeries[] {
  const out: TimeSeries[] = [];
  const add = (name: string, labels: Record<string, string>, value: number) =>
    out.push({ labels: series(name, labels, extra), value, timestamp: now });
  for (const c of metrics.counters.values()) add(c.name, c.labels, c.value);
  for (const g of metrics.gauges.values()) add(g.name, g.labels, g.value);
  for (const h of metrics.histograms.values()) {
    h.buckets?.forEach((le, i) =>
      add(`${h.name}_bucket`, { ...h.labels, le: String(le) }, h.counts![i])
    );
    if (h.buckets) add(`${h.name}_bucket`, { ...h.labels, le: "+Inf" }, h.count);
    add(`${h.name}_count`, h.labels, h.count);
    add(`${h.name}_sum`, h.labels, h.sum);
  }
  return out;
}

function splitUrl(raw: string): { endpoint: string; path?: string } {
  const url = new URL(raw);
  const path = url.pathname.replace(/\/+$/, "");
  return path ? { endpoint: url.origin, path: url.pathname } : { endpoint: url.origin };
}

function basicAuth(name: string, raw: string | undefined) {
  if (!raw) return undefined;
  const at = raw.indexOf(":");
  if (at < 1) throw new Error(`${name} must be "user:password".`);
  return { username: raw.slice(0, at), password: raw.slice(at + 1) };
}

/** `name=value,name=value` with percent-encoded values (OTEL_EXPORTER_OTLP_HEADERS' format). */
function headerList(name: string, raw: string | undefined): Record<string, string> {
  const headers = new Headers();
  for (const pair of (raw ?? "").split(",").filter((p) => p.trim())) {
    const at = pair.indexOf("=");
    try {
      if (at < 1) throw new Error();
      headers.set(pair.slice(0, at).trim(), decodeURIComponent(pair.slice(at + 1).trim()));
    } catch {
      // The value is a credential: it is not repeated.
      throw new Error(`${name} must be "name=value,name=value", with percent-encoded values.`);
    }
  }
  return Object.fromEntries(headers);
}

/**
 * Builds the shippers the environment asks for. Throws on a URL the outbound rules refuse, on both a bearer
 * token and basic auth for the same target, or on a bad interval.
 */
export async function configureShipping(options: {
  appId: string;
  production: boolean;
  metrics: MetricsSource;
  logs: LogSource;
  env?: (name: string) => string | undefined;
  logger?: LoggerLike;
}): Promise<Shipping> {
  const env = options.env ?? ((n: string) => Deno.env.get(n) || undefined);
  const policy = { allowHttp: !options.production, allowPrivate: true };
  const send = (url: string, init: RequestInit) => safeFetch(url, init, policy);
  const labels = { app: options.appId };

  let writer: PrometheusRemoteWriter | null = null;
  let pushTimer: ReturnType<typeof setInterval> | null = null;
  let intervalMs = 15_000;
  const promUrl = env("PROMETHEUS_REMOTE_WRITE_URL");
  if (promUrl) {
    await checkOutboundUrl(promUrl, policy);
    const interval = env("PROMETHEUS_PUSH_INTERVAL_MS");
    if (interval !== undefined) {
      intervalMs = Number(interval);
      if (!Number.isInteger(intervalMs) || intervalMs < 1000) {
        throw new Error("PROMETHEUS_PUSH_INTERVAL_MS must be an integer of at least 1000.");
      }
    }
    writer = new PrometheusRemoteWriter({
      ...splitUrl(promUrl),
      bearerToken: env("PROMETHEUS_BEARER_TOKEN"),
      basicAuth: basicAuth("PROMETHEUS_BASIC_AUTH", env("PROMETHEUS_BASIC_AUTH")),
      tenantId: env("PROMETHEUS_TENANT_ID"),
      flushIntervalMs: intervalMs,
      allowHttp: policy.allowHttp,
      fetch: send,
      logger: options.logger,
    });
  }

  let loki: LokiShipper | null = null;
  let unsubscribe: (() => void) | null = null;
  const lokiUrl = env("LOKI_URL");
  if (lokiUrl) {
    await checkOutboundUrl(lokiUrl, policy);
    loki = new LokiShipper({
      ...splitUrl(lokiUrl),
      bearerToken: env("LOKI_BEARER_TOKEN"),
      basicAuth: basicAuth("LOKI_BASIC_AUTH", env("LOKI_BASIC_AUTH")),
      tenantId: env("LOKI_TENANT_ID"),
      baseLabels: { job: "zenith", ...labels },
      allowHttp: policy.allowHttp,
      fetch: send,
      logger: options.logger,
    });
    if (env("LOKI_BEARER_TOKEN") && env("LOKI_BASIC_AUTH")) {
      throw new Error("LOKI_BEARER_TOKEN and LOKI_BASIC_AUTH are mutually exclusive.");
    }
  }

  let traces: TraceExporter | null = null;
  const otlpUrl = env("OTLP_URL");
  if (otlpUrl) {
    await checkOutboundUrl(otlpUrl, policy);
    const { endpoint, path = "/v1/traces" } = splitUrl(otlpUrl);
    traces = traceExporter({
      url: endpoint + path,
      headers: headerList("OTLP_HEADERS", env("OTLP_HEADERS")),
      serviceName: env("OTEL_SERVICE_NAME") ?? "zenith",
      appId: options.appId,
      send,
      warn: (m) => options.logger ? options.logger.warn(m) : console.warn(m),
    });
  }

  const push = async () => {
    if (!writer) return;
    writer.push(metricsToTimeSeries(options.metrics, labels));
    await writer.flush();
  };

  return {
    targets: [
      ...(writer ? ["remoteWrite" as const] : []),
      ...(loki ? ["loki" as const] : []),
      ...(traces ? ["traces" as const] : []),
    ],
    traces,
    start() {
      traces?.start();
      if (writer && pushTimer === null) {
        // One snapshot per interval: the writer's own timer is not started, this one pushes and flushes.
        pushTimer = setInterval(() => void push().catch(() => {}), intervalMs);
        Deno.unrefTimer(pushTimer as unknown as number);
      }
      if (loki && unsubscribe === null) {
        unsubscribe = options.logs.subscribe((e) =>
          loki!.push(
            { level: e.level, ...(e.service ? { service: e.service } : {}) },
            JSON.stringify({ msg: e.message, ...(e.args ? { args: e.args } : {}) }),
            Date.parse(e.timestamp),
          )
        );
        loki.start();
      }
    },
    async stop() {
      if (pushTimer !== null) clearInterval(pushTimer);
      pushTimer = null;
      unsubscribe?.();
      unsubscribe = null;
      await Promise.allSettled([
        writer ? push().then(() => writer!.stop()) : Promise.resolve(),
        loki ? loki.stop() : Promise.resolve(),
        traces?.stop(),
      ]);
    },
  };
}
