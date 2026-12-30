/**
 * Time series: points of a metric with tags, read raw or aggregated by interval, and a query for Grafana.
 *
 * They live in a MongoDB time-series collection of the app's database, or in ScyllaDB when `timeseries.uri` names one
 * (store.ts). Nothing is kept in the process: every replica reads the same points.
 */
import { asRequest } from "../../core/context.ts";
import { describeAnswers, listOf, object, oneOf } from "../../core/openapi-body.ts";
import { checkReadOnlyFields } from "../../security/read-only.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type { Db } from "mongodb";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { errRes, jsonObject, jsonRes } from "../../core/trait-utils.ts";
import type { Aggregator, SeriesPoint, SeriesRange, TimeSeriesStore } from "./store.ts";

/** Where the points live and for how long (`timeseries` in the configuration). */
export interface TimeSeriesConfig {
  /**
   * ScyllaDB or Cassandra: `scylla://[user:password@]host[:port][,host…]/keyspace[?datacenter=<name>&tls=true]`.
   * Without it, the app's MongoDB.
   */
  readonly uri?: string;
  /** Points older than this are deleted. Without it they stay. */
  readonly retentionDays?: number;
  /** Copies of each row, when Zenith creates the ScyllaDB keyspace (default 1). */
  readonly replicationFactor?: number;
}

const MAX_POINTS = 5000;
const MAX_TAGS = 32;
const DEFAULT_LIMIT = 10_000;
/** Points or intervals in one answer. */
const MAX_RESULTS = 50_000;
const MAX_TARGETS = 50;
const AGGREGATORS: readonly Aggregator[] = ["avg", "sum", "min", "max", "count"];
const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
/** The last instant ISO 8601 writes with four digits for the year. */
const MAX_TIME = Date.UTC(10_000, 0, 1) - 1;

const bad = (detail: string) => ZenithErrors.invalidRequest(detail);
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

function metricName(v: unknown): string {
  if (typeof v !== "string" || !v || v.length > 256) {
    throw bad("metric must be a text of 1 to 256 characters.");
  }
  return v;
}

/** Unix milliseconds, or an ISO 8601 date. */
function time(v: unknown, name: string, fallback: number): number {
  if (v === undefined || v === null) return fallback;
  const ms = typeof v === "string" ? Date.parse(v) : v;
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0 || ms > MAX_TIME) {
    throw bad(`${name} must be Unix milliseconds or an ISO 8601 date.`);
  }
  return Math.floor(ms);
}

function tagsOf(v: unknown): Record<string, string> {
  if (v === undefined || v === null) return {};
  const entries = isObject(v) ? Object.entries(v) : undefined;
  if (
    !entries || entries.length > MAX_TAGS ||
    entries.some(([k, x]) => !/^[\w:-]{1,64}$/.test(k) || typeof x !== "string" || x.length > 256)
  ) {
    throw bad(
      `tags must be an object of up to ${MAX_TAGS} texts of 256 characters, with names of letters, digits, "_", "-" and ":".`,
    );
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

function pointOf(v: unknown): SeriesPoint {
  if (!isObject(v)) throw bad("Each point must be an object.");
  if (typeof v.value !== "number" || !Number.isFinite(v.value)) {
    throw bad("value must be a number.");
  }
  return {
    metric: metricName(v.metric),
    value: v.value,
    timestamp: time(v.timestamp, "timestamp", Date.now()),
    tags: tagsOf(v.tags),
  };
}

/** `"30s"`, `"5m"`, `"1h"`, `"1d"` or milliseconds. */
function intervalMs(v: unknown): number {
  const m = typeof v === "string" ? /^(\d{1,6})([smhd])$/.exec(v) : null;
  const ms = m ? Number(m[1]) * UNIT_MS[m[2]] : v;
  if (typeof ms !== "number" || !Number.isInteger(ms) || ms < 1) {
    throw bad('interval must be like "30s", "5m", "1h" or "1d", or milliseconds.');
  }
  return ms;
}

function aggregatorOf(v: unknown): Aggregator {
  if (!AGGREGATORS.includes(v as Aggregator)) {
    throw bad(`aggregator must be one of ${AGGREGATORS.join(", ")}.`);
  }
  return v as Aggregator;
}

/** Every interval from one end to the other must fit in an answer, whatever points there are. */
function checkBuckets(from: number, to: number, every: number) {
  if ((to - from) / every > MAX_RESULTS) {
    throw bad(`The range has more than ${MAX_RESULTS} intervals: use a longer interval.`);
  }
}

/**
 * @barrits-trait ZenithTimeSeries
 * @barrits-summary ZenithTimeSeries
 * @barrits-provides timeseries-routes, timeseries, timeSeriesManager
 * @barrits-consumes
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const TimeSeriesTrait = createTraitDescriptor({
  name: "ZenithTimeSeries",
  provides: ["timeseries-routes", "timeseries", "timeSeriesManager"],
  consumes: [],
  runtimes: ["deno"],
  summary:
    "Time series in MongoDB or ScyllaDB: metrics with tags, aggregation by interval, retention and a query for Grafana.",
  create: () => {
    let active: TimeSeriesStore | undefined;
    const store = (): TimeSeriesStore => {
      if (!active) {
        throw new ZenithError(
          ZenithErrorCode.MISSING_PROVIDER,
          "The time-series store is not connected.",
          501,
        );
      }
      return active;
    };

    const api = {
      /** Connects the store. A bad configuration or a server that does not answer throws: it stops the boot. */
      configure: async (config: TimeSeriesConfig, deps: { mongo: Db }): Promise<void> => {
        const { uri, retentionDays, replicationFactor } = config;
        for (const [name, n] of Object.entries({ retentionDays, replicationFactor })) {
          if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > 36_500)) {
            throw new Error(`timeseries.${name} must be a whole number from 1.`);
          }
        }
        if (uri) {
          const { scyllaTimeSeriesStore } = await asRequest(() => import("./scylla-store.ts"));
          active = await scyllaTimeSeriesStore({ uri, retentionDays, replicationFactor });
        } else {
          const { mongoTimeSeriesStore } = await asRequest(() => import("./mongo-store.ts"));
          active = await mongoTimeSeriesStore(deps.mongo, { retentionDays });
        }
      },

      closeConnections: async (): Promise<void> => await active?.close?.(),

      /** Writes checked points; it ends when the database has them. */
      write: async (points: unknown): Promise<number> => {
        if (!Array.isArray(points) || !points.length || points.length > MAX_POINTS) {
          throw bad(`points must be a list of 1 to ${MAX_POINTS}.`);
        }
        await store().write(points.map(pointOf));
        return points.length;
      },

      writePoint: async (
        metric: string,
        value: number,
        options: { timestamp?: number; tags?: Record<string, string> } = {},
      ) => {
        const point = pointOf({ metric, value, ...options });
        await store().write([point]);
        return { written: true, metric, timestamp: point.timestamp };
      },

      /** The points of a metric, their aggregate, or their aggregate by interval. */
      query: async (metric: string, options: Record<string, unknown> = {}) => {
        const range: SeriesRange = {
          metric: metricName(metric),
          from: time(options.from, "from", 0),
          to: time(options.to, "to", Date.now()),
          tags: tagsOf(options.tags),
        };
        const { from, to } = range;
        if (from > to) throw bad("from must not be after to.");
        if (options.aggregator === undefined) {
          if (options.interval !== undefined) throw bad("interval needs an aggregator.");
          const limit = options.limit ?? DEFAULT_LIMIT;
          if (
            !Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > MAX_RESULTS
          ) {
            throw bad(`limit must be a whole number from 1 to ${MAX_RESULTS}.`);
          }
          // One more than asked tells whether there are more.
          const points = await store().read(range, (limit as number) + 1);
          const truncated = points.length > (limit as number);
          return {
            metric,
            points: truncated ? points.slice(0, limit as number) : points,
            from,
            to,
            ...(truncated ? { truncated } : {}),
          };
        }
        const aggregator = aggregatorOf(options.aggregator);
        if (options.interval === undefined) {
          const [all] = await store().aggregate(range, aggregator);
          return {
            metric,
            aggregator,
            value: all?.value ?? (aggregator === "count" || aggregator === "sum" ? 0 : null),
            from,
            to,
            count: all?.count ?? 0,
          };
        }
        const every = intervalMs(options.interval);
        // Without `from` the range starts where the points do, so only an explicit one is checked beforehand.
        if (options.from !== undefined) checkBuckets(from, to, every);
        const buckets = await store().aggregate(range, aggregator, every);
        if (buckets.length > MAX_RESULTS) checkBuckets(buckets[0].start, to, every);
        return {
          metric,
          aggregator,
          interval: options.interval,
          buckets: buckets.map((b) => ({ timestamp: b.start, value: b.value, count: b.count })),
          from,
          to,
        };
      },

      metrics: async (): Promise<string[]> => await store().metrics(),

      /** One target as Grafana's JSON data sources read it: `[value, time]`, averaged by the panel's interval. */
      grafanaQuery: async (
        target: string,
        from: number,
        to: number,
        everyMs?: number,
        aggregator: Aggregator = "avg",
      ) => {
        const r = await api.query(target, {
          from,
          to,
          ...(everyMs ? { aggregator, interval: everyMs } : { limit: MAX_RESULTS }),
        });
        const datapoints = r.buckets
          ? r.buckets.map((b) => [b.value, b.timestamp])
          : "points" in r && r.points
          ? r.points.map((p) => [p.value, p.timestamp])
          : [];
        return [{ target, datapoints }];
      },
    };

    const handler =
      (run: (body: Record<string, any>, ctx: any) => Promise<Response>) =>
      async (req: Request, ctx: any) => {
        try {
          return await run(await jsonObject(req), ctx);
        } catch (e) {
          return errRes(e);
        }
      };

    const jsonBody = (properties: Record<string, unknown>, required: string[]) => ({
      required: true,
      content: { "application/json": { schema: { type: "object", required, properties } } },
    });
    const TAGS = { type: "object", additionalProperties: { type: "string" } };
    const TIME = { type: "integer", description: "Milisegundos Unix, o una fecha ISO 8601" };
    const POINT = {
      metric: { type: "string" },
      value: { type: "number" },
      timestamp: {
        ...TIME,
        description: "Milisegundos Unix, o una fecha ISO 8601; por defecto, ahora",
      },
      tags: TAGS,
    };

    const range = { metric: "string!", from: "integer!", to: "integer!" };
    const aggregator = oneOf(AGGREGATORS);
    return {
      "timeseries-routes": describeAnswers([
        {
          method: "POST" as const,
          path: "/timeseries/write",
          access: "master" as const,
          _openapi: {
            summary: "Escribe puntos de series temporales",
            description:
              `Un punto, o hasta ${MAX_POINTS} en \`points\`. Responde cuando la base de datos los tiene.`,
            requestBody: jsonBody({
              ...POINT,
              points: { type: "array", items: { type: "object", properties: POINT } },
            }, []),
          },
          handler: handler(async (body) =>
            jsonRes(
              body.points === undefined
                ? await api.writePoint(body.metric, body.value, body)
                : { written: true, count: await api.write(body.points) },
              201,
            )
          ),
        },
        {
          method: "POST" as const,
          path: "/timeseries/query",
          readOnly: true,
          access: "master" as const,
          _openapi: {
            summary: "Consulta series temporales",
            description:
              "Sin `aggregator`, los puntos en orden de tiempo. Con él, un valor para todo el rango, o uno por `interval` en `buckets`.",
            requestBody: jsonBody({
              metric: { type: "string" },
              from: TIME,
              to: TIME,
              tags: TAGS,
              aggregator: { type: "string", enum: AGGREGATORS },
              interval: { type: "string", example: "5m" },
              limit: { type: "integer", maximum: MAX_RESULTS, default: DEFAULT_LIMIT },
            }, ["metric"]),
          },
          handler: handler(async (body, ctx) => {
            // A tag that is not shown cannot be guessed by asking for its value either.
            if (ctx?.readOnly) checkReadOnlyFields("_TimeSeries", Object.keys(body.tags ?? {}), {});
            return jsonRes(await api.query(body.metric, body));
          }),
        },
        {
          method: "GET" as const,
          path: "/timeseries/metrics",
          readOnly: true,
          access: "master" as const,
          _openapi: { summary: "Lista las métricas que tienen puntos" },
          handler: async () => {
            try {
              return jsonRes({ metrics: await api.metrics() });
            } catch (e) {
              return errRes(e);
            }
          },
        },
        {
          method: "POST" as const,
          path: "/timeseries/grafana",
          readOnly: true,
          access: "master" as const,
          _openapi: {
            summary: "Fuente de datos para Grafana",
            description:
              "La consulta de las fuentes JSON de Grafana. Con `intervalMs` devuelve la media de cada intervalo, o el `aggregator` del target.",
            requestBody: jsonBody({
              range: {
                type: "object",
                properties: { from: { type: "string" }, to: { type: "string" } },
              },
              intervalMs: { type: "integer" },
              targets: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    target: { type: "string" },
                    aggregator: { type: "string", enum: AGGREGATORS },
                  },
                },
              },
            }, ["targets", "range"]),
          },
          handler: handler(async (body) => {
            const { targets, range } = body;
            if (
              !Array.isArray(targets) || targets.length > MAX_TARGETS || !targets.every(isObject)
            ) {
              throw bad(`targets must be a list of up to ${MAX_TARGETS} objects.`);
            }
            if (!isObject(range) || range.from === undefined || range.to === undefined) {
              throw bad("range needs from and to.");
            }
            const from = time(range.from, "range.from", 0);
            const to = time(range.to, "range.to", 0);
            const out = [];
            for (const t of targets) {
              out.push(
                ...await api.grafanaQuery(
                  metricName(t.target),
                  from,
                  to,
                  body.intervalMs,
                  t.aggregator === undefined ? undefined : aggregatorOf(t.aggregator),
                ),
              );
            }
            return jsonRes(out);
          }),
        },
      ], {
        "POST /timeseries/write": {
          201: {
            oneOf: [
              object({ written: "boolean!", metric: "string!", timestamp: "integer!" }),
              object({ written: "boolean!", count: "integer! Con points" }),
            ],
          },
        },
        "POST /timeseries/query": {
          oneOf: [
            object({
              ...range,
              points: listOf(object({
                timestamp: "integer!",
                value: "number!",
                tags: "object",
              })),
              truncated: "boolean Hay más puntos que limit",
            }, { required: ["points"] }),
            object({
              ...range,
              aggregator,
              value: "number?! null si no hay puntos",
              count: "integer!",
            }, { required: ["aggregator"] }),
            object({
              ...range,
              aggregator,
              interval: "string!",
              buckets: listOf(object({
                timestamp: "integer! Cuándo empieza",
                value: "number!",
                count: "integer!",
              })),
            }, { required: ["aggregator", "buckets"] }),
          ],
        },
        "GET /timeseries/metrics": object({ metrics: "string[]!" }),
        "POST /timeseries/grafana": listOf(object({
          target: "string!",
          datapoints: listOf(listOf({ type: "number" }), "Pares [valor, milisegundos Unix]"),
        }, { required: ["datapoints"] })),
      }),
      "timeseries": api,
      "timeSeriesManager": api,
    };
  },
});
