/**
 * The mediaSfu piece (traits/media/sfu.trait.ts): who gets a token for which room and with what permissions, and that
 * everything that ends a stay in Zenith ends it in the media server. Real WebSockets; the media server is a double
 * that, like LiveKit, keeps letting in whoever holds a token it gave. tests/integration/media-sfu-livekit.test.ts does
 * it with LiveKit.
 */
import { assert, assertEquals, assertMatch, assertNotEquals, assertRejects } from "@std/assert";
import { fakeDb } from "./_fake_db.ts";
import { serve, wsClient } from "../integration/_ws.ts";
import { createMediaRoomServer } from "../../src/traits/media/media-room.ts";
import { MediaSfuTrait } from "../../src/traits/media/sfu.trait.ts";
import {
  SfuError,
  type SfuEvent,
  type SfuGrant,
  type SfuProvider,
} from "../../src/traits/media/sfu-providers.ts";

// deno-lint-ignore-file no-explicit-any

/** A media server in memory. `enter` is what a browser does with its token, as many times as it likes. */
function server(id = "main") {
  const rooms = new Map<string, Map<string, readonly string[]>>();
  const state = { down: false, opened: 0, looked: 0 };
  const up = () => {
    if (state.down) throw new SfuError("The media server is not available. Try again in a moment.");
  };
  const provider: SfuProvider = {
    name: "double",
    id,
    url: `wss://${id}.example.com`,
    open: async (room) => {
      up();
      state.opened++;
      if (!rooms.has(room)) rooms.set(room, new Map());
    },
    token: async (g) => JSON.stringify(g),
    remove: async (room, identity) => {
      up();
      rooms.get(room)?.delete(identity);
    },
    allow: async (room, identity, publish) => {
      up();
      if (rooms.get(room)?.has(identity)) rooms.get(room)!.set(identity, publish);
    },
    close: async (room) => {
      up();
      rooms.delete(room);
    },
    identities: async (room) => {
      state.looked++;
      up();
      return [...rooms.get(room)?.keys() ?? []];
    },
    webhook: async (body, headers) =>
      headers.get("authorization") === `signed-by-${id}`
        ? JSON.parse(new TextDecoder().decode(body))
        : null,
  };
  const grant = (token: string) => JSON.parse(token) as SfuGrant;
  return {
    provider,
    state,
    rooms,
    grant,
    enter: (token: string) => {
      const g = grant(token);
      if (!rooms.has(g.room)) rooms.set(g.room, new Map());
      rooms.get(g.room)!.set(g.identity, g.publish);
    },
    inside: (token: string) => !!rooms.get(grant(token).room)?.has(grant(token).identity),
    publishes: (token: string) => rooms.get(grant(token).room)?.get(grant(token).identity),
  };
}

interface Options {
  sfu?: ReturnType<typeof server> | null;
  max?: number;
  requireE2ee?: boolean;
  beforeWatch?: (r: any) => void;
  beforePublish?: (r: any) => void;
  db?: ReturnType<typeof fakeDb>;
  tenants?: boolean;
}

async function rig(o: Options = {}) {
  const db = o.db ?? fakeDb();
  const sfu = o.sfu === undefined ? server() : o.sfu;
  const clock = { t: Date.UTC(2026, 11, 25) };
  const sessions = new Set(["ana", "bob", "eve", "mod"]);
  const members = new Set(["acme:ana", "acme:mod", "globex:bob", "globex:ana", "frozen:ana"]);
  const status: Record<string, string> = { acme: "active", globex: "active", frozen: "suspended" };
  const metered: any[] = [];
  const features = { on: true };
  const mediaRooms = createMediaRoomServer({
    // The token is the user's id, with a number once renewed.
    authenticate: async (t) =>
      sessions.has(t)
        ? { master: false, user: { objectId: t.split("-")[0], roles: [] } } as any
        : null,
    runTrigger: async (kind: string, _c: string, r: any) => {
      await (o as any)[kind]?.(r);
      return { ran: true } as any;
    },
    log: () => {},
  });
  const made = (MediaSfuTrait as any).create({
    traits: {
      db,
      mediaRooms,
      "runtime-features": { isEnabled: () => features.on },
      metering: { recordUnits: (u: any) => metered.push(u) },
      ...(o.tenants === false ? {} : {
        tenantManager: {
          getTenant: async (t: string) => status[t] ? { status: status[t] } : null,
          memberRole: async (t: string, u: string) => members.has(`${t}:${u}`) ? "member" : null,
        },
      }),
    },
  });
  const piece = made["media-sfu"];
  await piece.configure(
    {
      ...(sfu ? { server: sfu.provider } : {}),
      maxParticipants: o.max ?? 30,
      requireE2ee: o.requireE2ee,
    },
    { appId: "app", production: true, now: () => clock.t, env: () => "k".repeat(40) },
  );
  const routes = made["media-sfu-routes"] as any[];
  const srv = serve((req) =>
    mediaRooms.handleUpgrade(
      req,
      { appId: "app" } as any,
      new URL(req.url).pathname.split("/media/")[1],
    )
  );
  const open = async (user: string, join: Record<string, unknown> = {}, room = "r1") => {
    const c = await wsClient(srv.url(`/media/${room}`));
    c.send({ type: "join", sessionToken: user, ...join });
    return c;
  };
  return {
    db,
    sfu: sfu!,
    clock,
    sessions,
    members,
    status,
    metered,
    features,
    piece,
    open,
    /** Joins and connects to the media server. */
    async join(user: string, join: Record<string, unknown> = {}, room = "r1") {
      const c = await open(user, join, room);
      const m = await c.nextOf("joined");
      sfu?.enter(m.sfu.token);
      return { ...c, joined: m, token: m.sfu.token as string };
    },
    /** What the door answers to somebody it does not let in: the error's code and the close code. */
    async refused(user: string, join: Record<string, unknown> = {}, room = "r1") {
      const c = await open(user, join, room);
      const m = await c.next();
      return [m.type, m.code, (await c.closed).code];
    },
    route: (method: string, path: string) =>
      routes.find((r) => r.method === method && r.path === path).handler as (
        req: Request,
        ctx: any,
      ) => Promise<Response>,
    webhook: async (ev: Partial<SfuEvent>, signature = "signed-by-main", tenantId?: string) => {
      const path = tenantId ? "/t/:tenantId/sfu/webhook" : "/sfu/webhook";
      const r = await routes.find((x) => x.path === path).handler(
        new Request("http://z.test/", {
          method: "POST",
          headers: { authorization: signature },
          body: JSON.stringify({ roomSid: "RM_1", at: clock.t / 1000, ...ev }),
        }),
        { params: { tenantId } },
      );
      return { status: r.status, body: await r.json() };
    },
    async stop() {
      await mediaRooms.stop();
      await srv.server.shutdown();
    },
  };
}
type Rig = Awaited<ReturnType<typeof rig>>;

function test(name: string, options: Options | (() => Options), run: (r: Rig) => Promise<void>) {
  Deno.test({
    name: `media-sfu: ${name}`,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const r = await rig(typeof options === "function" ? options() : options);
      try {
        await run(r);
      } finally {
        await r.stop();
      }
    },
  });
}

/** Waits for what a closed socket does after the close. */
const until = async (what: () => boolean) => {
  for (let i = 0; i < 100 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
  assert(what());
};
const master = { master: true, params: {} };

// ── The door ─────────────────────────────────────────────────────────────────

test(
  "a member gets a one-minute token for that room and that name, and no secret",
  {},
  async (r) => {
    const ana = await r.join("ana", { username: "Ana" });
    assertEquals(ana.joined.transport, "sfu");
    assertEquals(ana.joined.sfu.url, "wss://main.example.com");
    assertEquals([ana.joined.sfu.publish, ana.joined.sfu.moderate], [["audio", "video"], false]);
    const g = r.sfu.grant(ana.token);
    assertEquals([g.name, g.ttlSeconds, g.publish], ["Ana", 60, ["audio", "video"]]);
    assertMatch(g.identity, /^ana#[0-9a-f-]{36}$/);
    assertMatch(g.room, /^zen_[0-9a-f]{8}_[0-9a-f]{40}$/);
    assert(!g.room.includes("r1"));
  },
);

test("more than the mesh's 16 fit, up to the limit of the piece", { max: 20 }, async (r) => {
  for (let i = 0; i < 20; i++) {
    r.sessions.add(`u${i}`);
    await r.join(`u${i}`);
  }
  assertEquals(await r.refused("ana"), ["error", 352, 1013]);
});

test("without a session there is no token", {}, async (r) => {
  assertEquals((await r.refused("nobody"))[2], 4001);
  assertEquals(r.sfu.state.opened, 0);
});

test("beforeWatch refuses the entry", {
  beforeWatch: () => {
    throw new Error("not you");
  },
}, async (r) => {
  assertEquals((await r.refused("ana"))[2], 4003);
  assertEquals(r.db.rows["_MediaSession"] ?? [], []);
});

test("beforeWatch gives permissions: only listening, or moderating", {
  beforeWatch: (q) => {
    if (q.user.objectId === "bob") q.permissions.publish = [];
    if (q.user.objectId === "mod") q.permissions = { publish: ["audio"], moderate: true };
  },
}, async (r) => {
  assertEquals(r.sfu.grant((await r.join("bob")).token).publish, []);
  const mod = await r.join("mod");
  assertEquals(r.sfu.grant(mod.token).publish, ["audio"]);
  assertEquals(mod.joined.sfu.moderate, true);
});

for (
  const bad of [
    null,
    { publish: ["screen"] },
    { publish: "audio" },
    { moderate: "yes" },
    { e2ee: 1 },
  ]
) {
  test(`beforeWatch leaving ${JSON.stringify(bad)} as permissions refuses the entry`, {
    beforeWatch: (q) => q.permissions = bad,
  }, async (r) => assertEquals((await r.refused("ana"))[2], 4003));
}

test("beforePublish throwing leaves a member who only listens", {
  beforePublish: (q) => {
    assertEquals([q.type, q.target], ["media", "*"]);
    if (q.user.objectId === "bob") throw new Error("no");
  },
}, async (r) => {
  assertEquals(r.sfu.grant((await r.join("bob")).token).publish, []);
  assertEquals(r.sfu.grant((await r.join("ana")).token).publish, ["audio", "video"]);
});

test(
  "an SDK that asks for encryption without knowing how is refused, not let in in clear",
  {},
  async (r) => {
    assertEquals(await r.refused("ana", { e2eeMode: "strict_sframe" }), ["error", 355, 4003]);
  },
);

test("encrypted and clear do not mix in a room, whoever arrives first", {}, async (r) => {
  const ana = await r.join("ana", { e2ee: true });
  assertEquals(ana.joined.sfu.e2ee, true);
  assertEquals(await r.refused("bob"), ["error", 355, 4003]);
  // Only what the protocol says counts as saying it.
  assertEquals(await r.refused("bob", { e2ee: "true" }), ["error", 355, 4003]);
  await r.join("bob", { e2ee: true });
  const mod = await r.join("mod", {}, "r2");
  assertEquals(mod.joined.sfu.e2ee, false);
  assertEquals(await r.refused("bob", { e2ee: true }, "r2"), ["error", 355, 4003]);
  // Alone in it, the same person may change their mind.
  await r.join("mod", { e2ee: true }, "r2");
});

test("encrypted and clear at the same instant never end up together", {}, async (r) => {
  const [a, b] = [await r.open("ana", { e2ee: true }), await r.open("bob")];
  const both = await Promise.all([a.next(), b.next()]);
  assert(both.filter((m) => m.type === "joined").length < 2);
});

test("a project can require encryption, and beforeWatch decide each room", {
  requireE2ee: true,
  beforeWatch: (q) => {
    assertEquals(q.permissions.e2ee, true);
    if (q.roomId === "open") q.permissions.e2ee = false;
  },
}, async (r) => {
  assertEquals(await r.refused("ana"), ["error", 355, 4003]);
  assertEquals(await r.refused("ana", { e2eeMode: "off" }), ["error", 355, 4003]);
  assertEquals(r.db.rows["_MediaSession"] ?? [], []);
  await r.join("ana", { e2ee: true });
  await r.join("ana", {}, "open");
});

test("beforeWatch can require encryption in one room", {
  beforeWatch: (q) => q.permissions.e2ee = q.roomId === "r1",
}, async (r) => {
  assertEquals(await r.refused("ana"), ["error", 355, 4003]);
  await r.join("ana", {}, "r2");
});

test("with the media server down joining fails, and nobody is told of a member", {}, async (r) => {
  const bob = await r.join("bob");
  r.sfu.state.down = true;
  assertEquals(await r.refused("ana"), ["error", 100, 1013]);
  assert(await bob.silent());
});

test("without a media server there is no room, never a mesh", { sfu: null }, async (r) => {
  assertEquals((await r.refused("ana"))[2], 1013);
});

test("with the piece turned off at run time, the mesh is back", {}, async (r) => {
  r.features.on = false;
  const c = await r.open("ana");
  const m = await c.nextOf("joined");
  assertEquals([m.transport, m.sfu], [undefined, undefined]);
});

test("offers are not relayed in a room with a media server", {}, async (r) => {
  const ana = await r.join("ana"), bob = await r.join("bob");
  ana.send({ type: "offer", target: "bob", sdp: { type: "offer", sdp: "v=0" } });
  assertEquals((await ana.nextOf("error")).code, 107);
  assert(await bob.silent());
});

test("only who moderates may remove, mute or close", {}, async (r) => {
  const ana = await r.join("ana"), bob = await r.join("bob");
  for (const type of ["remove", "mute", "close"]) {
    ana.send({ type, id: type, target: "bob" });
    const m = await ana.nextOf("error");
    assertEquals([m.id, m.code], [type, 355]);
  }
  assert(r.sfu.inside(bob.token));
});

// ── Customers ────────────────────────────────────────────────────────────────

test("a customer's room is for its members, while it is active", {}, async (r) => {
  await r.join("ana", { tenantId: "acme" });
  assertEquals(await r.refused("bob", { tenantId: "acme" }), ["error", 119, 4003]);
  assertEquals((await r.refused("ana", { tenantId: "frozen" }))[2], 4003);
  assertEquals((await r.refused("ana", { tenantId: "nobody" }))[2], 4003);
  assertEquals((await r.refused("ana", { tenantId: { $ne: 1 } }))[2], 4003);
});

test("without the multiTenant piece a tenantId is refused", { tenants: false }, async (r) => {
  assertEquals((await r.refused("ana", { tenantId: "acme" }))[2], 4003);
});

test("the same room id of two customers, or of none, is three rooms", {}, async (r) => {
  const acme = await r.join("ana", { tenantId: "acme" });
  const globex = await r.join("bob", { tenantId: "globex" });
  const none = await r.join("eve");
  assertEquals(globex.joined.participants, []);
  assertEquals(none.joined.participants, []);
  assertEquals(
    new Set([acme, globex, none].map((x) => r.sfu.grant(x.token).room)).size,
    3,
  );
  // Closing one leaves the others.
  await r.piece.close({ roomId: "r1", tenantId: "acme" });
  assertEquals((await acme.closed).code, 4006);
  assert(r.sfu.inside(globex.token) && r.sfu.inside(none.token));
});

Deno.test("media-sfu: two databases never name a room the same, on one media server", async () => {
  const sfu = server();
  const a = await rig({ sfu }), b = await rig({ sfu });
  try {
    const x = await a.join("ana"), y = await b.join("ana");
    assertNotEquals(sfu.grant(x.token).room, sfu.grant(y.token).room);
    // Nor does one take out the members of the other.
    await a.piece.check();
    await b.piece.check();
    assert(sfu.inside(x.token) && sfu.inside(y.token));
  } finally {
    await a.stop();
    await b.stop();
  }
});

// ── Leaving ──────────────────────────────────────────────────────────────────

test("closing the socket takes the member out of the media server", {}, async (r) => {
  const ana = await r.join("ana");
  await ana.close();
  await until(() => !r.sfu.inside(ana.token));
});

test("removing somebody takes them out, keeps them out, and their old token is no use", {
  beforeWatch: (q) => q.permissions.moderate = q.user.objectId === "mod",
}, async (r) => {
  const mod = await r.join("mod"), bob = await r.join("bob");
  mod.send({ type: "remove", id: 7, target: "bob" });
  assertEquals(await mod.nextOf("done"), { type: "done", id: 7, removed: 1 });
  assertEquals((await bob.closed).code, 4003);
  assert(!r.sfu.inside(bob.token));
  assertEquals((await r.refused("bob"))[2], 4003);
  // The media server's own copy of the token still opens its door: the check takes them out.
  r.sfu.enter(bob.token);
  await r.piece.check();
  assert(!r.sfu.inside(bob.token));
  // And so does its webhook, at once.
  r.sfu.enter(bob.token);
  const { room, identity } = r.sfu.grant(bob.token);
  assertEquals(
    (await r.webhook({ id: "e1", type: "joined", room, identity, sid: "PA_1" })).status,
    200,
  );
  assert(!r.sfu.inside(bob.token));
  // The ten minutes pass.
  r.clock.t += 601_000;
  await r.join("bob");
});

test(
  "muting takes the permission away, also for who comes back, until it is given back",
  {},
  async (r) => {
    const bob = await r.join("bob");
    await r.piece.mute({ roomId: "r1", participantId: "bob" });
    assertEquals(r.sfu.publishes(bob.token), ["video"]);
    assertEquals((await bob.nextOf("permissions")).publish, ["video"]);
    const again = await r.join("bob");
    assertEquals(r.sfu.grant(again.token).publish, ["video"]);
    // A token from before the mute, used after it.
    r.sfu.rooms.get(r.sfu.grant(again.token).room)!.set(r.sfu.grant(again.token).identity, [
      "audio",
      "video",
    ]);
    await r.webhook({
      id: "e2",
      type: "joined",
      room: r.sfu.grant(again.token).room,
      identity: r.sfu.grant(again.token).identity,
      sid: "PA_2",
    });
    assertEquals(r.sfu.publishes(again.token), ["video"]);
    await r.piece.mute({ roomId: "r1", participantId: "bob", muted: false });
    assertEquals(r.sfu.publishes(again.token), ["audio", "video"]);
  },
);

test("giving the word back does not give more than the door gave", {
  beforeWatch: (q) => q.permissions.publish = ["video"],
}, async (r) => {
  const bob = await r.join("bob");
  await r.piece.mute({ roomId: "r1", participantId: "bob", muted: false });
  assertEquals(r.sfu.publishes(bob.token), ["video"]);
});

test("an ended session ends the call", {}, async (r) => {
  const ana = await r.join("ana"), bob = await r.join("bob");
  r.sessions.delete("ana");
  await r.piece.check();
  assertEquals((await ana.closed).code, 4001);
  assert(!r.sfu.inside(ana.token));
  assert(r.sfu.inside(bob.token));
});

test("a renewed session goes on; another person's token does not renew it", {}, async (r) => {
  const ana = await r.join("ana"), bob = await r.join("bob");
  r.sessions.add("ana-2").add("eve");
  ana.send({ type: "session", sessionToken: "ana-2" });
  bob.send({ type: "session", sessionToken: "eve" });
  assertEquals((await bob.nextOf("error")).code, 209);
  r.sessions.delete("ana");
  r.sessions.delete("bob");
  await r.piece.check();
  assertEquals((await bob.closed).code, 4001);
  assert(r.sfu.inside(ana.token) && !r.sfu.inside(bob.token));
  // The old token stopped working and the new one is on its way.
  r.sessions.add("ana-3").delete("ana-2");
  const checking = r.piece.check();
  await new Promise((done) => setTimeout(done, 100));
  ana.send({ type: "session", sessionToken: "ana-3" });
  await checking;
  assert(r.sfu.inside(ana.token));
});

test("an ended membership, or a suspended customer, ends the call", {}, async (r) => {
  const ana = await r.join("ana", { tenantId: "acme" });
  const mod = await r.join("mod", { tenantId: "acme" });
  r.members.delete("acme:ana");
  await r.piece.check();
  assertEquals((await ana.closed).code, 4003);
  assert(!r.sfu.inside(ana.token) && r.sfu.inside(mod.token));
  r.status.acme = "suspended";
  await r.piece.check();
  assertEquals((await mod.closed).code, 4003);
  assert(!r.sfu.inside(mod.token));
});

test("a removal while the media server is away is done when it answers", {}, async (r) => {
  const bob = await r.join("bob");
  r.sfu.state.down = true;
  await r.piece.remove({ roomId: "r1", participantId: "bob" });
  assertEquals((await bob.closed).code, 4003);
  assert(r.sfu.inside(bob.token));
  r.sfu.state.down = false;
  await r.piece.check();
  assert(!r.sfu.inside(bob.token));
  // And then he is forgotten: his room, with nobody in it, is not asked about for ever.
  await r.piece.check();
  const looked = r.sfu.state.looked;
  await r.piece.check();
  assertEquals(r.sfu.state.looked, looked);
});

test("the members of a replica that died are taken out by another", {}, async (r) => {
  const ana = await r.join("ana");
  const row = r.db.rows["_MediaSession"][0];
  const other = await rig({ db: r.db, sfu: r.sfu });
  try {
    other.clock.t = row.leaseUntil + 1;
    await other.piece.check();
    assert(!r.sfu.inside(ana.token));
  } finally {
    await other.stop();
  }
});

test("a recorder that the key's owner let in is left alone", {}, async (r) => {
  const ana = await r.join("ana");
  r.sfu.rooms.get(r.sfu.grant(ana.token).room)!.set("EG_recorder", []);
  await r.piece.check();
  assert(r.sfu.rooms.get(r.sfu.grant(ana.token).room)!.has("EG_recorder"));
});

// ── Webhooks ─────────────────────────────────────────────────────────────────

test("a webhook with a bad signature does nothing", {}, async (r) => {
  const ana = await r.join("ana");
  const { room, identity } = r.sfu.grant(ana.token);
  const no = await r.webhook({ id: "x", type: "joined", room, identity, sid: "PA" }, "forged");
  assertEquals([no.status, no.body.code], [401, 143]);
  assertEquals(r.db.rows["_MediaSession"][0].sid, undefined);
});

test("a stay is counted once, however many times its end is told", {}, async (r) => {
  const ana = await r.join("ana", { tenantId: "acme" });
  const { room, identity } = r.sfu.grant(ana.token);
  const at = r.clock.t / 1000;
  await r.webhook({ id: "1", type: "joined", room, identity, sid: "PA_1", joinedAt: at });
  const [who] = await r.piece.participants({ roomId: "r1", tenantId: "acme" });
  assertEquals([who.participantId, who.connected], ["ana", true]);
  const left = { type: "left" as const, room, identity, sid: "PA_1", joinedAt: at, at: at + 90 };
  assertEquals((await r.webhook({ id: "2", ...left })).body, { received: true });
  // The same notice again, and another about the same stay.
  assertEquals((await r.webhook({ id: "2", ...left })).body, { received: true, duplicate: true });
  await r.webhook({ id: "3", ...left });
  assertEquals(r.metered, [{
    appId: "app",
    tenantId: "acme",
    subject: "user:ana",
    operation: "media:seconds",
    units: 90,
  }]);
});

test("a stay whose end nobody told is counted from the row", {}, async (r) => {
  const ana = await r.join("ana");
  const { room, identity } = r.sfu.grant(ana.token);
  await r.webhook({ id: "1", type: "joined", room, identity, sid: "PA_1" });
  r.clock.t += 30_000;
  await r.piece.remove({ roomId: "r1", participantId: "ana" });
  assertEquals(r.metered, []);
  r.clock.t += 121_000;
  await r.piece.check();
  await r.piece.check();
  assertEquals(r.metered.map((m) => m.units), [30]);
});

test("a room of another Zenith on the same media server is not touched", {}, async (r) => {
  await r.join("ana");
  const room = "zen_00000000_x", identity = `bob#${crypto.randomUUID()}`;
  r.sfu.rooms.set(room, new Map([[identity, []]]));
  await r.webhook({ id: "1", type: "joined", room, identity, sid: "PA_1" });
  assert(r.sfu.rooms.get(room)!.has(identity));
});

// ── A customer's own server ──────────────────────────────────────────────────

test(
  "a customer's server is set with that customer's admin key only, and an internal address is refused",
  {},
  async (r) => {
    const put = r.route("PUT", "/t/:tenantId/media-server");
    const ask = (ctx: any, body: Record<string, unknown> = {}) =>
      put(
        new Request("http://z.test/", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            url: "wss://127.0.0.1:7880",
            apiKey: "key",
            apiSecret: "s".repeat(32),
            ...body,
          }),
        }),
        { params: { tenantId: "acme" }, ...ctx },
      );
    const admin = { apiKey: { tenantId: "acme", scopes: ["tenant:admin"] } };
    assertEquals((await ask({})).status, 403);
    assertEquals(
      (await ask({ apiKey: { tenantId: "globex", scopes: ["tenant:admin"] } })).status,
      403,
    );
    assertEquals((await ask({ apiKey: { tenantId: "acme", scopes: ["data:read"] } })).status, 403);
    for (
      const body of [
        {},
        { url: "wss://livekit.example.com", apiUrl: "http://169.254.169.254" },
        { url: "ws://livekit.example.com" },
        { apiSecret: "short" },
      ]
    ) {
      const res = await ask(admin, body);
      assertEquals(res.status, 400);
      assert(!(await res.text()).includes("s".repeat(32)));
    }
    assertEquals((r.db.rows["_MediaServer"] ?? []).filter((x) => x.tenantId), []);
  },
);

test("Zen.Media refuses ids that are not one", {}, async (r) => {
  await assertRejects(() => r.piece.participants({ roomId: "../x" }));
  await assertRejects(() => r.piece.participants({ roomId: "r1", tenantId: "$ne" }));
  await assertRejects(() => r.piece.remove({ roomId: "r1", participantId: { $ne: 1 } }));
  const mute = r.route("POST", "/zen/calls/:roomId/mute");
  const res = await mute(
    new Request("http://z.test/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ participantId: "ana", kinds: ["screen"] }),
    }),
    { ...master, params: { roomId: "r1" } },
  );
  assertEquals(res.status, 400);
});
