/**
 * The media room signaling server over real WebSockets, with fake sessions: join, relay only to the target,
 * peer_left, sessions, beforeWatch and limits. The path through `createZenithApp` is in realtime-e2e.test.ts.
 */
import { createHmac } from "node:crypto";
import { assert, assertEquals, assertThrows } from "@std/assert";
import { iceServersFrom } from "../../src/traits/media/ice-servers.ts";
import { createMediaRoomServer, type MediaRoomDeps } from "../../src/traits/media/media-room.ts";
import { tenantDoor } from "../../src/traits/media/tenant-door.ts";
import type { SocketCaller } from "../../src/core/ws.ts";
import { Zen } from "../../src/core/cloud.ts";
import { serve, wsClient } from "./_ws.ts";

const SESSIONS: Record<string, SocketCaller> = {
  "t-ana": { master: false, user: { objectId: "ana", roles: [] } },
  "t-bob": { master: false, user: { objectId: "bob", roles: [] } },
  "t-eve": { master: false, user: { objectId: "eve", roles: [] } },
};

function rig(extra: Partial<MediaRoomDeps> = {}) {
  const rooms = createMediaRoomServer({
    authenticate: async (t) => SESSIONS[t] ?? null,
    runTrigger: async () => ({ ran: false }),
    log: () => {},
    ...extra,
  });
  const srv = serve((req) => {
    const roomId = new URL(req.url).pathname.split("/media/")[1] ?? "";
    return rooms.handleUpgrade(req, { appId: "app" } as any, roomId);
  });
  return {
    rooms,
    url: (room: string) => srv.url(`/media/${room}?appId=app`),
    async join(room: string, token?: string, username?: string, inUrl = false) {
      const c = await wsClient(
        srv.url(`/media/${room}?appId=app${inUrl && token ? `&sessionToken=${token}` : ""}`),
      );
      c.send({ type: "join", sessionToken: inUrl ? undefined : token, username, e2eeMode: "off" });
      return c;
    },
    async stop() {
      rooms.closeAll();
      await srv.server.shutdown();
    },
  };
}

Deno.test("media room: whoever enters gets the TURN server with a credential of their own", async () => {
  const r = rig();
  r.rooms.useIceServers(
    iceServersFrom({
      iceServers: [{ urls: "stun:stun.example.com:3478" }],
      turn: { urls: ["turn:turn.example.com:3478"], secret: "north-wind-and-sun", ttlSeconds: 600 },
    }, () => 1_700_000_000_000)!,
  );
  try {
    const ana = await r.join("room-1", "t-ana", "Ana");
    assertEquals((await ana.nextOf("joined")).iceServers, [
      { urls: "stun:stun.example.com:3478" },
      {
        urls: ["turn:turn.example.com:3478"],
        username: "1700000600:ana",
        // As coturn computes it, here with another implementation.
        credential: createHmac("sha1", "north-wind-and-sun").update("1700000600:ana").digest(
          "base64",
        ),
      },
    ]);
    const nobody = await r.join("room-1", "t-nobody");
    assertEquals((await nobody.next()).iceServers, undefined, "nothing without a session");
  } finally {
    await r.stop();
  }
});

Deno.test("media config: a bad address, a short secret or an odd lifetime stop the boot", () => {
  const turn = { urls: ["turn:t.example.com"], secret: "north-wind-and-sun" };
  assertEquals(iceServersFrom(undefined), undefined);
  assertEquals(iceServersFrom({}), undefined);
  for (
    const bad of [
      { iceServers: [{ urls: "https://t.example.com" }] },
      { turn: { ...turn, urls: ["stun:t.example.com"] } },
      { turn: { ...turn, urls: [] } },
      { turn: { ...turn, secret: "short" } },
      { turn: { ...turn, ttlSeconds: 60 } },
    ]
  ) assertThrows(() => iceServersFrom(bad), Error, "media.");
});

Deno.test("media room: join, peer_joined, relay only to the target, peer_left", async () => {
  const r = rig();
  try {
    const ana = await r.join("room-1", "t-ana", "Ana");
    const joined = await ana.nextOf("joined");
    assertEquals([joined.participantId, joined.participants], ["ana", []]);

    const bob = await r.join("room-1", "t-bob", "Bob", true); // session in the URL, as the SDK sends it
    assertEquals((await bob.nextOf("joined")).participants, [{
      participantId: "ana",
      username: "Ana",
    }]);
    const pj = await ana.nextOf("peer_joined");
    assertEquals([pj.participantId, pj.username], ["bob", "Bob"]);

    const eve = await r.join("room-1", "t-eve", "Eve");
    await eve.nextOf("joined");
    await ana.nextOf("peer_joined");
    await bob.nextOf("peer_joined");

    // Ana offers to Bob: only Bob receives it, wrapped, with Ana as the sender.
    ana.send({ type: "offer", target: "bob", offer: 7, sdp: { type: "offer", sdp: "v=0" } });
    const sig = await bob.nextOf("standard_signal");
    assertEquals(sig.senderId, "ana");
    assertEquals(sig.payload, {
      type: "offer",
      sdp: { type: "offer", sdp: "v=0" },
      offer: 7,
      username: "Ana",
    });
    assert(await eve.silent(), "Eve must not see a signal meant for Bob");

    bob.send({ type: "candidate", target: "ana", candidate: { candidate: "c1" } });
    assertEquals((await ana.nextOf("standard_signal")).payload.candidate, { candidate: "c1" });

    // A target outside the room (or unknown) is an error for the sender, nothing for anyone else.
    ana.send({ type: "answer", target: "mallory", sdp: {} });
    assertEquals((await ana.nextOf("error")).code, 101);

    await bob.close();
    assertEquals((await ana.nextOf("peer_left")).participantId, "bob");
    assertEquals((await eve.nextOf("peer_left")).participantId, "bob");
    await ana.close();
    await eve.close();
    assertEquals(r.rooms.stats(), { rooms: 0, participants: 0 });
  } finally {
    await r.stop();
  }
});

Deno.test("media room: rooms are separate", async () => {
  const r = rig();
  try {
    const ana = await r.join("a", "t-ana");
    await ana.nextOf("joined");
    const bob = await r.join("b", "t-bob");
    await bob.nextOf("joined");
    assert(await ana.silent(), "no peer_joined across rooms");
    ana.send({ type: "offer", target: "bob", sdp: {} });
    assertEquals((await ana.nextOf("error")).code, 101);
    assert(await bob.silent());
    await ana.close();
    await bob.close();
  } finally {
    await r.stop();
  }
});

Deno.test("media room: no session, a bad session or no join is refused", async () => {
  const r = rig();
  try {
    const anon = await r.join("room", undefined);
    assertEquals((await anon.nextOf("error")).code, 355);
    assertEquals((await anon.closed).code, 4001);

    const bad = await r.join("room", "t-nobody");
    assertEquals((await bad.nextOf("error")).code, 209);
    assertEquals((await bad.closed).code, 4001);
    assertEquals(r.rooms.stats(), { rooms: 0, participants: 0 });
  } finally {
    await r.stop();
  }
});

Deno.test("media room: a signal before join closes the socket", async () => {
  const rooms = createMediaRoomServer({ authenticate: async () => null, log: () => {} });
  const srv = serve((req) => rooms.handleUpgrade(req, { appId: "app" } as any, "room"));
  try {
    const c = await wsClient(srv.url("/media/room"));
    c.send({ type: "offer", target: "ana", sdp: {} });
    assertEquals((await c.nextOf("error")).code, 355);
    assertEquals((await c.closed).code, 4001);
  } finally {
    await srv.server.shutdown();
  }
});

Deno.test("media room: beforeWatch decides who joins; the room has a size limit", async () => {
  const r = rig({
    limits: { maxParticipantsPerRoom: 2 },
    runTrigger: async (category, _key, req: any) => {
      if (category === "beforeWatch" && req.roomId === "vip" && req.user?.objectId !== "ana") {
        throw new Error("VIP only");
      }
      return { ran: true };
    },
  });
  try {
    const bob = await r.join("vip", "t-bob");
    const err = await bob.nextOf("error");
    assertEquals([err.code, err.error], [355, "VIP only"]);
    await bob.closed;

    const a = await r.join("small", "t-ana");
    await a.nextOf("joined");
    const b = await r.join("small", "t-bob");
    await b.nextOf("joined");
    const e = await r.join("small", "t-eve");
    assertEquals((await e.nextOf("error")).code, 352);
    await e.closed;

    // The same user joining again replaces the old socket, without peer_left.
    await a.nextOf("peer_joined");
    const a2 = await r.join("small", "t-ana");
    await a2.nextOf("joined");
    assertEquals((await a.closed).code, 4002);
    assertEquals((await b.nextOf("peer_joined")).participantId, "ana");
    assert(await b.silent(), "no peer_left for a replaced socket");
    await a2.close();
    await b.close();
  } finally {
    await r.stop();
  }
});

Deno.test("media room: invalid room ids and plain GETs are refused before the upgrade", async () => {
  const rooms = createMediaRoomServer({ authenticate: async () => null });
  const plain = rooms.handleUpgrade(new Request("http://x/media/r"), { appId: "a" } as any, "r");
  assertEquals(plain.status, 426);
  await plain.body?.cancel();
  const req = new Request("http://x/media/..", { headers: { upgrade: "websocket" } });
  const bad = rooms.handleUpgrade(req, { appId: "a" } as any, "../etc");
  assertEquals(bad.status, 400);
  await bad.body?.cancel();
});

Deno.test("media room: beforePublish refuses or rewrites offers and answers; candidates skip it", async () => {
  const seen: any[] = [];
  const r = rig({
    runTrigger: async (category, _key, req: any) => {
      if (category !== "beforePublish") return { ran: false };
      seen.push({ ...req });
      if (req.sdp?.sdp === "forbidden") throw new Error("No video here");
      if (req.type === "answer") req.sdp = { type: "answer", sdp: "rewritten" };
      return { ran: true };
    },
  });
  try {
    const ana = await r.join("pub", "t-ana", "Ana");
    await ana.nextOf("joined");
    const bob = await r.join("pub", "t-bob", "Bob");
    await bob.nextOf("joined");
    await ana.nextOf("peer_joined");

    ana.send({ type: "offer", target: "bob", sdp: { type: "offer", sdp: "forbidden" } });
    const err = await ana.nextOf("error");
    assertEquals([err.code, err.error], [355, "No video here"]);
    assert(await bob.silent(), "a refused offer is not relayed");

    ana.send({ type: "offer", target: "bob", sdp: { type: "offer", sdp: "v=0" } });
    assertEquals((await bob.nextOf("standard_signal")).payload.sdp, { type: "offer", sdp: "v=0" });
    bob.send({ type: "answer", target: "ana", sdp: { type: "answer", sdp: "v=0" } });
    assertEquals((await ana.nextOf("standard_signal")).payload.sdp, {
      type: "answer",
      sdp: "rewritten",
    });
    bob.send({ type: "candidate", target: "ana", candidate: { candidate: "c1" } });
    await ana.nextOf("standard_signal");

    assertEquals(
      seen.map((s) => [s.type, s.participantId, s.target, s.roomId, s.user?.objectId]),
      [
        ["offer", "ana", "bob", "pub", "ana"],
        ["offer", "ana", "bob", "pub", "ana"],
        ["answer", "bob", "ana", "pub", "bob"],
      ],
    );
    await ana.close();
    await bob.close();
  } finally {
    await r.stop();
  }
});

Deno.test("media room: onStreamEvent hears join, publish and leave; a failing one changes nothing", async () => {
  const events: any[] = [];
  const r = rig({
    runTrigger: async (category, _key, req: any) => {
      if (category !== "onStreamEvent") return { ran: false };
      events.push(req);
      throw new Error("observer bug");
    },
  });
  try {
    const ana = await r.join("ev", "t-ana");
    await ana.nextOf("joined");
    const bob = await r.join("ev", "t-bob");
    await bob.nextOf("joined");
    await ana.nextOf("peer_joined");
    ana.send({ type: "offer", target: "bob", sdp: { type: "offer", sdp: "v=0" } });
    await bob.nextOf("standard_signal");
    await bob.close();
    await ana.nextOf("peer_left");
    await ana.close();
    for (let i = 0; i < 50 && events.length < 5; i++) {
      await new Promise((ok) => setTimeout(ok, 10));
    }
    assertEquals(
      events.map((e) => [e.event, e.participantId, e.participants, e.target, e.roomId]),
      [
        ["join", "ana", 1, undefined, "ev"],
        ["join", "bob", 2, undefined, "ev"],
        ["publish", "ana", 2, "bob", "ev"],
        ["leave", "bob", 1, undefined, "ev"],
        ["leave", "ana", 0, undefined, "ev"],
      ],
    );
    assertEquals(events[2].type, "offer");
  } finally {
    await r.stop();
  }
});

Deno.test("media room: what Zen.Cloud.beforePublish leaves in request.sdp is what the other member gets", async () => {
  Zen.Cloud.beforePublish((request) => {
    request.sdp = { type: "offer", sdp: `${(request.sdp as { sdp: string }).sdp} limited` };
  });
  // Without a stand-in for the triggers: Cloud Code gets a copy of the request.
  const r = rig({ runTrigger: undefined });
  try {
    const ana = await r.join("cloud", "t-ana");
    await ana.nextOf("joined");
    const bob = await r.join("cloud", "t-bob");
    await bob.nextOf("joined");
    ana.send({ type: "offer", target: "bob", sdp: { type: "offer", sdp: "v=0" } });
    assertEquals((await bob.nextOf("standard_signal")).payload.sdp.sdp, "v=0 limited");
  } finally {
    Zen.Cloud.beforePublish(() => {});
    await r.stop();
  }
});

const MEMBERS = new Set(["acme:ana", "acme:bob", "globex:ana", "globex:eve", "frozen:ana"]);
const STATUS: Record<string, string> = {
  acme: "active",
  globex: "active",
  frozen: "suspended",
};
const CUSTOMERS = {
  getTenant: async (t: string) => STATUS[t] ? { status: STATUS[t] } : null,
  memberRole: async (t: string, u: string) => MEMBERS.has(`${t}:${u}`) ? "member" : null,
};

Deno.test("media room: each customer has its own room, for its members while it is active", async () => {
  const hooks: any[] = [];
  const r = rig({
    tenants: tenantDoor(() => CUSTOMERS),
    runTrigger: async (kind, _class, request) => {
      const { event, roomId, tenantId } = request as any;
      hooks.push([event ?? kind, roomId, tenantId]);
      return { ran: true } as any;
    },
  });
  const enter = async (token: string, tenantId?: unknown) => {
    const c = await wsClient(r.url("lobby"));
    c.send({ type: "join", sessionToken: token, tenantId });
    return c;
  };
  try {
    const ana = await enter("t-ana", "acme");
    assertEquals((await ana.nextOf("joined")).participants, []);
    const eve = await enter("t-eve", "globex");
    assertEquals((await eve.nextOf("joined")).participants, []);
    const alone = await enter("t-eve");
    assertEquals((await alone.nextOf("joined")).participants, [], "the room without a customer");
    const bob = await enter("t-bob", "acme");
    assertEquals((await bob.nextOf("joined")).participants.map((p: any) => p.participantId), [
      "ana",
    ]);
    assertEquals((await ana.nextOf("peer_joined")).participantId, "bob");
    assert(await eve.silent(), "the other customer hears nothing");

    ana.send({ type: "offer", target: "eve", sdp: {} });
    assertEquals((await ana.nextOf("error")).code, 101, "nobody of another customer is a target");
    ana.send({ type: "offer", target: "bob", sdp: {} });
    await bob.nextOf("standard_signal");
    assertEquals(hooks.filter((h) => h[2] === undefined).length, 2, "beforeWatch and join of one");
    for (const kind of ["beforeWatch", "join", "beforePublish", "publish"]) {
      assert(hooks.some((h) => `${h}` === `${kind},lobby,acme`), kind);
    }

    const before = hooks.length;
    for (const [token, tenant] of [["t-eve", "acme"], ["t-ana", "frozen"], ["t-ana", "none"]]) {
      const no = await enter(token, tenant);
      assertEquals((await no.nextOf("error")).code, 119, tenant);
      assertEquals((await no.closed).code, 4003);
    }
    for (const bad of ["../acme", 7, ""]) {
      const no = await enter("t-ana", bad);
      assertEquals((await no.nextOf("error")).code, 142, `${bad}`);
    }
    assertEquals(hooks.length, before, "a refused customer does not reach Cloud Code");
  } finally {
    await r.stop();
  }
});

Deno.test("media room: without the multiTenant piece, the tenantId of the SDK changes nothing", async () => {
  const seen: any[] = [];
  const r = rig({
    tenants: tenantDoor(() => undefined),
    runTrigger: async (_k, _c, request) => {
      seen.push((request as any).tenantId);
      return { ran: true } as any;
    },
  });
  try {
    const ana = await r.join("lobby", "t-ana");
    await ana.nextOf("joined");
    const bob = await wsClient(ana.ws.url);
    bob.send({ type: "join", sessionToken: "t-bob", tenantId: "acme" });
    assertEquals((await bob.nextOf("joined")).participants.length, 1);
    assertEquals(new Set(seen), new Set([undefined]));
  } finally {
    await r.stop();
  }
});

Deno.test("media room: whoever loses their session or their customer leaves the call; a failure takes out nobody", async () => {
  const state = {
    sessions: new Set(["s-ana", "s-bob", "s-eve"]),
    tokens: new Map([["t-ana", "ana"], ["t-bob", "bob"], ["t-eve", "eve"], ["jwt-eve", "eve"]]),
    members: new Set(["ana", "bob", "eve"]),
    status: "active",
    away: false,
  };
  const up = <T>(v: T): Promise<T> =>
    state.away ? Promise.reject(new Error("the database is away")) : Promise.resolve(v);
  const r = rig({
    // As the pipeline does: a failure is no caller.
    authenticate: async (t) => {
      const id = state.away ? undefined : state.tokens.get(t);
      return id ? { master: false, user: { objectId: id, roles: [] } } : null;
    },
    sessions: {
      ref: async (t) => t.startsWith("t-") ? t.replace("t-", "s-").replace(/-2$/, "") : null,
      stands: (ref) => up(state.sessions.has(ref)),
    },
    probe: () => up(null),
    tenants: tenantDoor(() => ({
      getTenant: () => up({ status: state.status }),
      memberRole: (_t: string, u: string) => up(state.members.has(u) ? "member" : null),
    })),
  });
  const enter = async (token: string, tenantId?: string) => {
    const c = await wsClient(r.url("lobby"));
    c.send({ type: "join", sessionToken: token, tenantId });
    await c.nextOf("joined");
    return c;
  };
  const here = () => r.rooms.stats().participants;
  try {
    const ana = await enter("t-ana", "acme");
    const bob = await enter("t-bob", "acme");
    const eve = await enter("jwt-eve", "acme");
    const outside = await enter("t-eve");
    await r.rooms.check();
    assertEquals(here(), 4);

    state.away = true;
    await r.rooms.check();
    state.away = false;
    assertEquals(here(), 4, "a database that does not answer takes out nobody");

    // A cookie session whose token expired, or an engine-auth that is away: the session stands.
    state.tokens.delete("t-ana");
    await r.rooms.check();
    assertEquals(here(), 4);

    // An access token has no session behind it: the client sends the next one.
    state.tokens.set("jwt-eve-2", "eve").delete("jwt-eve");
    eve.send({ type: "session", sessionToken: "t-bob" });
    assertEquals((await eve.nextOf("error")).code, 209);
    eve.send({ type: "session", sessionToken: "jwt-eve-2" });
    await r.rooms.check();
    assertEquals(here(), 4);

    state.sessions.delete("s-ana");
    await r.rooms.check();
    assertEquals((await ana.closed).code, 4001);
    assertEquals((await bob.nextOf("peer_left")).participantId, "ana");

    state.members.delete("bob");
    await r.rooms.check();
    assertEquals((await bob.closed).code, 4003);

    state.status = "suspended";
    await r.rooms.check();
    assertEquals((await eve.closed).code, 4003);
    assertEquals(here(), 1, "the room of nobody's customer goes on");
    await outside.close();
  } finally {
    await r.stop();
  }
});
