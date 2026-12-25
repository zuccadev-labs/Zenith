/**
 * `GET /schemas/:className/indexes` on MongoDB: the indexes the collection really has, the ones the schema declares and
 * the database lost, and the name of an encrypted field instead of where its blind value is.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/index-listing-mongo.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test({
  name: "index listing: what the database has, against what the schema says",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `idx${Date.now()}`;
    const masterKey = crypto.randomUUID();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      const { handler } = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
      } as Any);
      const call = async (method: string, path: string, body?: unknown, key = masterKey) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "content-type": "application/json",
            ...(key ? { "X-Parse-Master-Key": key } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        (req as Any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json() as Any };
      };
      await call("POST", "/schemas/Place", {
        fields: { name: { type: "String" }, at: { type: "GeoPoint" }, seen: { type: "Date" } },
        indexes: { name_1: { name: 1, objectId: -1 }, words: { name: "text" } },
      });
      await call("POST", "/classes/Place", { name: "a" });
      const place = client.db(appId).collection("Place");
      await place.createIndex({ seen: 1 }, { name: "ttl", expireAfterSeconds: 60 });
      await place.createIndex({ name: -1 }, { name: "by_hand", unique: true, sparse: true });
      const list = async () => {
        const { status, body } = await call("GET", "/schemas/Place/indexes");
        assertEquals(status, 200, JSON.stringify(body));
        return body;
      };
      const { results, missing } = await list();
      const of = (name: string) => results.find((i: Any) => i.name === name);
      assertEquals(of("_id_"), {
        name: "_id_",
        fields: { objectId: 1 },
        unique: true,
        declared: false,
      });
      assertEquals(of("name_1"), {
        name: "name_1",
        fields: { name: 1, objectId: -1 },
        unique: false,
        declared: true,
      });
      assertEquals(of("words").fields, { name: "text" });
      assertEquals(of("ttl").expireAfterSeconds, 60);
      assertEquals([of("by_hand").unique, of("by_hand").sparse, of("by_hand").declared], [
        true,
        true,
        false,
      ]);
      assert(results.some((i: Any) => i.fields.at === "2dsphere"), "the engine's own index");
      assertEquals(missing, []);

      await place.dropIndex("name_1");
      assertEquals((await list()).missing, ["name_1"]);

      // A class without a collection yet, one that does not exist, and nobody without master access.
      await call("POST", "/schemas/Empty", {});
      const empty = await call("GET", "/schemas/Empty/indexes");
      assertEquals([empty.status, empty.body.missing], [200, []]);
      assertEquals((await call("GET", "/schemas/Nope/indexes")).body.code, 103);
      assertEquals((await call("GET", "/schemas/Place/indexes", undefined, "")).status, 401);
    } finally {
      await dropApp(client, appId);
      await client.close();
    }
  },
});
