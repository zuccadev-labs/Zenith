/**
 * The mediaSfu piece (traits/media/sfu.trait.ts): who gets a token for which room and with what permissions, and that
 * everything that ends a stay in Zenith ends it in the media server. Real WebSockets; the media server is a double
 * that, like LiveKit, keeps letting in whoever holds a token it gave. tests/integration/media-sfu-livekit.test.ts does
 * it with LiveKit.
 */
import { seal, unseal } from "../../src/core/crypto.ts";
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
  type SfuRecording,
} from "../../src/traits/media/sfu-providers.ts";

// deno-lint-ignore-file no-explicit-any

/** A media server in memory. `enter` is what a browser does with its token, as many times as it likes. */
function server(id = "main") {
  const rooms = new Map<string, Map<string, readonly string[]>>();
  const state = { down: false, opened: 0, looked: 0, noRecorder: false };
  /** Its recorder: what it was given, and how each one goes. */
  const recordings: (SfuRecording & { room: string; state: SfuRecording["state"] })[] = [];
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
    recorder: {
      start: async (room, to) => {
        up();
        if (state.noRecorder) throw new SfuError("The recorder is not available.");
        const r = {
          id: `EG_${recordings.length}`,
          state: "starting" as const,
          path: to.path,
          room,
        };
        recordings.push(r);
        return r;
      },
      stop: async (id) => {
        up();
        const r = recordings.find((x) => x.id === id)!;
        if (r.state === "starting" || r.state === "recording") r.state = "saving";
      },
      list: async (room) => {
        up();
        return recordings.filter((r) => r.room === room).map((r) => ({ ...r }));
      },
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
    recordings,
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
  /** `false`: `sfu.recording` stays off. */
  recording?: boolean;
  bucket?: ReturnType<typeof bucketDouble> | null;
  beforeWatch?: (r: any) => void;
  beforePublish?: (r: any) => void;
  db?: ReturnType<typeof fakeDb>;
  tenants?: boolean;
}

/** The project's files, as storage.trait.ts gives them to what writes by itself. */
function bucketDouble(db: ReturnType<typeof fakeDb>) {
  const contents = new Map<string, number>();
  const s = { contents, keys: 0, refuse: null as Error | null };
  return Object.assign(s, {
    externalUpload: async () => {
      const key = `k${++s.keys}.mp4`;
      return { key, to: { path: `app/${key}`, secretAccessKey: "the bucket's secret" } };
    },
    adopt: async (storageKey: string, file: Record<string, unknown>) => {
      if (!contents.has(storageKey)) return null;
      if (s.refuse) throw s.refuse;
      return await db.create("_File", {
        ...file,
        storageKey,
        size: contents.get(storageKey),
      }) as any;
    },
    dropExternal: async (key: string) => void contents.delete(key),
  });
}

async function rig(o: Options = {}) {
  const db = o.db ?? fakeDb();
  const sfu = o.sfu === undefined ? server() : o.sfu;
  const bucket = o.bucket === undefined ? bucketDouble(db) : o.bucket;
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
      ...(bucket ? { storage: bucket } : {}),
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
      recording: o.recording ?? true,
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
    bucket: bucket!,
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

// ── Recording ──

const moderated: Options = {
  beforeWatch: (q) => q.permissions.moderate = q.user.objectId === "mod",
};
/** Asks for something as a member, and what comes back. */
const asks = async (c: { send: (m: any) => void; next: () => Promise<any> }, m: any) => {
  c.send({ ...m, id: 1 });
  for (;;) {
    const got = await c.next();
    if (got.id === 1) return got;
  }
};
const recordings = (r: Rig) => r.db.rows["_MediaRecording"] ?? [];

test(
  "a recording: started by who moderates, one only, and a file of theirs when it ends",
  moderated,
  async (r) => {
    const mod = await r.join("mod"), ana = await r.join("ana");
    assertEquals((await asks(ana, { type: "record" })).code, 355);
    assertEquals(r.sfu.recordings, []);

    const first = (await asks(mod, { type: "record" })).recording;
    assertEquals([first.status, first.owner], ["starting", "mod"]);
    // Again, from here and from the server, is the same one.
    assertEquals((await asks(mod, { type: "record" })).recording.recordingId, first.recordingId);
    assertEquals((await r.piece.startRecording({ roomId: "r1" })).recordingId, first.recordingId);
    assertEquals(r.sfu.recordings.length, 1);
    // The credentials of the bucket reach the recorder and nobody else.
    assert(!JSON.stringify([first, r.db.rows]).includes("the bucket's secret"));

    const [made] = r.sfu.recordings;
    Object.assign(made, { state: "recording" });
    await r.webhook({ id: "e1", type: "recording", room: made.room });
    assertEquals((await r.piece.recordings({ roomId: "r1" }))[0].status, "recording");
    assertEquals((await asks(mod, { type: "record", on: false })).recording.status, "saving");
    assertEquals(made.state, "saving");
    // While it is being written there is no file; another recording may start.
    await r.webhook({ id: "e2", type: "recording", room: made.room });
    assertEquals(r.db.rows["_File"] ?? [], []);
    assertNotEquals((await asks(mod, { type: "record" })).recording.recordingId, first.recordingId);

    r.bucket.contents.set("k1.mp4", 1234);
    Object.assign(made, { state: "done", seconds: 9 });
    await r.webhook({ id: "e3", type: "recording", room: made.room });
    await r.webhook({ id: "e4", type: "recording", room: made.room });
    const [file, ...more] = r.db.rows["_File"];
    assertEquals(more, []);
    assertEquals([file.name, file.ACL], [first.file, { mod: { r: true, w: true } }]);
    const done = (await r.piece.recordings({ roomId: "r1" })).find((x: any) =>
      x.status === "ready"
    );
    assertEquals([done.recordingId, done.file, done.size, done.seconds], [
      first.recordingId,
      first.file,
      1234,
      9,
    ]);
  },
);

Deno.test("media-sfu: two replicas asked at once make one recording, and either ends it after a restart", async () => {
  const db = fakeDb(), sfu = server(), bucket = bucketDouble(db);
  const a = await rig({ db, sfu, bucket }), b = await rig({ db, sfu, bucket });
  try {
    const ana = await a.join("ana");
    const both = await Promise.all([a, b].map((x) => x.piece.startRecording({ roomId: "r1" })));
    assertEquals(sfu.recordings.length, 1);
    assertEquals(both[0].recordingId, both[1].recordingId);
    // The replica that started it goes; the other finds that nobody is left, and keeps the file.
    await ana.close();
    await a.stop();
    b.clock.t += 60_000;
    await b.piece.check();
    assertEquals(sfu.recordings[0].state, "saving");
    bucket.contents.set("k1.mp4", 5);
    bucket.contents.set("k2.mp4", 5);
    Object.assign(sfu.recordings[0], { state: "done" });
    b.clock.t += 60_000;
    await b.piece.check();
    assertEquals((await b.piece.recordings({ roomId: "r1" }))[0].status, "ready");
  } finally {
    await b.stop();
  }
});

test("a recording and end-to-end encryption never meet", moderated, async (r) => {
  const mod = await r.join("mod", { e2ee: true });
  const no = await asks(mod, { type: "record" });
  assertEquals([no.type, no.code], ["error", 119]);
  assertEquals([r.sfu.recordings, recordings(r)], [[], []]);
  await mod.close();
  await until(() => !r.sfu.inside(mod.token));
  const clear = await r.join("mod");
  await asks(clear, { type: "record" });
  await clear.close();
  // Nobody is left, and it is still being recorded.
  assertEquals(await r.refused("ana", { e2ee: true }), ["error", 355, 4003]);
});

test("closing the room ends its recording, also when the media server was away", {}, async (r) => {
  await r.join("ana");
  await r.piece.startRecording({ roomId: "r1" });
  await r.piece.close({ roomId: "r1" });
  assertEquals(r.sfu.recordings[0].state, "saving");
  await r.join("ana", {}, "r2");
  await r.piece.startRecording({ roomId: "r2" });
  r.sfu.state.down = true;
  await assertRejects(() => r.piece.stopRecording({ roomId: "r2" }));
  await assertRejects(() => r.piece.startRecording({ roomId: "r2" }), Error, "still stopping");
  r.sfu.state.down = false;
  await r.piece.check();
  assertEquals(r.sfu.recordings[1].state, "saving");
  assertEquals(await r.piece.stopRecording({ roomId: "r2" }), null);
});

test("without a recorder, or when it fails, it says so and keeps nothing", {}, async (r) => {
  await assertRejects(
    () => r.piece.startRecording({ roomId: "r1" }),
    Error,
    "Nobody is in the room",
  );
  await r.join("ana");
  r.sfu.state.noRecorder = true;
  await assertRejects(
    () => r.piece.startRecording({ roomId: "r1" }),
    Error,
    "recorder is not available",
  );
  const [failed] = await r.piece.recordings({ roomId: "r1" });
  assertEquals([failed.status, failed.error], ["failed", "The recorder is not available."]);
  r.sfu.state.noRecorder = false;
  await r.piece.startRecording({ roomId: "r1" });
  // One that breaks half way leaves no content.
  r.bucket.contents.set(r.sfu.recordings[0].path.slice(4), 3);
  Object.assign(r.sfu.recordings[0], { state: "failed", error: "The recorder failed: x" });
  await r.webhook({ id: "e1", type: "recording", room: r.sfu.recordings[0].room });
  assertEquals((await r.piece.recordings({ roomId: "r1" })).map((x: any) => x.status), [
    "failed",
    "failed",
  ]);
  assertEquals([r.bucket.contents.size, r.db.rows["_File"] ?? []], [0, []]);
});

test("one that started although it said no is found and stopped", {}, async (r) => {
  await r.join("ana");
  const start = r.sfu.provider.recorder!.start;
  (r.sfu.provider.recorder as any).start = async (...a: Parameters<typeof start>) => {
    await start(...a);
    throw new SfuError("no answer");
  };
  await assertRejects(() => r.piece.startRecording({ roomId: "r1" }));
  r.clock.t += 60_000;
  await r.db.update("_MediaSession", {}, { leaseUntil: r.clock.t + 60_000 });
  await r.piece.check();
  assertEquals(r.sfu.recordings[0].state, "saving");
  r.bucket.contents.set("k1.mp4", 3);
  Object.assign(r.sfu.recordings[0], { state: "done" });
  r.clock.t += 60_000;
  await r.piece.check();
  assertEquals([r.bucket.contents.size, r.db.rows["_File"] ?? []], [0, []]);
});

test(
  "recording is off unless the project turns it on",
  { ...moderated, recording: false },
  async (r) => {
    const mod = await r.join("mod");
    assertEquals((await asks(mod, { type: "record" })).code, 109);
    assertEquals(r.sfu.recordings, []);
  },
);

test("without a bucket for the files there is no recording", { bucket: null }, async (r) => {
  await r.join("ana");
  await assertRejects(() => r.piece.startRecording({ roomId: "r1" }), Error, "files.s3");
  await assertRejects(() => r.piece.startRecording({ roomId: "r1", owner: "*" }), Error, "owner");
  await assertRejects(
    () => r.piece.startRecording({ roomId: "r1", owner: "role:admin" }),
    Error,
    "owner",
  );
});

test(
  "a customer that goes: its recording stops, and is not kept if its data goes too",
  {},
  async (r) => {
    await r.join("ana", { tenantId: "acme" });
    await r.piece.startRecording({ roomId: "r1", tenantId: "acme" });
    await r.piece.eraseTenant("acme", true);
    assertEquals(r.sfu.recordings[0].state, "saving");
    r.bucket.contents.set("k1.mp4", 3);
    Object.assign(r.sfu.recordings[0], { state: "done" });
    r.clock.t += 60_000;
    await r.piece.check();
    assertEquals([r.bucket.contents.size, r.db.rows["_File"] ?? []], [0, []]);
  },
);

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

test("a new ZENITH_SFU_SECRETS_KEY takes over what the one before sealed", {}, async (r) => {
  const context = "media-server:acme", old = await seal("o".repeat(40), "its secret", context);
  await r.db.create("_MediaServer", { objectId: "s1", tenantId: "acme", secret: old });
  const env = (n: string) => n.endsWith("_PREVIOUS") ? "o".repeat(40) : "n".repeat(40);
  await r.piece.configure({}, { appId: "app", production: true, env });
  await r.piece.startBackground();
  try {
    const sealed = () =>
      r.db.rows["_MediaServer"].find((x) => x.objectId === "s1")!.secret as string;
    for (let i = 0; i < 400 && sealed() === old; i++) await new Promise((w) => setTimeout(w, 5));
    assertEquals(await unseal("n".repeat(40), sealed(), context), "its secret");
  } finally {
    await r.piece.stopBackground();
  }
});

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
