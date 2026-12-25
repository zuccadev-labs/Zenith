/**
 * No password stays in `_User`, against MongoDB with the full master key: writes with one are refused on every way in,
 * the ones an earlier version kept are deleted at boot, and `/aggregate` groups by a pointer as Parse does.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 deno test -A --unstable-kv tests/integration/user-credentials-mongo.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test({
  name: "_User: a password is refused, and the ones already stored are deleted",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { MongoClient } = await import("mongodb");
    const appId = `usercred${Date.now()}`;
    const masterKey = `m-${crypto.randomUUID()}`;
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const users = client.db(appId).collection("_User");
    let app: Awaited<ReturnType<typeof createZenithApp>> | undefined;
    try {
      await users.insertOne({ username: "old", password: "kept-in-clear", nick: "o" });
      app = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        allowClientClassCreation: true,
      } as Any);
      const { handler } = app;
      const call = async (method: string, path: string, body?: unknown) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Master-Key": masterKey,
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        (req as Any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json() };
      };

      const old = await users.findOne({ username: "old" });
      assertEquals([old?.password, old?.nick], [undefined, "o"], "the migration deletes it alone");

      const made = await call("POST", "/classes/_User", { username: "ana", nick: "a" });
      assertEquals(made.status, 201);
      const own = `/classes/_User/${made.body.objectId}`;
      for (const field of ["password", "passwordHash", "sessionToken"]) {
        const secret = { [field]: "Clear-Text-1" };
        assertEquals(
          (await call("POST", "/classes/_User", { username: "x", ...secret })).status,
          501,
        );
        assertEquals((await call("PUT", own, secret)).status, 501);
        const { body } = await call("POST", "/batch", {
          requests: [{ method: "PUT", path: own, body: secret }],
        });
        assert(body[0].error, JSON.stringify(body));
      }
      assertEquals((await call("PUT", own, { nick: "b" })).status, 200, "the rest is written");
      const stored = JSON.stringify(await users.find().toArray());
      assert(!stored.includes("Clear-Text-1") && !stored.includes("kept-in-clear"), stored);

      const again = await call("POST", "/schemas/_User", { fields: {} });
      assertEquals([again.status, again.body.code], [400, 103]);

      const shop = (await call("POST", "/classes/Shop", { name: "A" })).body.objectId;
      const pointer = { __type: "Pointer", className: "Shop", objectId: shop };
      await call("POST", "/classes/Item", { shop: pointer, size: 3 });
      const grouped = async (by: unknown) => {
        const pipeline = JSON.stringify([{ $group: { objectId: by, n: { $sum: 1 } } }]);
        return (await call("GET", `/aggregate/Item?pipeline=${encodeURIComponent(pipeline)}`))
          .body.results;
      };
      assertEquals(await grouped("$shop"), [{ objectId: shop, n: 1 }]);
      assertEquals(await grouped("$size"), [{ objectId: 3, n: 1 }]);
      assertEquals(await grouped(null), [{ objectId: null, n: 1 }]);
      assertEquals(await grouped({ size: "$size" }), [{ objectId: { size: 3 }, n: 1 }]);
    } finally {
      await dropApp(client, appId, app);
      await client.close();
    }
  },
});
