// deno-lint-ignore-file no-explicit-any
/**
 * Pointers as the Parse SDKs ask for them (`include=*`, `includeAll`, `excludeKeys`, `keys` inside an included object),
 * the context of an operation from beforeSave to afterSave, and `/batch` with `transaction: true`.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999                                            one server: no transactions
 *   MONGO_TEST_URI=mongodb://127.0.0.1:28000/?replicaSet=rs0&directConnection=true          a replica set: they run
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { type Db, MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { ZenCloud } from "../../src/core/cloud.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";

const ONE = Deno.env.get("ZENITH_TEST_MONGO");
const SET = Deno.env.get("MONGO_TEST_URI");
const ana = { user: { objectId: "u1", roles: [] } };
const ben = { user: { objectId: "u2", roles: [] } };
const master = { master: true };
const PUBLIC = { "*": { read: true }, u1: { read: true, write: true } };
const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });

type Stack = { mdb: Db; db: any; schema: any; crud: any };
async function withStack(uri: string, fn: (s: Stack) => Promise<void>) {
  const client = await new MongoClient(uri).connect();
  const mdb = client.db(`zenith_ptr_${Date.now()}_${Math.floor(Math.random() * 1e6)}`);
  try {
    const adapter = createMongoAdapter(mdb);
    const db = createDb(() => adapter as any);
    const { schema } = (SchemaManagementTrait as any).create({ traits: { db } });
    const { cloud } = (CloudCodeTrait as any).create({ traits: {} });
    const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
    await fn({ mdb, db, schema, crud });
  } finally {
    await mdb.dropDatabase();
    await client.close();
  }
}

const test = (uri: string | undefined, name: string, fn: (s: Stack) => Promise<void>) =>
  Deno.test({
    name,
    ignore: !uri,
    sanitizeResources: false,
    sanitizeOps: false,
    fn: () => withStack(uri!, fn),
  });

/** A class of this test only: Zen.Cloud's triggers are of the process. */
const only = (name: string) => `${name}_${crypto.randomUUID().slice(0, 8)}`;
const code = async (p: () => Promise<unknown>) => ((await assertRejects(p)) as any).code;

test(
  ONE,
  "pointers (mongo): include=*, includeAll, excludeKeys and keys inside an object keep every permission",
  async ({ schema, crud }) => {
    const auth = { requiresAuthentication: true };
    await schema.defineClass("Author", { name: { type: "String" }, email: { type: "String" } }, {
      clp: {
        find: auth,
        get: auth,
        create: auth,
        addField: auth,
        protectedFields: { "*": ["email"] },
      },
    });
    await schema.defineClass("Closed", {}, { clp: { get: {}, create: auth, addField: auth } });
    await schema.defineClass("Post", {});
    const make = (c: string, o: any, who: any = ana) => crud.createObject(c, o, who);
    const ada = await make("Author", { name: "Ada", email: "a@x.test", ACL: PUBLIC });
    const secret = await make("Author", { name: "Secret" }); // only ana's
    const closed = await make("Closed", { v: 1, ACL: PUBLIC }, master);
    const post = await make("Post", {
      title: "t",
      body: "b",
      author: ptr("Author", ada.objectId),
      hidden: ptr("Author", secret.objectId),
      closed: ptr("Closed", closed.objectId),
      editors: [ptr("Author", ada.objectId)],
      ACL: PUBLIC,
    });
    const read = (q: any, who: any = ben) => crud.getObject("Post", post.objectId, q, who);

    for (const q of [{ include: "*" }, { includeAll: "true" }]) {
      const got = await read(q);
      assertEquals([got.author.__type, got.author.name, got.editors[0].name], [
        "Object",
        "Ada",
        "Ada",
      ]);
      assert(!("email" in got.author), "a protected field stays out of the included object");
      assertEquals(got.hidden, ptr("Author", secret.objectId), "its ACL refuses: still a pointer");
      assertEquals(got.closed, ptr("Closed", closed.objectId), "its CLP refuses: still a pointer");
      const list = await crud.listClass("Post", q, ben);
      assertEquals(list.results, [got]);
    }
    assertEquals((await read({ include: "*" }, ana)).hidden.name, "Secret");

    const named = await read({ include: "author", keys: "title,author.name" });
    assertEquals([named.title, named.author.name, "body" in named, "editors" in named], [
      "t",
      "Ada",
      false,
      false,
    ]);
    const asked = await read({ include: "author", keys: "author.email" });
    assert(!("email" in asked.author), "naming a protected field does not show it");

    const without = await read({ include: "author", excludeKeys: "body,author.name,objectId" });
    assertEquals([without.title, "body" in without, "name" in without.author], ["t", false, false]);
    assertEquals(without.objectId, post.objectId, "what identifies an object is never left out");
  },
);

test(
  ONE,
  "pointers (mongo): a whole object saved where a pointer goes is stored as its pointer",
  async ({ mdb, schema, crud }) => {
    await schema.defineClass("Author", {});
    await schema.defineClass("Post", { author: { type: "Pointer", targetClass: "Author" } });
    const ada = await crud.createObject("Author", { name: "Ada", ACL: PUBLIC }, ana);
    const whole = { __type: "Object", className: "Author", objectId: ada.objectId, name: "Forged" };
    const post = await crud.createObject(
      "Post",
      { author: whole, list: [whole], ACL: PUBLIC },
      ana,
    );
    assertEquals([post.author, post.list], [ptr("Author", ada.objectId), [
      ptr("Author", ada.objectId),
    ]]);
    const raw = await mdb.collection("Post").findOne({});
    assert(!JSON.stringify(raw).includes("Forged"));
    // The declared class is checked; a field nobody declared takes a pointer to any class (docs: 16, "Lo que cambia").
    const other = { ...whole, className: "Other" };
    assertEquals(await code(() => crud.createObject("Post", { author: other }, ana)), 111);
    await crud.createObject("Post", { free: ptr("Author", "a") }, ana);
    await crud.createObject("Post", { free: ptr("Other", "b") }, ana);
  },
);

test(
  ONE,
  "context (mongo): what beforeSave sets reaches afterSave, also for a delete and inside /batch",
  async ({ schema, crud }) => {
    const cls = only("Ctx");
    await schema.defineClass(cls, {});
    const seen: unknown[] = [];
    ZenCloud.beforeSave(cls, (r) => {
      r.context.n = r.object.n;
    });
    ZenCloud.afterSave(cls, (r) => void seen.push({ ...r.context }));
    ZenCloud.beforeDelete(cls, (r) => {
      r.context.gone = r.ip;
    });
    ZenCloud.afterDelete(cls, (r) => void seen.push({ ...r.context }));
    const one = await crud.createObject(cls, { n: 1 }, master);
    await crud.batch([
      { method: "POST", path: `/classes/${cls}`, body: { n: 2 } },
      { method: "DELETE", path: `/classes/${cls}/${one.objectId}` },
    ], { appId: "a", masterKey: true });
    assertEquals(seen, [{ n: 1 }, { n: 2 }, { gone: undefined }]);
  },
);

test(
  ONE,
  "batch (mongo): a transaction on one server is refused with 108, with nothing written",
  async ({ mdb, schema, crud }) => {
    await schema.defineClass("T", {});
    const ops = [{ method: "POST", path: "/classes/T", body: { a: 1 } }];
    assertEquals(await code(() => crud.batch(ops, { appId: "a", masterKey: true }, true)), 108);
    assertEquals(await mdb.collection("T").countDocuments(), 0);
  },
);

test(
  SET,
  "batch (replica set): a transaction stores everything or nothing, and tells nobody of what it undid",
  async ({ mdb, schema, crud }) => {
    const cls = only("Tx");
    await schema.defineClass(cls, { n: { type: "Number" } });
    const after: unknown[] = [];
    ZenCloud.afterSave(cls, async (r) => {
      // It is stored by then: another connection sees it.
      after.push([
        r.object.n,
        await mdb.collection(cls).countDocuments({ n: r.object.n as number }),
      ]);
    });
    const run = (ops: any[]) => crud.batch(ops, { appId: "a", masterKey: true }, true);
    const add = (body: any) => ({ method: "POST", path: `/classes/${cls}`, body });

    const ok = await run([add({ n: 1 }), add({ n: 2 })]);
    assertEquals(ok.map((r: any) => r.success.n), [1, 2]);
    assertEquals(after, [[1, 1], [2, 1]]);

    assertEquals(await code(() => run([add({ n: 3 }), add({ n: "bad" })])), 111);
    const id = ok[0].success.objectId;
    assertEquals(
      await code(() =>
        run([
          { method: "PUT", path: `/classes/${cls}/${id}`, body: { n: 9 } },
          { method: "DELETE", path: `/classes/${cls}/6750c0ffee0000000000abcd` },
        ])
      ),
      101,
    );
    assertEquals((await mdb.collection(cls).find().toArray()).map((r) => r.n).sort(), [1, 2]);
    assertEquals(after.length, 2, "no afterSave for writes that were undone");

    // Without `transaction` each operation still stands on its own.
    const loose = await crud.batch([add({ n: 4 }), add({ n: "bad" })], {
      appId: "a",
      masterKey: true,
    });
    assertEquals([loose[0].success.n, loose[1].error.code], [4, 111]);
  },
);

test(
  SET,
  "batch (replica set): transactions that write the same object run again instead of losing one",
  async ({ mdb, schema, crud }) => {
    await schema.defineClass("Counter", { n: { type: "Number" } });
    const c = await crud.createObject("Counter", { n: 0 }, master);
    await schema.defineClass("Mark", {});
    await crud.createObject("Mark", { first: true }, master);
    const once = () =>
      crud.batch(
        [
          {
            method: "PUT",
            path: `/classes/Counter/${c.objectId}`,
            body: { n: { __op: "Increment", amount: 1 } },
          },
          { method: "POST", path: "/classes/Mark", body: {} },
        ],
        { appId: "a", masterKey: true },
        true,
      );
    const out = await Promise.allSettled([once(), once(), once()]);
    const done = out.filter((r) => r.status === "fulfilled").length;
    for (const r of out) if (r.status === "rejected") assertEquals(r.reason.code, 650);
    assert(done >= 1);
    assertEquals((await mdb.collection("Counter").findOne({}))!.n, done);
    assertEquals(await mdb.collection("Mark").countDocuments(), done + 1);
  },
);
