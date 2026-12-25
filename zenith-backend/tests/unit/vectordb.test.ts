/**
 * The vectordb piece: vectors kept in the database and shared by every server, exact search with its limit, whose
 * points a caller sees, clear errors without an embedder, what Qdrant receives, and the CRM's embedding per lead.
 */
import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  createOllamaEmbedProvider,
  VectorDBTrait,
  vectorStoreFromConfig,
} from "../../src/traits/vectordb/vectordb.trait.ts";
import { createMongoVectorAdapter } from "../../src/adapters/vectordb/mongo.adapter.ts";
import { createQdrantAdapter } from "../../src/adapters/vectordb/qdrant.adapter.ts";
import { CRMTrait } from "../../src/traits/crm/crm.trait.ts";
import { ZENITH_ENGINE, zenithContext } from "../../src/core/cloud.ts";
import { Zen } from "../../src/core/cloud.ts";
import { fakeDb } from "./_fake_db.ts";

// deno-lint-ignore no-explicit-any
const pieceOf = (db: any) => (VectorDBTrait as any).create({ traits: { db } });
/** Two dimensions: how much a text is about money and about animals. */
const embedder = (text: string) =>
  Promise.resolve([/price|invoice/.test(text) ? 1 : 0, /cat|dog/.test(text) ? 1 : 0.1]);

Deno.test("vectordb: what one server stores another finds, and a restart loses nothing", async () => {
  const db = fakeDb();
  const a = pieceOf(db).vectordb;
  a.setEmbedder(embedder);
  assertEquals(await a.createCollection("docs", 2), {
    name: "docs",
    dimension: 2,
    distance: "cosine",
  });
  await a.upsert("docs", "1", "the price list", { kind: "sales" });
  await a.upsert("docs", "2", "my cat", { kind: "pets" });
  await a.upsert("docs", "2", "my dog", { kind: "pets" });

  const b = pieceOf(db).vectordb;
  b.setEmbedder(embedder);
  const hits = await b.search("docs", "a cat");
  assertEquals(hits.map((h: { id: string }) => h.id), ["2", "1"]);
  assertEquals(hits[0].metadata, { text: "my dog", kind: "pets" });
  assertEquals((await b.search("docs", "a cat", { filter: { kind: "sales" } })).length, 1);
  assertEquals((await b.search("docs", "a cat", { topK: 1 })).length, 1);

  await b.delete("docs", "2");
  assertEquals((await a.search("docs", "a cat")).map((h: { id: string }) => h.id), ["1"]);
  // Again the same is nothing new; with another dimension it is an error, and so is a vector of another size.
  await b.createCollection("docs", 2);
  assertEquals((await a.listCollections()).length, 1);
  await assertRejects(() => b.createCollection("docs", 3), Error, "docs exists with dimension 2");
  await assertRejects(() => a.search("docs", [1, 2, 3]), Error, "takes vectors of 2 numbers");
  await assertRejects(() => a.search("nope", [1, 2]), Error, "Vector collection");
  await a.dropCollection("docs");
  await assertRejects(() => b.search("docs", [1, 2]), Error, "Vector collection");
  assertEquals(db.rows["_VectorPoint"], []);
});

Deno.test("vectordb: an exact search over the limit is refused, never answered in part", async () => {
  const db = fakeDb();
  const a = createMongoVectorAdapter(db, { maxScan: 2 });
  const points = [1, 2, 3].map((n) => ({ id: `${n}`, vector: [n, 1], payload: { n } }));
  await a.upsert("c", points);
  await assertRejects(() => a.search("c", [1, 1]), Error, "an exact search takes 2 at most");
  assertEquals((await a.search("c", [1, 1], { filter: { n: { $gte: 2 } } })).length, 2);
});

Deno.test("vectordb: without an embedder a text is a clear error, and a failing one does not leak its cause", async () => {
  const { vectordb } = pieceOf(fakeDb());
  await vectordb.createCollection("docs", 2);
  for (const call of [() => vectordb.embed("hi"), () => vectordb.search("docs", "hi")]) {
    const e = await assertRejects(call, Error, "No embedder is configured");
    // deno-lint-ignore no-explicit-any
    assertEquals([(e as any).code, (e as any).httpStatus], [502, 501]);
  }
  vectordb.setEmbedder(() => Promise.reject(new Error("http://10.0.0.7 refused")));
  const e = await assertRejects(() => vectordb.embed("hi"), Error, "The embeddings server failed.");
  // deno-lint-ignore no-explicit-any
  assertEquals((e as any).httpStatus, 502);
});

Deno.test("vectordb: the store of the configuration, and its credentials from the environment", () => {
  assertEquals(vectorStoreFromConfig(undefined), null);
  assertEquals(vectorStoreFromConfig({ store: { kind: "mongodb" } }), null);
  assertThrows(
    // deno-lint-ignore no-explicit-any
    () => vectorStoreFromConfig({ store: { kind: "pinecone" } as any }),
    Error,
    "unknown kind",
  );
  assertThrows(
    () =>
      vectorStoreFromConfig(
        { store: { kind: "surrealdb", url: "http://s:8000", namespace: "n" } },
        () => undefined,
      ),
    Error,
    "ZENITH_VECTORDB_USER",
  );
});

Deno.test("Zen.VectorDB: a user finds its own and what it may read, in its customer", async () => {
  const db = fakeDb();
  const piece = pieceOf(db);
  piece.vectordb.setEmbedder(embedder);
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = { vectordb: piece.vectordb, db };
  const as = <T>(userId: string, tenantId: string, fn: () => Promise<T>) =>
    // deno-lint-ignore no-explicit-any
    zenithContext.run({ appId: "app", auth: { userId, roles: [] }, tenantId } as any, fn);
  const texts = (hits: { metadata: Record<string, unknown> }[]) =>
    hits.map((h) => h.metadata.text).sort();
  try {
    assertEquals(await Zen.VectorDB.embed("my cat"), [0, 1]);
    await Zen.VectorDB.createCollection("notes", 2);
    await as("ana", "acme", async () => {
      await Zen.VectorDB.upsert("notes", "1", "ana's cat");
      await Zen.VectorDB.upsert("notes", "2", "everyone's cat", {}, {
        acl: { "*": { read: true } },
      });
    });
    await as("eve", "umbrella", () => Zen.VectorDB.upsert("notes", "1", "eve's cat"));
    const find = () => Zen.VectorDB.search("notes", "cat");
    assertEquals(texts(await as("ana", "acme", find)), ["ana's cat", "everyone's cat"]);
    assertEquals(texts(await as("bob", "acme", find)), ["everyone's cat"]);
    assertEquals(texts(await as("eve", "umbrella", find)), ["eve's cat"]);
    assertEquals(
      texts(
        await as(
          "eve",
          "umbrella",
          () => Zen.VectorDB.search("notes", "cat", { useMasterKey: true }),
        ),
      ),
      ["eve's cat"],
      "the server, in a customer's request, stays in that customer",
    );
    assertEquals((await find()).length, 3, "outside a request, the server sees them all");
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

Deno.test("Qdrant: what it receives, ids it does not take, and an outage without its body", async () => {
  // deno-lint-ignore no-explicit-any
  const calls: any[] = [];
  let answer: () => Response = () => Response.json({ result: true });
  const a = createQdrantAdapter(
    { url: "http://qdrant:6333/", apiKey: "k" },
    ((url: string, init: RequestInit) => {
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method: init.method, headers: init.headers, body });
      return Promise.resolve(answer());
    }) as typeof fetch,
  );
  await a.upsert("docs", [{ id: "faq-1", vector: [1, 2], payload: { a: 1 } }]);
  const [put] = calls;
  assertEquals([put.method, put.url], [
    "PUT",
    "http://qdrant:6333/collections/docs/points?wait=true",
  ]);
  assertEquals(put.headers["api-key"], "k");
  const [p] = put.body.points;
  assertEquals(/^[0-9a-f]{8}-[0-9a-f]{4}-8/.test(p.id), true);
  assertEquals([p.vector, p.payload], [[1, 2], { a: 1, _zenith_id: "faq-1" }]);

  answer = () =>
    Response.json({
      result: { points: [{ id: p.id, score: 0.9, payload: { a: 1, _zenith_id: "faq-1" } }] },
    });
  const hits = await a.search("docs", [1, 2], {
    topK: 3,
    filter: { a: 1.5, tenant: "x", tags: ["p", "q"], n: { $lt: 4 } },
  });
  assertEquals(hits, [{ id: "faq-1", score: 0.9, payload: { a: 1 } }]);
  assertEquals(calls[1].url, "http://qdrant:6333/collections/docs/points/query");
  assertEquals(calls[1].body, {
    query: [1, 2],
    limit: 3,
    with_payload: true,
    with_vector: false,
    filter: {
      must: [
        { should: [{ key: "a", range: { gte: 1.5, lte: 1.5 } }] },
        { key: "tenant", match: { any: ["x"] } },
        { key: "tags", match: { any: ["p", "q"] } },
        { key: "n", range: { lt: 4 } },
      ],
    },
  });

  // An outage is not "the point does not exist".
  answer = () => new Response("secret detail", { status: 503 });
  const e = await assertRejects(() => a.get("docs", "faq-1"), Error, "Qdrant answered HTTP 503.");
  // deno-lint-ignore no-explicit-any
  assertEquals((e as any).httpStatus, 502);
  answer = () => new Response("", { status: 404 });
  assertEquals(await a.get("docs", "faq-1"), null);
});

Deno.test("Ollama embedder: /api/embed, and an error answer is an error", async () => {
  // deno-lint-ignore no-explicit-any
  let got: any;
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    got = { path: new URL(req.url).pathname, body: await req.json() };
    return got.body.input === "fail"
      ? new Response("no model", { status: 404 })
      : Response.json({ embeddings: [[1, 2]] });
  });
  try {
    const embed = createOllamaEmbedProvider({
      endpoint: `http://127.0.0.1:${server.addr.port}`,
      model: "m",
    });
    assertEquals(await embed("hi"), [1, 2]);
    assertEquals(got, { path: "/api/embed", body: { model: "m", input: "hi" } });
    await assertRejects(() => embed("fail"), Error, "HTTP 404");
  } finally {
    await server.shutdown();
  }
});

Deno.test("crm: a lead's embedding is the embedder's, one per lead, and none without an embedder", async () => {
  const db = fakeDb();
  const { vectordb } = pieceOf(db);
  // deno-lint-ignore no-explicit-any
  const after: Record<string, (r: any) => void> = {};
  const cloud = {
    define: () => {},
    beforeSave: () => {},
    // deno-lint-ignore no-explicit-any
    afterSave: (cls: string, fn: (r: any) => void) => (after[cls] = fn),
  };
  // deno-lint-ignore no-explicit-any
  (CRMTrait as any).create({ traits: { db, cloud, vectordb } });
  const save = async (stage: string) => {
    after.Lead({ object: { objectId: "l1", stage, value: 5 } });
    await new Promise((r) => setTimeout(r, 20));
    return (db.rows["CRM_Insight"] ?? []).map((r) => r.vector_data);
  };
  assertEquals(await save("new"), []);
  vectordb.setEmbedder((text: string) => Promise.resolve([text.includes("won") ? 2 : 1]));
  assertEquals(await save("new"), [[1]]);
  assertEquals(await save("won"), [[2]]);
});
