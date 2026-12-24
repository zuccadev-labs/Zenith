/**
 * Premium posts: the body goes to the author, the master key and entitled users (a grant in force, or an active
 * subscription in billing's mirror). Private forum categories: members (the category's list, or the active
 * members of its workspace) read and post; everyone else gets a 404; the list is managed by the master key and
 * the workspace's admins. Billing mirrors subscriptions in `_BillingSubscription`.
 */
import { assertEquals } from "@std/assert";
import { BlogForumTrait } from "../../src/traits/blogforum/blogforum.trait.ts";
import { BillingTrait, subscriptionRecord } from "../../src/traits/billing/billing.trait.ts";
import { master, memDb, routerFor, user } from "./_route_harness.ts";
import { fakeDb } from "./_fake_db.ts";

function setup(billing?: unknown) {
  const db = memDb();
  const b = (BlogForumTrait as any).create({ traits: { db, ...(billing ? { billing } : {}) } });
  return { db, blog: b.blog, call: routerFor(b.blogforum_routes) };
}

async function premiumPost(call: ReturnType<typeof routerFor>) {
  const p = await call(user("author"), "POST", "/zen/blog/posts", {
    title: "Deep dive",
    status: "published",
    body: { t: "secret" },
    bodyText: "secret",
  });
  await call(master, "PUT", `/zen/blog/posts/${p.body.objectId}`, { isPremium: true });
  return p.body.objectId as string;
}

Deno.test("premium: a grant in force entitles; expired or revoked grants do not; grants are master-only", async () => {
  const { call } = setup();
  await premiumPost(call);
  const read = async (u: string) => (await call(user(u), "GET", "/zen/blog/posts/deep-dive")).body;

  assertEquals((await read("u2")).locked, true);
  assertEquals((await read("author")).body, { t: "secret" });

  assertEquals((await call(user("u2"), "PUT", "/zen/blog/premium/grants/u2", {})).status, 403);
  assertEquals((await call(user("u2"), "GET", "/zen/blog/premium/grants")).status, 403);

  assertEquals(
    (await call(master, "PUT", "/zen/blog/premium/grants/u2", { note: "gift" })).status,
    200,
  );
  const full = await read("u2");
  assertEquals(full.body, { t: "secret" });
  assertEquals(full.locked, undefined);
  const listed = await call(user("u2"), "GET", "/zen/blog/posts");
  assertEquals(listed.body.results[0].body, { t: "secret" }, "the list too");

  const past = new Date(Date.now() - 1000).toISOString();
  await call(master, "PUT", "/zen/blog/premium/grants/u2", { expiresAt: past });
  assertEquals((await read("u2")).locked, true, "an expired grant does not count");
  assertEquals((await call(master, "GET", "/zen/blog/premium/grants")).body.results.length, 1);

  await call(master, "PUT", "/zen/blog/premium/grants/u2", { expiresAt: null });
  assertEquals((await read("u2")).locked, undefined);
  assertEquals((await call(master, "DELETE", "/zen/blog/premium/grants/u2")).body.revoked, 1);
  assertEquals((await read("u2")).locked, true);

  assertEquals(
    (await call(master, "PUT", "/zen/blog/premium/grants/u2", { owner: "x" })).status,
    400,
  );
});

Deno.test("premium: an active subscription in billing entitles, filtered by configured prices", async () => {
  const asked: unknown[] = [];
  const billing = {
    hasActiveSubscription: async (userId: string, opts: unknown) => {
      asked.push([userId, opts]);
      return userId === "subscriber";
    },
  };
  const { call, blog } = setup(billing);
  await premiumPost(call);
  const read = async (u: string) => (await call(user(u), "GET", "/zen/blog/posts/deep-dive")).body;
  assertEquals((await read("subscriber")).body, { t: "secret" });
  assertEquals((await read("u2")).locked, true);
  blog.configurePremium({ priceIds: ["price_premium"] });
  await read("subscriber");
  assertEquals(asked.at(-1), ["subscriber", { priceIds: ["price_premium"] }]);
});

Deno.test("billing: subscriptions are mirrored on create and on webhook events; hasActiveSubscription reads the mirror", async () => {
  const db = fakeDb();
  const b = (BillingTrait as any).create({ traits: { db } });
  const api = b.billing;
  const end = new Date(Date.now() + 86_400_000);
  api.useAdapter({
    createCustomer: async () => "cus_1",
    createSubscription: async () => ({
      subscriptionId: "sub_1",
      status: "active",
      currentPeriodEnd: end,
    }),
    verifyWebhookSignature: async () => true,
  });
  await api.createCustomer("u1", "u1@example.test");
  await api.createSubscription("cus_1", "price_a");
  assertEquals(await api.hasActiveSubscription("u1"), true);
  assertEquals(await api.hasActiveSubscription("u1", { priceIds: ["price_b"] }), false);
  assertEquals(await api.hasActiveSubscription("u2"), false);

  const event = (id: string, status: string, created?: number) =>
    JSON.stringify({
      id,
      created,
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_1",
          customer: "cus_1",
          status,
          items: { data: [{ price: { id: "price_a" }, current_period_end: end.getTime() / 1000 }] },
        },
      },
    });
  assertEquals((await api.handleWebhook(event("evt_1", "past_due"), "sig")).status, 200);
  assertEquals(await api.hasActiveSubscription("u1"), false);
  await api.handleWebhook(event("evt_2", "trialing"), "sig");
  assertEquals(await api.hasActiveSubscription("u1"), true);
  assertEquals(db.rows._BillingSubscription.length, 1);
  assertEquals(
    await api.hasActiveSubscription("u1", { now: new Date(end.getTime() + 1000) }),
    false,
    "a period that ended does not entitle",
  );

  // Stripe does not promise the order. An older event that arrives late changes nothing.
  const active = () => api.hasActiveSubscription("u1");
  await api.handleWebhook(event("evt_3", "active", 200), "sig");
  await api.handleWebhook(event("evt_4", "past_due", 100), "sig");
  assertEquals(await active(), true, "the older event does not win");
  // In the same second there is no telling which is newer, but a cancelled subscription never comes back.
  await api.handleWebhook(event("evt_5", "canceled", 200), "sig");
  await api.handleWebhook(event("evt_6", "active", 200), "sig");
  assertEquals(await active(), false);
  // Our own answer to the creation, saved after the webhook, does not undo it either.
  await api.createSubscription("cus_1", "price_a");
  assertEquals(await active(), false);
  assertEquals(db.rows._BillingEvent.length, 6, "all of them are acknowledged");
  assertEquals(subscriptionRecord({ id: "s" }), null);
});

Deno.test("forum: private categories are read and posted to by their members only", async () => {
  const { call, db } = setup();
  // ws1: wadmin admin, wmember member, wgone suspended.
  for (
    const [u, role, status] of [
      ["wadmin", "admin", "active"],
      ["wmember", "member", "active"],
      ["wgone", "member", "suspended"],
    ]
  ) {
    await db.create("WorkspaceMember", {
      workspaceId: "ws1",
      user: { __type: "Pointer", className: "_User", objectId: u },
      role,
      status,
    });
  }
  const staff = (await call(master, "POST", "/zen/forum/categories", {
    name: "Staff",
    isPrivate: true,
    workspaceId: "ws1",
  })).body;
  const loose = (await call(master, "POST", "/zen/forum/categories", {
    name: "Invite only",
    isPrivate: true,
  })).body;
  const thread = (await call(master, "POST", "/zen/forum/threads", {
    title: "staff thread",
    categoryId: staff.objectId,
  })).body;

  const cats = async (u: string) =>
    (await call(user(u), "GET", "/zen/forum/categories")).body.results.map((c: any) => c.name);
  assertEquals(await cats("wmember"), ["Staff"]);
  assertEquals(await cats("outsider"), []);
  assertEquals(await cats("wgone"), [], "a suspended workspace member is not a member");

  // Outsiders: 404 on everything inside.
  assertEquals(
    (await call(user("outsider"), "GET", `/zen/forum/threads/${thread.objectId}`)).status,
    404,
  );
  assertEquals(
    (await call(user("outsider"), "POST", `/zen/forum/threads/${thread.objectId}/replies`, {
      body: { t: 1 },
    })).status,
    404,
  );
  assertEquals(
    (await call(user("outsider"), "POST", "/zen/forum/threads", {
      title: "x",
      categoryId: staff.objectId,
    })).status,
    404,
  );
  assertEquals((await call(user("outsider"), "GET", "/zen/forum/threads")).body.results, []);

  // Workspace members read and post.
  assertEquals(
    (await call(user("wmember"), "GET", `/zen/forum/threads/${thread.objectId}`)).status,
    200,
  );
  assertEquals(
    (await call(user("wmember"), "POST", `/zen/forum/threads/${thread.objectId}/replies`, {
      body: { t: 1 },
    })).status,
    201,
  );

  // The member list: the master key and the workspace's admins manage it; members cannot; outsiders get a 404.
  const add = (ctx: any, catId: string, userId: string) =>
    call(ctx, "POST", `/zen/forum/categories/${catId}/members`, { userId });
  assertEquals((await add(user("wmember"), staff.objectId, "guest")).status, 403);
  assertEquals((await add(user("outsider"), staff.objectId, "guest")).status, 404);
  assertEquals((await add(user("wadmin"), staff.objectId, "guest")).status, 201);
  assertEquals(
    (await add(user("wadmin"), loose.objectId, "guest")).status,
    404,
    "not its workspace",
  );
  assertEquals((await add(master, loose.objectId, "guest")).status, 201);
  assertEquals((await add(master, loose.objectId, "guest")).status, 201, "idempotent");
  assertEquals(db.rows.ForumCategoryMember.length, 2);
  assertEquals((await add(master, loose.objectId, "bad id!")).status, 400);

  assertEquals((await cats("guest")).sort(), ["Invite only", "Staff"]);
  const t2 = await call(user("guest"), "POST", "/zen/forum/threads", {
    title: "hello",
    categoryId: loose.objectId,
  });
  assertEquals(t2.status, 201);
  const members = await call(
    user("wadmin"),
    "GET",
    `/zen/forum/categories/${staff.objectId}/members`,
  );
  assertEquals(members.body.results.map((m: any) => m.user.objectId), ["guest"]);

  assertEquals(
    (await call(master, "DELETE", `/zen/forum/categories/${loose.objectId}/members/guest`)).status,
    200,
  );
  assertEquals(await cats("guest"), ["Staff"]);
  assertEquals(
    (await call(user("guest"), "GET", `/zen/forum/threads/${t2.body.objectId}`)).status,
    404,
    "a removed member loses the category",
  );
});

Deno.test("premium: a premium forum thread is locked (no body, no replies, no replying) unless entitled", async () => {
  const { call } = setup();
  const cat = (await call(master, "POST", "/zen/forum/categories", { name: "General" })).body;
  const t = (await call(user("author"), "POST", "/zen/forum/threads", {
    title: "Pro tips",
    categoryId: cat.objectId,
    bodyText: "the secret",
  })).body;
  await call(master, "PUT", `/zen/forum/threads/${t.objectId}`, { isPremium: true });
  await call(user("author"), "POST", `/zen/forum/threads/${t.objectId}/replies`, {
    body: { t: "r" },
  });

  const open = async (u: string) =>
    (await call(user(u), "GET", `/zen/forum/threads/${t.objectId}`)).body;
  const locked = await open("u2");
  assertEquals([locked.locked, locked.bodyText, locked.replies], [true, undefined, undefined]);
  const listed = (await call(user("u2"), "GET", "/zen/forum/threads")).body.results[0];
  assertEquals([listed.locked, listed.bodyText], [true, undefined]);
  assertEquals(
    (await call(user("u2"), "POST", `/zen/forum/threads/${t.objectId}/replies`, {
      body: { t: "x" },
    })).status,
    403,
  );
  assertEquals((await open("author")).replies.length, 1);

  await call(master, "PUT", "/zen/blog/premium/grants/u2", {});
  const full = await open("u2");
  assertEquals([full.locked, full.bodyText, full.replies.length], [undefined, "the secret", 1]);
});

Deno.test("forum: the master key edits a category (moderation); users cannot", async () => {
  const { call } = setup();
  const cat = (await call(master, "POST", "/zen/forum/categories", { name: "General" })).body;
  assertEquals(
    (await call(user("u1"), "PUT", `/zen/forum/categories/${cat.objectId}`, { name: "X" })).status,
    403,
  );
  const upd = await call(master, "PUT", `/zen/forum/categories/${cat.objectId}`, {
    name: "Ayuda",
    isPrivate: true,
  });
  assertEquals(upd.status, 200);
  assertEquals(
    (await call(user("u1"), "GET", "/zen/forum/categories")).body.results,
    [],
    "now private",
  );
  assertEquals(
    (await call(master, "PUT", `/zen/forum/categories/${cat.objectId}`, { postCount: 9 })).status,
    400,
  );
  assertEquals(
    (await call(master, "PUT", "/zen/forum/categories/nope", { name: "Y" })).status,
    404,
  );
});
