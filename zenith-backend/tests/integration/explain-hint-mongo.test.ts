/**
 * Parse's `explain` and `hint` on a class query, on MongoDB: what the plan says, who may ask, and what is refused.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/explain-hint-mongo.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";
import { isMongo } from "./_mongo.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test({
  name: "class queries: explain gives the plan to the master key only, and hint chooses the index",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `explain${Date.now()}`;
    const masterKey = crypto.randomUUID();
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      const { handler } = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
      } as Any);
      const call = async (method: string, path: string, body?: unknown, master = true) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "content-type": "application/json",
            ...(master ? { "X-Parse-Master-Key": masterKey } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        (req as Any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json() as Any };
      };
      const made = await call("POST", "/schemas/Place", {
        fields: { city: { type: "String" }, size: { type: "Number" } },
        indexes: { by_city: { city: 1 }, by_size: { size: 1 } },
        classLevelPermissions: { find: { "*": true } },
      });
      assertEquals(made.status, 200, JSON.stringify(made.body));
      for (const [city, size] of [["Ibiza", 1], ["Oviedo", 2], ["Oviedo", 3]]) {
        await call("POST", "/classes/Place", { city, size, ACL: { "*": { read: true } } });
      }
      const find = (options: string, master = true) =>
        call(
          "GET",
          `/classes/Place?where=${encodeURIComponent('{"city":"Oviedo"}')}&${options}`,
          undefined,
          master,
        );

      const plan = await find("explain=executionStats");
      assertEquals(plan.status, 200, JSON.stringify(plan.body));
      assert(!Array.isArray(plan.body.results), "the plan, not the objects");
      if (await isMongo(client.db(appId))) {
        assertEquals(plan.body.results.executionStats.nReturned, 2);
        assert(JSON.stringify(plan.body.results.queryPlanner.winningPlan).includes("by_city"));
        const other = await find("explain=true&hint=by_size");
        assert(JSON.stringify(other.body.results.queryPlanner.winningPlan).includes("by_size"));
      }
      for (const hint of ["by_size", '{"size":1}']) {
        const r = await find(`order=size&hint=${encodeURIComponent(hint)}`);
        assertEquals(r.body.results.map((p: Any) => p.size), [2, 3], hint);
      }

      assertEquals((await find("explain=true", false)).body.code, 119);
      // Nobody else chooses the index: the answer is the same without it.
      const free = await find("hint=nope", false);
      assertEquals([free.status, free.body.results.length], [200, 2]);
      for (const bad of ["explain=everything", "hint=%7B%22city%22%3A7%7D", "hint=%7Bcity"]) {
        assertEquals((await find(bad)).body.code, 102, bad);
      }
      if (await isMongo(client.db(appId))) {
        assertEquals((await find("hint=nope")).body.code, 102);
      }
    } finally {
      await dropApp(client, appId);
      await client.close();
    }
  },
});
