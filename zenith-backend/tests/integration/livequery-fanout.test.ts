/**
 * LiveQuery across replicas and the realtime trait's channel listeners:
 * - two realtime traits (two "replicas") over real WebSockets, joined by an in-memory fan-out;
 * - the MongoDB fan-out (capped collection, tailable cursor) between two replicas, with ZENITH_TEST_MONGO;
 * - channel subscriptions release their bus listener on unsubscribe and on close.
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { isMongo } from "./_mongo.ts";
import { RealtimeTrait } from "../../src/traits/realtime/realtime.trait.ts";
import {
  type LiveQueryEvent,
  type LiveQueryFanout,
  mongoFanout,
} from "../../src/traits/realtime/fanout.ts";
import { createEventBus } from "../../src/traits/events/event-bus.trait.ts";
import { serve, wsClient } from "./_ws.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

/** In-memory fan-out: what one replica publishes reaches the others, never itself. */
function memoryBus() {
  const members = new Set<(e: LiveQueryEvent) => Promise<void> | void>();
  return (): LiveQueryFanout => {
    let mine: ((e: LiveQueryEvent) => Promise<void> | void) | undefined;
    return {
      kind: "mongo",
      publish: async (e) => {
        for (const m of members) if (m !== mine) await m(structuredClone(e));
      },
      start: (onRemote) => {
        mine = onRemote;
        members.add(onRemote);
        return Promise.resolve();
      },
      stop: () => {
        if (mine) members.delete(mine);
        return Promise.resolve();
      },
    };
  };
}

function replica() {
  const caps = (RealtimeTrait as any).create({
    traits: {
      schema: {
        resolve: (c: string) => Promise.resolve(c === "Note" ? { className: "Note" } : null),
      },
      events: createEventBus(),
      authentication: null,
    },
  });
  const route = caps["realtime-routes"][0];
  const srv = serve((req) => route.handler(req, { appId: "app", masterKey: true }));
  return {
    lq: caps.liveQuery,
    realtime: caps.realtime,
    async master() {
      const c = await wsClient(srv.url("/livequery?appId=app"));
      c.send({ op: "connect", applicationId: "app" });
      await c.nextOf("connected");
      c.send({ op: "subscribe", requestId: 1, query: { className: "Note", where: {} } });
      await c.nextOf("subscribed");
      return c;
    },
    async stop() {
      await caps.liveQuery.close();
      await srv.server.shutdown();
    },
  };
}

Deno.test({
  name: "livequery fan-out: a write on one replica reaches the subscribers of the other, once",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const bus = memoryBus();
    const a = replica(), b = replica();
    try {
      await a.lq.useFanout(bus());
      await b.lq.useFanout(bus());
      const onA = await a.master(), onB = await b.master();
      await a.lq.publish("create", "Note", { objectId: "n1", ACL: { "*": { r: true } } });
      assertEquals((await onA.nextOf("create")).object.objectId, "n1");
      assertEquals((await onB.nextOf("create")).object.objectId, "n1");
      assert(await onA.silent(), "the writing replica delivers its own event once");
      assert(await onB.silent());

      await b.lq.publish(
        "update",
        "Note",
        { objectId: "n1", n: 2, ACL: { "*": { r: true } } },
        { objectId: "n1", n: 1, ACL: { "*": { r: true } } },
      );
      assertEquals((await onA.nextOf("update")).object.n, 2);
      assertEquals((await onB.nextOf("update")).original.n, 1);
      await onA.close();
      await onB.close();
    } finally {
      await a.stop();
      await b.stop();
    }
  },
});

Deno.test({
  name: "livequery fan-out over MongoDB: two replicas share a capped collection",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const client = new MongoClient(MONGO!);
    await client.connect();
    const db = client.db(`zenith_fanout_${Date.now()}`);
    const a = mongoFanout(db, { replicaId: "a", retryMs: 50, log: () => {} });
    const b = mongoFanout(db, { replicaId: "b", retryMs: 50, log: () => {} });
    const gotA: LiveQueryEvent[] = [], gotB: LiveQueryEvent[] = [];
    const until = async (cond: () => boolean, ms = 5000) => {
      const end = Date.now() + ms;
      while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
      assert(cond(), "timed out");
    };
    try {
      await a.start((e) => void gotA.push(e));
      await b.start((e) => void gotB.push(e));
      const info = await db.listCollections({ name: "_LiveQueryEvent" }).toArray();
      assertEquals(!!(info[0] as any).options?.capped, await isMongo(db));

      await a.publish({ op: "create", className: "Note", object: { objectId: "x", n: 1 } });
      await b.publish({
        op: "update",
        className: "Note",
        object: { objectId: "x", n: 2 },
        original: { objectId: "x", n: 1 },
      });
      await until(() => gotA.length === 1 && gotB.length === 1);
      assertEquals(gotB[0].object, { objectId: "x", n: 1 });
      assertEquals(gotA[0].original, { objectId: "x", n: 1 });
      await new Promise((r) => setTimeout(r, 300));
      assertEquals([gotA.length, gotB.length], [1, 1], "no replica hears itself, nothing twice");

      await b.stop();
      await a.publish({ op: "delete", className: "Note", object: { objectId: "x" } });
      await new Promise((r) => setTimeout(r, 300));
      assertEquals(gotB.length, 1, "a stopped replica receives nothing");
    } finally {
      await a.stop();
      await b.stop();
      await db.dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name: "livequery fan-out over MongoDB: expired events are deleted from the capped collection",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const client = new MongoClient(MONGO!);
    await client.connect();
    const db = client.db(`zenith_fanout_ttl_${Date.now()}`);
    try {
      const f = mongoFanout(db, { ttlMs: 30_000, log: () => {} });
      await f.publish({ op: "create", className: "_User", object: { email: "a@b.c" } });
      const col = db.collection("_LiveQueryEvent");
      assert((await col.indexes()).some((i) => i.name === "t_1"), "index on t");
      await col.updateMany({}, { $set: { t: new Date(Date.now() - 60_000) } });
      await f.prune!();
      await f.prune!();
      const left = await col.find({}).toArray();
      assertEquals(
        left.map((e) => e.op),
        await isMongo(db) ? ["init"] : [],
        "only the fresh marker of the cursors is left",
      );
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name:
    "livequery fan-out over MongoDB: the timed pruning runs under live replicas without losing their cursors",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const client = new MongoClient(MONGO!);
    await client.connect();
    const db = client.db(`zenith_fanout_prune_${Date.now()}`);
    const col = db.collection("_LiveQueryEvent");
    // A short life and a fast pruning round, so the timer (not a direct prune() call) does the deleting.
    const lost: unknown[] = [];
    const opts = (replicaId: string) => ({
      replicaId,
      ttlMs: 400,
      pruneEveryMs: 100,
      retryMs: 50,
      pollMs: 25,
      log: (m: string, e?: unknown) => void lost.push([m, e]),
    });
    const a = mongoFanout(db, opts("a"));
    const b = mongoFanout(db, opts("b"));
    const gotB: LiveQueryEvent[] = [];
    const until = async (cond: () => boolean, ms = 5000) => {
      const end = Date.now() + ms;
      while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
      assert(cond(), "timed out");
    };
    try {
      await a.start(() => {});
      await b.start((e) => void gotB.push(e));
      for (let i = 0; i < 5; i++) {
        await a.publish({ op: "create", className: "Note", object: { objectId: `old${i}` } });
      }
      await until(() => gotB.length === 5);

      // Past the life of those entries and a few rounds: the timer deletes them.
      const oldLeft = () => col.countDocuments({ c: "Note", "o.objectId": /^old/ });
      for (const end = Date.now() + 5000; (await oldLeft()) > 0 && Date.now() < end;) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assertEquals(await oldLeft(), 0, "expired events are pruned on the timer");
      assert(
        !(await isMongo(db)) || (await col.countDocuments({})) >= 1,
        "the newest entry stays for the cursors",
      );

      // The cursors survived the deletions: new events still reach the other replica, once.
      await a.publish({ op: "create", className: "Note", object: { objectId: "fresh" } });
      await until(() => gotB.length === 6);
      assertEquals(gotB[5].object, { objectId: "fresh" });
      await new Promise((r) => setTimeout(r, 300));
      assertEquals(gotB.length, 6, "nothing delivered twice after a resume");
      assertEquals(
        gotB.map((e) => e.object.objectId),
        ["old0", "old1", "old2", "old3", "old4", "fresh"],
      );
      assertEquals(lost.length, 0, `no cursor lost, no pruning failure: ${JSON.stringify(lost)}`);
    } finally {
      await a.stop();
      await b.stop();
      await db.dropDatabase();
      await client.close();
    }
  },
});

Deno.test({
  name:
    "livequery fan-out over MongoDB: a collection that exists and is not capped stops the start",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const client = new MongoClient(MONGO!);
    await client.connect();
    const db = client.db(`zenith_fanout_bad_${Date.now()}`);
    try {
      await db.createCollection("_LiveQueryEvent");
      let err: unknown;
      try {
        const f = mongoFanout(db, { log: () => {} });
        await f.start(() => {});
        await f.stop();
      } catch (e) {
        err = e;
      }
      // A server without them reads an ordinary one instead.
      if (await isMongo(db)) {
        assert(err instanceof Error && /not a capped collection/.test(err.message));
      } else assertEquals(err, undefined);
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
});

Deno.test("realtime channels: the bus listener goes away on unsubscribe and on close", async () => {
  const events = createEventBus();
  const caps = (RealtimeTrait as any).create({ traits: { events, schema: null } });
  const rt = caps.realtime;
  const socket = () => {
    const t = new EventTarget() as any;
    t.readyState = WebSocket.OPEN;
    t.sent = [] as string[];
    t.send = (m: string) => t.sent.push(m);
    return t;
  };
  const s1 = socket(), s2 = socket();
  rt.subscribe("room", s1);
  rt.subscribe("room", s1); // twice: still one listener
  rt.subscribe("room", s2);
  rt.subscribe("lobby", s1);
  assertEquals(rt.listenerCount(), 3);
  await events.emit("room.changed", { n: 1 });
  assertEquals([s1.sent.length, s2.sent.length], [1, 1]);

  rt.unsubscribe("room", s2);
  assertEquals(rt.listenerCount(), 2);
  await events.emit("room.changed", { n: 2 });
  assertEquals(s2.sent.length, 1, "no more events after unsubscribe");

  s1.dispatchEvent(new Event("close"));
  assertEquals(rt.listenerCount(), 0);
  assertEquals(rt.channels.size, 0, "empty channels are dropped");
  await events.emit("room.changed", { n: 3 });
  await events.emit("lobby.changed", { n: 3 });
  assertEquals(s1.sent.length, 2, "a closed socket gets nothing");
  await caps.liveQuery.close();
});
