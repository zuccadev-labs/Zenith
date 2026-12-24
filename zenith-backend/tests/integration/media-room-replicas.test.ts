/**
 * Media rooms shared between replicas, on a real MongoDB and over real WebSockets: two servers with their own registry
 * over the same database behave as one room.
 *
 * Runs only with ZENITH_TEST_MONGO_URI (for example mongodb://127.0.0.1:27017/?directConnection=true).
 */
import { assert, assertEquals } from "@std/assert";
import { type Db, MongoClient } from "mongodb";
import { createMediaRoomServer, type MediaRoomLimits } from "../../src/traits/media/media-room.ts";
import { mongoRoomRegistry } from "../../src/traits/media/room-registry.ts";
import { serve, wsClient } from "./_ws.ts";

const mongoUri = Deno.env.get("ZENITH_TEST_MONGO_URI");
const WAIT = 8000;

async function replica(db: Db, limits: Partial<MediaRoomLimits> = {}, leaseMs = 45_000) {
  const rooms = createMediaRoomServer({
    // The token is the user's id.
    authenticate: (t) => Promise.resolve({ master: false, user: { objectId: t, roles: [] } }),
    runTrigger: () => Promise.resolve({ ran: false } as any),
    limits,
    log: () => {},
  });
  const registry = mongoRoomRegistry(db, { leaseMs, log: () => {} });
  await rooms.useRegistry(registry);
  const srv = serve((req) =>
    rooms.handleUpgrade(req, { appId: "app" } as any, new URL(req.url).pathname.split("/media/")[1])
  );
  return {
    rooms,
    registry,
    async join(user: string, username?: string, room = "r1") {
      const c = await wsClient(srv.url(`/media/${room}`));
      c.send({ type: "join", sessionToken: user, username });
      return c;
    },
    async stop() {
      await rooms.stop();
      await srv.server.shutdown();
    },
  };
}
type Replica = Awaited<ReturnType<typeof replica>>;

function test(
  name: string,
  run: (a: Replica, b: Replica, db: Db) => Promise<void>,
  limits: Partial<MediaRoomLimits> = {},
  leaseMs?: number,
) {
  Deno.test({
    name: `media rooms, two replicas: ${name}`,
    ignore: !mongoUri,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const client = new MongoClient(mongoUri!);
      await client.connect();
      const db = client.db(`zenith_rooms_${crypto.randomUUID().slice(0, 8)}`);
      const a = await replica(db, limits, leaseMs);
      const b = await replica(db, limits, leaseMs);
      try {
        await run(a, b, db);
      } finally {
        await Promise.all([a.stop(), b.stop()]);
        await db.dropDatabase();
        await client.close();
      }
    },
  });
}

test("members meet, signal only the target and see each other leave", async (a, b, db) => {
  const ana = await a.join("ana", "$seq"); // text that MongoDB must not read as a field
  assertEquals((await ana.nextOf("joined", WAIT)).participants, []);
  const eve = await a.join("eve");
  await eve.nextOf("joined", WAIT);
  await ana.nextOf("peer_joined", WAIT);
  const bob = await b.join("bob", "Bob");
  assertEquals((await bob.nextOf("joined", WAIT)).participants, [
    { participantId: "ana", username: "$seq" },
    { participantId: "eve" },
  ]);
  const pj = await ana.nextOf("peer_joined", WAIT);
  assertEquals([pj.participantId, pj.username], ["bob", "Bob"]);
  await eve.nextOf("peer_joined", WAIT);

  ana.send({ type: "offer", target: "bob", sdp: { type: "offer", sdp: "v=0", $where: 1 } });
  const got = await bob.nextOf("standard_signal", WAIT);
  assertEquals([got.senderId, got.payload.sdp.$where], ["ana", 1]);
  assert(await eve.silent(), "a signal reaches its target only");
  bob.send({ type: "answer", target: "ana", sdp: {} });
  assertEquals((await ana.nextOf("standard_signal", WAIT)).senderId, "bob");
  bob.send({ type: "offer", target: "mallory", sdp: {} });
  assertEquals((await bob.nextOf("error", WAIT)).code, 101);

  await bob.close();
  assertEquals((await ana.nextOf("peer_left", WAIT)).participantId, "bob");
  await Promise.all([ana.close(), eve.close()]);
  await new Promise((r) => setTimeout(r, 500));
  assertEquals(await db.collection("_MediaRoom").countDocuments(), 0);
});

test(
  "joining on the other replica replaces the connection, and nobody sees a departure",
  async (a, b) => {
    const ana = await a.join("ana");
    await ana.nextOf("joined", WAIT);
    const bob1 = await a.join("bob");
    await bob1.nextOf("joined", WAIT);
    await ana.nextOf("peer_joined", WAIT);
    const bob2 = await b.join("bob");
    await bob2.nextOf("joined", WAIT);
    assertEquals((await bob1.closed).code, 4002);
    assertEquals((await ana.next(WAIT)).type, "peer_joined");
    assert(await ana.silent(1000), "no peer_left for a replaced connection");
    ana.send({ type: "offer", target: "bob", sdp: {} });
    await bob2.nextOf("standard_signal", WAIT);
    await Promise.all([ana.close(), bob2.close()]);
  },
);

test("joining at the same time: the limit holds, and each pair is announced once", async (a, b) => {
  const users = Array.from({ length: 12 }, (_, i) => `u${i}`);
  const all = await Promise.all(users.map(async (u, i) => {
    const c = await (i % 2 ? a : b).join(u);
    const log: any[] = [];
    try {
      for (;;) log.push(await c.next(2500));
    } catch { /* silence: everything has arrived */ }
    return { u, c, log };
  }));
  const inside = all.filter((x) => x.log.some((m) => m.type === "joined"));
  assertEquals(inside.length, 5);
  assertEquals(all.filter((x) => x.log.some((m) => m.code === 352)).length, 7);
  // Of each pair, exactly one was there first and is told to send the offer.
  const told = inside.flatMap((x) =>
    x.log.filter((m) => m.type === "peer_joined").map((m) => [x.u, m.participantId].sort().join())
  );
  assertEquals([told.length, new Set(told).size], [10, 10]);
  const listed = inside.map((x) => x.log.find((m) => m.type === "joined").participants.length);
  assertEquals(listed.sort(), [0, 1, 2, 3, 4]);
  await Promise.all(inside.map((x) => x.c.close()));
}, { maxParticipantsPerRoom: 5 });

test(
  "when a replica dies its members leave, and a member whose lease was lost enters again",
  async (a, b, db) => {
    const ana = await a.join("ana");
    await ana.nextOf("joined", WAIT);
    // A replica that died: it entered the room and nobody renews it.
    const dead = mongoRoomRegistry(db, { leaseMs: 1500 });
    const ghost = await dead.join("r1", { participantId: "ghost", conn: "c-dead" }, 16);
    await dead.publish({ k: "joined", room: "r1", entry: ghost!.members.at(-1)! });
    assertEquals((await ana.nextOf("peer_joined", WAIT)).participantId, "ghost");
    assertEquals((await ana.nextOf("peer_left", WAIT)).participantId, "ghost");

    const bob = await b.join("bob");
    await bob.nextOf("joined", WAIT);
    await ana.nextOf("peer_joined", WAIT);
    await db.collection<any>("_MediaRoom").updateOne({ _id: "r1" }, { $set: { members: [] } });
    await new Promise((r) => setTimeout(r, 2500));
    const doc = await db.collection<any>("_MediaRoom").findOne({ _id: "r1" });
    assertEquals(doc.members.map((m: any) => m.participantId).sort(), ["ana", "bob"]);
    bob.send({ type: "offer", target: "ana", sdp: {} });
    assertEquals((await ana.nextOf("standard_signal", WAIT)).senderId, "bob");
    await Promise.all([ana.close(), bob.close()]);
  },
  {},
  3000,
);
