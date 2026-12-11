/**
 * keys:manage on MongoDB (ADR-024): the cap of 100 active minted keys holds when creations race. Each creation
 * counts again once its key exists and undoes its own key past the cap, so whatever the interleaving, a manager
 * never ends up with more than 100 active keys, and every key reported as created (201) stays active.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { MAX_MINTED_KEYS } from "../../src/security/api-keys/routes.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const FROM = "198.51.100.60";

Deno.test({
  name: "keys:manage on MongoDB: concurrent creations never leave more than the cap active",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(MONGO!).connect();
    const appId = `mintcap${Date.now()}`;
    const master = crypto.randomUUID() + crypto.randomUUID();
    const keysCol = client.db("zenith_api_keys").collection("api_keys");
    const { log, warn } = console; // audit lines
    console.log = () => {};
    console.warn = () => {};
    try {
      const { handler } = await createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: {},
      } as any);
      const call = async (body: unknown, o: { master?: boolean; key?: string }) => {
        const headers: Record<string, string> = {
          "X-Parse-Application-Id": appId,
          "content-type": "application/json",
        };
        if (o.master) headers["X-Parse-Master-Key"] = master;
        if (o.key) headers["Authorization"] = `Bearer ${o.key}`;
        const req = new Request("http://zenith.test/zen/api-keys", {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        (req as any).__socketAddr = { hostname: o.master ? "127.0.0.1" : FROM };
        const r = await handler!(req);
        return { status: r.status, body: await r.json().catch(() => null) };
      };

      const made = await call({
        name: "reseller",
        prefix: "sk",
        env: "test",
        scopes: ["keys:manage", "data:read"],
        allowedIps: ["198.51.100.0/24"],
        expiresIn: "30d",
        requestsPerMinute: 10_000,
      }, { master: true });
      assertEquals(made.status, 201, JSON.stringify(made.body));
      const managerKey = made.body.key as string;
      const mintedBy = `manager:${made.body.record.id}`;
      const activeMinted = () =>
        keysCol.countDocuments({ appId, createdBy: mintedBy, revokedAt: null });

      // Up to one below the cap, one by one.
      for (let i = 0; i < MAX_MINTED_KEYS - 1; i++) {
        const r = await call({ name: `m${i}`, scopes: ["data:read"] }, { key: managerKey });
        assertEquals(r.status, 201, JSON.stringify(r.body));
      }
      assertEquals(await activeMinted(), MAX_MINTED_KEYS - 1);

      // Then a burst: only one free slot, twelve creations at once.
      const burst = await Promise.all(
        Array.from(
          { length: 12 },
          (_, i) => call({ name: `r${i}`, scopes: ["data:read"] }, { key: managerKey }),
        ),
      );
      const created = burst.filter((r) => r.status === 201);
      assert(
        burst.every((r) => r.status === 201 || r.status === 403),
        JSON.stringify(burst.map((r) => [r.status, r.body])),
      );
      assert(created.length <= 1, `at most the free slot is granted, not ${created.length}`);
      const active = await activeMinted();
      assert(active <= MAX_MINTED_KEYS, `${active} active minted keys`);
      assertEquals(active, MAX_MINTED_KEYS - 1 + created.length, "every 201 key stays active");
      for (const r of created) {
        const doc = await keysCol.findOne({ id: r.body.record.id });
        assert(doc && !doc.revokedAt, "a key reported as created is not undone");
      }
      // Every other racer was refused, and the ones that had already written their key revoked it.
      assertEquals(
        await keysCol.countDocuments({ appId, createdBy: mintedBy, name: /^r/, revokedAt: null }),
        created.length,
        "no refused racer left an active key behind",
      );

      // Full (or one short, if every racer undid its key): one more creation is refused when full.
      if (active === MAX_MINTED_KEYS) {
        const over = await call({ name: "over", scopes: ["data:read"] }, { key: managerKey });
        assertEquals(over.status, 403);
        assertEquals(await activeMinted(), MAX_MINTED_KEYS);
      }
    } finally {
      console.log = log;
      console.warn = warn;
      await keysCol.deleteMany({ appId });
      await client.db(appId).dropDatabase().catch(() => {});
      await client.close();
    }
  },
});
