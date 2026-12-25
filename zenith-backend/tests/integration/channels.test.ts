/**
 * Channels and presence over real WebSockets: who may join, messages, presence and limits on one server, and two
 * servers over one MongoDB behaving as one (with ZENITH_TEST_MONGO_URI).
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { type Db, MongoClient } from "mongodb";
import { channelRule, clearChannelRules, defineChannel } from "../../src/core/channel-rules.ts";
import type { SocketCaller } from "../../src/core/ws.ts";
import { type ChannelLimits, createChannelHub } from "../../src/traits/realtime/channels.ts";
import { mongoPresence } from "../../src/traits/realtime/channel-presence.ts";
import { mongoFanout } from "../../src/traits/realtime/fanout.ts";
import { createLiveQueryServer } from "../../src/traits/realtime/livequery.ts";
import { serve, wsClient } from "./_ws.ts";

const mongoUri = Deno.env.get("ZENITH_TEST_MONGO_URI");
const WAIT = 8000;

function rules() {
  clearChannelRules();
  defineChannel("lobby", { join: "user" });
  defineChannel("staff", { join: "role:staff" });
  defineChannel("news", { join: "user", broadcast: false, presence: false });
  defineChannel("app:*", { join: "user", app: "notes" });
  defineChannel("room:*", {
    join: ({ match, user, action }) => action === "join" && match === `of-${user?.objectId}`,
  });
  defineChannel("broken", {
    join: () => {
      throw new Error("database password: hunter2");
    },
  });
}

/** Roles by user, so a test can take one away. */
const ROLES: Record<string, string[]> = {};

function replica(opts: { db?: Db; limits?: Partial<ChannelLimits>; leaseMs?: number } = {}) {
  const hub = createChannelHub(() => {});
  hub.setLimits(opts.limits ?? {});
  const leaseMs = opts.leaseMs ?? 45_000;
  if (opts.db) {
    hub.share({
      fanout: mongoFanout(opts.db, { collection: "_ChannelEvent", log: () => {} }),
      presence: mongoPresence(opts.db, { leaseMs }),
      renewEveryMs: leaseMs / 3,
    });
  }
  const lq = createLiveQueryServer({
    channels: hub,
    schema: { resolve: () => Promise.resolve(null) },
    // The token is the user's id; `<user>@<app>`, a session limited to that micro-app.
    authenticate: (t): Promise<SocketCaller | null> => {
      const [objectId, app] = t.split("@");
      return Promise.resolve(
        objectId === "ended" ? null : {
          master: false,
          user: { objectId, roles: ROLES[objectId] ?? [] },
          ...(app ? { app } : {}),
        },
      );
    },
    tenants: () => ({
      getTenant: () => Promise.resolve({ status: "active" }),
      memberRole: () => Promise.resolve("member"),
    }),
    runTrigger: () => Promise.resolve({ ran: false }),
    limits: { sessionRecheckMs: 200 },
    log: () => {},
  });
  const srv = serve((req) => {
    const master = new URL(req.url).searchParams.has("master");
    return lq.handleUpgrade(req, { appId: "app", ...(master ? { masterKey: true } : {}) } as any);
  });
  return {
    hub,
    async client(token?: string, extra: Record<string, unknown> = {}, query = "") {
      const c = await wsClient(srv.url(`/livequery${query}`));
      c.send({ op: "connect", applicationId: "app", sessionToken: token, ...extra });
      const { clientId } = await c.nextOf("connected");
      let id = 0;
      const ask = (op: string, channel: string, more: Record<string, unknown> = {}) => {
        c.send({ op, requestId: ++id, channel, ...more });
        return id;
      };
      return {
        ...c,
        clientId,
        ask,
        async join(channel: string, state?: unknown) {
          ask("channel_join", channel, { state });
          return await c.nextOf("channel_joined", WAIT);
        },
        /** The code of the refusal. */
        async refused(op: string, channel: string, more: Record<string, unknown> = {}) {
          const requestId = ask(op, channel, more);
          const e = await c.nextOf("error", WAIT);
          assertEquals(e.requestId, requestId);
          return e.code;
        },
      };
    },
    async stop() {
      lq.closeAll();
      await hub.stop();
      await srv.server.shutdown();
    },
  };
}

function test(name: string, run: () => Promise<void>, ignore = false) {
  Deno.test({
    name: `channels: ${name}`,
    ignore,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      rules();
      try {
        await run();
      } finally {
        clearChannelRules();
      }
    },
  });
}

test("the longest prefix wins, an exact name first; a bad rule is refused", () => {
  defineChannel("room:vip:*", { join: false });
  defineChannel("room:vip:1", { join: "user" });
  assertEquals(channelRule("room:vip:1")?.rule.join, "user");
  assertEquals(channelRule("room:vip:2")?.rule.join, false);
  assertEquals(channelRule("room:9")?.match, "9");
  assertEquals(channelRule("nothing"), null);
  assertThrows(() => defineChannel("a*b", { join: "user" }));
  assertThrows(() => defineChannel("x", {} as never));
  assertThrows(() => defineChannel("x", { join: "everyone" as never }));
  return Promise.resolve();
});

test("closed unless a rule lets the caller in", async () => {
  const r = replica();
  try {
    ROLES.bob = ["staff"];
    const ana = await r.client("ana"), bob = await r.client("bob"), nobody = await r.client();
    for (const channel of ["undeclared", "staff", "room:of-bob", "broken"]) {
      assertEquals(await ana.refused("channel_join", channel), 119, channel);
    }
    assertEquals(await ana.refused("channel_join", "a channel"), 112);
    assertEquals(await nobody.refused("channel_join", "lobby"), 209);
    assertEquals((await ana.join("room:of-ana")).channel, "room:of-ana");
    assertEquals((await bob.join("staff")).members.length, 1);

    // A session limited to a micro-app: only that app's channels.
    const scoped = await r.client("ana@notes"), other = await r.client("ana@crm");
    assertEquals(await scoped.refused("channel_join", "lobby"), 119);
    assertEquals(await other.refused("channel_join", "app:x"), 119);
    await scoped.join("app:x");

    // The master key needs no rule.
    const server = await r.client(undefined, {}, "?master");
    await server.join("undeclared");

    // Not a member: nothing to send to, or to leave.
    assertEquals(await ana.refused("channel_broadcast", "staff", { event: "x" }), 301);
    assertEquals(await ana.refused("channel_leave", "staff"), 301);
  } finally {
    delete ROLES.bob;
    await r.stop();
  }
});

test("messages reach the other members, and only them", async () => {
  const r = replica();
  try {
    const ana = await r.client("ana"), bob = await r.client("bob"), eva = await r.client("eva");
    await ana.join("lobby");
    await bob.join("lobby");
    await ana.nextOf("channel_presence");
    const payload = { "$text": "hi", "a.b": [1, null] };
    ana.ask("channel_broadcast", "lobby", { event: "chat", payload });
    const got = await bob.nextOf("channel_message");
    assertEquals(got, {
      op: "channel_message",
      channel: "lobby",
      event: "chat",
      payload,
      clientId: ana.clientId,
      userId: "ana",
    });
    assertEquals((await ana.next()).op, "channel_sent");
    assert(await ana.silent(), "not sent back to its author");
    assert(await eva.silent());
    ana.ask("channel_broadcast", "lobby", { event: "chat", payload: 1, self: true });
    assertEquals((await ana.next()).op, "channel_message");

    // Only the server sends here.
    await bob.join("news");
    assertEquals(await bob.refused("channel_broadcast", "news", { event: "x" }), 119);
    await r.hub.broadcast("news", "flash", { n: 1 });
    const flash = await bob.nextOf("channel_message");
    assertEquals([flash.event, flash.payload, flash.userId], ["flash", { n: 1 }, undefined]);

    // The rule is asked again for each message: `room:*` only lets people in.
    await ana.join("room:of-ana");
    defineChannel("room:*", { join: "user", broadcast: ({ action }) => action !== "broadcast" });
    assertEquals(await ana.refused("channel_broadcast", "room:of-ana", { event: "x" }), 119);
  } finally {
    await r.stop();
  }
});

test("presence: who is there, who comes, changes and goes", async () => {
  const r = replica();
  try {
    const ana = await r.client("ana"), bob = await r.client("bob");
    await ana.join("lobby", { mood: "ok" });
    const seen = (await bob.join("lobby")).members;
    assertEquals(seen.map((m: any) => [m.userId, m.state]), [["ana", { mood: "ok" }], [
      "bob",
      undefined,
    ]]);
    const came = await ana.nextOf("channel_presence");
    assertEquals([came.action, came.members[0].clientId], ["join", bob.clientId]);
    bob.ask("channel_state", "lobby", { state: { typing: true } });
    const changed = await ana.nextOf("channel_presence");
    assertEquals([changed.action, changed.members[0].state], ["update", { typing: true }]);
    await bob.close();
    const left = await ana.nextOf("channel_presence");
    assertEquals([left.action, left.members[0].userId], ["leave", "bob"]);
    assertEquals((await r.hub.members("lobby")).map((m) => m.userId), ["ana"]);

    // Without presence nobody is told, or listed.
    assertEquals((await ana.join("news")).members, []);
    assertEquals(await ana.refused("channel_state", "news", { state: 1 }), 119);
  } finally {
    await r.stop();
  }
});

test("a customer's channel is not another customer's", async () => {
  const r = replica();
  try {
    const a = await r.client("ana", { tenantId: "acme" });
    const b = await r.client("bob", { tenantId: "globex" });
    const c = await r.client("eva");
    await a.join("lobby");
    for (const other of [b, c]) assertEquals((await other.join("lobby")).members.length, 1);
    a.ask("channel_broadcast", "lobby", { event: "x" });
    assert(await b.silent());
    assert(await c.silent());
    await r.hub.broadcast("lobby", "y", null, { tenantId: "globex" });
    assertEquals((await b.nextOf("channel_message")).event, "y");
    assert(await c.silent());
  } finally {
    await r.stop();
  }
});

test("limits: channels, members and sizes", async () => {
  const r = replica({
    limits: { maxChannelsPerConnection: 2, maxMembers: 2, maxPayloadBytes: 20, maxStateBytes: 10 },
  });
  try {
    const ana = await r.client("ana"), bob = await r.client("bob"), eva = await r.client("eva");
    assertEquals(await ana.refused("channel_join", "lobby", { state: "x".repeat(20) }), 116);
    await ana.join("lobby");
    assertEquals(await ana.refused("channel_join", "lobby"), 301);
    assertEquals(
      await ana.refused("channel_broadcast", "lobby", { event: "x", payload: "é".repeat(15) }),
      116,
    );
    assertEquals(await ana.refused("channel_broadcast", "lobby", { event: "a b" }), 160);
    await bob.join("lobby");
    assertEquals(await eva.refused("channel_join", "lobby"), 303);
    await ana.join("news");
    assertEquals(await ana.refused("channel_join", "room:of-ana"), 303);
  } finally {
    await r.stop();
  }
  assertThrows(() => createChannelHub().setLimits({ maxMembers: 0 }));
  assertThrows(() => createChannelHub().setLimits({ other: 1 } as never));
});

test("someone who loses the role is taken out at the next check", async () => {
  const r = replica();
  try {
    ROLES.bob = ["staff"];
    const bob = await r.client("bob");
    await bob.join("staff");
    ROLES.bob = [];
    const out = await bob.nextOf("channel_left");
    assertEquals([out.channel, out.code], ["staff", 119]);
    assertEquals(await r.hub.members("staff"), []);
  } finally {
    delete ROLES.bob;
    await r.stop();
  }
});

async function withDb(run: (db: Db) => Promise<void>) {
  const client = await new MongoClient(mongoUri!).connect();
  const db = client.db(`zenith_channels_${crypto.randomUUID().slice(0, 8)}`);
  try {
    await run(db);
  } finally {
    await db.dropDatabase();
    await client.close();
  }
}

test("two replicas: one channel, with its messages and presence", () =>
  withDb(async (db) => {
    const a = replica({ db }), b = replica({ db });
    try {
      const ana = await a.client("ana"), bob = await b.client("bob");
      await ana.join("lobby", { on: "a" });
      const seen = (await bob.join("lobby")).members;
      assertEquals(seen.map((m: any) => m.userId).sort(), ["ana", "bob"]);
      assertEquals((await ana.nextOf("channel_presence", WAIT)).members[0].userId, "bob");

      ana.ask("channel_broadcast", "lobby", { event: "chat", payload: { "$t": 1 } });
      assertEquals((await bob.nextOf("channel_message", WAIT)).payload, { "$t": 1 });
      await b.hub.broadcast("lobby", "server", 2);
      assertEquals((await ana.nextOf("channel_message", WAIT)).payload, 2);
      bob.ask("channel_state", "lobby", { state: 7 });
      assertEquals((await ana.nextOf("channel_presence", WAIT)).members[0].state, 7);
      assertEquals((await a.hub.members("lobby")).length, 2);

      // An orderly stop tells the others.
      await b.stop();
      const left = await ana.nextOf("channel_presence", WAIT);
      assertEquals([left.action, left.members[0].userId], ["leave", "bob"]);
      assertEquals(await db.collection("_ChannelPresence").countDocuments(), 1);
    } finally {
      await a.stop();
    }
  }), !mongoUri);

test(
  "two replicas: the members of one that dies leave when their lease ends",
  () =>
    withDb(async (db) => {
      const a = replica({ db, leaseMs: 900 });
      try {
        const ana = await a.client("ana");
        await ana.join("lobby");
        // What a replica that was killed leaves behind: a member nobody renews.
        const dead = mongoPresence(db, { leaseMs: 1500 });
        await dead.put("|lobby", { clientId: "ghost", userId: "bob", joinedAt: "" });
        const came = await ana.nextOf("channel_presence", WAIT);
        assertEquals([came.action, came.members[0].clientId], ["join", "ghost"]);
        const left = await ana.nextOf("channel_presence", WAIT);
        assertEquals([left.action, left.members[0].clientId], ["leave", "ghost"]);
        // Ana's own lease was renewed all along.
        await new Promise((r) => setTimeout(r, 1200));
        assertEquals((await a.hub.members("lobby")).map((m) => m.userId), ["ana"]);
      } finally {
        await a.stop();
      }
    }),
  !mongoUri,
);
