/**
 * The key that signs Zen-Internal-Token and the schemas, against MongoDB with the full master key: no route that takes
 * a class name or a pipeline reads or changes them, and an ordinary `$lookup` still joins two classes.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 deno test -A --unstable-kv tests/integration/reserved-classes-mongo.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const SECRET = "PRIVATE-KEY-OF-THE-TEST";
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test({
  name: "reserved classes: the signing key and the schemas are out of reach of the master key",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const { MongoClient } = await import("mongodb");
    const appId = `reserved${Date.now()}`;
    const masterKey = `m-${crypto.randomUUID()}`;
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const db = client.db(appId);
    let app: Awaited<ReturnType<typeof createZenithApp>> | undefined;
    try {
      app = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        allowClientClassCreation: true,
        features: { graphql: true, workflow: true, automation: true, csv: true },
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
        const text = await r.text();
        let json: Any = text;
        try {
          json = JSON.parse(text);
        } catch (_e) { /* a CSV */ }
        return { status: r.status, text, body: json };
      };
      const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
      const aggregate = (cls: string, pipeline: unknown) =>
        call("GET", `/aggregate/${cls}?pipeline=${q(pipeline)}`);

      await call("POST", "/schemas/Tag", { fields: { name: { type: "String" } } });
      const author = (await call("POST", "/classes/Author", { name: "Ana" })).body.objectId;
      await call("POST", "/classes/Post", { title: "uno", author });
      const pointer = { __type: "Pointer", className: "_GlobalConfig", objectId: "jwt_keys" };
      await call("POST", "/classes/Holder", { p: pointer });
      const config = db.collection("_GlobalConfig");
      await config.updateOne({ _id: "jwt_keys" as never }, { $set: { probe: SECRET } }, {
        upsert: true,
      });
      const before = JSON.stringify(await config.findOne({ _id: "jwt_keys" as never }));
      const schemas = JSON.stringify(await db.collection("_SCHEMA").find().toArray());
      const schemaId = String((await db.collection("_SCHEMA").findOne({}))!._id);

      const joined = await aggregate("Author", [{
        $lookup: {
          from: "Post",
          let: { name: "$name" },
          pipeline: [{ $project: { title: 1 } }],
          as: "posts",
        },
      }]);
      assertEquals(joined.body.results[0].posts[0].title, "uno");
      const union = await aggregate("Author", [{ $unionWith: "Post" }]);
      assertEquals(union.body.results.length, 2);

      for (const cls of ["_GlobalConfig", "_SCHEMA"]) {
        const id = cls === "_SCHEMA" ? schemaId : "jwt_keys";
        const inQuery = { a: { $inQuery: { className: cls, where: {} } } };
        const select = { a: { $select: { query: { className: cls, where: {} }, key: "probe" } } };
        const calls: [string, string, unknown?][] = [
          ["GET", `/classes/${cls}`],
          ["GET", `/classes/${cls}/${id}`],
          ["POST", `/classes/${cls}`, { a: 1 }],
          ["PUT", `/classes/${cls}/${id}`, { probe: "x" }],
          ["DELETE", `/classes/${cls}/${id}`],
          ["DELETE", `/purge/${cls}`],
          ["GET", `/classes/Post?where=${q(inQuery)}`],
          ["GET", `/classes/Post?where=${q(select)}`],
          ["GET", `/aggregate/${cls}?distinct=probe`],
          ["GET", `/zen/export/${cls}`],
          ["POST", `/schemas/${cls}`, { fields: { a: { type: "String" } } }],
          ["PUT", `/schemas/${cls}`, { fields: { probe: { __op: "Delete" } } }],
          ["DELETE", `/schemas/${cls}`],
          ...[
            [{ $lookup: { from: cls, pipeline: [], as: "x" } }],
            [{
              $graphLookup: {
                from: cls,
                startWith: "$_id",
                connectFromField: "a",
                connectToField: "_id",
                as: "x",
              },
            }],
            [{ $unionWith: cls }],
            [{ $unionWith: { coll: cls, pipeline: [] } }],
            [{ $facet: { a: [{ $unionWith: cls }] } }],
            [{ $facet: { a: [{ $lookup: { from: cls, pipeline: [], as: "x" } }] } }],
          ].map((p) => ["GET", `/aggregate/Post?pipeline=${q(p)}`] as [string, string]),
          ["POST", "/workflows", {
            name: "w",
            trigger: { type: "manual" },
            actions: [{ type: "db-write", config: { className: cls, data: { a: 1 } } }],
          }],
        ];
        for (const [method, path, body] of calls) {
          const r = await call(method, path, body);
          assert(r.status >= 400, `${method} ${path}: ${r.status}`);
          assert(!r.text.includes(SECRET), `${method} ${path}`);
        }
        const requests = [
          { method: "GET", path: `/classes/${cls}/${id}` },
          { method: "PUT", path: `/classes/${cls}/${id}`, body: { probe: "x" } },
          { method: "DELETE", path: `/classes/${cls}/${id}` },
        ];
        const batch = await call("POST", "/batch", { requests });
        assert(batch.body.every((r: Any) => r.error?.code === 119), batch.text);
        const graph = await call("POST", "/graphql", {
          query: `{ get(className: "${cls}", objectId: "${id}") }`,
        });
        assert(graph.body.errors?.length && !graph.text.includes(SECRET), graph.text);
      }
      // A pointer to it stays a pointer.
      const holder = await call("GET", "/classes/Holder?include=p");
      assertEquals(holder.body.results[0].p, pointer);

      assertEquals(JSON.stringify(await config.findOne({ _id: "jwt_keys" as never })), before);
      assertEquals(JSON.stringify(await db.collection("_SCHEMA").find().toArray()), schemas);
      // The engine still uses them.
      const made = await call("POST", "/schemas/Later", { fields: { a: { type: "String" } } });
      assertEquals(made.status, 200, made.text);
    } finally {
      await dropApp(client, appId, app);
      await client.close();
    }
  },
});
