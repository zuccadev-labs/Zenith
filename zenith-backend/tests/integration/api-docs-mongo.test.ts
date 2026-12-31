/** `apiDocs`: who reads the specification of a running server. Needs ZENITH_TEST_MONGO. */
import { assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

const status = async (apiDocs: unknown, path: string, master = false) => {
  // deno-lint-ignore no-explicit-any
  const { handler } = await createZenithApp(
    {
      appId: "docs",
      masterKey: "mk-docs",
      serverURL: "http://localhost",
      port: 1409,
      databaseURI: `${MONGO}/docs_access?directConnection=true`,
      features: {},
      apiDocs,
    } as any,
  );
  const req = new Request(`http://zenith.test${path}`, {
    headers: {
      "X-Parse-Application-Id": "docs",
      ...(master ? { "X-Parse-Master-Key": "mk-docs" } : {}),
    },
  });
  // deno-lint-ignore no-explicit-any
  (req as any).__socketAddr = { hostname: "127.0.0.1" };
  const res = await handler!(req);
  await res.body?.cancel();
  return res.status;
};

Deno.test({
  name: "the API docs are public by default, and only master reads them when closed or mistyped",
  ignore: !MONGO,
  // The engine keeps its timers and its connection for the life of the process.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    assertEquals([await status(undefined, "/openapi.json"), await status(undefined, "/swagger")], [
      200,
      200,
    ]);
    for (const closed of ["master", "Public"]) {
      assertEquals([
        await status(closed, "/openapi.json"),
        await status(closed, "/openapi.json", true),
      ], [401, 200]);
      assertEquals(await status(closed, "/swagger", true), 404);
    }
  },
});
