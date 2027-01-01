/**
 * Parse Relations, `$relatedTo`, dotted `include`, counts and Dates in the REST CRUD, over the in-memory query db.
 * Relations live in `_Join:<key>:<Class>` (owningId, relatedId); the caller only adds objects it may read, and
 * `$relatedTo` only resolves through an owner it may read.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { clientFields, clientWhere, includeList } from "../../src/traits/rest/crud.guard.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { cloudStub, queryDb, schemaOf } from "./_query_db.ts";

type Doc = Record<string, any>;
const ana = { user: { objectId: "u1", roles: [] } };
const ben = { user: { objectId: "u2", roles: [] } };
const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });
const mine = (id: string) => ({ [id]: { r: true, w: true } });

function setup(extra: Record<string, Doc[]> = {}) {
  const db: any = queryDb({
    Post: [{ objectId: "p1", title: "public" }, {
      objectId: "p2",
      title: "ana's",
      ACL: mine("u1"),
    }],
    Comment: [
      { objectId: "c1", text: "public" },
      { objectId: "c2", text: "ana's", ACL: mine("u1") },
      { objectId: "c3", text: "ben's", ACL: mine("u2") },
    ],
    Author: [{ objectId: "a1", name: "Ana" }, { objectId: "a2", name: "hidden", ACL: mine("u2") }],
    ...extra,
  });
  const schema = schemaOf({
    Post: { fields: {} },
    Comment: { fields: {} },
    Author: { fields: {} },
    Tagged: { fields: { tags: { type: "Relation", targetClass: "Comment" } } },
    Liked: { fields: { likes: { type: "Relation", targetClass: "_User" } } },
  });
  const { crud } = (RestCrudTrait as any).create({
    traits: { db, schema, cloud: cloudStub() },
  });
  return { crud, db };
}

const ids = (r: { results: Doc[] }) => r.results.map((x) => x.objectId).sort();
const code = async (p: Promise<unknown>) =>
  (await assertRejects(() => p as Promise<unknown>, ZenithError) as ZenithError).code;

Deno.test("AddRelation and RemoveRelation keep _Join:<key>:<Class>; the field shows as a Relation", async () => {
  const { crud, db } = setup();
  const out = await crud.updateObject("Post", "p1", {
    likes: { __op: "AddRelation", objects: [ptr("Comment", "c1"), ptr("Comment", "c2")] },
  }, ana);
  assertEquals(out.likes, { __type: "Relation", className: "Comment" });
  assertEquals(
    db.rows["_Join:likes:Post"].map((r: Doc) => r.relatedId).sort(),
    ["c1", "c2"],
  );
  // Adding again does not duplicate; Batch (as the JS SDK sends add + remove) applies both.
  await crud.updateObject("Post", "p1", {
    likes: {
      __op: "Batch",
      ops: [
        { __op: "AddRelation", objects: [ptr("Comment", "c1")] },
        { __op: "RemoveRelation", objects: [ptr("Comment", "c2")] },
      ],
    },
  }, ana);
  assertEquals(db.rows["_Join:likes:Post"].map((r: Doc) => r.relatedId), ["c1"]);
  assertEquals((await crud.getObject("Post", "p1", {}, ana)).likes.className, "Comment");
});

Deno.test("a relation holds one class (111) and only objects the caller may read (101)", async () => {
  const { crud, db } = setup();
  await crud.updateObject("Post", "p1", {
    likes: { __op: "AddRelation", objects: [ptr("Comment", "c1")] },
  }, ana);
  assertEquals(
    await code(crud.updateObject("Post", "p1", {
      likes: { __op: "AddRelation", objects: [ptr("Author", "a1")] },
    }, ana)),
    111,
  );
  // ben cannot read c2: adding it answers as if it did not exist, and nothing is written.
  assertEquals(
    await code(crud.updateObject("Post", "p1", {
      likes: { __op: "AddRelation", objects: [ptr("Comment", "c2")] },
    }, ben)),
    101,
  );
  assertEquals(db.rows["_Join:likes:Post"].length, 1);
  // The schema's targetClass decides too.
  await db.create("Tagged", { objectId: "t1" });
  const t1 = db.rows.Tagged[0].objectId;
  assertEquals(
    await code(crud.updateObject("Tagged", t1, {
      tags: { __op: "AddRelation", objects: [ptr("Post", "p1")] },
    }, ana)),
    111,
  );
  // A field holding something else is not a Relation.
  assertEquals(
    await code(crud.updateObject("Post", "p1", {
      title: { __op: "AddRelation", objects: [ptr("Comment", "c1")] },
    }, ana)),
    111,
  );
});

Deno.test("AddRelation on create: the join rows get the new objectId", async () => {
  const { crud, db } = setup();
  const created = await crud.createObject("Post", {
    title: "new",
    likes: { __op: "AddRelation", objects: [ptr("Comment", "c1")] },
  }, ana);
  assertEquals(db.rows["_Join:likes:Post"], [
    {
      owningId: created.objectId,
      relatedId: "c1",
      objectId: db.rows["_Join:likes:Post"][0].objectId,
    },
  ]);
});

Deno.test("$relatedTo: the members the caller may read, through an owner it may read", async () => {
  const { crud } = setup();
  await crud.updateObject("Post", "p1", {
    likes: { __op: "AddRelation", objects: [ptr("Comment", "c1"), ptr("Comment", "c3")] },
  }, ben);
  const q = (owner: string) => ({
    where: { $relatedTo: { object: ptr("Post", owner), key: "likes" } },
  });
  assertEquals(ids(await crud.listClass("Comment", q("p1"), ben)), ["c1", "c3"]);
  assertEquals(ids(await crud.listClass("Comment", q("p1"), ana)), ["c1"], "c3 is ben's");
  // p2 is ana's: ben cannot use it as an owner, whether it exists or not.
  assertEquals(await code(crud.listClass("Comment", q("p2"), ben)), 101);
  assertEquals(await code(crud.listClass("Comment", q("nope"), ben)), 101);
  // Count goes through the same filter.
  assertEquals(
    (await crud.listClass("Comment", { ...q("p1"), count: "1", limit: "0" }, ana)).count,
    1,
  );
});

Deno.test("a Relation is queried by its members, only those the caller may read", async () => {
  const { crud } = setup({
    Tagged: ["t1", "t2", "t3"].map((objectId) => ({ objectId })),
    "_Join:tags:Tagged": [
      { objectId: "j1", owningId: "t1", relatedId: "c1" },
      { objectId: "j2", owningId: "t2", relatedId: "c2" },
      { objectId: "j3", owningId: "t2", relatedId: "c3" },
    ],
  });
  const find = async (tags: unknown, who: unknown = ana) =>
    ids(await crud.listClass("Tagged", { where: { tags } }, who));
  const [c1, c2, c3] = ["c1", "c2", "c3"].map((id) => ptr("Comment", id));
  assertEquals(await find(c1), ["t1"]);
  assertEquals(await find(c2), ["t2"]);
  assertEquals(await find(c3), [], "ben's comment: as if it did not exist");
  assertEquals(await find(ptr("Comment", "none")), []);
  assertEquals(await find({ $in: [c1, c2] }), ["t1", "t2"]);
  assertEquals(await find({ $ne: c1 }), ["t2", "t3"]);
  assertEquals(await find({ $nin: [c1, c2] }), ["t3"]);
  assertEquals(await find(c3, ben), ["t2"]);
  assertEquals(await find(c3, { master: true }), ["t2"]);
  assertEquals(
    ids(await crud.listClass("Tagged", { where: { $or: [{ tags: c1 }, { tags: c2 }] } }, ana)),
    ["t1", "t2"],
  );
});

Deno.test("a Relation of users: a signed-in user only asks about itself", async () => {
  const { crud } = setup({
    Liked: [{ objectId: "l1" }, { objectId: "l2" }],
    "_Join:likes:Liked": [
      { objectId: "j1", owningId: "l1", relatedId: "u1" },
      { objectId: "j2", owningId: "l2", relatedId: "u2" },
    ],
  });
  const find = async (id: string, who: unknown) =>
    ids(await crud.listClass("Liked", { where: { likes: ptr("_User", id) } }, who));
  assertEquals(await find("u1", ana), ["l1"]);
  assertEquals(await find("u2", ana), []);
  assertEquals(await find("u2", { master: true }), ["l2"]);
});

Deno.test("$relatedTo and relation ops are validated in shape", () => {
  for (
    const bad of [
      { $relatedTo: { object: ptr("Post", "p1") } },
      { $relatedTo: { object: { className: "Post" }, key: "likes" } },
      { $relatedTo: { object: ptr("Post", "p1"), key: "likes", extra: 1 } },
    ]
  ) {
    let threw = false;
    try {
      clientWhere(bad);
    } catch (_e) {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
});

Deno.test("include: dotted paths expand inside included objects; unreadable ones stay pointers", async () => {
  const db: any = queryDb({
    Book: [{
      objectId: "b1",
      post: ptr("Post", "p1"),
      posts: [ptr("Post", "p1"), ptr("Post", "p2")],
    }],
    Post: [
      { objectId: "p1", title: "public", author: ptr("Author", "a1") },
      { objectId: "p2", title: "ana's", ACL: mine("u1"), author: ptr("Author", "a2") },
    ],
    Author: [{ objectId: "a1", name: "Ana" }, { objectId: "a2", name: "hidden", ACL: mine("u2") }],
  });
  const schema = schemaOf({ Book: {}, Post: {}, Author: {} });
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud: cloudStub() } });

  const [book] = (await crud.listClass("Book", { include: "post.author,posts" }, ben)).results;
  assertEquals(book.post.__type, "Object");
  assertEquals(book.post.author.name, "Ana");
  assertEquals(book.posts[0].title, "public");
  assertEquals(book.posts[1], ptr("Post", "p2"), "ben cannot read p2");

  const asAna = await crud.getObject("Book", "b1", { include: "posts.author" }, ana);
  assertEquals(asAna.posts[1].title, "ana's");
  assertEquals(asAna.posts[1].author, ptr("Author", "a2"), "a2 is ben's");
  assertEquals(asAna.post, ptr("Post", "p1"), "post was not included");
});

Deno.test("include: parents first, bounded", () => {
  assertEquals(includeList("a.b.c,d"), ["a", "d", "a.b", "a.b.c"]);
  let threw = false;
  try {
    includeList(Array.from({ length: 21 }, (_, i) => `f${i}`).join(","));
  } catch (_e) {
    threw = true;
  }
  assert(threw);
});

Deno.test("count: asked to the database when the adapter counts", async () => {
  const { crud, db } = setup();
  let counted: Doc | null = null;
  db.count = async (c: string, where: Doc) => {
    counted = { c, where };
    return 42;
  };
  const r = await crud.listClass("Comment", { count: "1", limit: "0" }, ana);
  assertEquals(r.count, 42);
  assertEquals(r.results, []);
  assert(JSON.stringify(counted).includes("ACL"), "the count carries the read ACL");
});

Deno.test("Dates: a malformed {__type: Date} is refused in writes and queries (111)", () => {
  for (
    const f of [
      () => clientFields({ due: { __type: "Date", iso: "tomorrow" } }),
      () => clientWhere({ due: { $lt: { __type: "Date" } } }),
    ]
  ) {
    let c = 0;
    try {
      f();
    } catch (e) {
      c = (e as ZenithError).code;
    }
    assertEquals(c, 111);
  }
  clientWhere({ due: { $lt: { __type: "Date", iso: "2026-01-01T00:00:00.000Z" } } });
});

Deno.test("AddRelation of _User: the same answer whether the user exists, is hidden or is missing", async () => {
  const { crud, db } = setup({
    _User: [
      { objectId: "u1", username: "ana", ACL: mine("u1") },
      { objectId: "u2", username: "ben", ACL: { "*": { r: true }, u2: { w: true } } },
    ],
  });
  // A public profile, a hidden one and an id nobody has: none of them is looked up, all are accepted, as in Parse.
  for (const id of ["u2", "u1", "nobody"]) {
    await crud.updateObject("Post", "p1", {
      members: { __op: "AddRelation", objects: [ptr("_User", id)] },
    }, ben);
  }
  assertEquals(
    db.rows["_Join:members:Post"].map((r: Doc) => r.relatedId).sort(),
    ["nobody", "u1", "u2"],
  );
  // Listing users stays master, so the relation reveals no profile; the master key still gets 101 for a missing id.
  assertEquals(await code(crud.listClass("_User", {}, ben)), 119);
  assertEquals(
    await code(crud.updateObject("Post", "p1", {
      members: { __op: "AddRelation", objects: [ptr("_User", "ghost")] },
    }, { master: true })),
    101,
  );
});

Deno.test("$relatedTo: a relation protected from the caller is refused (119)", async () => {
  const db = queryDb({ Post: [{ objectId: "p1" }], Comment: [{ objectId: "c1" }] });
  const schema = schemaOf({
    Post: {
      clp: { get: { "*": true }, update: { "*": true }, protectedFields: { "*": ["likes"] } },
      fields: { likes: { type: "Relation", targetClass: "Comment" } },
    },
    Comment: { fields: {} },
  });
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud: cloudStub() } });
  await crud.updateObject("Post", "p1", {
    likes: { __op: "AddRelation", objects: [ptr("Comment", "c1")] },
  }, { master: true });
  const q = { where: { $relatedTo: { object: ptr("Post", "p1"), key: "likes" } } };
  assertEquals(await code(crud.listClass("Comment", q, ana)), 119);
  assertEquals(ids(await crud.listClass("Comment", q, { master: true })), ["c1"]);
});
