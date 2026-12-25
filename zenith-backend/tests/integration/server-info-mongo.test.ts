/**
 * `GET /serverInfo` of a real server: the values it runs with, and a piece another replica turned off.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/server-info-mongo.test.ts
 */
import { assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "/serverInfo: limits in force, every piece, and what was turned off at runtime",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `serverinfo${Date.now()}`;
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
        maxBodyBytes: 4096,
        features: { crm: false },
        // deno-lint-ignore no-explicit-any
      } as any);
      const call = async (method: string, path: string, body?: unknown) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: { "X-Parse-Application-Id": appId, "X-Parse-Master-Key": masterKey },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        // deno-lint-ignore no-explicit-any
        (req as any).__socketAddr = { hostname: "127.0.0.1" };
        // deno-lint-ignore no-explicit-any
        return (await (await handler!(req)).json()) as any;
      };
      const state = async (id: string) => {
        const info = await call("GET", "/serverInfo");
        // deno-lint-ignore no-explicit-any
        const p = info.zenith.pieces.find((x: any) => x.id === id);
        return [p.loaded, p.enabled];
      };
      assertEquals((await call("GET", "/serverInfo")).zenith.limits.maxBodyBytes, 4096);
      assertEquals(await state("crm"), [false, false]);
      assertEquals(await state("cloudHooks"), [true, true]);
      await call("PUT", "/zen/features/cloudHooks", { enabled: false });
      assertEquals(await state("cloudHooks"), [true, false]);
      assertEquals((await call("GET", "/serverInfo")).features.hooks.create, false);
    } finally {
      await dropApp(client, appId);
      await client.close();
    }
  },
});
