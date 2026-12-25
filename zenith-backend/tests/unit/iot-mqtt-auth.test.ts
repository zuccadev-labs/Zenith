import { assert, assertEquals, assertFalse } from "@std/assert";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { composeZenith } from "../../src/core/compose.ts";
import { fakeDb } from "./_fake_db.ts";
import { IoTTrait } from "../../src/traits/iot/iot.trait.ts";
import {
  checkMqttSecret,
  deviceMayAccess,
  FailureLimiter,
  MQTT_SECRET_HEADER,
  newDeviceToken,
  verifyDeviceToken,
} from "../../src/traits/iot/mqtt-auth.ts";

function boot() {
  const db = fakeDb();
  const caps = composeZenith([
    createTraitDescriptor({
      name: "Db",
      provides: ["db"],
      consumes: [],
      state: [],
      runtimes: ["deno"],
      create: () => ({ db }),
    }),
    IoTTrait,
  ]).traits as any;
  const routes = caps["iot-routes"] as Array<
    { method: string; path: string; access?: string; handler: any }
  >;
  const route = (method: string, path: string) =>
    routes.find((r) => r.method === method && r.path === path)!;
  return { db, iot: caps.iot, route };
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://zenith/iot/mqtt/auth", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

Deno.test("device token: 256-bit, only its SHA-256 is stored, verified against it", async () => {
  const { token, hash } = await newDeviceToken();
  assertEquals(token.length, 64);
  assertEquals(hash.length, 64);
  assert(token !== hash);
  assert(await verifyDeviceToken(token, hash));
  assertFalse(await verifyDeviceToken(token.slice(0, -1) + "x", hash));
  assertFalse(await verifyDeviceToken(token, undefined));
});

Deno.test("topic ACL: a device only reaches its own topics, never wildcards", () => {
  assert(deviceMayAccess("dev-1", "publish", "zenith/telemetry/plant-a/dev-1"));
  assert(deviceMayAccess("dev-1", "publish", "zenith/status/plant-a/dev-1"));
  assert(deviceMayAccess("dev-1", "publish", "zenith/alerts/plant-a/dev-1"));
  assert(deviceMayAccess("dev-1", "subscribe", "zenith/commands/plant-a/dev-1"));
  // Another device, the wrong direction, wildcards, extra levels.
  assertFalse(deviceMayAccess("dev-1", "publish", "zenith/telemetry/plant-a/dev-2"));
  assertFalse(deviceMayAccess("dev-1", "subscribe", "zenith/telemetry/plant-a/dev-1"));
  assertFalse(deviceMayAccess("dev-1", "publish", "zenith/commands/plant-a/dev-1"));
  assertFalse(deviceMayAccess("dev-1", "subscribe", "zenith/commands/+/dev-1"));
  assertFalse(deviceMayAccess("dev-1", "subscribe", "zenith/commands/#"));
  assertFalse(deviceMayAccess("dev-1", "publish", "zenith/telemetry/a/b/dev-1"));
  assertFalse(deviceMayAccess("dev.1", "publish", "zenith/telemetry/a/devx1"));
  assertFalse(deviceMayAccess("+", "publish", "zenith/telemetry/a/+"));
  assertFalse(deviceMayAccess("dev-1", "all", "zenith/telemetry/a/dev-1"));
});

Deno.test("failure limiter: blocks after max failures in the window, then forgets", () => {
  const limiter = new FailureLimiter(3, 1_000);
  for (let i = 0; i < 3; i++) limiter.fail("d", 0);
  assert(limiter.blocked("d", 500));
  assertFalse(limiter.blocked("d", 1_500));
  limiter.fail("e", 0);
  limiter.reset("e");
  assertFalse(limiter.blocked("e", 1));
});

Deno.test("shared secret: wrong or missing header is 401; unset secret is 503 in production", async () => {
  assertEquals((await checkMqttSecret(post({}), "s3cret"))?.status, 401);
  assertEquals(
    (await checkMqttSecret(post({}, { [MQTT_SECRET_HEADER]: "nope" }), "s3cret"))?.status,
    401,
  );
  assertEquals(await checkMqttSecret(post({}, { [MQTT_SECRET_HEADER]: "s3cret" }), "s3cret"), null);
  Deno.env.set("ZENITH_MODE", "production");
  try {
    assertEquals((await checkMqttSecret(post({}), undefined))?.status, 503);
  } finally {
    Deno.env.delete("ZENITH_MODE");
  }
  assertEquals(await checkMqttSecret(post({}), undefined, () => {}), null);
});

Deno.test("EMQX auth route: allow with the device token, deny otherwise, ignore unknown users", async () => {
  const { db, iot, route } = boot();
  const created = await iot.registerDevice("dev-1", "Sensor", "temp");
  assertEquals(typeof created.deviceToken, "string");
  assertEquals(created.deviceTokenHash, undefined);
  assertEquals(typeof db.rows["_IoTDevice"][0].deviceTokenHash, "string");
  assert(db.rows["_IoTDevice"][0].deviceTokenHash !== created.deviceToken);
  assertEquals((await iot.listDevices()).devices[0].deviceTokenHash, undefined);

  const auth = route("POST", "/iot/mqtt/auth");
  assertEquals(auth.access, "public");
  const headers = { [MQTT_SECRET_HEADER]: "s3cret" };
  Deno.env.set("ZENITH_IOT_MQTT_SECRET", "s3cret");
  try {
    const answer = async (body: unknown, h = headers) => {
      const res: Response = await auth.handler(post(body, h), {});
      return res.status === 200 ? (await res.json()).result : res.status;
    };
    assertEquals(
      await answer({ username: "dev-1", password: created.deviceToken, clientid: "zen-dev-1" }),
      "allow",
    );
    assertEquals(await answer({ username: "dev-1", password: "wrong" }), "deny");
    assertEquals(await answer({ username: "dev-1" }), "deny");
    assertEquals(await answer({ username: "service-account", password: "x" }), "ignore");
    assertEquals(await answer({ username: "dev-1", password: created.deviceToken }, {}), 401);

    // Rotation: the old token stops working.
    const rotate = route("POST", "/iot/devices/:deviceId/token");
    const rotated =
      await (await rotate.handler(new Request("http://zenith/x", { method: "POST" }), {
        params: { deviceId: "dev-1" },
      })).json();
    assertEquals(await answer({ username: "dev-1", password: created.deviceToken }), "deny");
    assertEquals(await answer({ username: "dev-1", password: rotated.deviceToken }), "allow");
    const missing = await rotate.handler(new Request("http://zenith/x", { method: "POST" }), {
      params: { deviceId: "nope" },
    });
    assertEquals(missing.status, 404);

    // Brute force through the broker: after 10 failures even the right token is denied for a while.
    for (let i = 0; i < 10; i++) await answer({ username: "dev-1", password: `guess-${i}` });
    assertEquals(await answer({ username: "dev-1", password: rotated.deviceToken }), "deny");
  } finally {
    Deno.env.delete("ZENITH_IOT_MQTT_SECRET");
  }
});

Deno.test("EMQX ACL route: own topics allowed, others denied, unknown users ignored", async () => {
  const { iot, route } = boot();
  await iot.registerDevice("dev-1", "Sensor", "temp");
  const acl = route("POST", "/iot/mqtt/acl");
  assertEquals(acl.access, "public");
  Deno.env.set("ZENITH_IOT_MQTT_SECRET", "s3cret");
  try {
    const answer = async (body: unknown) => {
      const res: Response = await acl.handler(post(body, { [MQTT_SECRET_HEADER]: "s3cret" }), {});
      return (await res.json()).result;
    };
    assertEquals(
      await answer({ username: "dev-1", action: "publish", topic: "zenith/telemetry/ns/dev-1" }),
      "allow",
    );
    assertEquals(
      await answer({ username: "dev-1", action: "subscribe", topic: "zenith/commands/ns/dev-1" }),
      "allow",
    );
    assertEquals(
      await answer({ username: "dev-1", action: "publish", topic: "zenith/telemetry/ns/dev-2" }),
      "deny",
    );
    assertEquals(await answer({ username: "dev-1", action: "subscribe", topic: "#" }), "deny");
    assertEquals(await answer({ username: "bridge", action: "subscribe", topic: "#" }), "ignore");
  } finally {
    Deno.env.delete("ZENITH_IOT_MQTT_SECRET");
  }
});
