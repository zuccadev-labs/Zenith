/**
 * @module @zenith/observability/otlp-traces
 *
 * Traces over OTLP/HTTP in JSON: one span per request, in the caller's trace when it sends a W3C `traceparent`, which
 * also goes out with what the request calls through `safeFetch`. A span says the method, the route's template, the
 * status and the time: never the URL, a header, an id or a person.
 *
 * Deno's own OpenTelemetry (`OTEL_DENO`) is not used: it writes the whole URL of every request, tokens in the query
 * included, and a compiled binary keeps the choice made when it was compiled.
 *
 * Spans wait in memory, {@link MAX_QUEUE} at most, and leave in batches from a timer: a slow or dead collector costs
 * spans, never a request.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomHex } from "../core/crypto.ts";
import { ZENITH_VERSION } from "../version.ts";

/** Spans kept while the collector does not take them; past it, new ones are lost. */
export const MAX_QUEUE = 2048;
const MAX_BATCH = 512;
const FLUSH_MS = 5000;

interface TraceContext {
  readonly traceId: string;
  readonly spanId: string;
  readonly sampled: boolean;
}

const current = new AsyncLocalStorage<TraceContext>();

/** The `traceparent` of the request in course, for what it calls; undefined without traces. */
export function currentTraceparent(): string | undefined {
  const t = current.getStore();
  return t && `00-${t.traceId}-${t.spanId}-${t.sampled ? "01" : "00"}`;
}

/** The caller's trace, or null when the header is missing or wrong (W3C Trace Context, any version but `ff`). */
export function parseTraceparent(header: string | null): TraceContext | null {
  const m = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})(-.*)?$/.exec(header ?? "");
  if (!m || m[1] === "ff" || (m[1] === "00" && m[5]) || /^0+$/.test(m[2]) || /^0+$/.test(m[3])) {
    return null;
  }
  return { traceId: m[2], spanId: m[3], sampled: (parseInt(m[4], 16) & 1) === 1 };
}

const text = (key: string, value: string) => ({ key, value: { stringValue: value } });
/** Unix nanoseconds as OTLP's JSON wants them: a decimal string. */
const nanos = () =>
  String(BigInt(Math.round((performance.timeOrigin + performance.now()) * 1000)) * 1000n);

export interface TraceExporter {
  /** Runs a request in its span. `routeOf` says the route once it is known who answers. */
  request(
    req: Request,
    next: () => Promise<Response>,
    routeOf: (status: number) => string,
  ): Promise<Response>;
  start(): void;
  /** Sends what is left and stops. */
  stop(): Promise<void>;
}

export function traceExporter(o: {
  url: string;
  headers: Record<string, string>;
  serviceName: string;
  appId: string;
  send: (url: string, init: RequestInit) => Promise<Response>;
  warn: (message: string) => void;
}): TraceExporter {
  const queue: unknown[] = [];
  let lost = 0;
  let failing = false;
  let sending: Promise<void> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const sendBatch = async (spans: unknown[]) => {
    const res = await o.send(o.url, {
      method: "POST",
      headers: { ...o.headers, "content-type": "application/json" },
      body: JSON.stringify({
        resourceSpans: [{
          resource: {
            attributes: [
              text("service.name", o.serviceName),
              text("service.version", ZENITH_VERSION),
              text("zenith.app", o.appId),
            ],
          },
          scopeSpans: [{ scope: { name: "zenith", version: ZENITH_VERSION }, spans }],
        }],
      }),
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  };
  // One batch at a time. One that fails is lost, not kept: the next ones are worth more.
  const flush = () =>
    sending ??= (async () => {
      while (queue.length) {
        const batch = queue.splice(0, MAX_BATCH);
        try {
          await sendBatch(batch);
          if (failing) o.warn(`[traces] the collector answers again; ${lost} spans were lost`);
          failing = false;
          lost = 0;
        } catch (e) {
          lost += batch.length;
          if (!failing) {
            o.warn(`[traces] the collector does not take spans: ${(e as Error).message}`);
          }
          failing = true;
          return;
        }
      }
    })().finally(() => sending = null);

  return {
    async request(req, next, routeOf) {
      const parent = parseTraceparent(req.headers.get("traceparent"));
      const span: TraceContext = {
        traceId: parent?.traceId ?? randomHex(16),
        spanId: randomHex(8),
        sampled: parent?.sampled ?? true,
      };
      const startTimeUnixNano = nanos();
      let status = 500;
      try {
        const res = await current.run(span, next);
        status = res.status;
        return res;
      } finally {
        if (span.sampled) {
          if (queue.length >= MAX_QUEUE) lost++;
          else {
            const route = routeOf(status);
            queue.push({
              traceId: span.traceId,
              spanId: span.spanId,
              ...(parent ? { parentSpanId: parent.spanId } : {}),
              name: `${req.method} ${route}`,
              kind: 2, // server
              startTimeUnixNano,
              endTimeUnixNano: nanos(),
              attributes: [
                text("http.request.method", req.method),
                text("http.route", route),
                { key: "http.response.status_code", value: { intValue: String(status) } },
              ],
              status: status >= 500 ? { code: 2 } : {},
            });
          }
          if (queue.length >= MAX_BATCH && !failing) void flush();
        }
      }
    },
    start() {
      if (timer !== null) return;
      timer = setInterval(() => void flush(), FLUSH_MS);
      Deno.unrefTimer(timer);
    },
    async stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
      await sending;
      await flush();
    },
  };
}
