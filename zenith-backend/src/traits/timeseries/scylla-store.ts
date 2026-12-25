/**
 * @module @zenith/traits/timeseries/scylla-store
 *
 * Series in ScyllaDB or Cassandra, over the time-series adapter (adapters/timeseries). The adapter keeps the readings
 * of a device by day; here each series, a metric with its tags, is a "device", and `ts_series` lists the series of each
 * metric and the days they have points, so that a query finds them by tag and reads no empty day.
 *
 * Two points of the same series in the same millisecond are one: the last write stays.
 */
import cassandra from "cassandra-driver";
import { createScyllaTimeSeriesAdapter } from "../../adapters/timeseries/scylla.timeseries.adapter.ts";
import { type Aggregator, bucketStart, type SeriesRange, type TimeSeriesStore } from "./store.ts";

export interface ScyllaTimeSeriesOptions {
  /** `scylla://[user:password@]host[:port][,host…]/keyspace[?datacenter=<name>&tls=true]`. */
  readonly uri: string;
  readonly retentionDays?: number;
  /** Copies of each row when the keyspace is created here (default 1). An existing keyspace keeps its own. */
  readonly replicationFactor?: number;
}

/** The parts of a `scylla://` or `cassandra://` URI. Throws, without repeating it: it may carry a password. */
export function parseScyllaUri(uri: string) {
  const m = /^(?:scylla|cassandra):\/\/(?:([^@/]*)@)?([^/?]+)\/([A-Za-z]\w{0,47})(?:\?(.*))?$/.exec(
    uri,
  );
  if (!m) {
    throw new Error(
      "timeseries.uri must be scylla://[user:password@]host[:port][,host…]/keyspace[?datacenter=<name>&tls=true]",
    );
  }
  const [, credentials, hosts, keyspace, query] = m;
  const params = new URLSearchParams(query);
  const colon = credentials?.indexOf(":") ?? -1;
  return {
    contactPoints: hosts.split(","),
    keyspace,
    localDataCenter: params.get("datacenter") ?? "datacenter1",
    tls: params.get("tls") === "true",
    ...(credentials
      ? {
        credentials: {
          username: decodeURIComponent(colon < 0 ? credentials : credentials.slice(0, colon)),
          password: colon < 0 ? "" : decodeURIComponent(credentials.slice(colon + 1)),
        },
      }
      : {}),
  };
}

/** The same text for the same metric and tags, whatever their order. */
const seriesId = (metric: string, tags: Readonly<Record<string, string>>) =>
  JSON.stringify([metric, ...Object.entries(tags).sort(([a], [b]) => a < b ? -1 : 1)]);

/** Adds values one by one. */
class Fold {
  count = 0;
  #sum = 0;
  #min = Infinity;
  #max = -Infinity;
  add(v: number) {
    this.count++;
    this.#sum += v;
    if (v < this.#min) this.#min = v;
    if (v > this.#max) this.#max = v;
  }
  value(fn: Aggregator): number {
    switch (fn) {
      case "avg":
        return this.#sum / this.count;
      case "sum":
        return this.#sum;
      case "min":
        return this.#min;
      case "max":
        return this.#max;
      case "count":
        return this.count;
    }
  }
}

/** Connects and creates what is missing. A server that does not answer throws. */
export async function scyllaTimeSeriesStore(
  options: ScyllaTimeSeriesOptions,
): Promise<TimeSeriesStore> {
  const { contactPoints, keyspace, localDataCenter, tls, ...auth } = parseScyllaUri(options.uri);
  // deno-lint-ignore no-explicit-any
  const client = new (cassandra as any).Client({
    contactPoints,
    localDataCenter,
    ...auth,
    ...(tls ? { sslOptions: { rejectUnauthorized: true } } : {}),
  });
  const ttlSeconds = (options.retentionDays ?? 0) * 86_400;
  const adapter = createScyllaTimeSeriesAdapter(client, keyspace, {
    ttlSeconds,
    replicationFactor: options.replicationFactor,
  });
  try {
    await client.connect();
    await adapter.initialize();
    await client.execute(
      `CREATE TABLE IF NOT EXISTS ${keyspace}.ts_series (
         metric TEXT, series TEXT, day TEXT, tags MAP<TEXT, TEXT>,
         PRIMARY KEY (metric, series, day))`,
    );
  } catch (e) {
    await client.shutdown().catch(() => {});
    throw new Error(`timeseries: ScyllaDB is not available: ${(e as Error).message}`);
  }

  /**
   * Rows of `ts_series` this process wrote today. They are written again each day they get points, and live one day
   * more than a point, so the list never forgets a day that still has some.
   */
  const known = new Set<string>();
  const dayOf = (ts: number) => new Date(ts).toISOString().slice(0, 10);

  /** The series of the range that have the tags, each with its days in it. */
  const seriesOf = async (r: SeriesRange) => {
    const out = new Map<string, { id: string; days: string[]; tags: Record<string, string> }>();
    const first = dayOf(r.from), last = dayOf(r.to);
    const rows = await client.execute(
      `SELECT series, day, tags FROM ${keyspace}.ts_series WHERE metric = ?`,
      [r.metric],
      { prepare: true },
    );
    for await (const row of rows) {
      if (row.day < first || row.day > last) continue;
      const tags = row.tags ?? {};
      if (!Object.entries(r.tags).every(([k, v]) => tags[k] === v)) continue;
      let s = out.get(row.series);
      if (!s) out.set(row.series, s = { id: row.series, days: [], tags });
      s.days.push(row.day);
    }
    return [...out.values()];
  };

  async function* pointsOf(s: { id: string; days: string[] }, r: SeriesRange) {
    for (const day of s.days) {
      for await (const p of adapter.scanDay(s.id, day, r.from, r.to)) {
        yield { timestamp: p.ts, value: p.valueNum! };
      }
    }
  }

  return {
    kind: "scylla",
    async write(points) {
      const rows = points.map((p) => ({
        deviceId: seriesId(p.metric, p.tags),
        ts: p.timestamp,
        metric: p.metric,
        valueNum: p.value,
      }));
      const today = dayOf(Date.now());
      if (known.size > 100_000) known.clear();
      for (const [i, row] of rows.entries()) {
        const day = dayOf(row.ts);
        const key = `${today}|${day}|${row.deviceId}`;
        if (known.has(key)) continue;
        await client.execute(
          `INSERT INTO ${keyspace}.ts_series (metric, series, day, tags) VALUES (?, ?, ?, ?) USING TTL ${
            ttlSeconds && ttlSeconds + 86_400
          }`,
          [row.metric, row.deviceId, day, { ...points[i].tags }],
          { prepare: true },
        );
        known.add(key);
      }
      await adapter.write(rows);
    },
    async read(range, limit) {
      const out: { timestamp: number; value: number; tags: Record<string, string> }[] = [];
      for (const s of await seriesOf(range)) {
        let n = 0;
        for await (const p of pointsOf(s, range)) {
          out.push({ ...p, tags: s.tags });
          if (++n >= limit) break;
        }
      }
      return out.sort((a, b) => a.timestamp - b.timestamp).slice(0, limit);
    },
    async aggregate(range, fn, intervalMs) {
      const folds = new Map<number, Fold>();
      for (const s of await seriesOf(range)) {
        for await (const p of pointsOf(s, range)) {
          const start = intervalMs ? bucketStart(p.timestamp, intervalMs) : range.from;
          let fold = folds.get(start);
          if (!fold) folds.set(start, fold = new Fold());
          fold.add(p.value);
        }
      }
      return [...folds].sort(([a], [b]) => a - b)
        .map(([start, f]) => ({ start, value: f.value(fn), count: f.count }));
    },
    async metrics() {
      const rows = await client.execute(`SELECT DISTINCT metric FROM ${keyspace}.ts_series`);
      const out: string[] = [];
      for await (const row of rows) out.push(row.metric);
      return out.sort();
    },
    close: () => client.shutdown(),
  };
}
