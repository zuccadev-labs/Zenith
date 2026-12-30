/**
 * What may happen once, or a few times, with several replicas: an internal token of one use, the proof of a cookie
 * session, the wrong passwords of a device and the attempts of the account routes. Needs ZENITH_TEST_MONGO.
 */
// deno-lint-ignore-file no-explicit-any
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { mongoRateLimitStore } from "../../src/security/rate-limit-store.ts";
import { Limiter } from "../../src/traits/auth/account-flows.ts";
import { MAX_MQTT_FAILURES } from "../../src/traits/iot/mqtt-auth.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "replicas: a token of one use works on one of them, and a device's failures count on all",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `once${Date.now()}`;
    Deno.env.set("ZENITH_INTERNAL_TOKEN_ONE_TIME", "on");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      const start = () =>
        createZenithApp({
          appId,
          masterKey: crypto.randomUUID() + crypto.randomUUID(),
          serverURL: "http://localhost:1/parse",
          port: 1,
          databaseURI: `${MONGO}/?directConnection=true`,
          rateLimit: { store: "mongo" },
          features: { iot: true },
        } as any);
      const a = await start(), b = await start();
      const read = async (replica: any, token: string) => {
        const req = new Request("http://localhost/schemas", {
          headers: { "X-Parse-Application-Id": appId, "Zen-Internal-Token": token },
        });
        (req as any).__socketAddr = { transport: "tcp", hostname: "203.0.113.9", port: 1 };
        const res = await replica.handler(req);
        await res.body?.cancel();
        return res.status;
      };
      const mint = () => (a.engine as any).mintInternalToken({ sub: "test", ttlSec: 60 });
      const token = mint();
      assertEquals(await read(a, token), 200);
      assertEquals(await read(b, token), 401);
      assertEquals(await read(a, token), 401);
      const together = mint();
      const both = await Promise.all([read(a, together), read(b, together)]);
      assertEquals(both.sort(), [200, 401]);

      const iot = [(a.engine as any).iot, (b.engine as any).iot];
      const { deviceToken } = await iot[0].registerDevice("dev-1", "Sensor", "temp");
      assertEquals(await iot[1].authenticateMqtt("dev-1", deviceToken), "allow");
      // Clear of the end of the minute, where the count starts again.
      const left = 60_000 - Date.now() % 60_000;
      if (left < 5_000) await new Promise((r) => setTimeout(r, left + 50));
      for (let i = 0; i < MAX_MQTT_FAILURES; i++) await iot[i % 2].authenticateMqtt("dev-1", "x");
      for (const replica of iot) {
        assertEquals(await replica.authenticateMqtt("dev-1", deviceToken), "deny");
      }
    } finally {
      Deno.env.delete("ZENITH_INTERNAL_TOKEN_ONE_TIME");
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name:
    "replicas: the attempts of an account route count on all, without the address in the database",
  ignore: !MONGO,
  fn: async () => {
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const db = client.db(`tries${Date.now()}`);
    try {
      const store = mongoRateLimitStore(db);
      const now = () => 1_800_000_000_000;
      const [a, b] = [1, 2].map(() => new Limiter("mail-email", 3, 60_000, now, () => store));
      const mail = "ana@example.com";
      assertEquals([await a.take(mail), await b.take(mail), await a.take(mail)], [
        true,
        true,
        true,
      ]);
      assertEquals([await a.full(mail), await b.full(mail)], [true, true]);
      assertEquals(await b.take(mail), false);
      assertEquals(await b.take("other@example.com"), true);
      const rows = await db.collection("_RateLimit").find().toArray();
      assertEquals(rows.length > 0, true);
      assertEquals(rows.some((r) => String(r._id).includes(mail)), false);
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
});
