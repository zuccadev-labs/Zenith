/**
 * The vector stores against the real services: the same contract on MongoDB, Qdrant and SurrealDB, so a project may
 * change `vectordb.store` without a search answering anything else. Each runs only when its variable is set.
 *
 *   docker run -d -p 127.0.0.1:26333:6333 -e QDRANT__SERVICE__API_KEY=test qdrant/qdrant:v1.21.0
 *   docker run -d -p 127.0.0.1:28000:8000 surrealdb/surrealdb:v3.3.5 start --user root --pass root memory
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 ZENITH_TEST_QDRANT=http://127.0.0.1:26333 \
 *   ZENITH_TEST_QDRANT_KEY=test ZENITH_TEST_SURREAL=http://127.0.0.1:28000 ZENITH_TEST_SURREAL_ROOT=root:root \
 *     deno test -A --unstable-kv tests/integration/vector-stores.test.ts
 */
import { assert, assertAlmostEquals, assertEquals, assertRejects } from "@std/assert";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createMongoVectorAdapter } from "../../src/adapters/vectordb/mongo.adapter.ts";
import {
  createQdrantAdapter,
  type VectorDBAdapter,
} from "../../src/adapters/vectordb/qdrant.adapter.ts";
import { createSurrealVectorAdapter } from "../../src/adapters/vectordb/surreal.adapter.ts";
import { VectorDBTrait } from "../../src/traits/vectordb/vectordb.trait.ts";

const env = (k: string) => Deno.env.get(k);
const run = `v${Date.now()}`;

/** `adapter` over a database or namespace of its own, and how to leave nothing behind. */
const STORES: Record<
  string,
  { when?: string; open: () => Promise<[VectorDBAdapter, () => Promise<void>]> }
> = {
  mongodb: {
    when: env("ZENITH_TEST_MONGO"),
    open: async () => {
      const [db, close] = await mongo();
      return [createMongoVectorAdapter(db), close];
    },
  },
  qdrant: {
    when: env("ZENITH_TEST_QDRANT"),
    open: () => {
      const a = createQdrantAdapter({
        url: env("ZENITH_TEST_QDRANT")!,
        apiKey: env("ZENITH_TEST_QDRANT_KEY"),
      });
      const close = async () => {
        for (const c of await a.listCollections()) if (c.includes(run)) await a.dropCollection(c);
      };
      return Promise.resolve([a, close]);
    },
  },
  surrealdb: {
    when: env("ZENITH_TEST_SURREAL"),
    open: async () => {
      const url = env("ZENITH_TEST_SURREAL")!;
      const root = async (sql: string) => {
        const r = await fetch(`${url}/sql`, {
          method: "POST",
          headers: {
            accept: "application/json",
            authorization: `Basic ${btoa(env("ZENITH_TEST_SURREAL_ROOT") ?? "root:root")}`,
          },
          body: sql,
        });
        const out = await r.json();
        assert(
          r.ok && out.every((s: { status: string }) => s.status === "OK"),
          JSON.stringify(out),
        );
      };
      await root(
        `DEFINE NAMESPACE ${run}; USE NS ${run}; DEFINE USER vec ON NAMESPACE PASSWORD 'vec-pass' ROLES EDITOR;`,
      );
      return [
        createSurrealVectorAdapter({ url, namespace: run, user: "vec", pass: "vec-pass" }),
        () => root(`REMOVE NAMESPACE ${run};`),
      ];
    },
  },
};

// deno-lint-ignore no-explicit-any
async function mongo(): Promise<[any, () => Promise<void>]> {
  const { MongoClient } = await import("mongodb");
  const client = await new MongoClient(`${env("ZENITH_TEST_MONGO")}/?directConnection=true`)
    .connect();
  const name = `vec_${crypto.randomUUID().slice(0, 8)}`;
  // deno-lint-ignore no-explicit-any
  const adapter = createMongoAdapter(client.db(name) as any);
  const db = createDb(() => adapter as any);
  return [db, async () => {
    await client.db(name).dropDatabase();
    await client.close();
  }];
}

for (const [name, store] of Object.entries(STORES)) {
  const options = { ignore: !store.when, sanitizeResources: false, sanitizeOps: false };

  Deno.test({
    name: `${name}: points are replaced, found by filter, counted and deleted`,
    ...options,
    fn: async () => {
      const [a, close] = await store.open();
      const c = `${run}_points`;
      try {
        await a.ensureCollection(c, 3, "Cosine", ["tenant"]);
        await a.ensureCollection(c, 3, "Cosine", ["tenant"]);
        const point = (n: number) => `00000000-0000-8000-8000-00000000000${n}`;
        await a.upsert(c, [
          { id: point(1), vector: [1, 0, 0], payload: { tenant: "a", tags: ["x", "y"], n: 1 } },
          { id: point(2), vector: [0.8, 0.6, 0], payload: { tenant: "a", tags: ["z"], n: 2.5 } },
          { id: point(3), vector: [0, 1, 0], payload: { tenant: "b", tags: [], n: 3, ok: true } },
          { id: point(4), vector: [1, 0, 0], payload: { tenant: "b", m: { kind: "faq" } } },
        ]);
        await a.upsert(c, [{ id: point(4), vector: [0, 0, 1], payload: { m: { kind: "faq" } } }]);

        const all = await a.search(c, [1, 0, 0], { topK: 10 });
        assertEquals(all.length, 4, "a repeated id replaces the point");
        assertEquals(all.slice(0, 2).map((r) => r.id), [point(1), point(2)]);
        assertAlmostEquals(all[0].score, 1, 1e-5);
        assertAlmostEquals(all[1].score, 0.8, 1e-5);
        assertEquals(all[1].payload, { tenant: "a", tags: ["z"], n: 2.5 });

        const ids = async (filter: Record<string, unknown>) =>
          (await a.search(c, [1, 0.1, 0.01], { topK: 10, filter })).map((r) => r.id);
        assertEquals(await ids({ tenant: "a" }), [point(1), point(2)]);
        assertEquals(await ids({ tags: ["y", "z"] }), [point(1), point(2)]);
        assertEquals(await ids({ tags: "x" }), [point(1)]);
        assertEquals(await ids({ "m.kind": "faq" }), [point(4)]);
        assertEquals(await ids({ n: 2.5 }), [point(2)]);
        assertEquals(await ids({ ok: true }), [point(3)]);
        assertEquals(await ids({ n: { $gt: 1, $lte: 3 } }), [point(2), point(3)]);
        assertEquals(await ids({ tenant: "a", n: 1 }), [point(1)]);
        assertEquals(await ids({ tenant: [] }), []);
        await assertRejects(() => ids({ n: { $regex: "." } }), Error, "ranges take");

        const near = await a.search(c, [1, 0, 0], { topK: 10, scoreThreshold: 0.5 });
        assertEquals(near.map((r) => r.id), [point(1), point(2)]);
        assertEquals((await a.search(c, [1, 0, 0], { topK: 1, withVector: true }))[0].vector, [
          1,
          0,
          0,
        ]);

        assertEquals((await a.get(c, point(3)))?.payload, {
          tenant: "b",
          tags: [],
          n: 3,
          ok: true,
        });
        assertEquals(await a.get(c, point(9)), null);
        assertEquals(await a.count!(c, { tenant: "a" }), 2);
        await a.deleteByFilter!(c, { tenant: "a" });
        assertEquals(await a.count!(c), 2);
        await a.delete(c, [point(3)]);
        assertEquals(await a.count!(c), 1);
        assert((await a.listCollections()).includes(c));
        await a.dropCollection(c);
        assert(!(await a.listCollections()).includes(c));
      } finally {
        await close();
      }
    },
  });

  Deno.test({
    name: `${name}: dot is higher first, euclidean is the distance and lower first`,
    ...options,
    fn: async () => {
      const [a, close] = await store.open();
      try {
        for (const [distance, scores] of [["Dot", [10, 1]], ["Euclid", [0, 9]]] as const) {
          const c = `${run}_${distance}`;
          await a.ensureCollection(c, 2, distance);
          await a.upsert(c, [
            { id: "00000000-0000-8000-8000-000000000001", vector: [1, 0] },
            { id: "00000000-0000-8000-8000-000000000002", vector: [10, 0] },
          ]);
          const hits = await a.search(c, [1, 0], { distance });
          assertEquals(hits.map((h) => h.score), [...scores]);
        }
      } finally {
        await close();
      }
    },
  });

  Deno.test({
    name: `${name}: the piece finds the same through it, by customer and ACL`,
    ...options,
    fn: async () => {
      const [a, close] = await store.open();
      const [db, closeDb] = env("ZENITH_TEST_MONGO") ? await mongo() : [null, async () => {}];
      try {
        if (!db) return;
        // deno-lint-ignore no-explicit-any
        const { vectordb } = (VectorDBTrait as any).create({ traits: { db } });
        vectordb.setAdapter(a);
        const c = `${run}_acl`.slice(0, 60);
        await vectordb.createCollection(c, 2);
        const acl = (who: string) => ({ [who]: { read: true } });
        await vectordb.upsert(c, "1", [1, 0], { n: 1 }, { tenantId: "acme", acl: acl("ana") });
        await vectordb.upsert(c, "2", [1, 0], { n: 2 }, { tenantId: "acme", acl: acl("*") });
        await vectordb.upsert(c, "1", [1, 0], { n: 3 }, { tenantId: "umbrella", acl: acl("*") });
        await vectordb.upsert(c, "4", [1, 0], { n: 4 }, { tenantId: "acme" });
        const seen = async (options: unknown) =>
          (await vectordb.search(c, [1, 0], options))
            .map((h: { metadata: { n: number } }) => h.metadata.n).sort();
        const user = (objectId: string, requestTenant?: string) => ({
          caller: { master: false, user: { objectId, roles: [] }, requestTenant },
        });
        assertEquals(await seen({}), [1, 2, 3, 4]);
        assertEquals(await seen(user("ana", "acme")), [1, 2]);
        assertEquals(await seen(user("bob", "acme")), [2]);
        assertEquals(await seen(user("ana", "umbrella")), [3]);
        assertEquals(await seen(user("ana")), []);
        assertEquals(await vectordb.eraseTenant("acme"), 3);
        assertEquals(await seen({}), [3]);
        await vectordb.dropCollection(c);
      } finally {
        await close();
        await closeDb();
      }
    },
  });
}
