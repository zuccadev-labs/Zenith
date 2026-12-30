// Pointers without writing their JSON: an object goes as its Pointer, and a Pointer that was read gives its object.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Zenith, ZenithObject, ZenithQuery } from "../dist/index.js";

Zenith.initialize({ appId: "pointers-app", serverURL: "http://zenith.invalid" });

const pointer = (className, objectId) => ({ __type: "Pointer", className, objectId });
function serve(body = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: new URL(String(url)), body: init?.body ? JSON.parse(init.body) : undefined });
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  };
  return calls;
}

test("an object, or one that include() brought, is saved as its Pointer", async () => {
  const calls = serve({ objectId: "p1" });
  const author = ZenithObject.createWithoutData("Author", "a1");
  author.set("name", "Ada");
  const included = { __type: "Object", className: "Author", objectId: "a2", name: "Eva" };
  const post = new ZenithObject("Post", { editor: author });
  await post.set("author", author).set("readers", [author, included, "x"]).save();
  assert.deepEqual(calls[0].body, {
    editor: pointer("Author", "a1"),
    author: pointer("Author", "a1"),
    readers: [pointer("Author", "a1"), pointer("Author", "a2"), "x"],
  });
  await post.addUnique("readers", [author]).set("author", included).save();
  assert.deepEqual(calls[1].body, {
    readers: { __op: "AddUnique", objects: [pointer("Author", "a1")] },
    author: pointer("Author", "a2"),
  });
  await assert.rejects(() => new ZenithObject("Post").set("author", new ZenithObject("Author")).save(), (e) => e.code === 104);
  assert.equal(calls.length, 2, "an unsaved object has no Pointer: nothing is sent");
});

test("getObject gives the object of a Pointer, ready to fetch, or whole when the query brought it", async () => {
  const post = ZenithObject.fromJSON({
    className: "Post",
    objectId: "p1",
    title: "x",
    author: pointer("Author", "a1"),
    editor: { __type: "Object", className: "Author", objectId: "a2", name: "Eva" },
  });
  const calls = serve({ objectId: "a1", name: "Ada" });
  const author = await post.getObject("author").fetch();
  assert.equal(calls[0].url.pathname, "/classes/Author/a1");
  assert.equal(author.get("name"), "Ada");
  assert.equal(post.getObject("editor").get("name"), "Eva");
  assert.equal(post.getObject("title"), undefined);
  assert.equal(post.getObject("nothing"), undefined);
});

test("includeAll and exclude reach find and get, and conditions take objects", async () => {
  const calls = serve({ results: [] });
  const author = ZenithObject.createWithoutData("Author", "a1");
  await new ZenithQuery("Post").containedIn("author", [author]).notEqualTo("editor", author).includeAll().exclude("author.email,body").find();
  const q = calls[0].url.searchParams;
  assert.equal(q.get("include"), "*");
  assert.equal(q.get("excludeKeys"), "author.email,body");
  assert.deepEqual(JSON.parse(q.get("where")), { author: { $in: [pointer("Author", "a1")] }, editor: { $ne: pointer("Author", "a1") } });
  await new ZenithQuery("Post").select(["title"]).exclude(["body"]).get("p1");
  assert.equal(calls[1].url.search, "?keys=title&excludeKeys=body");
});
