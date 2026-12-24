/**
 * Deleting a customer with its data on a real MongoDB, through the app's handler: more objects than one page of a
 * read, those of another customer untouched.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "customer erasure on MongoDB: every object of the customer goes, nobody else's",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const appId = `erase${Date.now()}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    defineSchema("EraseOrder", {}, { tenantScoped: true });
    const { handler } = await createZenithApp({
      appId,
      masterKey,
      serverURL: "http://localhost:1",
      port: 1,
      databaseURI: `${MONGO}/${appId}?directConnection=true`,
      features: { multiTenant: true, cms: true },
      // deno-lint-ignore no-explicit-any
    } as any);
    const call = async (method: string, path: string, body?: unknown, tenant?: string) => {
      const req = new Request(`http://zenith.test${path}`, {
        method,
        headers: {
          "X-Parse-Application-Id": appId,
          "X-Parse-Master-Key": masterKey,
          "content-type": "application/json",
          ...(tenant ? { "Zen-Tenant-Id": tenant } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      (req as unknown as { __socketAddr: unknown }).__socketAddr = { hostname: "127.0.0.1" };
      const r = await handler!(req);
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const db = client.db(appId);
    try {
      for (const tenantId of ["acme", "zeta"]) {
        assertEquals((await call("POST", "/tenants", { tenantId, name: tenantId })).status, 201);
      }
      const rows = (tenantId: string, n: number) =>
        Array.from({ length: n }, (_, i) => ({ tenantId, i, createdAt: new Date() }));
      await db.collection("EraseOrder").insertMany([...rows("acme", 2300), ...rows("zeta", 5)]);
      await call("POST", "/zen/cms/types", {
        name: "page",
        slugFrom: "title",
        public: true,
        locales: ["es"],
        fields: [{ name: "title", type: "String" }],
      });
      const body = { type: "page", fields: { title: "Hola" } };
      const entry = await call("POST", "/zen/cms/entries", body, "acme");
      const live = await call(
        "POST",
        `/zen/cms/entries/${entry.body.objectId}/publish`,
        {},
        "acme",
      );
      assertEquals(live.status, 200, JSON.stringify([entry, live]));
      assertEquals((await call("POST", "/zen/cms/entries", body)).status, 201);
      const res = await call("DELETE", "/tenants/acme?eraseData=true");
      assertEquals([res.status, res.body.erased], [200, { EraseOrder: 2300, _CmsEntry: 1 }]);
      assertEquals(await db.collection("EraseOrder").countDocuments({ tenantId: "acme" }), 0);
      assertEquals(await db.collection("EraseOrder").countDocuments({ tenantId: "zeta" }), 5);
      // The project's own entry stays; the customer's versions went with its entry.
      assertEquals(await db.collection("_CmsEntry").countDocuments({}), 1);
      assertEquals(await db.collection("_CmsVersion").countDocuments({}), 0);
      assertEquals((await call("GET", "/tenants/acme")).status, 404);
      assertEquals((await call("GET", "/tenants/zeta")).status, 200);
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
});
