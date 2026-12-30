import { assertEquals } from "@std/assert";
import { createMediaRoomServer } from "../../src/traits/media/media-room.ts";
import { localRoomRegistry, type RoomMessage } from "../../src/traits/media/room-registry.ts";
import { serve, wsClient } from "../integration/_ws.ts";

Deno.test({
  name: "media room: the members come in the order they entered, whatever the order of the news",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const ana = { participantId: "ana", conn: "a", seq: 1 };
    const eve = { participantId: "eve", conn: "e", seq: 2 };
    let news: (m: RoomMessage) => void = () => {};
    const rooms = createMediaRoomServer({
      authenticate: (t) => Promise.resolve({ master: false, user: { objectId: t, roles: [] } }),
      runTrigger: () => Promise.resolve({ ran: false } as any),
      log: () => {},
    });
    await rooms.useRegistry({
      ...localRoomRegistry(),
      start: (onRemote) => Promise.resolve(void (news = onRemote)),
      join: (room, who) => {
        // Another replica's notice that eve entered arrives while bob is entering here.
        news({ k: "joined", room, entry: eve });
        return Promise.resolve({ seq: 3, members: [ana, eve, { ...who, seq: 3 }], gone: [] });
      },
    });
    const srv = serve((req) => rooms.handleUpgrade(req, { appId: "app" } as any, "r1"));
    const bob = await wsClient(srv.url("/media/r1"));
    try {
      bob.send({ type: "join", sessionToken: "bob" });
      const joined = await bob.nextOf("joined");
      assertEquals(joined.participants.map((p: any) => p.participantId), ["ana", "eve"]);
    } finally {
      await bob.close();
      await rooms.stop();
      await srv.server.shutdown();
    }
  },
});
