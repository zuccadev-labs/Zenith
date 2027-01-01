/**
 * /schemas as the dashboard uses it, against MongoDB: the classes stored in `_SCHEMA` are listed by a server that
 * just started, what exists is not replaced, a dropped field takes its values along, and the engine's private key is
 * not an object to read.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 deno test -A --unstable-kv tests/integration/schemas-replicas.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const MASTER = `m-${crypto.randomUUID()}`;

async function start(appId: string) {
  const { handler } = await createZenithApp({
    appId,
    masterKey: MASTER,
    serverURL: "http://localhost:1/parse",
    port: 1,
    databaseURI: `${MONGO}/${appId}?directConnection=true`,
    features: {},
    // deno-lint-ignore no-explicit-any
  } as any);
  return async (method: string, path: string, body?: unknown) => {
    const req = new Request(`http://zenith.test${path}`, {
      method,
      headers: {
        "X-Parse-Application-Id": appId,
        "X-Parse-Master-Key": MASTER,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    // deno-lint-ignore no-explicit-any
    (req as any).__socketAddr = { hostname: "127.0.0.1" };
    const r = await handler!(req);
    // deno-lint-ignore no-explicit-any
    return { status: r.status, body: await r.json().catch(() => null) as any };
  };
}

Deno.test({
  name:
    "/schemas: stored classes on every server, nothing replaced, and no private key in /classes",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `schemas${Date.now()}`;
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const db = client.db(appId);
    try {
      const a = await start(appId);
      const b = await start(appId);
      const names = async (s: typeof a) =>
        // deno-lint-ignore no-explicit-any
        (await s("GET", "/schemas")).body.results.map((c: any) => c.className);

      assertEquals(
        (await a("POST", "/schemas/Post", { fields: { title: { type: "String" } } })).status,
        200,
      );
      assert((await names(a)).includes("Post"));
      assert((await names(b)).includes("Post"), "the other replica lists it");
      assert((await names(await start(appId))).includes("Post"), "and one that just started");

      // Creating it again is an error (Parse: 103), on any server.
      const again = await b("POST", "/schemas/Post", { fields: { other: { type: "Number" } } });
      assertEquals([again.status, again.body.code], [400, 103]);
      // So is adding a field that exists with another type (Parse: 255); the same definition is accepted.
      const clash = await b("PUT", "/schemas/Post", { fields: { title: { type: "Number" } } });
      assertEquals([clash.status, clash.body.code], [400, 255]);
      const fields = (await a("GET", "/schemas/Post")).body.fields;
      assertEquals([fields.title.type, fields.other], ["String", undefined]);

      // Several changes in one request are all kept.
      const more = { x: { type: "String" }, y: { type: "Number" }, z: { type: "Boolean" } };
      await a("PUT", "/schemas/Post", {
        fields: more,
        classLevelPermissions: { find: { "*": true } },
      });
      const kept = async () =>
        // deno-lint-ignore no-explicit-any
        ((await db.collection("_SCHEMA").findOne({ className: "Post" })) as any).fields;
      assertEquals([(await kept()).x, (await kept()).y, (await kept()).z], Object.values(more));
      const gone = { __op: "Delete" };
      await a("PUT", "/schemas/Post", { fields: { x: gone, y: gone, z: gone } });
      assertEquals([(await kept()).x, (await kept()).y, (await kept()).z].filter(Boolean), []);

      // The engine's own classes are still there after listing the stored ones.
      await names(a);
      assertEquals((await a("GET", "/schemas/_User")).body.fields.email, { type: "String" });
      const user = await a("PUT", "/schemas/_User", { fields: { nick: { type: "String" } } });
      assertEquals([user.status, user.body.fields.nick], [200, { type: "String" }]);

      // A class one server closed stays closed when another, which still has it cached, adds a field.
      await b("GET", "/schemas/Post");
      const closed = { find: { "role:staff": true }, get: { "role:staff": true } };
      await a("PUT", "/schemas/Post", { classLevelPermissions: closed });
      await b("PUT", "/schemas/Post", { fields: { extra: { type: "String" } } });
      // deno-lint-ignore no-explicit-any
      const after = (await db.collection("_SCHEMA").findOne({ className: "Post" })) as any;
      assertEquals([after.clp.find, after.fields.extra?.type], [closed.find, "String"]);

      // A dropped field takes its values along: adding it again does not bring them back.
      await a("PUT", "/schemas/Post", { fields: { views: { type: "Number" } } });
      const post = (await a("POST", "/classes/Post", { title: "hi", views: 7 })).body.objectId;
      const drop = await a("PUT", "/schemas/Post", { fields: { views: { __op: "Delete" } } });
      assertEquals([drop.status, drop.body.fields.views], [200, undefined]);
      const left = (await a("GET", `/classes/Post/${post}`)).body;
      assertEquals([left.title, left.views], ["hi", undefined]);

      // A class dropped on one server is gone on the other.
      await a("DELETE", `/classes/Post/${post}`);
      assertEquals((await a("DELETE", "/schemas/Post")).status, 200);
      assert(!(await names(b)).includes("Post"), "the other replica no longer lists it");

      // The key that signs Zen-Internal-Token can live in _GlobalConfig: the REST API never returns it.
      await db.collection("_GlobalConfig").updateOne(
        { _id: "jwt_keys" as never },
        { $set: { privateKey: "PRIVATE" } },
        { upsert: true },
      );
      for (const path of ["/classes/_GlobalConfig", "/classes/_GlobalConfig/jwt_keys"]) {
        assert(!JSON.stringify((await a("GET", path)).body).includes("PRIVATE"), path);
      }
      const agg = `/aggregate/_GlobalConfig?pipeline=${
        encodeURIComponent(JSON.stringify([{ $match: {} }]))
      }`;
      assert(!JSON.stringify((await a("GET", agg)).body).includes("PRIVATE"), "aggregate");
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
});
