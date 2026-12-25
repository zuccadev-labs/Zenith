/**
 * The vectordb piece over HTTP with two engines on one MongoDB: a vector stored through one is found through the
 * other and by one that starts later, and erasing a customer takes its vectors.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/vectordb-replicas.test.ts
 */
import { assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const MASTER = `m-${crypto.randomUUID()}`;

Deno.test({
  name: "vectordb: two servers share the collections and their vectors",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `vectors${Date.now()}`;
    const embeddings = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      async (req) => {
        const { input } = await req.json();
        return Response.json({ data: [{ embedding: [input.includes("cat") ? 1 : 0, 0.5] }] });
      },
    );
    const start = async () => {
      const { handler } = await createZenithApp({
        appId,
        masterKey: MASTER,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { vectordb: true, multiTenant: true },
        vectordb: {
          embedder: { baseURL: `http://127.0.0.1:${embeddings.addr.port}`, model: "test" },
        },
        // deno-lint-ignore no-explicit-any
      } as any);
      return async (method: string, path: string, body?: unknown, master = true) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            ...(master ? { "X-Parse-Master-Key": MASTER } : {}),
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
    };
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      const a = await start();
      const b = await start();
      const created = await Promise.all(
        [a, b].map((s) => s("POST", "/vectordb/collections", { name: "docs", dimension: 2 })),
      );
      assertEquals(created.map((r) => r.status), [201, 201]);
      const put = (s: typeof a, id: string, extra: Record<string, unknown>) =>
        s("POST", "/vectordb/collections/docs/upsert", { id, ...extra });
      assertEquals(
        (await put(a, "1", { text: "a cat", tenantId: "acme" })).body,
        { upserted: true, id: "1" },
      );
      await put(b, "2", { vector: [0, 1], metadata: { kind: "x" } });
      // The same id at once on both servers: one point.
      await Promise.all([a, b].map((s) => put(s, "3", { text: "another cat" })));

      const find = async (s: typeof a, body: Record<string, unknown> = {}) =>
        (await s("POST", "/vectordb/collections/docs/search", { query: "cat", ...body }))
          // deno-lint-ignore no-explicit-any
          .body.results.map((h: any) => h.id).sort();
      for (const s of [a, b, await start()]) {
        assertEquals((await s("GET", "/vectordb/collections")).body.results.length, 1);
        assertEquals(await find(s), ["1", "2", "3"]);
        assertEquals(await find(s, { tenantId: "acme" }), ["1"]);
        assertEquals(await find(s, { filter: { kind: "x" } }), ["2"]);
      }
      const bad = await a("POST", "/vectordb/collections/docs/search", { query: [1] });
      assertEquals([bad.status, bad.body.code], [400, 142]);
      const missing = await a("POST", "/vectordb/collections/nope/search", { query: [1, 1] });
      assertEquals([missing.status, missing.body.code], [404, 101]);
      assertEquals((await a("GET", "/vectordb/collections", undefined, false)).status, 401);
      // The vectors are not readable as objects.
      assertEquals((await a("GET", "/classes/_VectorPoint", undefined, false)).status >= 400, true);

      assertEquals((await b("DELETE", "/vectordb/collections/docs/points/3")).status, 200);
      assertEquals(await find(a), ["1", "2"]);
      assertEquals((await b("DELETE", "/vectordb/collections/docs")).status, 200);
      assertEquals((await a("GET", "/vectordb/collections")).body.results, []);
      assertEquals(await client.db(appId).collection("_VectorPoint").countDocuments(), 0);
    } finally {
      await client.db(appId).dropDatabase();
      await client.close();
      await embeddings.shutdown();
    }
  },
});
