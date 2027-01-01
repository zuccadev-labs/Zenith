/**
 * Blog and forum open to users: published posts are read by every user and drafts by their author only; the
 * server sets the author; writes are allowlisted; authors edit and delete their own content; moderation
 * (categories, premium, pinning, closing) stays with the master key; votes only reach readable content.
 */
import { assert, assertEquals } from "@std/assert";
import { BlogForumTrait } from "../../src/traits/blogforum/blogforum.trait.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

function setup() {
  const db = memDb();
  const b = (BlogForumTrait as any).create({ traits: { db } });
  return { db, call: routerFor(b.blogforum_routes) };
}

Deno.test("blog: drafts are the author's, published posts everyone's, the author is the server's", async () => {
  const { call, db } = setup();
  const draft = await call(user("u1"), "POST", "/zen/blog/posts", { title: "Draft one" });
  assertEquals(draft.status, 201);
  assertEquals(draft.body.author.objectId, "u1");
  assertEquals(draft.body.slug, "draft-one");
  const pub = await call(user("u1"), "POST", "/zen/blog/posts", {
    title: "Live",
    status: "published",
    body: { t: 1 },
  });
  assert(pub.body.publishedAt);

  // Forged or moderation fields are refused for users.
  for (
    const extra of [
      { author: { __type: "Pointer", className: "_User", objectId: "u2" } },
      { viewCount: 1000 },
      { isPremium: true },
      { coverImage: "javascript:alert(1)" },
      { slug: "Not A Slug" },
    ]
  ) {
    assertEquals(
      (await call(user("u1"), "POST", "/zen/blog/posts", { title: "x", ...extra })).status,
      400,
    );
  }
  // A slug is unique: nobody takes over another post's URL.
  assertEquals(
    (await call(user("u2"), "POST", "/zen/blog/posts", { title: "Live" })).status,
    409,
  );

  const u2list = await call(user("u2"), "GET", "/zen/blog/posts");
  assertEquals(u2list.body.results.map((p: any) => p.title), ["Live"]);
  assertEquals((await call(user("u1"), "GET", "/zen/blog/posts")).body.results.length, 2);
  assertEquals((await call(user("u2"), "GET", "/zen/blog/posts/draft-one")).status, 404);
  assertEquals((await call(user("u1"), "GET", "/zen/blog/posts/draft-one")).status, 200);

  // Only the author edits and deletes; a draft of someone else is a 404, a published post a 403.
  const d = draft.body.objectId, p = pub.body.objectId;
  assertEquals((await call(user("u2"), "PUT", `/zen/blog/posts/${d}`, { title: "x" })).status, 404);
  assertEquals((await call(user("u2"), "PUT", `/zen/blog/posts/${p}`, { title: "x" })).status, 403);
  assertEquals((await call(user("u2"), "DELETE", `/zen/blog/posts/${p}`)).status, 403);
  const edited = await call(user("u1"), "PUT", `/zen/blog/posts/${d}`, { status: "published" });
  assert(edited.body.publishedAt);
  assertEquals((await call(user("u1"), "DELETE", `/zen/blog/posts/${d}`)).status, 204);

  // Premium is set by the master key; a premium post is listed without its body for other users.
  await call(master, "PUT", `/zen/blog/posts/${p}`, { isPremium: true });
  const seen = await call(user("u2"), "GET", "/zen/blog/posts/live");
  assertEquals(seen.body.body, undefined);
  assertEquals(seen.body.locked, true);
  assertEquals((await call(user("u1"), "GET", "/zen/blog/posts/live")).body.body, { t: 1 });
  assertEquals(db.rows.BlogPost.length, 1);
});

Deno.test("forum: private categories are the master key's; authors edit their threads and replies; moderation stays master", async () => {
  const { call, db } = setup();
  assertEquals(
    (await call(user("u1"), "POST", "/zen/forum/categories", { name: "General" })).status,
    403,
  );
  const cat = (await call(master, "POST", "/zen/forum/categories", { name: "General" })).body;
  const hidden = (await call(master, "POST", "/zen/forum/categories", {
    name: "Staff",
    isPrivate: true,
  })).body;
  assertEquals(
    (await call(user("u1"), "GET", "/zen/forum/categories")).body.results.map((c: any) => c.name),
    ["General"],
  );
  assertEquals(
    (await call(user("u1"), "POST", "/zen/forum/threads", {
      title: "x",
      categoryId: hidden.objectId,
    }))
      .status,
    404,
  );
  await call(master, "POST", "/zen/forum/threads", { title: "staff", categoryId: hidden.objectId });

  // The author is the server's; status and pinning are moderation.
  assertEquals(
    (await call(user("u1"), "POST", "/zen/forum/threads", {
      title: "q",
      categoryId: cat.objectId,
      isPinned: true,
    })).status,
    400,
  );
  const thread = (await call(user("u1"), "POST", "/zen/forum/threads", {
    title: "Question",
    categoryId: cat.objectId,
  })).body;
  assertEquals(thread.author.objectId, "u1");
  assertEquals(
    (await call(user("u2"), "GET", "/zen/forum/threads")).body.results.map((t: any) => t.title),
    ["Question"],
  );

  const reply = (await call(user("u2"), "POST", `/zen/forum/threads/${thread.objectId}/replies`, {
    body: { text: "answer" },
  })).body;
  assertEquals(reply.author.objectId, "u2");
  const got = await call(user("u3"), "GET", `/zen/forum/threads/${thread.objectId}`);
  assertEquals(got.body.replies.length, 1);

  // Only the author edits; only the thread's author accepts.
  assertEquals(
    (await call(user("u1"), "PUT", `/zen/forum/replies/${reply.objectId}`, { body: {} })).status,
    403,
  );
  assertEquals(
    (await call(user("u2"), "PUT", `/zen/forum/threads/${thread.objectId}`, { title: "x" })).status,
    403,
  );
  assertEquals(
    (await call(user("u1"), "PUT", `/zen/forum/threads/${thread.objectId}`, { status: "closed" }))
      .status,
    400,
  );
  assertEquals(
    (await call(user("u2"), "POST", `/zen/forum/replies/${reply.objectId}/accept`)).status,
    403,
  );
  assertEquals(
    (await call(user("u1"), "POST", `/zen/forum/replies/${reply.objectId}/accept`)).status,
    200,
  );
  assertEquals(
    db.rows.ForumThread.find((t: any) => t.objectId === thread.objectId)?.status,
    "solved",
  );

  // Closed by a moderator: no more replies from users.
  await call(master, "PUT", `/zen/forum/threads/${thread.objectId}`, { status: "closed" });
  assertEquals(
    (await call(user("u3"), "POST", `/zen/forum/threads/${thread.objectId}/replies`, { body: {} }))
      .status,
    403,
  );
  assertEquals(
    (await call(user("u2"), "DELETE", `/zen/forum/replies/${reply.objectId}`)).status,
    204,
  );
  assertEquals(
    (await call(user("u1"), "DELETE", `/zen/forum/threads/${thread.objectId}`)).status,
    204,
  );
});

Deno.test("votes: readable targets of the three content classes only, one per user", async () => {
  const { call, db } = setup();
  const draft = (await call(user("u1"), "POST", "/zen/blog/posts", { title: "d" })).body;
  const pub = (await call(user("u1"), "POST", "/zen/blog/posts", {
    title: "p",
    status: "published",
  })).body;
  await db.create("_User", { objectId: "victim" });
  // Any other class was writable before (voteCount on any object).
  assertEquals(
    (await call(user("u2"), "POST", "/zen/content/vote", {
      targetClassName: "_User",
      targetId: "victim",
      value: 1,
    })).status,
    400,
  );
  assertEquals(
    (await call(user("u2"), "POST", "/zen/content/vote", {
      targetClassName: "BlogPost",
      targetId: draft.objectId,
      value: 1,
    })).status,
    404,
  );
  assertEquals(
    (await call(user("u2"), "POST", "/zen/content/vote", {
      targetClassName: "BlogPost",
      targetId: pub.objectId,
      value: 5,
    })).status,
    400,
  );
  for (const v of [1, 1, -1]) {
    await call(user("u2"), "POST", "/zen/content/vote", {
      targetClassName: "BlogPost",
      targetId: pub.objectId,
      value: v,
    });
  }
  const r = await call(user("u3"), "POST", "/zen/content/vote", {
    targetClassName: "BlogPost",
    targetId: pub.objectId,
    value: 1,
  });
  assertEquals(r.body.voteCount, 0);
});

Deno.test("blog and forum: anonymous callers and API keys without a session are refused", async () => {
  const { call } = setup();
  assertEquals((await call(anon, "GET", "/zen/blog/posts")).status, 401);
  assertEquals((await call(keyOnly, "GET", "/zen/forum/threads")).status, 403);
  assertEquals((await call(master, "GET", "/zen/blog/posts")).status, 200);
});

async function thread(t: ReturnType<typeof setup>) {
  const cat = (await t.call(master, "POST", "/zen/forum/categories", { name: "General" })).body;
  const { body } = await t.call(user("u1"), "POST", "/zen/forum/threads", {
    title: "T",
    categoryId: cat.objectId,
  });
  const path = `/zen/forum/threads/${body.objectId}`;
  const reply = async () =>
    (await t.call(user("u2"), "POST", `${path}/replies`, { body: { t: 1 } })).body.objectId;
  return { id: body.objectId, path, reply };
}

Deno.test("forum: a closed thread stays closed when its answer is accepted or deleted", async () => {
  const t = setup();
  const { id, path, reply } = await thread(t);
  const [a, b] = [await reply(), await reply()];
  const accept = (r: string) => t.call(user("u1"), "POST", `/zen/forum/replies/${r}/accept`);
  const status = async () => (await t.db.read("ForumThread", id))!.status;

  await accept(a);
  assertEquals(await status(), "solved");
  await t.call(user("u2"), "DELETE", `/zen/forum/replies/${a}`);
  assertEquals(await status(), "open");

  await t.call(master, "PUT", path, { status: "closed" });
  await accept(b);
  assertEquals(await status(), "closed");
  assertEquals((await t.db.read("ForumThread", id))!.solvedReply.objectId, b);
  await t.call(user("u2"), "DELETE", `/zen/forum/replies/${b}`);
  assertEquals([await status(), (await t.db.read("ForumThread", id))!.solvedReply], [
    "closed",
    null,
  ]);
});

Deno.test("forum: the replies of a thread come in pages", async () => {
  const t = setup();
  const { path, reply } = await thread(t);
  const ids = [await reply(), await reply(), await reply()];
  const page = async (q: string) =>
    (await t.call(user("u2"), "GET", path + q)).body.replies.map((r: any) => r.objectId);
  assertEquals(await page(""), ids);
  assertEquals(await page("?limit=1&skip=1"), [ids[1]]);
});

Deno.test("votes: many at once count once per user", async () => {
  const t = setup();
  const { id } = await thread(t);
  const vote = (who: string, value: number) =>
    t.call(user(who), "POST", "/zen/content/vote", {
      targetClassName: "ForumThread",
      targetId: id,
      value,
    });
  const count = async () => (await t.db.read("ForumThread", id))!.voteCount;
  await Promise.all([vote("u1", 1), vote("u1", 1), vote("u2", 1), vote("u3", 1)]);
  assertEquals([t.db.rows.ContentVote.length, await count()], [3, 3]);
  await Promise.all([vote("u1", -1), vote("u1", -1)]);
  assertEquals([t.db.rows.ContentVote.length, await count()], [3, 1]);
  assertEquals((await vote("u1", 1)).body.voteCount, 3);
});
