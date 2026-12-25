/**
 * `GET /security` on a real server: off until the config turns it on, for master access only, and with what the
 * database holds (classes and API keys).
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/security-check-mongo.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test({
  name: "GET /security: the report of the classes and keys that are there",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `seccheck${Date.now()}`;
    const masterKey = crypto.randomUUID();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const boot = async (security?: unknown) => {
      const { handler } = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        security,
      } as Any);
      return async (method: string, path: string, body?: unknown, master = true) => {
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
    };
    try {
      const off = await boot();
      assertEquals((await off("GET", "/security")).body.code, 119);
      assertEquals((await off("GET", "/serverInfo")).body.features.settings.securityCheck, false);

      const call = await boot({ enableCheck: true });
      assertEquals((await call("GET", "/security", undefined, false)).status, 401);
      assertEquals((await call("GET", "/serverInfo")).body.features.settings.securityCheck, true);
      await call("POST", "/schemas/Open", { fields: { apiKey: { type: "String" } } });
      const key = await call("POST", "/zen/api-keys", {
        name: "shop - bootstrap",
        expiresIn: "30d",
        scopes: ["*"],
        allowedIps: ["10.0.0.1"],
      });
      assertEquals(key.status, 201, JSON.stringify(key.body));
      const { status, body } = await call("GET", "/security");
      assertEquals(status, 200, JSON.stringify(body));
      const failed = new Map<string, string>(
        body.report.groups.flatMap((g: Any) => g.checks)
          .filter((c: Any) => c.state === "fail").map((c: Any) => [c.title, c.warning]),
      );
      assertEquals(body.report.state, "fail");
      assert(
        failed.get("Writes closed to anonymous users")?.includes("Open"),
        JSON.stringify(body),
      );
      assert(failed.get("Secrets encrypted or hidden")?.includes("Open.apiKey"));
      assert(failed.get("Bootstrap API key revoked")?.includes("shop - bootstrap"));
      assert(!failed.has("Encrypted database connection"));
      assert(!JSON.stringify(body).includes(masterKey));
    } finally {
      await dropApp(client, appId);
      await client.close();
    }
  },
});
