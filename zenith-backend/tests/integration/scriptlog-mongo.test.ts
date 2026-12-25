/**
 * `GET /scriptlog` with `logs.store` on MongoDB: what Cloud Code prints is there, redacted; two replicas answer the same,
 * and one started after both stopped still has it. Without `store`, each process answers for itself.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/scriptlog-mongo.test.ts
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test({
  name: "scriptlog on MongoDB: Cloud Code's console, for every replica and after a restart",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `slog${Date.now()}`;
    const masterKey = crypto.randomUUID();
    const readOnlyMasterKey = crypto.randomUUID();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const boot = async (logs?: unknown) => {
      const { engine, handler } = await createZenithApp({
        appId,
        masterKey,
        readOnlyMasterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        logs,
      } as Any);
      const call = async (path: string, method = "GET", key: string | null = masterKey) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "content-type": "application/json",
            ...(key ? { "X-Parse-Master-Key": key } : {}),
          },
          body: method === "POST" ? "{}" : undefined,
        });
        (req as Any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json() as Any };
      };
      return { engine: engine as Any, call, stop: () => stopBackground(engine as Any) };
    };
    Zen.Cloud.define("talk", () => {
      console.log("[talk] hello", { orderId: "A-1", token: "s3cr3t" });
      console.debug("[talk] detail");
      Zen.Logger.warn("[talk] low stock");
      console.error(`[talk] failed with ${masterKey}`);
      return "ok";
    });
    try {
      const store = { store: true, ttlDays: 2 };
      const a = await boot(store);
      const b = await boot(store);
      await new Promise((r) => setTimeout(r, 100));
      const started = new Date().toISOString();
      assertEquals((await b.call("/functions/talk", "POST")).body.result, "ok");
      a.engine.logger.child({ service: "billing" }).info("[talk] from the other replica");
      await a.stop();

      const texts = (r: Any) => r.body.map((e: Any) => [e.level, e.message]);
      const all = await b.call("/scriptlog?search=%5Btalk%5D&order=asc");
      assertEquals(all.status, 200, JSON.stringify(all.body));
      const expected = [
        ["info", '[talk] hello {"orderId":"A-1","token":"[redacted]"}'],
        ["warn", "[Zenith][WARN] [talk] low stock"],
        ["error", "[talk] failed with [redacted]"],
        ["info", "[talk] from the other replica"],
      ];
      assertEquals(texts(all).map((t: Any) => [t[0], t[1].trim()]), expected);
      assertEquals(new Set(all.body.map((e: Any) => e.host)).size, 2, "two processes");
      assert(all.body.every((e: Any) => e.timestamp >= started));
      assertEquals(texts(await b.call("/scriptlog?search=%5Btalk%5D&level=error")), [expected[2]]);
      assertEquals(
        texts(await b.call("/scriptlog?search=%5Btalk%5D&size=1")),
        [expected[3]],
        "newest first",
      );
      assertEquals((await b.call(`/scriptlog?search=%5Btalk%5D&until=${started}`)).body, []);
      assertEquals((await b.call("/scriptlog?search=.*")).body, [], "text, not an expression");
      const zen = await b.call("/zen/logs?search=%5Btalk%5D&service=billing");
      assertEquals([zen.body.count, zen.body.results[0].service], [1, "billing"]);

      // Nobody else reads it, and it expires.
      assertEquals((await b.call("/scriptlog", "GET", null)).status, 401);
      assertEquals((await b.call("/classes/_ServerLog", "GET", readOnlyMasterKey)).body.code, 119);
      assertEquals((await b.call("/scriptlog?size=1", "GET", readOnlyMasterKey)).status, 403);
      assertEquals((await b.call("/scriptlog?level=loud")).body.code, 102);
      assertEquals((await b.call("/serverInfo")).body.features.logs, {
        level: true,
        size: true,
        order: true,
        until: true,
        from: true,
      });
      const ttl = async () =>
        (await client.db(appId).collection("_ServerLog").indexes())
          .find((i) => i.expireAfterSeconds)?.expireAfterSeconds;
      assertEquals(await ttl(), 2 * 86_400);
      const raw = JSON.stringify(await client.db(appId).collection("_ServerLog").find().toArray());
      assert(!raw.includes("s3cr3t") && !raw.includes(masterKey));
      await b.stop();

      // A restart, with another expiry.
      const c = await boot({ store: true, ttlDays: 3 });
      assertEquals((await c.call("/scriptlog?search=%5Btalk%5D")).body.length, 4);
      await new Promise((r) => setTimeout(r, 200));
      assertEquals(await ttl(), 3 * 86_400);
      await c.stop();

      // In memory: the console of this process, and nothing of before.
      const d = await boot();
      await new Promise((r) => setTimeout(r, 50));
      await d.call("/functions/talk", "POST");
      assertEquals((await d.call("/scriptlog?search=%5Btalk%5D&level=debug")).body.length, 4);
      await d.stop();
      await assertRejects(() => boot({ store: true, ttlDays: 0 }), Error, "ttlDays");
    } finally {
      await dropApp(client, appId);
      await client.close();
    }
  },
});
