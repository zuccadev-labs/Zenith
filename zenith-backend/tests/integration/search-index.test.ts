/**
 * The search indexes on real servers: classes copied to OpenSearch and to `vectordb` from the database, whoever wrote
 * them, kept by two Zenith servers, read as the caller, and emptied of what is deleted.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 ZENITH_TEST_OPENSEARCH=http://127.0.0.1:9200 \
 *     deno test -A --unstable-kv tests/integration/search-index.test.ts
 */
// deno-lint-ignore-file no-explicit-any
import { assertEquals, assertRejects } from "@std/assert";
import { createOpenSearchAdapter, createOpenSearchClient, createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const OPENSEARCH = Deno.env.get("ZENITH_TEST_OPENSEARCH");
const MASTER = `m-${crypto.randomUUID()}`;

/** An embeddings server: a dimension per topic, so that texts with no word in common can be close. */
function fakeEmbedder() {
  const topics = [/car|truck|driv/i, /dog|puppy|cat/i];
  const texts: string[] = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    const { input } = await req.json();
    const list: string[] = Array.isArray(input) ? input : [input];
    texts.push(...list);
    return Response.json({
      data: list.map((t, index) => ({
        index,
        embedding: [...topics.map((r) => r.test(t) ? 1 : 0), 0.1],
      })),
    });
  });
  return {
    url: `http://127.0.0.1:${server.addr.port}`,
    texts,
    [Symbol.asyncDispose]: () => server.shutdown(),
  };
}

async function until<T>(what: string, get: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 80; i++) {
    const v = await get();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out: ${what}: ${JSON.stringify(await get()).slice(0, 1500)}`);
}

async function servers(appId: string, search: unknown, embedder: string, n: number) {
  const calls = [];
  for (let i = 0; i < n; i++) {
    const { handler, engine } = await createZenithApp({
      appId,
      masterKey: MASTER,
      serverURL: "http://localhost:1/parse",
      port: 1,
      databaseURI: `${MONGO}/${appId}?directConnection=true`,
      features: { vectordb: true, ecommerce: true },
      vectordb: { embedder: { baseURL: embedder, model: "fake" } },
      search,
    } as any);
    const call = async (method: string, path: string, body?: unknown) => {
      const req = new Request(`http://zenith.test${path}`, {
        method,
        headers: {
          "X-Parse-Application-Id": appId,
          "X-Parse-Master-Key": MASTER,
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      (req as any).__socketAddr = { hostname: "127.0.0.1" };
      const r = await handler!(req);
      return { status: r.status, body: await r.json() as any };
    };
    calls.push(Object.assign(call, { search: (engine as any).search }));
  }
  return calls;
}

const titles = (r: { body: any }) => (r.body.results ?? []).map((x: any) => x.title).sort();

for (const kind of ["semantic", "opensearch"] as const) {
  Deno.test({
    name:
      `search index (${kind}): follows the database, answers as the caller, forgets what is deleted`,
    ignore: !MONGO || (kind === "opensearch" && !OPENSEARCH),
    sanitizeResources: false,
    sanitizeOps: false,
    fn: async () => {
      await using embedder = fakeEmbedder();
      const appId = `search${kind}${Date.now()}`;
      const search = kind === "semantic"
        ? { semantic: { classes: ["Post"] } }
        : { opensearch: { url: OPENSEARCH, classes: ["Post"] } };
      const { MongoClient } = await import("mongodb");
      const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
      const db = client.db(appId);
      try {
        const [a, b] = await servers(appId, search, embedder.url, 2);
        assertEquals(
          (await a("POST", "/schemas/Post", { fields: { title: { type: "String" } } })).status,
          200,
        );
        const post = async (title: string, ACL?: unknown) =>
          (await a("POST", "/classes/Post", { title, ...(ACL ? { ACL } : {}) })).body.objectId;
        await post("Driving a truck");
        const hers = await post("Truck keys of Ana", { ana: { read: true } });
        await post("Feeding a puppy");
        // Written by something else than Zenith's API.
        await db.collection("Post").insertOne({
          _id: "direct0001" as any,
          title: "Truck from a script",
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        // By meaning, a word that is in none of them; in OpenSearch, one with a typo.
        const q = kind === "semantic"
          ? "/zen/search?q=car&mode=semantic&types=Post&limit=3"
          : "/zen/search?q=trukc&types=Post";
        const all = ["Driving a truck", "Truck from a script", "Truck keys of Ana"];
        const top = (r: any) =>
          titles({ body: { results: r.body.results?.filter((x: any) => x._score > 0.5) } });
        /** The same search on the second server, as a signed-in user. */
        const as = async (userId: string) => {
          const ctx = { user: { objectId: userId, roles: [] } };
          return {
            body: kind === "semantic"
              ? await b.search.semanticSearch("car", ["Post"], 3, ctx)
              : await b.search.search("trukc", ["Post"], 20, undefined, ctx),
          };
        };
        await until("indexed", () => b("GET", q), (r) => top(r).length === 3);
        assertEquals(top(await b("GET", q)), all);
        assertEquals(top(await as("ana")), all);
        assertEquals(top(await as("bob")), all.slice(0, 2));

        // A change is followed, and an ACL that closes counts at once: the object is read again.
        await a("PUT", `/classes/Post/${hers}`, { ACL: {} });
        assertEquals(top(await as("ana")), all.slice(0, 2));
        await a("PUT", `/classes/Post/${hers}`, { title: "Puppy of Ana" });
        await until("updated", () => b("GET", q), (r) => top(r).length === 2);

        // Deleted: out of the results at once, and out of the index.
        const count = async () => (await b("GET", "/zen/search/indexes")).body.results[0].objects;
        assertEquals(await count(), 4);
        await a("DELETE", `/classes/Post/${hers}`);
        await until("removed", count, (n) => n === 3);
        // Deleted behind Zenith's back: the pass over the whole class finds it.
        await db.collection("Post").deleteOne({ _id: "direct0001" as any });
        assertEquals(top(await b("GET", q)), ["Driving a truck"]);
        await db.collection("_SearchIndex").updateMany({}, { $set: { sweptAt: null } });
        await until("swept", count, (n) => n === 2);

        // One server at a time: nothing was sent twice.
        if (kind === "semantic") {
          const sent = embedder.texts.filter((t) => t === "title: Driving a truck").length;
          assertEquals(sent, 1);
        }
        const again = await a("POST", "/zen/search/indexes/rebuild", { className: "Post" });
        assertEquals(again.body.rebuilding, [`${kind}:Post`]);
        await until(
          "rebuilt",
          async () => (await b("GET", "/zen/search/indexes")).body.results[0],
          (i) => !i.rebuilding && i.objects === 2,
        );
        await until("searchable", () => b("GET", q), (r) => top(r).length === 1);
        assertEquals(
          (await a("POST", "/zen/search/indexes/rebuild", { className: "X" })).status,
          404,
        );
      } finally {
        await db.dropDatabase();
        await client.close();
        if (kind === "opensearch") {
          await createOpenSearchAdapter(createOpenSearchClient({ url: OPENSEARCH! }))
            .deleteIndex!(`zenith-${appId}-post`);
        }
      }
    },
  });
}

Deno.test({
  name: "opensearch: the adapter against a real server (ACL filter, k-NN, bulk, missing documents)",
  ignore: !OPENSEARCH,
  fn: async () => {
    const client = createOpenSearchClient({ url: OPENSEARCH! });
    const os = createOpenSearchAdapter(client);
    const index = `Zen-Adapter-${Date.now()}`;
    try {
      await os.prepareIndex!(index, ["title"]);
      await os.prepareIndex!(index, ["title", "body"]); // again, with a field more
      await os.indexDocument(index, "1", { title: "alpha one", ACL: { u1: { r: true } } });
      await os.indexDocument(index, "2", { title: "alpha two" });
      const seen = async (who: string) =>
        (await os.search(index, { match: { title: "alpha" } }, {
          caller: { master: false, user: { objectId: who, roles: [] } },
        })).map((h) => h.title).sort();
      assertEquals(await seen("u1"), ["alpha one", "alpha two"]);
      assertEquals(await seen("u2"), ["alpha two"]);
      assertEquals(await os.bulkIndex!(index, [{ id: "3", document: { title: "x" } }]), []);
      const [bad] = await os.bulkIndex!(index, [{ id: "4", document: { title: { no: "text" } } }]);
      assertEquals(bad.id, "4");
      await os.deleteDocument(index, "1");
      await os.deleteDocument(index, "1"); // not there: nothing to do
      assertEquals(await seen("u1"), ["alpha two"]);
      await assertRejects(() => os.search(index, { nope: {} }), Error, "answered 400");

      const vectors = `${index}-v`;
      await client.indices.create({
        index: vectors.toLowerCase(),
        body: {
          settings: { index: { knn: true } },
          mappings: { properties: { v: { type: "knn_vector", dimension: 2 } } },
        },
      });
      await os.ensureAclMapping!(vectors);
      await os.indexDocument(vectors, "1", { t: "near", v: [1, 0], ACL: { u1: { r: true } } });
      await os.indexDocument(vectors, "2", { t: "far", v: [0, 1] });
      const near = await os.vectorSearch(vectors, "v", [1, 0], 2);
      assertEquals(near.map((h) => h.t), ["near", "far"]);
      const bob = { master: false, user: { objectId: "u2", roles: [] } };
      assertEquals((await os.vectorSearch(vectors, "v", [1, 0], 2, bob)).map((h) => h.t), ["far"]);
      await os.deleteIndex!(vectors);
    } finally {
      await os.deleteIndex!(index);
    }
  },
});
