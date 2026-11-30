/**
 * The media room signaling server over real WebSockets, with fake sessions: join, relay only to the target,
 * peer_left, sessions, beforeWatch and limits. The path through `createZenithApp` is in realtime-e2e.test.ts.
 */
import { assert, assertEquals } from "@std/assert";
import { createMediaRoomServer, type MediaRoomDeps } from "../../src/traits/media/media-room.ts";
import type { SocketCaller } from "../../src/core/ws.ts";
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
    ana.send({ type: "offer", target: "bob", sdp: { type: "offer", sdp: "v=0" } });
    const sig = await bob.nextOf("standard_signal");
    assertEquals(sig.senderId, "ana");
    assertEquals(sig.payload, {
      type: "offer",
      sdp: { type: "offer", sdp: "v=0" },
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
