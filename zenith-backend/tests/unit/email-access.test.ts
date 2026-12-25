/**
 * Email routes open to users: a user connects its own mailbox (credentials never returned, hosts must be public),
 * threads and messages carry the channel's ACL, a mailbox shared to a workspace is used by its members, threads
 * are assigned only to someone who can read them, and another user's mailbox is a 404.
 */
import { assertEquals } from "@std/assert";
import { EmailSyncTrait } from "../../src/traits/email/email.sync.trait.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

function setup() {
  const db = memDb();
  const t = (EmailSyncTrait as any).create({ traits: { db } });
  // The provider of these tests' mailboxes: it takes every message and has none to read.
  t.emailSync.registerAdapter({
    provider: "custom",
    fetchMessages: () => Promise.resolve([]),
    sendMessage: () => Promise.resolve({ messageId: "m0" }),
  });
  return { db, call: routerFor(t.email_routes), api: t.emailSync };
}

const member = (db: any, userId: string, workspaceId: string, role = "member") =>
  db.create("WorkspaceMember", {
    user: { __type: "Pointer", className: "_User", objectId: userId },
    workspaceId,
    role,
    status: "active",
  });

async function mailbox(call: any, id: string, extra: Record<string, unknown> = {}) {
  const r = await call(user(id), "POST", "/zen/email/channels", {
    name: "Sales",
    email: `${id}@example.test`,
    provider: "custom",
    credentials: { password: "hunter2" },
    ...extra,
  });
  assertEquals(r.status, 201, JSON.stringify(r.body));
  return r.body;
}

Deno.test("email: a user's mailbox is its own; credentials never come back; hosts must be public", async () => {
  const { call, db } = setup();
  const ch = await mailbox(call, "u1", { imapHost: "93.184.216.34", imapPort: 993 });
  assertEquals([ch.credentials, ch.createdBy.objectId], [undefined, "u1"]);
  assertEquals(db.rows.EmailChannel[0].credentials, { password: "hunter2" });
  for (const host of ["127.0.0.1", "10.0.0.5", "bad host"]) {
    assertEquals(
      (await call(user("u1"), "POST", "/zen/email/channels", {
        email: "a@example.test",
        provider: "imap",
        imapHost: host,
      })).status,
      400,
      host,
    );
  }
  assertEquals(
    (await call(user("u1"), "PUT", `/zen/email/channels/${ch.objectId}`, { smtpHost: "localhost" }))
      .status,
    400,
  );
  assertEquals(
    (await call(user("u1"), "PUT", `/zen/email/channels/${ch.objectId}`, { status: "active" }))
      .status,
    400,
  );
  const upd = await call(user("u1"), "PUT", `/zen/email/channels/${ch.objectId}`, { name: "New" });
  assertEquals([upd.status, upd.body.name, upd.body.credentials], [200, "New", undefined]);

  assertEquals((await call(user("u2"), "GET", "/zen/email/channels")).body.results, []);
  for (
    const [method, path, body] of [
      ["PUT", `/zen/email/channels/${ch.objectId}`, { name: "x" }],
      ["DELETE", `/zen/email/channels/${ch.objectId}`],
      ["POST", `/zen/email/channels/${ch.objectId}/sync`],
      ["POST", "/zen/email/send", {
        channelId: ch.objectId,
        to: ["a@x.test"],
        subject: "s",
        body: "b",
      }],
    ] as const
  ) {
    assertEquals((await call(user("u2"), method, path, body)).status, 404, `${method} ${path}`);
  }
  assertEquals(
    (await call(user("u1"), "POST", `/zen/email/channels/${ch.objectId}/sync`)).status,
    200,
  );
});

Deno.test("email: sends file into threads with the channel's ACL; others see nothing", async () => {
  const { call, db } = setup();
  const ch = await mailbox(call, "u1");
  const sent = await call(user("u1"), "POST", "/zen/email/send", {
    channelId: ch.objectId,
    to: ["client@example.test"],
    subject: "Offer",
    body: "Hello",
  });
  assertEquals(sent.status, 201, JSON.stringify(sent.body));
  assertEquals(sent.body.ACL, { u1: { read: true, write: true } });
  const threadId = sent.body.threadId;
  assertEquals(db.rows.MessageThread[0].ACL, { u1: { r: true, w: true } });
  assertEquals(
    (await call(user("u1"), "POST", "/zen/email/send", {
      channelId: ch.objectId,
      to: ["not an email"],
      subject: "s",
      body: "b",
    })).status,
    400,
  );

  assertEquals((await call(user("u1"), "GET", "/zen/email/threads")).body.total, 1);
  assertEquals((await call(user("u2"), "GET", "/zen/email/threads")).body.total, 0);
  for (
    const [method, path, body] of [
      ["GET", `/zen/email/threads/${threadId}`],
      ["GET", `/zen/email/threads/${threadId}/messages`],
      ["POST", `/zen/email/threads/${threadId}/close`],
      ["POST", `/zen/email/threads/${threadId}/assign`, { userId: "u2" }],
    ] as const
  ) {
    assertEquals((await call(user("u2"), method, path, body)).status, 404, `${method} ${path}`);
  }
  assertEquals(
    (await call(user("u1"), "GET", `/zen/email/threads/${threadId}/messages`)).body.total,
    1,
  );
  // Assigned only to someone who already reads the thread.
  assertEquals(
    (await call(user("u1"), "POST", `/zen/email/threads/${threadId}/assign`, { userId: "u2" }))
      .status,
    404,
  );
  assertEquals(
    (await call(user("u1"), "POST", `/zen/email/threads/${threadId}/assign`, { userId: "u1" }))
      .body.assignedTo.objectId,
    "u1",
  );
  assertEquals((await call(master, "GET", "/zen/email/threads")).body.total, 1);
});

Deno.test("email: a mailbox shared to a workspace: members send and read; only the owner changes it", async () => {
  const { call, db } = setup();
  await member(db, "u1", "W1", "admin");
  await member(db, "u2", "W1");
  await member(db, "u3", "W1", "guest");
  const ch = await mailbox(call, "u1", { workspaceId: "W1" });
  const sent = await call(user("u2"), "POST", "/zen/email/send", {
    channelId: ch.objectId,
    to: ["client@example.test"],
    subject: "Hi",
    body: "b",
  });
  assertEquals(sent.status, 201);
  assertEquals(sent.body.workspaceId, "W1");
  assertEquals(
    (await call(user("u3"), "POST", "/zen/email/send", {
      channelId: ch.objectId,
      to: ["client@example.test"],
      subject: "Hi",
      body: "b",
    })).status,
    403,
  );
  assertEquals((await call(user("u3"), "GET", "/zen/email/threads")).body.total, 1);
  assertEquals(
    (await call(user("u1"), "POST", `/zen/email/threads/${sent.body.threadId}/assign`, {
      userId: "u3",
    })).status,
    200,
  );
  assertEquals(
    (await call(user("u2"), "PUT", `/zen/email/channels/${ch.objectId}`, { name: "x" })).status,
    403,
  );
  assertEquals((await call(user("u2"), "GET", "/zen/email/channels")).body.results.length, 1);
});

Deno.test("email: anonymous callers and API keys without a session are refused", async () => {
  const { call } = setup();
  assertEquals((await call(anon, "GET", "/zen/email/threads")).status, 401);
  assertEquals((await call(keyOnly, "GET", "/zen/email/channels")).status, 403);
});

Deno.test("email: taking a shared channel back takes its threads and messages back, also for new mail", async () => {
  const { call } = setup();
  const ch = await mailbox(call, "u1", { ACL: { u2: { read: true, write: true } } });
  const sent = await call(user("u1"), "POST", "/zen/email/send", {
    channelId: ch.objectId,
    to: ["c@example.test"],
    subject: "Offer",
    body: "secret",
  });
  assertEquals(sent.status, 201);
  const thread = `/zen/email/threads/${sent.body.threadId}`;
  assertEquals((await call(user("u2"), "GET", `${thread}/messages`)).status, 200);

  const back = await call(user("u1"), "PUT", `/zen/email/channels/${ch.objectId}`, { ACL: {} });
  assertEquals(back.status, 200);
  assertEquals((await call(user("u2"), "GET", thread)).status, 404);
  assertEquals((await call(user("u2"), "GET", `${thread}/messages`)).status, 404);
  assertEquals((await call(user("u2"), "GET", "/zen/email/threads")).body.results, []);

  // New mail with the same subject lands in the old thread, with the channel's current access.
  await call(user("u1"), "POST", "/zen/email/send", {
    channelId: ch.objectId,
    to: ["c@example.test"],
    subject: "Re: Offer",
    body: "secret2",
  });
  assertEquals((await call(user("u2"), "GET", `${thread}/messages`)).status, 404);
  const mine = await call(user("u1"), "GET", `${thread}/messages`);
  assertEquals(mine.body.results.map((m: any) => m.bodyText), ["secret", "secret2"]);
});

Deno.test("email: a thread's messages are filtered by each message's own ACL", async () => {
  const { call, db } = setup();
  const ch = await mailbox(call, "u1", { ACL: { u2: { read: true } } });
  const sent = await call(user("u1"), "POST", "/zen/email/send", {
    channelId: ch.objectId,
    to: ["c@example.test"],
    subject: "Hello",
    body: "visible",
  });
  await db.create("EmailMessage", {
    threadId: sent.body.threadId,
    channelId: ch.objectId,
    bodyText: "private",
    sentAt: new Date().toISOString(),
    ACL: { u1: { read: true, write: true } },
  });
  const theirs = await call(user("u2"), "GET", `/zen/email/threads/${sent.body.threadId}/messages`);
  assertEquals(theirs.body.results.map((m: any) => m.bodyText), ["visible"]);
});

Deno.test("email: a user's hosts are resolved again at each connection (DNS rebinding); the master key's are trusted", async () => {
  const db = memDb();
  let answer = ["93.184.216.34"];
  const t = (EmailSyncTrait as any).create({
    traits: { db },
    resolveHost: async () => answer,
  });
  const call = routerFor(t.email_routes);
  const seen: any[] = [];
  t.emailSync.registerAdapter({
    provider: "ses",
    fetchMessages: async (channel: any) => {
      seen.push(channel.resolvedHosts);
      return [];
    },
    sendMessage: async (channel: any) => {
      seen.push(channel.resolvedHosts);
      return { messageId: "m1" };
    },
  });
  // A channel whose host answered a public address when it was saved.
  const ch = await db.create("EmailChannel", {
    email: "u1@example.test",
    provider: "ses",
    imapHost: "mail.example.test",
    smtpHost: "mail.example.test",
    status: "active",
    createdBy: { __type: "Pointer", className: "_User", objectId: "u1" },
    ACL: { u1: { r: true, w: true } },
  });
  assertEquals(
    (await call(user("u1"), "POST", `/zen/email/channels/${ch.objectId}/sync`)).status,
    200,
  );
  assertEquals(seen.pop(), { imap: ["93.184.216.34"] }, "the adapter gets the checked addresses");

  answer = ["127.0.0.1"];
  assertEquals(
    (await call(user("u1"), "POST", `/zen/email/channels/${ch.objectId}/sync`)).status,
    400,
  );
  assertEquals(seen.length, 0, "the adapter is never called");
  assertEquals(db.rows.EmailChannel[0].status, "error");
  const send = await call(user("u1"), "POST", "/zen/email/send", {
    channelId: ch.objectId,
    to: ["c@example.test"],
    subject: "Hi",
  });
  assertEquals(send.status, 400);
  assertEquals(seen.length, 0);

  // The master key writing the hosts trusts them (an internal mail server).
  const up = await call(master, "PUT", `/zen/email/channels/${ch.objectId}`, {
    imapHost: "mail.internal",
    smtpHost: "mail.internal",
  });
  assertEquals(up.status, 200);
  const sent = await call(user("u1"), "POST", "/zen/email/send", {
    channelId: ch.objectId,
    to: ["c@example.test"],
    subject: "Hi",
  });
  assertEquals(sent.status, 201);
  assertEquals(seen.pop(), undefined, "trusted hosts are not resolved by Zenith");
});

Deno.test("email: without an adapter, or when the provider fails, nothing is said to be sent or read", async () => {
  const { call, db, api } = setup();
  const ch = await mailbox(call, "u1", { provider: "mailgun" });
  const send = () =>
    call(user("u1"), "POST", "/zen/email/send", {
      channelId: ch.objectId,
      to: ["c@example.test"],
      subject: "Hi",
    });
  const sync = () => call(user("u1"), "POST", `/zen/email/channels/${ch.objectId}/sync`);
  for (const res of [await send(), await sync()]) {
    assertEquals([res.status, res.body.code], [501, 502], JSON.stringify(res.body));
  }
  assertEquals(db.rows.EmailChannel[0].lastSyncAt, undefined);

  const down = () => Promise.reject(new Error("535 bad password"));
  api.registerAdapter({ provider: "mailgun", fetchMessages: down, sendMessage: down });
  for (const res of [await send(), await sync()]) {
    assertEquals([res.status, res.body.code], [502, 100], JSON.stringify(res.body));
  }
  assertEquals(db.rows.EmailChannel[0].errorMsg, "535 bad password");
  assertEquals([db.rows.EmailMessage, db.rows.MessageThread], [undefined, undefined]);
});

Deno.test("email: a message a sync already filed is not filed again", async () => {
  const { call, db, api } = setup();
  const message = (id: string) => ({ from: "c@example.test", subject: "Hi", messageId: id });
  let inbox = [message("m1")];
  api.registerAdapter({
    provider: "outlook",
    fetchMessages: () => Promise.resolve(inbox),
    sendMessage: () => Promise.resolve({ messageId: "m0" }),
  });
  const ch = await mailbox(call, "u1", { provider: "outlook" });
  const sync = async () =>
    (await call(user("u1"), "POST", `/zen/email/channels/${ch.objectId}/sync`)).body.synced;
  assertEquals(await sync(), 1);
  inbox = [message("m1"), message("m2")];
  assertEquals(await sync(), 1);
  assertEquals(db.rows.EmailMessage.map((m: any) => m.messageId), ["m1", "m2"]);
});
