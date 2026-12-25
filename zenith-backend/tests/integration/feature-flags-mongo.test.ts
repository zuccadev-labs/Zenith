/**
 * Feature flags over HTTP and MongoDB: one replica changes a flag, the other answers it, by installation too.
 *
 * Needs ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999.
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";
import { rolloutBucket } from "../../src/traits/featureflags/featureflags.trait.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "feature flags on MongoDB: two replicas, one name, stable installations",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `ff${Date.now()}`;
    const booted: any[] = [];
    const boot = async () => {
      const { engine, handler } = await createZenithApp({
        appId,
        masterKey: crypto.randomUUID() + crypto.randomUUID(),
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
      } as any) as any;
      booted.push(engine);
      return { engine, handler };
    };
    const client = await new MongoClient(MONGO!).connect();
    try {
      const [a, b] = [await boot(), await boot()];
      const shown = async (r: any, installation?: string) => {
        const res = await r.handler(
          new Request("http://localhost:1/flags", {
            headers: {
              "x-parse-application-id": appId,
              ...(installation ? { "x-parse-installation-id": installation } : {}),
            },
          }),
          { remoteAddr: { transport: "tcp", hostname: "127.0.0.1", port: 1 } },
        );
        assertEquals(res.status, 200);
        return (await res.json()).flags;
      };
      for (let i = 0; i < 50; i++) {
        const idx = await client.db(appId).collection("_FeatureFlag").indexes().catch(() => []);
        if (idx.some((x) => x.unique && x.key.name)) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const made = await Promise.allSettled(
        [a, b].map((r) =>
          r.engine.featureflags.create({ name: "new-home", enabled: true, clientVisible: true })
        ),
      );
      assertEquals(made.map((m) => m.status).sort(), ["fulfilled", "rejected"]);
      await a.engine.featureflags.create({ name: "hidden", enabled: true });
      await a.engine.featureflags.update("new-home", { rolloutPercentage: 50 });
      await new Promise((r) => setTimeout(r, 5100)); // what the other replica may be behind
      const answers = new Set<boolean>();
      for (let i = 0; i < 12; i++) {
        const id = `device-${i}`;
        const want = await rolloutBucket("new-home", id) < 50;
        assertEquals(await shown(a, id), { "new-home": want });
        assertEquals(await shown(b, id), { "new-home": want });
        answers.add(want);
      }
      assert(answers.size === 2);
      assertEquals(await shown(b), { "new-home": false });
    } finally {
      await Promise.all(booted.map((e) => stopBackground(e)));
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});
