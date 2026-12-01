/**
 * The cache piece against a real Redis (RESP), as `REDIS_URI`/`cacheURI` uses it:
 *
 *   ZENITH_TEST_REDIS=redis://:<password>@127.0.0.1:<port>
 *   ZENITH_TEST_REDIS_TLS=rediss://:<password>@localhost:<tls port>  ZENITH_TEST_REDIS_CA=<ca.pem>  (optional)
 *   ZENITH_TEST_MONGO=…  (optional: the boot test, createZenithApp with cacheURI and /ready)
 *
 * docs/development/02-pruebas.md has the docker command (redis:7 pinned by digest).
 */
import { assert, assertEquals } from "@std/assert";
import { RespClient } from "../../src/adapters/cache/resp-client.ts";
import { connectRespCache } from "../../src/adapters/cache/resp-cache.adapter.ts";
import { createZenithApp } from "../../src/mod.ts";

const REDIS = Deno.env.get("ZENITH_TEST_REDIS");
const REDIS_TLS = Deno.env.get("ZENITH_TEST_REDIS_TLS");
const REDIS_CA = Deno.env.get("ZENITH_TEST_REDIS_CA");
const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.test({
  name: "redis cache: values, TTL, delete, tags and a clear that only touches this app",
  ignore: !REDIS,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const appId = `cachetest${Date.now()}`;
    const raw = new RespClient(REDIS!);
    const cache = await connectRespCache(REDIS!, { appId });
    try {
      await raw.connect();
      await cache.ping();
      await cache.set("obj", { a: 1, b: [true, "x"] });
      assertEquals(await cache.get("obj"), { a: 1, b: [true, "x"] });
      assertEquals(await cache.get("missing"), null);
      // The key is under the app prefix, with the default TTL (5 minutes).
      const ttl = await raw.command("PTTL", `zenith:${appId}:k:obj`) as number;
      assert(ttl > 290_000 && ttl <= 300_000, `ttl ${ttl}`);

      await cache.set("short", 1, { ttlMs: 150 });
      assertEquals(await cache.get("short"), 1);
      await sleep(300);
      assertEquals(await cache.get("short"), null, "expired by Redis");

      assertEquals(await cache.delete("obj"), true);
      assertEquals(await cache.delete("obj"), false);

      await cache.set("u1", "a", { tags: ["users"] });
      await cache.set("u2", "b", { tags: ["users", "vip"] });
      await cache.set("p1", "c", { tags: ["posts"] });
      assertEquals(await cache.invalidateByTag("users"), 2);
      assertEquals([await cache.get("u1"), await cache.get("u2")], [null, null]);
      assertEquals(await cache.get("p1"), "c");

      // Another app's key on the same server survives this app's clear().
      await raw.set("zenith:otherapp:k:keep", '"yes"');
      await cache.set("x", 1);
      await cache.clear();
      assertEquals(await cache.get("x"), null);
      assertEquals(await cache.get("p1"), null);
      assertEquals(await raw.get("zenith:otherapp:k:keep"), '"yes"');
      assertEquals(
        (await raw.command("SCAN", "0", "MATCH", `zenith:${appId}:*`, "COUNT", 1000) as unknown[])[
          1
        ],
        [],
      );
    } finally {
      await raw.del("zenith:otherapp:k:keep").catch(() => 0);
      cache.close();
      raw.close();
    }
  },
});

Deno.test({
  name: "redis cache: a wrong password is refused at connect",
  ignore: !REDIS,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const url = new URL(REDIS!);
    url.password = "definitely-wrong";
    let error = "";
    try {
      (await connectRespCache(url.toString(), { appId: "x" })).close();
    } catch (e) {
      error = (e as Error).message;
    }
    assert(/WRONGPASS|invalid password|NOAUTH|AUTH/i.test(error), error);
  },
});

Deno.test({
  name: "redis cache over TLS (rediss://)",
  ignore: !REDIS_TLS || !REDIS_CA,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const client = new RespClient(REDIS_TLS!, { caCerts: [await Deno.readTextFile(REDIS_CA!)] });
    try {
      await client.connect();
      await client.set("zenith:tls:probe", "1", 5000);
      assertEquals(await client.get("zenith:tls:probe"), "1");
      assertEquals(await client.del("zenith:tls:probe"), 1);
    } finally {
      client.close();
    }
  },
});

Deno.test({
  name: "boot: cacheURI puts the cache piece on Redis and /ready checks it",
  ignore: !REDIS || !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { MongoClient } = await import("mongodb");
    const appId = `bootcache${Date.now()}`;
    const { engine } = await createZenithApp({
      appId,
      masterKey: crypto.randomUUID() + crypto.randomUUID(),
      serverURL: "http://localhost:1/parse",
      port: 1,
      databaseURI: `${MONGO}/${appId}?directConnection=true`,
      cacheURI: REDIS,
      features: {},
    } as any);
    const caps = engine as unknown as Record<string, any>;
    try {
      assert(caps.cache.adapter, "the external backend is in use");
      await caps.cache.set("boot", { ok: true });
      const raw = new RespClient(REDIS!);
      assertEquals(await raw.get(`zenith:${appId}:k:boot`), JSON.stringify({ ok: true }));
      raw.close();
      const ready = await caps.observability.ready();
      assertEquals(ready.checks.cache?.status, "ok");
      await caps.cache.clear();
    } finally {
      caps.cache.useAdapter(null);
      const client = await new MongoClient(MONGO!).connect();
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});
