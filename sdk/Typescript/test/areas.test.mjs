// The area clients added for the server's user and public routes: batch, installations, file ACL and URL, jobs,
// search, GraphQL, workspaces, tenants (admin key, licences, usage), views and timeline, collaboration, blog and
// forum, agents. Each test checks the method, path, query, body and credentials sent. Runs on the build: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Zenith,
  ZenithAgents,
  ZenithBatch,
  ZenithBlog,
  ZenithCollaboration,
  ZenithError,
  ZenithFile,
  ZenithForum,
  ZenithGraphQL,
  ZenithInstallation,
  ZenithJobs,
  ZenithSearch,
  ZenithTenantAdmin,
  ZenithViews,
  ZenithWorkspaces,
} from "../dist/index.js";

Zenith.initialize({ appId: "areas-app", serverURL: "http://zenith.invalid" });

function serve(answer = () => ({ body: {} })) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    let body = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    const call = { method: init?.method, path: u.pathname, query: u.search, headers: init?.headers ?? {}, body };
    calls.push(call);
    const a = answer(call);
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status ?? 200, headers: { "content-type": "application/json", ...(a.headers ?? {}) } });
  };
  return calls;
}
const sent = (calls) => calls.map((c) => [c.method, c.path + c.query, c.body]);

test("batch sends Parse's requests and refuses more than 50 before sending", async () => {
  const calls = serve(() => ({ body: [{ success: { objectId: "a" } }, { error: { code: 101, error: "Not found." } }] }));
  const out = await ZenithBatch.run([
    { method: "POST", path: "/classes/Todo", body: { title: "x" } },
    { method: "DELETE", path: "/classes/Todo/zz" },
  ]);
  assert.equal(out[1].error.code, 101);
  assert.deepEqual(calls[0].body, { requests: [{ method: "POST", path: "/classes/Todo", body: { title: "x" } }, { method: "DELETE", path: "/classes/Todo/zz" }] });
  await assert.rejects(() => ZenithBatch.run(Array(51).fill({ method: "GET", path: "/classes/T" })), (e) => e.code === 102);
  assert.equal(calls.length, 1);
});

test("an installation gets its id without crypto.randomUUID (React Native, a page without HTTPS)", async () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
  try {
    Zenith.initialize({ appId: "areas-native", serverURL: "http://zenith.invalid" });
    assert.match(await ZenithInstallation.currentId(), /^[0-9a-f]{32}$/);
  } finally {
    Object.defineProperty(globalThis, "crypto", real);
    Zenith.initialize({ appId: "areas-app", serverURL: "http://zenith.invalid" });
  }
});

test("an installation gets a stable id, sent as Zen-Installation-Id and in the body", async () => {
  const calls = serve(() => ({ body: { objectId: "i1", installationId: "x" } }));
  const id = await ZenithInstallation.currentId();
  assert.match(id, /^[A-Za-z0-9._:-]{1,128}$/);
  assert.equal(await ZenithInstallation.currentId(), id);
  await ZenithInstallation.save({ deviceType: "web", channels: ["news"] });
  await ZenithInstallation.update("i1", { badge: 0 });
  assert.deepEqual(sent(calls), [
    ["POST", "/classes/_Installation", { deviceType: "web", channels: ["news"], installationId: id }],
    ["PUT", "/classes/_Installation/i1", { badge: 0 }],
  ]);
  assert.equal(calls[0].headers["Zen-Installation-Id"], id);
  assert.equal(calls[0].headers["X-Parse-Installation-Id"], id);
});

test("file URL and ACL, and jobs (id from the body or the header)", async () => {
  const calls = serve((c) => (c.path.startsWith("/jobs/")
    ? { body: {}, headers: { "Zen-Job-Status-Id": "js1" } }
    : { body: { url: "http://x/f?sig=1", expiresIn: 60 } }));
  assert.equal((await ZenithFile.signedUrl("a b.png", 60)).expiresIn, 60);
  await ZenithFile.setACL("a.png", { "*": { read: true } });
  assert.deepEqual(await ZenithJobs.run("cleanup", { days: 3 }, { apiKey: "sk_live_jobs" }), { jobStatusId: "js1" });
  await ZenithJobs.status("js1");
  assert.deepEqual(sent(calls), [
    ["GET", "/zen/files/a%20b.png/url?expiresIn=60", undefined],
    ["PUT", "/zen/files/a.png/acl", { ACL: { "*": { read: true } } }],
    ["POST", "/jobs/cleanup", { days: 3 }],
    ["GET", "/classes/_JobStatus/js1", undefined],
  ]);
  assert.equal(calls[2].headers["Authorization"], "Bearer sk_live_jobs");
});

test("search and suggest, and GraphQL errors as a ZenithError", async () => {
  const calls = serve((c) => {
    if (c.path === "/zen/search/suggest") return { body: { suggestions: [{ label: "Ana", type: "Contact", objectId: "c1" }] } };
    if (c.path === "/graphql") return { body: c.body.query.includes("bad") ? { errors: [{ message: "No.", extensions: { code: 119 } }] } : { data: { me: 1 } } };
    return { body: { results: [], total: 0 } };
  });
  await ZenithSearch.search("ana", { types: ["Contact", "Lead"], limit: 5, filter: { and: [{ field: "city", op: "eq", value: "Madrid" }] } });
  assert.equal((await ZenithSearch.suggest("an"))[0].objectId, "c1");
  assert.deepEqual(await ZenithGraphQL.query("{ me }"), { me: 1 });
  await assert.rejects(() => ZenithGraphQL.query("{ bad }"), (e) => e instanceof ZenithError && e.code === 119 && e.data.errors.length === 1);
  const q = new URLSearchParams(calls[0].query);
  assert.equal(q.get("types"), "Contact,Lead");
  assert.deepEqual(JSON.parse(q.get("filter")), { and: [{ field: "city", op: "eq", value: "Madrid" }] });
  assert.equal(calls[1].query, "?q=an");
});

test("workspaces, views and timeline", async () => {
  const calls = serve(() => ({ body: { results: [] } }));
  await ZenithWorkspaces.members("w1");
  await ZenithWorkspaces.invite("w1", "ana@example.com");
  await ZenithWorkspaces.accept("tok");
  await ZenithWorkspaces.updateMember("m1", { role: "admin" });
  await ZenithWorkspaces.removeMember("m1");
  await ZenithViews.list("Deal");
  await ZenithViews.create({ name: "Mine", objectType: "Deal", filters: [{ fieldName: "owner", operator: "eq", value: "me" }] });
  await ZenithViews.timeline("Deal", "d1", { limit: 10 });
  assert.deepEqual(sent(calls), [
    ["GET", "/zen/workspace/w1/members", undefined],
    ["POST", "/zen/workspace/w1/invitations", { email: "ana@example.com", role: "member" }],
    ["POST", "/zen/workspace/invitations/accept", { token: "tok" }],
    ["PUT", "/zen/workspace/members/m1", { role: "admin" }],
    ["DELETE", "/zen/workspace/members/m1", undefined],
    ["GET", "/zen/views?objectType=Deal", undefined],
    ["POST", "/zen/views", { name: "Mine", objectType: "Deal", filters: [{ fieldName: "owner", operator: "eq", value: "me" }] }],
    ["GET", "/zen/timeline/Deal/d1?limit=10", undefined],
  ]);
});

test("tenant administration sends the tenant:admin key, never the session; licences and usage", async () => {
  await Zenith.setSessionTokenAsync("r:owner");
  const calls = serve(() => ({ body: { results: [] } }));
  const acme = new ZenithTenantAdmin("acme", "sk_live_admin");
  await acme.members();
  await acme.invite("ana@example.com", "admin");
  await acme.setRole("u1", "member");
  await acme.removeMember("u1");
  await acme.invitations();
  await acme.revokeInvitation("inv1");
  await acme.keys();
  await acme.createKey({ name: "ci", scopes: ["functions:invoke"] });
  await acme.revokeKey("K1");
  for (const c of calls) {
    assert.equal(c.headers["Authorization"], "Bearer sk_live_admin");
    assert.equal(c.headers["X-Parse-Session-Token"], undefined);
  }
  await ZenithTenantAdmin.licenses("acme");
  await ZenithTenantAdmin.usage({ month: "2026-12", apiKey: "sk_live_analytics" });
  assert.deepEqual(sent(calls).slice(-11).map(([m, p]) => `${m} ${p}`), [
    "GET /t/acme/members",
    "POST /t/acme/members",
    "PUT /t/acme/members/u1",
    "DELETE /t/acme/members/u1",
    "GET /t/acme/invitations",
    "DELETE /t/acme/invitations/inv1",
    "GET /t/acme/keys",
    "POST /t/acme/keys",
    "DELETE /t/acme/keys/K1",
    "GET /t/acme/licenses",
    "GET /metering/usage?month=2026-12",
  ]);
  assert.equal(calls[9].headers["X-Parse-Session-Token"], "r:owner"); // a member's session reads licences
  assert.equal(calls[10].headers["Authorization"], "Bearer sk_live_analytics");
  await Zenith.setSessionTokenAsync(undefined);
});

test("collaboration: comments, notes, attachments (multipart, target in the query) and tasks", async () => {
  const calls = serve(() => ({ body: { results: [] } }));
  await ZenithCollaboration.addComment("Deal", "d1", "hi", [{ objectId: "u2" }]);
  await ZenithCollaboration.addNote("Deal", "d1", { title: "t", isPinned: true });
  await ZenithCollaboration.attach("Deal", "d1", new Blob(["x"], { type: "text/plain" }), "a.txt");
  await ZenithCollaboration.tasks({ status: "todo" });
  await ZenithCollaboration.createTask({ title: "Call", priority: "high" });
  await ZenithCollaboration.updateTask("t1", { status: "done" });
  assert.deepEqual(sent(calls).map(([m, p]) => `${m} ${p}`), [
    "POST /zen/comments",
    "POST /zen/notes",
    "POST /zen/attachments?targetClassName=Deal&targetId=d1",
    "GET /zen/tasks?status=todo",
    "POST /zen/tasks",
    "PUT /zen/tasks/t1",
  ]);
  assert.deepEqual(calls[0].body, { targetClassName: "Deal", targetId: "d1", body: "hi", mentions: [{ objectId: "u2" }] });
  assert.ok(calls[2].body instanceof FormData);
  assert.equal(calls[2].headers["Content-Type"], undefined); // the FormData sets its boundary
});

test("blog, forum and agents", async () => {
  const calls = serve((c) => (c.path.endsWith("/messages") && c.method === "GET" ? { body: { history: [{ role: "user", content: "hi" }] } } : { body: { results: [] } }));
  await ZenithBlog.posts({ tag: "news", limit: 5 });
  await ZenithBlog.post("hello-world");
  await ZenithBlog.vote("BlogPost", "p1", 1);
  await ZenithForum.threads({ categoryId: "c1" });
  await ZenithForum.createThread({ categoryId: "c1", title: "Q" });
  await ZenithForum.reply("th1", { body: { text: "A" }, parentId: "r0" });
  await ZenithForum.acceptReply("r1");
  await ZenithAgents.startSession("helper");
  await ZenithAgents.send("helper", "s1", "hi");
  assert.equal((await ZenithAgents.history("helper", "s1"))[0].content, "hi");
  assert.deepEqual(sent(calls).map(([m, p]) => `${m} ${p}`), [
    "GET /zen/blog/posts?tag=news&limit=5",
    "GET /zen/blog/posts/hello-world",
    "POST /zen/content/vote",
    "GET /zen/forum/threads?categoryId=c1",
    "POST /zen/forum/threads",
    "POST /zen/forum/threads/th1/replies",
    "POST /zen/forum/replies/r1/accept",
    "POST /zen/agents/helper/sessions",
    "POST /zen/agents/helper/sessions/s1/messages",
    "GET /zen/agents/helper/sessions/s1/messages",
  ]);
  assert.deepEqual(calls[2].body, { targetClassName: "BlogPost", targetId: "p1", value: 1 });
  assert.deepEqual(calls[8].body, { input: "hi" });
});

test("a batch with transaction: true says so, and a subquery keeps its limit, skip and order", async () => {
  const { ZenithQuery } = await import("../dist/index.js");
  const calls = serve(() => ({ body: [] }));
  const requests = [{ method: "DELETE", path: "/classes/Todo/a" }];
  await ZenithBatch.run(requests, { transaction: true });
  assert.deepEqual(calls[0].body, { requests, transaction: true });
  const plain = new ZenithQuery("Post").equalTo("open", true);
  const inside = (q) => new ZenithQuery("Comment").matchesQuery("post", q)._where.post.$inQuery;
  assert.deepEqual(inside(plain), { className: "Post", where: { open: true } });
  assert.deepEqual(inside(plain.descending("likes").limit(2)), { className: "Post", where: { open: true }, limit: 2, order: "-likes" });
  assert.deepEqual(new ZenithQuery("Post").containsAllStartingWith("tags", ["a.b"])._where.tags, { $all: [{ $regex: "^\\Qa.b\\E" }] });
});
