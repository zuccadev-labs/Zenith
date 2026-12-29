/**
 * A customer's own AI service in a real app, against MongoDB and the real engine-llm: set over HTTP, stored encrypted,
 * used by a function of that customer only, out of reach as a class, and gone with the customer. No AI service is called:
 * the address is a private one, which the engine refuses.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_LLM_LIB_DIR=…/engine-llm/features
 */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { Zen } from "../../src/core/cloud.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const LIB_DIR = Deno.env.get("ENGINE_LLM_LIB_DIR");
const KEY = "sk-customer-secret-1";

Deno.test({
  name: "a customer's own AI service, from saving it to deleting the customer",
  ignore: !MONGO || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(MONGO!).connect();
    const appId = `ait${Date.now()}`;
    Deno.env.set("ZENITH_CHANNEL_SECRETS_KEY", "k".repeat(40));
    try {
      const master = crypto.randomUUID() + crypto.randomUUID();
      Zen.Cloud.define(
        "ask_own",
        async () => (await Zen.AI.chat("hi", { provider: "tenant" })).text,
      );
      const { handler } = await createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { ai: true, multiTenant: true },
        aiConfig: { tenantConnections: { libDir: LIB_DIR } },
        // deno-lint-ignore no-explicit-any
      } as any);
      const call = async (method: string, path: string, body?: unknown, tenant?: string) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Master-Key": master,
            "content-type": "application/json",
            ...(tenant ? { "Zen-Tenant-Id": tenant } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        // deno-lint-ignore no-explicit-any
        (req as any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json().catch(() => null) };
      };
      for (const tenantId of ["acme", "other"]) {
        assertEquals((await call("POST", "/tenants", { tenantId, name: tenantId })).status, 201);
      }
      const path = "/ai/tenants/acme/connection";
      const own = { service: "custom", baseURL: "https://10.0.0.1/v1", model: "m" };
      assertEquals((await call("GET", path)).status, 404);
      const saved = await call("PUT", path, { ...own, key: KEY });
      assertEquals([saved.status, saved.body.hasKey], [200, true], JSON.stringify(saved.body));
      assertEquals((await call("PUT", path, { ...own, model: "n" })).body.model, "n");
      assertEquals(
        JSON.stringify([saved.body, (await call("GET", path)).body]).includes(KEY),
        false,
      );

      const rows = await client.db(appId).collection("_AiConnection").find().toArray();
      assertEquals(rows.length, 1);
      assertEquals(JSON.stringify(rows).includes(KEY), false);
      assertEquals((await call("GET", "/classes/_AiConnection")).status, 403);

      const mine = await call("POST", "/functions/ask_own", {}, "acme");
      assertEquals([mine.status, mine.body.reason], [400, "blocked_address"]);
      for (const baseURL of ["https://localhost/v1", "https://[::1]/v1"]) {
        assertEquals((await call("PUT", path, { ...own, baseURL, key: KEY })).status, 200);
        const refused = await call("POST", "/functions/ask_own", {}, "acme");
        assertEquals(refused.body.reason, "blocked_address", baseURL);
      }
      const none = await call("POST", "/functions/ask_own", {}, "other");
      assertEquals([none.status, none.body.reason], [400, "ai_not_configured"]);
      const services = (await call("GET", "/ai/tenants/services")).body.results;
      assertStringIncludes(JSON.stringify(services), '"openai"');

      assertEquals((await call("DELETE", "/tenants/acme")).status, 200);
      assertEquals(await client.db(appId).collection("_AiConnection").countDocuments(), 0);
    } finally {
      Deno.env.delete("ZENITH_CHANNEL_SECRETS_KEY");
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});
