/**
 * IoT rules and alerts on two engines that share one MongoDB: a rule made on one is applied by the other, an alert
 * opens once and resolves once, and it reaches the user, the event bus and an automation. With ZENITH_TEST_EMQX
 * (`host:mqttPort:apiPort`, admin password `public-lab-1`) a real broker brings the telemetry.
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";
import { MQTT_SECRET_HEADER } from "../../src/traits/iot/mqtt-auth.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const MASTER = "m".repeat(64);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
  for (const end = Date.now() + ms;;) {
    const v = await read();
    if (ok(v) || Date.now() > end) return v;
    await wait(100);
  }
}

Deno.test({
  name: "iot: rules, alerts and devices are the same on every replica",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async (t) => {
    const appId = `zit_iot_${Date.now()}`;
    Deno.env.set("ZENITH_IOT_MQTT_SECRET", "s3cret");
    const boot = () =>
      createZenithApp({
        appId,
        masterKey: MASTER,
        serverURL: "http://localhost:1409",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { iot: true },
      });
    const apps = [await boot(), await boot()];
    const call = async (i: number, method: string, path: string, body?: unknown, headers = {}) => {
      const req = new Request(`http://localhost:1409${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          "x-parse-application-id": appId,
          "x-parse-master-key": MASTER,
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      (req as any).__socketAddr = { hostname: "127.0.0.1" };
      const res = await apps[i].handler!(req);
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };
    const send = (i: number, value: number) =>
      call(i, "POST", "/iot/telemetry/dev-1", [{ n: "temperature", v: value, u: "Cel" }]);
    const alerts = async (q = "") => (await call(1, "GET", `/iot/alerts${q}`)).body;
    const seen: string[] = [];
    for (const app of apps) {
      for (const e of ["iot.alert", "iot.alert.resolved"]) {
        (app.engine as any).events.on(e, () => void seen.push(e));
      }
    }
    let ruleId = "";
    let token = "";
    try {
      await wait(500); // the indexes of startBackground
      await t.step("a device registered on one replica sends to the other", async () => {
        const made = await call(0, "POST", "/iot/devices", {
          deviceId: "dev-1",
          name: "Horno",
          type: "temp",
        });
        assertEquals(made.status, 201);
        token = made.body.deviceToken;
        const again = await call(1, "POST", "/iot/devices", {
          deviceId: "dev-1",
          name: "x",
          type: "y",
        });
        assertEquals([again.status, again.body.code], [409, 137]);
        assertEquals((await send(1, 20)).body, { ingested: true, measurements: 1 });
        const { devices, total } = (await call(0, "GET", "/iot/devices")).body;
        assertEquals([total, devices[0].deviceId, devices[0].deviceTokenHash], [
          1,
          "dev-1",
          undefined,
        ]);
        assert(devices[0].lastSeen);
        assertEquals(
          (await call(0, "POST", "/iot/telemetry/nope", [{ n: "t", v: 1 }])).status,
          404,
        );
        for (const bad of [[], {}, { measurements: { t: "1" } }, { measurements: { "a.b": 1 } }]) {
          assertEquals((await call(0, "POST", "/iot/telemetry/dev-1", bad)).status, 400);
        }
      });

      await t.step("a rule checks its fields", async () => {
        const rule = {
          name: "Horno caliente",
          deviceId: "dev-1",
          measurement: "temperature",
          comparison: ">",
          threshold: 80,
          severity: "critical",
          notify: ["ana"],
        };
        for (
          const bad of [{ ...rule, comparison: "~" }, { ...rule, threshold: "80" }, {
            ...rule,
            x: 1,
          }]
        ) {
          assertEquals((await call(0, "POST", "/iot/rules", bad)).status, 400);
        }
        const made = await call(0, "POST", "/iot/rules", rule);
        assertEquals([made.status, made.body.enabled], [201, true]);
        ruleId = made.body.objectId;
        assertEquals((await call(1, "GET", "/iot/rules?deviceId=dev-1")).body.total, 1);
        const anonymous = await call(0, "GET", "/iot/rules", undefined, {
          "x-parse-master-key": "",
        });
        assertEquals(anonymous.status, 401);
      });

      await t.step("an automation on iot.alert", async () => {
        const made = await call(0, "POST", "/zen/automation/rules", {
          name: "tarea",
          trigger: { event: "iot.alert" },
          actions: [{ type: "create_task", params: { title: "Mirar el horno" } }],
          isActive: true,
        });
        assert(made.status < 300, JSON.stringify(made.body));
      });

      await t.step("it opens once, whichever replica reads it, and resolves once", async () => {
        await Promise.all([send(0, 90), send(1, 91), send(0, 92), send(1, 93)]);
        const open = await alerts("?status=open");
        assertEquals(open.total, 1);
        assertEquals(
          [open.results[0].rule, open.results[0].severity, open.results[0].openKey],
          ["Horno caliente", "critical", undefined],
        );
        await Promise.all([send(0, 70), send(1, 71)]);
        const [closed] = (await alerts()).results;
        assertEquals(closed.status, "resolved");
        assert(closed.resolvedAt);
        await send(1, 95);
        assertEquals((await alerts()).total, 2);
        assertEquals(seen.toSorted(), ["iot.alert", "iot.alert", "iot.alert.resolved"]);
      });

      await t.step("the user has the notification and the automation ran", async () => {
        const client = await new MongoClient(MONGO!, { directConnection: true }).connect();
        try {
          const db = client.db(appId);
          assertEquals(await db.collection("Notification").countDocuments({ userId: "ana" }), 2);
          assertEquals(
            await until(() => db.collection("Task").countDocuments(), (n) => n === 2),
            2,
          );
        } finally {
          await client.close();
        }
      });

      await t.step("a deleted rule leaves no alert open", async () => {
        const changed = await call(0, "PUT", `/iot/rules/${ruleId}`, { threshold: 100 });
        assertEquals([changed.status, changed.body.threshold], [200, 100]);
        assertEquals((await alerts("?status=open")).total, 0);
        await send(0, 95);
        assertEquals((await alerts("?status=open")).total, 0);
        await send(0, 101);
        assertEquals((await alerts("?status=open")).total, 1);
        assertEquals((await call(1, "DELETE", `/iot/rules/${ruleId}`)).status, 204);
        assertEquals((await alerts("?status=open")).total, 0);
        assertEquals((await call(1, "DELETE", `/iot/rules/${ruleId}`)).status, 404);
      });

      await t.step("the broker's route needs its secret and a telemetry topic", async () => {
        const none = { "x-parse-master-key": "" };
        const body = {
          topic: "zenith/telemetry/planta/dev-1",
          payload: JSON.stringify([{ n: "temperature", v: 30 }]),
        };
        assertEquals((await call(0, "POST", "/iot/mqtt/message", body, none)).status, 401);
        const broker = { ...none, [MQTT_SECRET_HEADER]: "s3cret" };
        assertEquals((await call(0, "POST", "/iot/mqtt/message", body, broker)).status, 200);
        const other = { ...body, topic: "zenith/status/planta/dev-1" };
        assertEquals((await call(0, "POST", "/iot/mqtt/message", other, broker)).status, 400);
      });

      const EMQX = Deno.env.get("ZENITH_TEST_EMQX");
      await t.step({
        name: "a real EMQX authenticates the device and brings its telemetry",
        ignore: !EMQX,
        fn: async () => {
          const [host, mqttPort, apiPort] = EMQX!.split(":");
          const server = Deno.serve(
            { port: 0, hostname: "0.0.0.0", onListen() {} },
            (req, info) => apps[0].handler!(req, info),
          );
          const zenith = `http://host.docker.internal:${server.addr.port}`;
          const headers = {
            "content-type": "application/json",
            "x-parse-application-id": appId,
            [MQTT_SECRET_HEADER.toLowerCase()]: "s3cret",
          };
          const api = async (method: string, path: string, body?: unknown, bearer?: string) => {
            const res = await fetch(`http://${host}:${apiPort}/api/v5${path}`, {
              method,
              headers: {
                "content-type": "application/json",
                ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
              },
              ...(body ? { body: JSON.stringify(body) } : {}),
            });
            const text = await res.text();
            assert(res.ok, `${method} ${path}: ${res.status} ${text}`);
            return text ? JSON.parse(text) : null;
          };
          const { token: admin } = await api("POST", "/login", {
            username: "admin",
            password: "public-lab-1",
          });
          await api("POST", "/authentication", {
            mechanism: "password_based",
            backend: "http",
            method: "post",
            url: `${zenith}/iot/mqtt/auth`,
            headers,
            body: { username: "${username}", password: "${password}" },
          }, admin);
          await api("POST", "/connectors", {
            type: "http",
            name: "zenith",
            url: zenith,
            headers,
          }, admin);
          await api("POST", "/actions", {
            type: "http",
            name: "zenith",
            connector: "zenith",
            parameters: {
              method: "post",
              path: "/iot/mqtt/message",
              body: '{"topic": "${topic}", "payload": ${payload}}',
            },
          }, admin);
          await api("POST", "/rules", {
            id: "zenith",
            sql: 'SELECT topic, payload FROM "zenith/telemetry/+/+"',
            actions: ["http:zenith"],
          }, admin);
          const publish = (password: string) =>
            new Deno.Command("docker", {
              args: [
                ...[
                  "run",
                  "--rm",
                  "--network",
                  "host",
                  "--memory",
                  "64m",
                  "eclipse-mosquitto:2.0.22",
                ],
                ...["mosquitto_pub", "-h", host, "-p", mqttPort, "-u", "dev-1", "-P", password],
                ...["-i", "dev-1", "-q", "1", "-t", "zenith/telemetry/planta/dev-1"],
                ...["-m", '[{"bn":"urn:dev:id:dev-1/","bt":5,"n":"mqtt","v":7}]'],
              ],
            }).output();
          assert(!(await publish("wrong")).success);
          assert((await publish(token)).success);
          const client = await new MongoClient(MONGO!, { directConnection: true }).connect();
          const col = client.db(appId).collection("_IoTTelemetry");
          assertEquals(
            await until(() => col.countDocuments({ "measurements.mqtt": 7 }), (n) => n > 0),
            1,
          );
          await client.close();
          await server.shutdown();
        },
      });
    } finally {
      Deno.env.delete("ZENITH_IOT_MQTT_SECRET");
      for (const app of apps) await stopBackground(app.engine as any);
      const client = await new MongoClient(MONGO!, { directConnection: true }).connect();
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});
