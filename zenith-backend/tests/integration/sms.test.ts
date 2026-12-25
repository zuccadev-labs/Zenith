/**
 * `Zen.SMS` on two servers with one MongoDB: they share the counts, a restart keeps them, and `_SmsUsage` is closed.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999
 */
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp, Zen } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name:
    "sms on MongoDB: a second server goes on from the first one's counts, and they expire by themselves",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `sms${Date.now()}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const sent: string[] = [];
    const boot = () =>
      createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/?directConnection=true`,
        features: { sms: true },
        sms: {
          provider: {
            name: "double",
            send: ({ to }: { to: string }) => {
              sent.push(to);
              return Promise.resolve({});
            },
          },
          countries: { "+34": 8 },
        },
        // deno-lint-ignore no-explicit-any
      } as any);
    const burst = (from: number) =>
      Promise.allSettled(
        Array.from({ length: 6 }, (_, i) =>
          Zen.SMS.send({ to: `+3460000${from + i}`, text: "hola" })),
      );
    await boot();
    await burst(1000);
    assertEquals(sent.length, 6);
    const { handler } = await boot();
    const second = await burst(2000);
    assertEquals(sent.length, 8, "the day's 8 of the country, across both");
    const refused = second.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    assertEquals(refused.map((r) => r.reason.code), [155, 155, 155, 155]);

    const req = new Request("http://zenith.test/classes/_SmsUsage", {
      headers: { "X-Parse-Application-Id": appId, "X-Parse-Master-Key": masterKey },
    });
    // deno-lint-ignore no-explicit-any
    (req as any).__socketAddr = { hostname: "127.0.0.1" };
    const res = await handler!(req);
    assertEquals([res.status, (await res.json()).code], [403, 119]);

    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      for (const { name } of (await client.db().admin().listDatabases()).databases) {
        if (!name.includes(appId)) continue;
        const usage = client.db(name).collection("_SmsUsage");
        const ttl = (await usage.indexes()).filter((i) => i.expireAfterSeconds === 0);
        assertEquals(ttl.length, 1);
        assertEquals((await usage.findOne())?.expiresAt instanceof Date, true);
        await client.db(name).dropDatabase();
        return;
      }
      throw new Error("the app's database was not found");
    } finally {
      await client.close();
    }
  },
});
