/**
 * The timeseries piece against its real stores: two engines on one MongoDB read each other's points, and the same
 * cases against ScyllaDB when ZENITH_TEST_SCYLLA (`host:port`) names a node.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { MongoClient } from "mongodb";
import { isMongo } from "./_mongo.ts";
import { mongoTimeSeriesStore } from "../../src/traits/timeseries/mongo-store.ts";
import { parseScyllaUri, scyllaTimeSeriesStore } from "../../src/traits/timeseries/scylla-store.ts";
import { createScyllaTimeSeriesAdapter } from "../../src/adapters/timeseries/scylla.timeseries.adapter.ts";
import type { TimeSeriesStore } from "../../src/traits/timeseries/store.ts";
import { TimeSeriesTrait } from "../../src/traits/timeseries/timeseries.trait.ts";
import { createZenithApp } from "../../src/mod.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";
import { anon, master, routerFor, user } from "../unit/_route_harness.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const SCYLLA = Deno.env.get("ZENITH_TEST_SCYLLA");
const real = { sanitizeResources: false, sanitizeOps: false };
const DAY = 86_400_000;

/** What both stores must do alike. */
async function contract(a: TimeSeriesStore, b: TimeSeriesStore) {
  const base = Math.floor(Date.now() / DAY) * DAY - 2 * DAY;
  const p = (metric: string, ms: number, value: number, tags = {}) => ({
    metric,
    timestamp: base + ms,
    value,
    tags,
  });
  await a.write([
    p("temp", 60_000, 20, { room: "a" }),
    p("temp", 0, 10, { room: "a" }),
    p("temp", DAY + 5_000, 40, { room: "a", floor: "1" }),
    p("temp", 90_000, 100, { room: "b" }),
    p("hum", 0, 55),
  ]);
  const all = { metric: "temp", from: 0, to: base + 2 * DAY, tags: {} };
  // The other instance reads them, in order of time, across days and series.
  assertEquals((await b.read(all, 100)).map((x) => x.value), [10, 20, 100, 40]);
  assertEquals((await b.read(all, 2)).map((x) => x.value), [10, 20]);
  assertEquals(await b.read({ ...all, tags: { room: "a", floor: "1" } }, 9), [
    { timestamp: base + DAY + 5_000, value: 40, tags: { room: "a", floor: "1" } },
  ]);
  // Both ends count.
  assertEquals(
    (await b.read({ ...all, from: base + 60_000, to: base + 90_000 }, 9)).map((x) => x.value),
    [20, 100],
  );
  const one = async (fn: "avg" | "sum" | "min" | "max" | "count") =>
    (await b.aggregate({ ...all, tags: { room: "a" } }, fn))[0].value;
  assertEquals(
    [await one("avg"), await one("sum"), await one("min"), await one("max"), await one("count")],
    [70 / 3, 70, 10, 40, 3],
  );
  assertEquals(await b.aggregate(all, "sum", 60_000), [
    { start: base, value: 10, count: 1 },
    { start: base + 60_000, value: 120, count: 2 },
    { start: base + DAY, value: 40, count: 1 },
  ]);
  assertEquals(await b.aggregate({ ...all, metric: "none" }, "avg"), []);
  assertEquals(await b.metrics(), ["hum", "temp"]);
}

Deno.test({
  name: "timeseries: the MongoDB store, two instances, retention applied and removed",
  ignore: !MONGO,
  ...real,
  fn: async () => {
    const client = await new MongoClient(MONGO!, { directConnection: true }).connect();
    const db = client.db(`zit_ts_${Date.now()}`);
    try {
      // Both create the collection at once, as two replicas that start together.
      const [a, b] = await Promise.all([mongoTimeSeriesStore(db), mongoTimeSeriesStore(db)]);
      await contract(a, b);
      const ordinary = !(await isMongo(db));
      const ttl = async () =>
        ordinary
          ? (await db.collection("_TimeSeries").indexes()).find((i) => i.name === "retention")
            ?.expireAfterSeconds
          : ((await db.listCollections({ name: "_TimeSeries" }).toArray())[0] as {
            options?: { expireAfterSeconds?: number };
          }).options?.expireAfterSeconds;
      await mongoTimeSeriesStore(db, { retentionDays: 7 });
      assertEquals(await ttl(), 7 * 86_400);
      await mongoTimeSeriesStore(db);
      assertEquals(await ttl(), undefined);
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name: "timeseries: the ScyllaDB store does the same",
  ignore: !SCYLLA,
  ...real,
  fn: async () => {
    const keyspace = `zit_ts_${Date.now()}`;
    const options = { uri: `scylla://${SCYLLA}/${keyspace}`, retentionDays: 30 };
    const a = await scyllaTimeSeriesStore(options);
    const b = await scyllaTimeSeriesStore(options);
    try {
      await contract(a, b);
    } finally {
      await a.close!();
      await b.close!();
      const { default: cassandra } = await import("cassandra-driver");
      const admin = new cassandra.Client({
        contactPoints: [SCYLLA!],
        localDataCenter: "datacenter1",
      });
      const ttl = await admin.execute(`SELECT TTL(value_num) AS ttl FROM ${keyspace}.ts_readings`);
      assert(ttl.rows.length === 5 && ttl.rows.every((r) => r.ttl > 0 && r.ttl <= 30 * 86_400));
      await admin.execute(`DROP KEYSPACE ${keyspace}`);
      await admin.shutdown();
    }
  },
});

Deno.test({
  name: "createScyllaTimeSeriesAdapter: by metric, downsampled, and a device deleted for real",
  ignore: !SCYLLA,
  ...real,
  fn: async () => {
    const { default: cassandra } = await import("cassandra-driver");
    const client = new cassandra.Client({
      contactPoints: [SCYLLA!],
      localDataCenter: "datacenter1",
    });
    await client.connect();
    const ks = `zit_tsa_${Date.now()}`;
    const adapter = createScyllaTimeSeriesAdapter(client, ks);
    try {
      await adapter.initialize();
      const now = Date.now();
      const at = (ts: number, metric: string, valueNum: number) => ({
        deviceId: "d1",
        ts,
        metric,
        valueNum,
      });
      await adapter.write([at(now - DAY, "t", 1), at(now - 1, "t", 3), at(now - 1, "h", 9)]);
      const range = { deviceId: "d1", from: new Date(now - 2 * DAY) };
      assertEquals((await adapter.query(range)).length, 3);
      assertEquals((await adapter.query({ ...range, limit: 1 })).length, 1);
      assertEquals((await adapter.query({ ...range, metric: "t" })).map((p) => p.valueNum), [3, 1]);
      const days = await adapter.query({
        ...range,
        metric: "t",
        downsample: { interval: "1d", fn: "count" },
      });
      assertEquals(days.map((p) => p.valueNum), [1, 1]);
      await adapter.deleteDevice("d1");
      assertEquals(await adapter.query(range), []);
    } finally {
      await client.execute(`DROP KEYSPACE IF EXISTS ${ks}`);
      await client.shutdown();
    }
  },
});

Deno.test({
  name: "timeseries: what one engine writes, another one reads through its routes",
  ignore: !MONGO,
  ...real,
  fn: async () => {
    const appId = `zit_tsapp_${Date.now()}`;
    const boot = () =>
      createZenithApp({
        appId,
        masterKey: "m".repeat(64),
        serverURL: "http://localhost:1409",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { timeseries: true },
        ...(SCYLLA ? { timeseries: { uri: `scylla://${SCYLLA}/${appId}` } } : {}),
      });
    const [one, two] = [await boot(), await boot()];
    const call = async (app: typeof one, path: string, body: unknown) => {
      const req = new Request(`http://localhost:1409${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-parse-application-id": appId,
          "x-parse-master-key": "m".repeat(64),
        },
        body: JSON.stringify(body),
      });
      (req as any).__socketAddr = { hostname: "127.0.0.1" };
      const res = await app.handler!(req);
      return { status: res.status, body: await res.json() };
    };
    try {
      const w = await call(one, "/timeseries/write", { metric: "cpu", value: 3, timestamp: 1000 });
      assertEquals(w, { status: 201, body: { written: true, metric: "cpu", timestamp: 1000 } });
      const q = await call(two, "/timeseries/query", { metric: "cpu" });
      assertEquals(q.body.points, [{ timestamp: 1000, value: 3, tags: {} }]);
    } finally {
      for (const app of [one, two]) await stopBackground(app.engine as any);
      const client = await new MongoClient(MONGO!, { directConnection: true }).connect();
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name: "timeseries routes: limits, intervals, Grafana, and only the master key",
  ignore: !MONGO,
  ...real,
  fn: async () => {
    const client = await new MongoClient(MONGO!, { directConnection: true }).connect();
    const db = client.db(`zit_tsr_${Date.now()}`);
    const made = (TimeSeriesTrait as any).create({ traits: {} });
    const call = routerFor(made["timeseries-routes"]);
    const post = (path: string, body: unknown) => call(master, "POST", `/timeseries/${path}`, body);
    try {
      // Without a store, an error and no pretended success.
      const off = await post("write", { metric: "m", value: 1 });
      assertEquals([off.status, off.body.code], [501, 502]);
      await made.timeseries.configure({}, { mongo: db });

      assertEquals((await call(anon, "POST", "/timeseries/query", { metric: "m" })).status, 401);
      assertEquals(
        (await call(user("u"), "POST", "/timeseries/query", { metric: "m" })).status,
        403,
      );

      const points = [1, 2, 3, 4].map((v) => ({ metric: "m", value: v, timestamp: v * 30_000 }));
      assertEquals((await post("write", { points })).body, { written: true, count: 4 });
      for (
        const wrong of [
          {},
          { metric: "", value: 1 },
          { metric: "m", value: "1" },
          { metric: "m", value: 1, timestamp: "never" },
          { metric: "m", value: 1, tags: { "a.b": "x" } },
          { metric: "m", value: 1, tags: { a: { $ne: 1 } } },
          { points: [] },
        ]
      ) assertEquals((await post("write", wrong)).status, 400, JSON.stringify(wrong));

      const short = (await post("query", { metric: "m", limit: 3 })).body;
      assertEquals([short.points.length, short.truncated], [3, true]);
      const byMinute =
        (await post("query", { metric: "m", aggregator: "sum", interval: "1m" })).body;
      assertEquals(byMinute.buckets, [
        { timestamp: 0, value: 1, count: 1 },
        { timestamp: 60_000, value: 5, count: 2 },
        { timestamp: 120_000, value: 4, count: 1 },
      ]);
      // No points: no average, instead of a number that looks like one.
      const none = (await post("query", { metric: "x", aggregator: "avg" })).body;
      assertEquals([none.value, none.count], [null, 0]);
      for (
        const wrong of [
          { metric: "m", aggregator: "median" },
          { metric: "m", interval: "1m" },
          { metric: "m", aggregator: "avg", interval: "1s", from: 0 },
          { metric: "m", from: 5, to: 1 },
          { metric: "m", tags: { a: { $ne: "x" } } },
        ]
      ) assertEquals((await post("query", wrong)).status, 400, JSON.stringify(wrong));

      const grafana = await post("grafana", {
        range: { from: "1970-01-01T00:00:00Z", to: "1970-01-01T00:10:00Z" },
        intervalMs: 60_000,
        targets: [{ target: "m" }, { target: "m", aggregator: "max" }],
      });
      assertEquals(grafana.body, [
        { target: "m", datapoints: [[1, 0], [2.5, 60_000], [4, 120_000]] },
        { target: "m", datapoints: [[1, 0], [3, 60_000], [4, 120_000]] },
      ]);
      assertEquals((await call(master, "GET", "/timeseries/metrics")).body, { metrics: ["m"] });
      await assertRejects(
        () => made.timeseries.configure({ retentionDays: 0 }, { mongo: db }),
        Error,
        "retentionDays",
      );
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
});

Deno.test("timeseries: the ScyllaDB address, and no password in its error", async () => {
  assertEquals(parseScyllaUri("scylla://ana:p%40ss@h1:9042,h2/ks?datacenter=eu&tls=true"), {
    contactPoints: ["h1:9042", "h2"],
    keyspace: "ks",
    localDataCenter: "eu",
    tls: true,
    credentials: { username: "ana", password: "p@ss" },
  });
  const e = await assertRejects(() => scyllaTimeSeriesStore({ uri: "scylla://ana:secreto@h1" }));
  assert(!(e as Error).message.includes("secreto"));
});
