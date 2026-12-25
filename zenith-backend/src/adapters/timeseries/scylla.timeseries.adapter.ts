/**
 * @module @zenith/adapters/timeseries/scylla
 *
 * Time series over ScyllaDB (or Cassandra): the readings of each device, one partition per device and UTC day, so
 * partitions stay bounded and a range reads only its days. Rows expire by TTL. The timeseries piece uses it through
 * traits/timeseries/scylla-store.ts.
 */

/** One reading of one metric from one device, as stored in the `ts_readings` table. */
export interface TimeSeriesPoint {
  /** Device that produced the reading; together with the day bucket it forms the partition key. */
  deviceId: string;
  /** Reading time in Unix milliseconds. */
  ts: number; // Unix ms
  /** Name of the measured quantity, e.g. `"temperature"`. */
  metric: string; // ej. "temperature"
  /** Numeric value; the only value downsampling aggregates. */
  valueNum?: number;
  /** Textual value, for readings that are not numbers. */
  valueStr?: string;
  /** SenML unit of the value, e.g. `"Cel"`, `"hPa"`, `"%RH"`, `"A"`, `"V"`. */
  unit?: string; // SenML: "Cel", "hPa", "%RH", "A", "V"
  /** Free-form labels stored with the reading. */
  tags?: Record<string, string>;
}

/** Range query over the readings of one device. */
export interface TimeSeriesQuery {
  /** Device whose readings are read. */
  deviceId: string;
  /** Only return readings of this metric; all metrics when omitted. */
  metric?: string;
  /** Start of the time range (inclusive). */
  from: Date;
  /** End of the time range (inclusive); defaults to now. */
  to?: Date;
  /** Maximum number of points returned (default 1000). */
  limit?: number;
  /**
   * Aggregate the numeric values into fixed time buckets in memory. Points without
   * `valueNum` are dropped when downsampling.
   */
  downsample?: {
    /** Width of each time bucket. */
    interval: "1m" | "5m" | "15m" | "1h" | "1d";
    /** Aggregate applied to the values of each bucket. */
    fn: "avg" | "max" | "min" | "sum" | "count";
  };
}

/** Time-series store for device telemetry, as returned by {@link createScyllaTimeSeriesAdapter}. */
export interface TimeSeriesAdapter {
  /** Creates the keyspace, and the `ts_readings` table if they do not exist. */
  initialize(): Promise<void>;
  /** Inserts the points, each row with the adapter's TTL. A reading of the same metric and time is replaced. */
  write(points: TimeSeriesPoint[]): Promise<void>;
  /** Reads the points matching the query, newest first, optionally downsampled. */
  query(q: TimeSeriesQuery): Promise<TimeSeriesPoint[]>;
  /** The numeric readings of a device on one UTC day (`YYYY-MM-DD`) between two times, oldest first, page by page. */
  scanDay(deviceId: string, day: string, from: number, to: number): AsyncIterable<TimeSeriesPoint>;
  /**
   * Deletes a device's readings of the days the TTL still keeps, back from today; without a TTL, of the last ten years.
   */
  deleteDevice(deviceId: string): Promise<void>;
}

const DAY_MS = 86_400_000;
const NO_TTL_DAYS = 3650;
/** Requests to the database in flight at once. */
const CONCURRENCY = 64;

/** The partition of a time: its UTC day, `YYYY-MM-DD`. */
const dayBucket = (ts: number): string => new Date(ts).toISOString().substring(0, 10);

/** The UTC days between two times, both included, newest first. */
function getDayBuckets(from: Date, to: Date): string[] {
  const buckets: string[] = [];
  const first = Math.floor(from.getTime() / DAY_MS) * DAY_MS;
  for (let t = Math.floor(to.getTime() / DAY_MS) * DAY_MS; t >= first; t -= DAY_MS) {
    buckets.push(dayBucket(t));
  }
  return buckets;
}

async function inChunks<T>(items: readonly T[], run: (item: T) => Promise<unknown>) {
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    await Promise.all(items.slice(i, i + CONCURRENCY).map(run));
  }
}

// Interval en ms para downsampling
const INTERVAL_MS: Record<string, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "1d": 86_400_000,
};

/** Downsampling in this process. */
function downsamplePoints(
  points: TimeSeriesPoint[],
  interval: string,
  fn: string,
): TimeSeriesPoint[] {
  const bucketMs = INTERVAL_MS[interval] ?? 60_000;
  const groups = new Map<string, number[]>();

  for (const p of points) {
    if (p.valueNum === undefined) continue;
    const bucketTs = Math.floor(p.ts / bucketMs) * bucketMs;
    const key = `${p.deviceId}|${p.metric}|${bucketTs}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(p.valueNum);
  }

  const result: TimeSeriesPoint[] = [];
  for (const [key, values] of groups.entries()) {
    const [deviceId, metric, bucketTs] = key.split("|");
    let value = 0;
    if (fn === "avg") value = values.reduce((a, b) => a + b, 0) / values.length;
    if (fn === "max") value = values.reduce((a, b) => a > b ? a : b);
    if (fn === "min") value = values.reduce((a, b) => a < b ? a : b);
    if (fn === "sum") value = values.reduce((a, b) => a + b, 0);
    if (fn === "count") value = values.length;

    result.push({
      deviceId,
      metric,
      ts: parseInt(bucketTs),
      valueNum: parseFloat(value.toFixed(6)),
    });
  }

  return result.sort((a, b) => b.ts - a.ts);
}

/**
 * Creates a time-series adapter over ScyllaDB / Cassandra for high-throughput IoT telemetry.
 * Uses a time-bucketed partition schema optimized for LSM-tree compaction with native TTL expiry.
 * Supports batch writes, range queries with downsampling, and per-device deletion.
 *
 * @param cassandraClient - Connected Cassandra/ScyllaDB client instance
 * @param keyspace - Target keyspace name (default: "zenith")
 * @param options - `ttlSeconds`: how long a row lives (default 90 days, 0 for ever); `replicationFactor`: copies of
 *   each row when the keyspace is created here (default 1)
 * @returns TimeSeriesAdapter — initialize, write, query, and deleteDevice interface
 */
export function createScyllaTimeSeriesAdapter(
  cassandraClient: any,
  keyspace = "zenith",
  options: { ttlSeconds?: number; replicationFactor?: number } = {},
): TimeSeriesAdapter {
  const client = cassandraClient;
  const ks = keyspace;
  const ttl = options.ttlSeconds ?? 90 * 86_400;
  const replicas = options.replicationFactor ?? 1;
  for (const [name, n] of Object.entries({ ttlSeconds: ttl, replicationFactor: replicas })) {
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number.`);
  }
  // deno-lint-ignore no-explicit-any
  const pointOf = (row: any): TimeSeriesPoint => ({
    deviceId: row.device_id,
    ts: Number(row.ts),
    metric: row.metric,
    valueNum: row.value_num ?? undefined,
    valueStr: row.value_str ?? undefined,
    unit: row.unit ?? undefined,
    tags: row.tags ?? undefined,
  });

  return {
    async initialize() {
      await client.execute(`
        CREATE KEYSPACE IF NOT EXISTS ${ks}
        WITH replication = {'class': 'NetworkTopologyStrategy', 'replication_factor': '${replicas}'}
        AND durable_writes = true
      `);
      await client.execute(`
        CREATE TABLE IF NOT EXISTS ${ks}.ts_readings (
          device_id  TEXT,
          bucket     TEXT,
          ts         BIGINT,
          metric     TEXT,
          value_num  DOUBLE,
          value_str  TEXT,
          unit       TEXT,
          tags       MAP<TEXT, TEXT>,
          PRIMARY KEY ((device_id, bucket), ts, metric)
        ) WITH CLUSTERING ORDER BY (ts DESC)
      `);
      console.log(`[ScyllaTS] ✅ Keyspace '${ks}' and table 'ts_readings' ready.`);
    },

    async write(points: TimeSeriesPoint[]) {
      if (!points.length) return;

      const query = `
        INSERT INTO ${ks}.ts_readings
          (device_id, bucket, ts, metric, value_num, value_str, unit, tags)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        USING TTL ${ttl}
      `;
      // One statement each: the points belong to many partitions, and a batch across them costs the cluster more.
      await inChunks(points, (p) =>
        client.execute(query, [
          p.deviceId,
          dayBucket(p.ts),
          p.ts,
          p.metric,
          p.valueNum ?? null,
          p.valueStr ?? null,
          p.unit ?? null,
          p.tags ?? {},
        ], { prepare: true }));
    },

    async query(q: TimeSeriesQuery): Promise<TimeSeriesPoint[]> {
      const to = q.to ?? new Date();
      const limit = q.limit ?? 1000;
      const buckets = getDayBuckets(q.from, to);

      const allPoints: TimeSeriesPoint[] = [];

      for (const bucket of buckets) {
        let cql = `
          SELECT device_id, bucket, ts, metric, value_num, value_str, unit, tags
          FROM ${ks}.ts_readings
          WHERE device_id = ? AND bucket = ?
            AND ts >= ? AND ts <= ?
        `;
        const params: any[] = [
          q.deviceId,
          bucket,
          q.from.getTime(),
          to.getTime(),
        ];

        if (q.metric) {
          cql += " AND metric = ?";
          params.push(q.metric);
        }

        cql += " ORDER BY ts DESC";
        if (!q.downsample) {
          cql += " LIMIT ?";
          params.push(limit - allPoints.length);
        }
        // The filter runs inside one partition.
        if (q.metric) cql += " ALLOW FILTERING";

        const result = await client.execute(cql, params, { prepare: true });
        for await (const row of result) {
          allPoints.push(pointOf(row));
        }
        if (!q.downsample && allPoints.length >= limit) break;
      }

      if (q.downsample) {
        return downsamplePoints(allPoints, q.downsample.interval, q.downsample.fn)
          .slice(0, limit);
      }

      return allPoints;
    },

    async *scanDay(deviceId, day, from, to) {
      const rows = await client.execute(
        `SELECT device_id, ts, metric, value_num, tags FROM ${ks}.ts_readings
         WHERE device_id = ? AND bucket = ? AND ts >= ? AND ts <= ? ORDER BY ts ASC`,
        [deviceId, day, from, to],
        { prepare: true },
      );
      for await (const row of rows) if (row.value_num !== null) yield pointOf(row);
    },

    async deleteDevice(deviceId: string) {
      const days = ttl ? Math.ceil(ttl / 86_400) + 1 : NO_TTL_DAYS;
      const now = Date.now();
      await inChunks(
        getDayBuckets(new Date(now - days * DAY_MS), new Date(now)),
        (day) =>
          client.execute(
            `DELETE FROM ${ks}.ts_readings WHERE device_id = ? AND bucket = ?`,
            [deviceId, day],
            { prepare: true },
          ),
      );
    },
  };
}
