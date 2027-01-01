/**
 * The LiveQuery server over real WebSockets (Deno.serve on a free port), with a fake schema and sessions: protocol,
 * ACL and CLP per event, enter/leave, Cloud triggers and limits. The whole path through `createZenithApp`, MongoDB
 * and engine-auth is in realtime-e2e.test.ts.
 */
import { assert, assertEquals } from "@std/assert";
import { createLiveQueryServer, type LiveQueryDeps } from "../../src/traits/realtime/livequery.ts";
import type { SocketCaller } from "../../src/core/ws.ts";
import { serve, wsClient } from "./_ws.ts";

const ANA: SocketCaller = { master: false, user: { objectId: "ana", roles: [] } };
const BOB: SocketCaller = { master: false, user: { objectId: "bob", roles: ["staff"] } };
const SESSIONS: Record<string, SocketCaller> = { "t-ana": ANA, "t-bob": BOB };
const SCHEMAS: Record<string, any> = {
  Note: { className: "Note" },
  StaffOnly: { className: "StaffOnly", clp: { find: { "role:staff": true } } },
};

function rig(extra: Partial<LiveQueryDeps> = {}) {
  const lq = createLiveQueryServer({
    schema: { resolve: async (c) => SCHEMAS[c] ?? null },
    authenticate: async (t) => SESSIONS[t] ?? null,
    runTrigger: async () => ({ ran: false }),
    log: () => {},
    ...extra,
  });
  const srv = serve((req) =>
    lq.handleUpgrade(req, {
      appId: "app",
      masterKey: new URL(req.url).searchParams.get("master") === "1" ? true : undefined,
    } as any)
  );
  return {
    lq,
    async client(token?: string, master = false) {
      const c = await wsClient(srv.url(`/livequery?appId=app${master ? "&master=1" : ""}`));
      c.send({ op: "connect", applicationId: "app", sessionToken: token });
      return c;
    },
    async stop() {
      lq.closeAll();
      await srv.server.shutdown();
    },
  };
}

const note = (id: string, fields: Record<string, unknown>) => ({
  objectId: id,
  createdAt: "2026-11-30T00:00:00.000Z",
  ...fields,
});

Deno.test("livequery: connect, subscribe, create event only when the query matches", async () => {
  const r = rig();
  try {
    const ana = await r.client("t-ana");
    const connected = await ana.nextOf("connected");
    assert(typeof connected.clientId === "string");
    ana.send({
      op: "subscribe",
      requestId: 1,
      query: { className: "Note", where: { room: "r1" } },
    });
    assertEquals((await ana.nextOf("subscribed")).requestId, 1);

    await r.lq.publish("create", "Note", note("n1", { room: "r2", ACL: { ana: { r: true } } }));
    assert(await ana.silent(), "an object outside the query is not sent");
    await r.lq.publish("create", "Note", note("n2", { room: "r1", ACL: { ana: { r: true } } }));
    const ev = await ana.nextOf("create");
    assertEquals(ev.requestId, 1);
    assertEquals(ev.clientId, connected.clientId);
    assertEquals(ev.object.objectId, "n2");
    assertEquals(ev.object.className, "Note");
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: each event is filtered by the subscriber's ACL", async () => {
  const r = rig();
  try {
    const ana = await r.client("t-ana"), bob = await r.client("t-bob");
    for (const c of [ana, bob]) {
      await c.nextOf("connected");
      c.send({ op: "subscribe", requestId: 7, query: { className: "Note", where: {} } });
      await c.nextOf("subscribed");
    }
    await r.lq.publish("create", "Note", note("private", { ACL: { ana: { r: true, w: true } } }));
    assertEquals((await ana.nextOf("create")).object.objectId, "private");
    assert(await bob.silent(), "Bob must not receive Ana's private object");

    await r.lq.publish("create", "Note", note("staff", { ACL: { "role:staff": { r: true } } }));
    assertEquals((await bob.nextOf("create")).object.objectId, "staff");
    assert(await ana.silent());

    await r.lq.publish("create", "Note", note("public", { ACL: { "*": { r: true } } }));
    assertEquals((await ana.nextOf("create")).object.objectId, "public");
    assertEquals((await bob.nextOf("create")).object.objectId, "public");

    // Ana's object becomes readable by Bob: for him it enters; it was never his, so no `original`.
    await r.lq.publish(
      "update",
      "Note",
      note("private", { ACL: { ana: { r: true }, bob: { r: true } } }),
      note("private", { ACL: { ana: { r: true, w: true } } }),
    );
    const enter = await bob.nextOf("enter");
    assertEquals(enter.object.objectId, "private");
    assertEquals(enter.original, undefined);
    assertEquals((await ana.nextOf("update")).original.objectId, "private");
    await ana.close();
    await bob.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: watch sends the updates and creations that touch one of its fields", async () => {
  const r = rig();
  try {
    const ana = await r.client("t-ana");
    await ana.nextOf("connected");
    ana.send({
      op: "subscribe",
      requestId: 2,
      query: { className: "Note", where: { done: false }, watch: ["n", "tags"] },
    });
    await ana.nextOf("subscribed");
    const at = (more: Record<string, unknown>) =>
      note("a", { done: false, n: 1, tags: ["x"], ACL: { ana: { r: true } }, ...more });
    await r.lq.publish("update", "Note", at({ title: "b" }), at({ title: "a" }));
    await r.lq.publish("create", "Note", at({ n: undefined, tags: undefined }));
    assert(await ana.silent());
    await r.lq.publish("update", "Note", at({ tags: ["x", "y"] }), at({}));
    assertEquals((await ana.next()).op, "update");
    await r.lq.publish("create", "Note", at({}));
    assertEquals((await ana.next()).op, "create");
    // Whatever changed: it stopped matching, or it is gone.
    await r.lq.publish("update", "Note", at({ done: true }), at({}));
    assertEquals((await ana.next()).op, "leave");
    await r.lq.publish("delete", "Note", at({}));
    assertEquals((await ana.next()).op, "delete");
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: update, enter, leave and delete follow the query before and after", async () => {
  const r = rig();
  try {
    const ana = await r.client("t-ana");
    await ana.nextOf("connected");
    ana.send({
      op: "subscribe",
      requestId: 2,
      query: { className: "Note", where: { done: false } },
    });
    await ana.nextOf("subscribed");
    const acl = { ana: { r: true } };
    await r.lq.publish(
      "update",
      "Note",
      note("a", { done: false, n: 2, ACL: acl }),
      note("a", { done: false, n: 1, ACL: acl }),
    );
    assertEquals((await ana.next()).op, "update");
    await r.lq.publish(
      "update",
      "Note",
      note("a", { done: false, ACL: acl }),
      note("a", { done: true, ACL: acl }),
    );
    assertEquals((await ana.next()).op, "enter");
    await r.lq.publish(
      "update",
      "Note",
      note("a", { done: true, ACL: acl }),
      note("a", { done: false, ACL: acl }),
    );
    assertEquals((await ana.next()).op, "leave");
    await r.lq.publish("delete", "Note", note("b", { done: false, ACL: acl }));
    assertEquals((await ana.next()).op, "delete");
    await r.lq.publish(
      "update",
      "Note",
      note("c", { done: true, ACL: acl }),
      note("c", { done: true, ACL: acl }),
    );
    assert(await ana.silent());
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: by area and by the values of a list; not by text", async () => {
  const r = rig();
  try {
    const ana = await r.client("t-ana");
    await ana.nextOf("connected");
    const geo = (latitude: number) => ({ __type: "GeoPoint", latitude, longitude: 1 });
    const where = {
      area: { $geoIntersects: { $point: geo(1) } },
      at: { $nearSphere: geo(1), $maxDistanceInKilometers: 1 },
      tags: { $containedBy: ["a", "b"] },
    };
    ana.send({ op: "subscribe", requestId: 1, query: { className: "Note", where } });
    await ana.nextOf("subscribed");
    const square = (n: number) => ({
      __type: "Polygon",
      coordinates: [[n, 0], [n, 2], [n + 2, 2], [n + 2, 0]],
    });
    const ACL = { ana: { r: true } };
    const good = { area: square(0), at: geo(1), tags: ["a"], ACL };
    await r.lq.publish("create", "Note", note("far", { ...good, area: square(5) }));
    await r.lq.publish("create", "Note", note("away", { ...good, at: geo(2) }));
    await r.lq.publish("create", "Note", note("other", { ...good, tags: ["a", "c"] }));
    await r.lq.publish("create", "Note", note("good", good));
    assertEquals((await ana.next()).object.objectId, "good");
    ana.send({
      op: "subscribe",
      requestId: 2,
      query: { className: "Note", where: { title: { $text: { $search: { $term: "x" } } } } },
    });
    const refused = await ana.nextOf("error");
    assertEquals([refused.requestId, refused.code], [2, 102]);
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: server classes, unknown classes, CLP and sessions", async () => {
  const r = rig();
  try {
    const ana = await r.client("t-ana");
    await ana.nextOf("connected");
    ana.send({ op: "subscribe", requestId: 1, query: { className: "_User", where: {} } });
    let err = await ana.nextOf("error");
    assertEquals([err.requestId, err.code], [1, 119]);
    ana.send({ op: "subscribe", requestId: 2, query: { className: "Ghost", where: {} } });
    err = await ana.nextOf("error");
    assertEquals([err.requestId, err.code], [2, 119]);
    ana.send({ op: "subscribe", requestId: 3, query: { className: "StaffOnly", where: {} } });
    err = await ana.nextOf("error");
    assertEquals([err.requestId, err.code], [3, 119]);
    ana.send({
      op: "subscribe",
      requestId: 4,
      query: { className: "Note", where: { $where: "1" } },
    });
    err = await ana.nextOf("error");
    assertEquals([err.requestId, err.code], [4, 102]);
    await r.lq.publish("create", "_User", { objectId: "u", ACL: { ana: { r: true } } });
    assert(await ana.silent(), "nothing for a refused subscription");
    await ana.close();

    // Bob has the staff role: the CLP lets him.
    const bob = await r.client("t-bob");
    await bob.nextOf("connected");
    bob.send({ op: "subscribe", requestId: 1, query: { className: "StaffOnly", where: {} } });
    assertEquals((await bob.nextOf("subscribed")).requestId, 1);
    await bob.close();

    // No session: may connect, may not subscribe.
    const anon = await r.client(undefined);
    await anon.nextOf("connected");
    anon.send({ op: "subscribe", requestId: 1, query: { className: "Note", where: {} } });
    assertEquals((await anon.nextOf("error")).code, 209);
    await anon.close();

    // A bad session token closes the socket.
    const bad = await r.client("t-nobody");
    assertEquals((await bad.nextOf("error")).code, 209);
    assertEquals((await bad.closed).code, 4001);

    // The master key (from the headers, which the pipeline only accepts from localhost) reaches `_` classes.
    const master = await r.client(undefined, true);
    await master.nextOf("connected");
    master.send({ op: "subscribe", requestId: 1, query: { className: "_User", where: {} } });
    await master.nextOf("subscribed");
    await r.lq.publish("create", "_User", { objectId: "u2", ACL: {} });
    assertEquals((await master.nextOf("create")).object.objectId, "u2");
    await master.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: unsubscribe stops the events", async () => {
  const r = rig();
  try {
    const ana = await r.client("t-ana");
    await ana.nextOf("connected");
    ana.send({ op: "subscribe", requestId: 5, query: { className: "Note", where: {} } });
    await ana.nextOf("subscribed");
    ana.send({ op: "unsubscribe", requestId: 5 });
    assertEquals((await ana.nextOf("unsubscribed")).requestId, 5);
    await r.lq.publish("create", "Note", note("x", { ACL: { ana: { r: true } } }));
    assert(await ana.silent());
    assertEquals(r.lq.stats().subscriptions, 0);
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: beforeConnect, beforeSubscribe and afterLiveQueryEvent", async () => {
  const calls: string[] = [];
  const r = rig({
    runTrigger: async (category, key, req: any) => {
      calls.push(`${category}:${key}`);
      if (category === "beforeConnect" && req.user?.objectId === "bob") {
        throw new Error("Bob is banned");
      }
      if (category === "beforeSubscribe") req.query.where = { ...req.query.where, room: "lobby" };
      if (category === "afterLiveQueryEvent") {
        if (req.object.secret) req.sendEvent = false;
        req.object = { ...req.object, seen: true };
      }
      return { ran: true };
    },
  });
  try {
    const bob = await r.client("t-bob");
    const err = await bob.nextOf("error");
    assertEquals(err.code, 141);
    assertEquals(err.error, "Bob is banned");
    await bob.closed;

    const ana = await r.client("t-ana");
    await ana.nextOf("connected");
    ana.send({ op: "subscribe", requestId: 1, query: { className: "Note", where: {} } });
    await ana.nextOf("subscribed");
    const acl = { ana: { r: true } };
    await r.lq.publish("create", "Note", note("elsewhere", { room: "kitchen", ACL: acl }));
    assert(await ana.silent(), "beforeSubscribe narrowed the query to the lobby");
    await r.lq.publish("create", "Note", note("hidden", { room: "lobby", secret: true, ACL: acl }));
    assert(await ana.silent(), "afterLiveQueryEvent dropped it");
    await r.lq.publish("create", "Note", note("ok", { room: "lobby", ACL: acl }));
    const ev = await ana.nextOf("create");
    assertEquals([ev.object.objectId, ev.object.seen], ["ok", true]);
    assert(calls.includes("beforeSubscribe:Note"));
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: limits (subscriptions per connection, message size)", async () => {
  const r = rig({ limits: { maxSubscriptionsPerConnection: 1, maxMessageBytes: 1024 } });
  try {
    const ana = await r.client("t-ana");
    await ana.nextOf("connected");
    ana.send({ op: "subscribe", requestId: 1, query: { className: "Note", where: {} } });
    await ana.nextOf("subscribed");
    ana.send({ op: "subscribe", requestId: 2, query: { className: "Note", where: {} } });
    assertEquals((await ana.nextOf("error")).code, 303);
    ana.send({
      op: "subscribe",
      requestId: 3,
      query: { className: "Note", where: { x: "y".repeat(2000) } },
    });
    assertEquals((await ana.closed).code, 1009);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: a plain GET is not upgraded", async () => {
  const lq = createLiveQueryServer({
    schema: { resolve: async () => null },
    authenticate: async () => null,
  });
  const res = lq.handleUpgrade(new Request("http://x/livequery"), { appId: "a" } as any);
  assertEquals(res.status, 426);
  await res.body?.cancel();
});

Deno.test("livequery: onLiveQueryEvent observes connects, subscriptions and disconnects", async () => {
  const events: any[] = [];
  const r = rig({
    runTrigger: async (category, _key, req: any) => {
      if (category !== "onLiveQueryEvent") return { ran: false };
      events.push(req);
      throw new Error("an observer that fails changes nothing");
    },
  });
  const settle = async (n: number) => {
    for (let i = 0; i < 50 && events.length < n; i++) {
      await new Promise((ok) => setTimeout(ok, 10));
    }
  };
  try {
    const ana = await r.client("t-ana");
    await ana.nextOf("connected");
    ana.send({ op: "subscribe", requestId: 1, query: { className: "Note", where: {} } });
    await ana.nextOf("subscribed");
    ana.send({ op: "subscribe", requestId: 2, query: { className: "Nope", where: {} } });
    await ana.nextOf("error");
    ana.send({ op: "unsubscribe", requestId: 1 });
    await ana.nextOf("unsubscribed");
    await ana.close();
    await settle(6);
    const nobody = await r.client("t-nobody");
    await nobody.nextOf("error");
    await nobody.closed;
    await settle(9);
    const anaId = events[0].clientId;
    const anaEvents = events.filter((e) => e.clientId === anaId);
    assertEquals(
      anaEvents.map((e) => [e.event, e.clients, e.subscriptions, e.requestId, e.className]),
      [
        ["ws_connect", 1, 0, undefined, undefined],
        ["connect", 1, 0, undefined, undefined],
        ["subscribe", 1, 1, 1, "Note"],
        ["subscribe_error", 1, 1, 2, undefined],
        ["unsubscribe", 1, 0, 1, "Note"],
        ["ws_disconnect", 0, 0, undefined, undefined],
      ],
    );
    assertEquals(anaEvents[1].sessionToken, "t-ana");
    assertEquals([anaEvents[1].useMasterKey, anaEvents[1].user.objectId], [false, "ana"]);
    assertEquals(anaEvents[3].error.code, 119);
    const other = events.filter((e) => e.clientId !== anaId).map((e) => e.event);
    assertEquals(other, ["ws_connect", "connect_error", "ws_disconnect"]);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: a leave caused by the ACL names the object and sends none of its new fields", async () => {
  const r = rig();
  try {
    const bob = await r.client("t-bob");
    await bob.nextOf("connected");
    bob.send({ op: "subscribe", requestId: 3, query: { className: "Note", where: {} } });
    await bob.nextOf("subscribed");
    // The owner makes the note private and writes a secret in the same save.
    await r.lq.publish(
      "update",
      "Note",
      note("p", { secret: "new private text", ACL: { ana: { r: true, w: true } } }),
      note("p", { title: "public", ACL: { "*": { r: true }, ana: { r: true, w: true } } }),
    );
    const ev = await bob.nextOf("leave");
    assertEquals(ev.object.objectId, "p");
    assertEquals(ev.object.secret, undefined);
    assertEquals(ev.object.ACL, undefined);
    assertEquals(ev.original.title, "public", "the version it could read may still be sent");
    await bob.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: a leave because the query stopped matching still carries the readable object", async () => {
  const r = rig();
  try {
    const bob = await r.client("t-bob");
    await bob.nextOf("connected");
    bob.send({
      op: "subscribe",
      requestId: 4,
      query: { className: "Note", where: { done: false } },
    });
    await bob.nextOf("subscribed");
    const pub = { "*": { r: true } };
    await r.lq.publish(
      "update",
      "Note",
      note("q", { done: true, ACL: pub }),
      note("q", { done: false, ACL: pub }),
    );
    assertEquals((await bob.nextOf("leave")).object.done, true);
    await bob.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: the session recheck refreshes the subscriber's roles", async () => {
  const sessions: Record<string, SocketCaller> = {
    "t-eve": { master: false, user: { objectId: "eve", roles: [] } },
  };
  const r = rig({
    authenticate: async (t) => sessions[t] ?? null,
    limits: { sessionRecheckMs: 50 },
  });
  try {
    const eve = await r.client("t-eve");
    await eve.nextOf("connected");
    eve.send({ op: "subscribe", requestId: 1, query: { className: "Note", where: {} } });
    await eve.nextOf("subscribed");
    await r.lq.publish("create", "Note", note("s1", { ACL: { "role:staff": { r: true } } }));
    assert(await eve.silent(), "not in the role yet");
    // Added to the role: the next recheck picks it up.
    sessions["t-eve"] = { master: false, user: { objectId: "eve", roles: ["staff"] } };
    await new Promise((res) => setTimeout(res, 200));
    await r.lq.publish("create", "Note", note("s2", { ACL: { "role:staff": { r: true } } }));
    assertEquals((await eve.nextOf("create")).object.objectId, "s2");
    await eve.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: whereGuard (fieldEncryption) refuses a where at subscribe and update time", async () => {
  const { ZenithError, ZenithErrorCode } = await import("../../src/core/errors.ts");
  const seen: Array<[string, unknown]> = [];
  const r = rig({
    whereGuard: async (className, where) => {
      seen.push([className, where]);
      if (JSON.stringify(where).includes("$regex")) {
        throw new ZenithError(ZenithErrorCode.INVALID_QUERY, "Note.ssn is encrypted.", 400);
      }
    },
  });
  try {
    const ana = await r.client("t-ana");
    await ana.nextOf("connected");
    ana.send({
      op: "subscribe",
      requestId: 1,
      query: { className: "Note", where: { ssn: { $regex: "^12" } } },
    });
    const err = await ana.nextOf("error");
    assertEquals([err.requestId, err.code], [1, 102]);
    ana.send({ op: "subscribe", requestId: 2, query: { className: "Note", where: { ssn: "1" } } });
    assertEquals((await ana.nextOf("subscribed")).requestId, 2);
    ana.send({
      op: "update",
      requestId: 2,
      query: { className: "Note", where: { ssn: { $regex: "1" } } },
    });
    assertEquals((await ana.nextOf("error")).code, 102);
    assertEquals(seen.map(([c]) => c), ["Note", "Note", "Note"]);
    await r.lq.publish("create", "Note", note("n1", { ssn: "1", ACL: { ana: { r: true } } }));
    assertEquals((await ana.nextOf("create")).object.objectId, "n1", "the refused update left it");
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: each subscriber gets the file URLs it may open, never the writer's", async () => {
  const r = rig({
    signFiles: async (objects, caller) => {
      for (const o of objects) {
        if (caller.user?.objectId === "ana") o.photo.url = "signed-for-ana";
        else delete o.photo.url;
      }
    },
  });
  const stored = { __type: "File", name: "p.png", url: "signed-for-the-writer" };
  try {
    const [ana, bob] = [await r.client("t-ana"), await r.client("t-bob")];
    for (const c of [ana, bob]) {
      await c.nextOf("connected");
      c.send({ op: "subscribe", requestId: 1, query: { className: "Note", where: {} } });
      await c.nextOf("subscribed");
    }
    const row = note("n1", { photo: stored, ACL: { "*": { r: true } } });
    await r.lq.publish("update", "Note", row, row);
    const [a, b] = [await ana.nextOf("update"), await bob.nextOf("update")];
    assertEquals([a.object.photo.url, a.original.photo.url], ["signed-for-ana", "signed-for-ana"]);
    assertEquals([b.object.photo.url, b.original.photo.url], [undefined, undefined]);
    assertEquals(b.object.photo.name, "p.png");
    assertEquals(stored.url, "signed-for-the-writer", "the published object is not changed");
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: one user cannot take every connection", async () => {
  const r = rig({ limits: { maxConnectionsPerUser: 2 } });
  try {
    for (let i = 0; i < 2; i++) await (await r.client("t-ana")).nextOf("connected");
    assertEquals((await (await r.client("t-ana")).nextOf("error")).code, 303);
    await (await r.client("t-bob")).nextOf("connected");
  } finally {
    await r.stop();
  }
});
