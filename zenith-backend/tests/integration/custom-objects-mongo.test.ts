/**
 * Custom objects (`/zen/metadata`) against MongoDB: the class they define checks the types and the required fields of
 * its records, an existing class is not redefined, and every instance sees them. Needs ZENITH_TEST_MONGO.
 */
import { assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "custom objects: typed records, no class redefined, the same in every instance",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `meta${Date.now()}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const start = async () => {
      const { handler } = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/?directConnection=true`,
        // deno-lint-ignore no-explicit-any
      } as any);
      return async (method: string, path: string, body?: unknown) => {
        const res = await handler(
          new Request(`http://localhost${path}`, {
            method,
            headers: {
              "X-Parse-Application-Id": appId,
              "X-Parse-Master-Key": masterKey,
              "Content-Type": "application/json",
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
          // deno-lint-ignore no-explicit-any
          { remoteAddr: { transport: "tcp", hostname: "127.0.0.1", port: 1 } } as any,
        );
        // deno-lint-ignore no-explicit-any
        return { status: res.status, body: await res.json().catch(() => null) as any };
      };
    };
    const a = await start();
    const b = await start();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      const made = await a("POST", "/zen/metadata/objects", {
        name: "Obra",
        fields: [
          { name: "direccion", type: "String", required: true },
          { name: "presupuesto", type: "Currency", currency: "EUR" },
        ],
      });
      assertEquals(made.status, 201, JSON.stringify(made.body));
      const on = await b("POST", "/zen/metadata/objects/Obra/fields", {
        name: "cliente",
        type: "Pointer",
        targetClass: "Contact",
      });
      assertEquals(on.status, 201, "the other instance knows it: " + JSON.stringify(on.body));
      const seen = await a("GET", "/zen/metadata/objects/Obra");
      assertEquals(seen.body.fields.at(-1).name, "cliente");

      const { fields } = (await b("GET", "/schemas/Obra")).body;
      assertEquals([fields.presupuesto, fields.cliente], [
        { type: "Number" },
        { type: "Pointer", targetClass: "Contact" },
      ]);
      const code = async (body: unknown) => (await b("POST", "/classes/Obra", body)).body.code;
      assertEquals(await code({ direccion: "Calle Mayor 1", presupuesto: 12000 }), undefined);
      assertEquals(await code({ direccion: "Calle Mayor 1", presupuesto: "mucho" }), 111);
      assertEquals(await code({ presupuesto: 1 }), 142);

      await a("POST", "/schemas/Factura", {
        className: "Factura",
        classLevelPermissions: { find: {}, get: {}, create: {} },
      });
      const again = await a("POST", "/zen/metadata/objects", { name: "Factura" });
      assertEquals([again.status, again.body.code], [400, 142]);
      const clp = (await a("GET", "/schemas/Factura")).body.classLevelPermissions;
      assertEquals(clp.find, {}, "its permissions are the ones it had");
    } finally {
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});
