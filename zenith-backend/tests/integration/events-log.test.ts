/**
 * The event log on two engines that share one MongoDB, and Kafka against a real broker when ZENITH_TEST_KAFKA
 * (`host:port` without authentication) names one; ZENITH_TEST_KAFKA_SASL (`host:port`, SASL/PLAIN zenith / lab-pass)
 * adds the authenticated listener.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { MongoClient } from "mongodb";
import { createKafkaAdapter, type KafkaMessage } from "../../src/adapters/events/kafka.adapter.ts";
import { createZenithApp } from "../../src/mod.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";
import { type EventsConfig, EventStreamingTrait } from "../../src/traits/events/events.trait.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const KAFKA = Deno.env.get("ZENITH_TEST_KAFKA");
const KAFKA_SASL = Deno.env.get("ZENITH_TEST_KAFKA_SASL");
const MASTER = "m".repeat(64);
const real = { sanitizeResources: false, sanitizeOps: false };

async function until<T>(read: () => T | Promise<T>, ok: (v: T) => boolean, ms = 20_000) {
  for (const end = Date.now() + ms;;) {
    const v = await read();
    if (ok(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function lab(
  run: (o: {
    appId: string;
    boot: (events?: EventsConfig) => Promise<any>;
    call: (app: any, method: string, path: string, body?: unknown) => Promise<any>;
    db: ReturnType<MongoClient["db"]>;
  }) => Promise<void>,
) {
  const appId = `zit_ev_${Date.now()}`;
  const client = await new MongoClient(MONGO!, { directConnection: true }).connect();
  const apps: any[] = [];
  try {
    await run({
      appId,
      db: client.db(appId),
      boot: async (events) => {
        const app = await createZenithApp({
          appId,
          masterKey: MASTER,
          serverURL: "http://localhost:1409",
          port: 1,
          databaseURI: `${MONGO}/${appId}?directConnection=true`,
          features: { events: true },
          ...(events ? { events } : {}),
        });
        apps.push(app);
        return app;
      },
      call: async (app, method, path, body) => {
        const req = new Request(`http://localhost:1409${path}`, {
          method,
          headers: {
            "content-type": "application/json",
            "x-parse-application-id": appId,
            "x-parse-master-key": MASTER,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        (req as any).__socketAddr = { hostname: "127.0.0.1" };
        const res = await app.handler(req);
        return { status: res.status, body: await res.json() };
      },
    });
  } finally {
    for (const app of apps) await stopBackground(app.engine);
    await client.db(appId).dropDatabase();
    await client.close();
  }
}

Deno.test({
  name: "events: another replica reads the log, in order, once each, without credentials",
  ignore: !MONGO,
  ...real,
  fn: () =>
    lab(async ({ boot, call, db }) => {
      const [a, b] = [await boot({ retentionDays: 5 }), await boot({ retentionDays: 5 })];
      const heard: unknown[] = [];
      a.engine.events.on("Order.paid", (p: unknown) => void heard.push(p));
      for (const n of [1, 2]) {
        const r = await call(a, "POST", "/events/emit", { event: "Order.paid", payload: { n } });
        assertEquals(r.body, { emitted: true });
      }
      await a.engine.events.emit("Workspace.invited", { email: "x@y.z", token: "abc" });
      assertEquals(heard, [{ n: 1 }, { n: 2 }]);

      const read = async (q = "") => (await call(b, "GET", `/events/replay${q}`)).body.events;
      assertEquals((await read()).map((e: any) => e.event), [
        "Order.paid",
        "Order.paid",
        "Workspace.invited",
      ]);
      assertEquals((await read("?eventName=Workspace.invited"))[0].payload.token, "[redacted]");
      const paid = await read("?eventName=Order.paid");
      assertEquals(paid.map((e: any) => e.payload.n), [1, 2]);
      assertEquals((await read("?eventName=Order.paid&limit=1&skip=1"))[0].payload.n, 2);
      assertEquals((await read(`?from=${paid[1].timestamp}`)).at(-1).event, "Workspace.invited");
      assertEquals((await read("?to=2020-01-01T00:00:00Z")).length, 0);
      for (const q of ["?from=never", "?limit=0", "?limit=x"]) {
        assertEquals((await call(b, "GET", `/events/replay${q}`)).status, 400);
      }
      assertEquals((await call(a, "POST", "/events/emit", { payload: 1 })).status, 400);

      const ttl = async () =>
        (await db.collection("_Event").indexes()).find((i) => i.name === "retention")
          ?.expireAfterSeconds;
      assertEquals(await until(ttl, (v) => v !== undefined), 5 * 86_400);
      // MongoDB's TTL needs a date, not a text.
      assertEquals(
        await db.collection("_Event").countDocuments({ createdAt: { $type: "date" } }),
        3,
      );
      await boot({ retentionDays: 9 });
      assertEquals(await until(ttl, (v) => v === 9 * 86_400), 9 * 86_400);
      await boot();
      assertEquals(await until(ttl, (v) => v === undefined), undefined);
    }),
});

Deno.test("events: an event that cannot be stored is an error, and a wrong configuration too", async () => {
  const heard: unknown[] = [];
  const caps = (EventStreamingTrait as any).create({
    traits: {
      db: { create: () => Promise.reject(new Error("down")) },
      events: { on: () => {}, emit: (e: unknown) => void heard.push(e) },
    },
  });
  await assertRejects(() => caps.eventStore.emit("x", 1), Error, "down");
  assertEquals(heard, []);
  for (
    const kafka of [
      { brokers: [] },
      { brokers: ["http://h:9092"] },
      { brokers: ["h:9092"], topic: "a b" },
      { brokers: ["h:9092"], consume: ["a/b"] },
      { brokers: ["h:9092"], sasl: { mechanism: "PLAIN", username: "u", password: "" } },
    ]
  ) assertThrows(() => caps.eventStore.configure({ kafka }, { appId: "a" }), Error, "events.kafka");
});

Deno.test("events: no credential is stored or sent, at any depth and of any type", async () => {
  const rows: any[] = [];
  const caps = (EventStreamingTrait as any).create({
    traits: {
      db: { create: (_: string, row: unknown) => Promise.resolve(void rows.push(row)) },
      events: { on: () => {}, emit: () => Promise.resolve() },
    },
  });
  const secrets = {
    client_secret: "s3cr3t",
    accessKey: "s3cr3t",
    AWS_ACCESS_KEY_ID: "s3cr3t",
    privateKey: { pem: "s3cr3t" },
    authData: { google: { id: "s3cr3t" } },
    passwd: 5310,
    connectionString: "mongodb://u:s3cr3t@h",
    sessionToken: ["s3cr3t"],
    "X-Api-Key": "s3cr3t",
    _hashed_password: "s3cr3t",
    keyHash: "s3cr3t",
  };
  // Deeper than the 20 levels at which sanitizePayload stops looking.
  let deep: unknown = secrets;
  for (let i = 0; i < 30; i++) deep = i % 2 ? [deep] : { next: deep };
  const plain = { code: "SUMMER", total: 5, at: new Date(0), items: [{ code: 7, name: "x" }] };
  await caps.eventStore.emit("Order.paid", { ...plain, ...secrets, list: [secrets], deep });
  const { payload } = rows[0];
  assert(!JSON.stringify(payload).includes("s3cr3t"));
  assert(!JSON.stringify(payload).includes("5310"));
  for (const k of Object.keys(secrets)) {
    assertEquals([payload[k], payload.list[0][k]], ["[redacted]", "[redacted]"], k);
  }
  const { code, total, at, items } = payload;
  assertEquals({ code, total, at, items }, { ...plain, at: "1970-01-01T00:00:00.000Z" });
});

Deno.test({
  name: "events: with the brokers down, events wait and the application works",
  ignore: !MONGO,
  ...real,
  fn: () =>
    lab(async ({ boot, call, db }) => {
      const app = await boot({ kafka: { brokers: ["127.0.0.1:9"], names: ["Order.*"] } });
      assertEquals(
        (await call(app, "POST", "/events/emit", { event: "Order.paid", payload: {} })).status,
        200,
      );
      await call(app, "POST", "/events/emit", { event: "Other", payload: {} });
      const row = await until(
        () =>
          db.collection("_Event").findOne({ event: "Order.paid", lastError: { $type: "string" } }),
        (r) => r !== null,
      );
      assertEquals(row?.status, "pending");
      assert(row?.lastError.startsWith("Kafka: "), row?.lastError);
      assertEquals((await db.collection("_Event").findOne({ event: "Other" }))?.status, undefined);
    }),
});

Deno.test({
  name: "events: a real broker gets each event, and what it has comes back to one replica",
  ignore: !MONGO || !KAFKA,
  ...real,
  fn: () =>
    lab(async ({ appId, boot, db }) => {
      const orders = `${appId}.orders`;
      const outside = createKafkaAdapter({ brokers: [KAFKA!], clientId: "test" });
      const got: KafkaMessage[] = [];
      try {
        // The topic must exist before the engines subscribe to it.
        await outside.publish(orders, { key: "k", value: JSON.stringify({ total: 5 }) });
        const kafka = { brokers: [KAFKA!], consume: [orders] };
        const [a, b] = [await boot({ kafka }), await boot({ kafka })];
        for (let i = 0; i < 20; i++) {
          await a.engine.events.emit("Order.paid", { objectId: `o${i % 3}`, i });
        }
        outside.consume([`${appId}.events`], `${appId}-test`, (m) => {
          got.push(m);
          return Promise.resolve();
        });
        await until(() => got.length, (n) => n >= 20);
        const events = got.map((m) => JSON.parse(m.value));
        assertEquals(new Set(events.map((e) => e.payload.i)).size, 20);
        assertEquals(events[0].event, "Order.paid");
        assertEquals([got[0].key, got[0].headers.event], [
          events[0].payload.objectId,
          "Order.paid",
        ]);
        assertEquals(
          await until(
            () => db.collection("_Event").countDocuments({ status: "sent" }),
            (n) => n === 20,
          ),
          20,
        );

        await outside.publish(orders, { value: "plain text" });
        const name = `kafka.${orders}`;
        const read = () => b.engine.eventStore.replay({ eventName: name });
        const back = await until<any[]>(read, (r) => r.length >= 2);
        assertEquals(
          back.map((e) => e.payload.value).toSorted((x) => typeof x === "string" ? 1 : -1),
          [
            { total: 5 },
            "plain text",
          ],
        );
        // What came from Kafka does not go back to it.
        assertEquals(
          await db.collection("_Event").countDocuments({ event: name, status: "sent" }),
          0,
        );
      } finally {
        await outside.close();
      }
    }),
});

Deno.test({
  name: "events: a real broker with SASL, and a wrong password",
  ignore: !KAFKA_SASL,
  ...real,
  fn: async () => {
    const as = (password: string) =>
      createKafkaAdapter({
        brokers: [KAFKA_SASL!],
        clientId: "test",
        sasl: { mechanism: "PLAIN", username: "zenith", password },
      });
    const good = as("lab-pass");
    await good.publish("zit-sasl", { value: "hello" });
    await good.close();
    const bad = as("wrong-pass");
    const e = await assertRejects(
      () => bad.publish("zit-sasl", { value: "hello" }),
      Error,
      "Kafka: ",
    );
    assert(!e.message.includes("wrong-pass"));
    await bad.close();
  },
});
