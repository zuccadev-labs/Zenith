/**
 * Large calls against LiveKit, with two complete Zeniths, MongoDB and engine-auth (_sfu_lab.ts): what LiveKit does
 * with the tokens, the removals and the permissions Zenith gives, and its webhooks. There is no media here: a member
 * is a signalling socket. sdk/Typescript/e2e/sfu.e2e.mjs has browsers that hear and see each other.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "@std/assert";
import { liveKit } from "../../src/traits/media/sfu-providers.ts";
import { LIVEKIT, READY, sfuLab } from "./_sfu_lab.ts";
import { wsClient } from "./_ws.ts";

const WAIT = 15_000;
const claims = (t: string) =>
  JSON.parse(atob(t.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")));

async function until(what: () => Promise<boolean> | boolean, name: string, ms = WAIT) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await what()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`not in ${ms} ms: ${name}`);
}

/** Enters LiveKit as a browser does, up to the media: whether it let us in, and the socket. */
async function enter(token: string) {
  const ws = new WebSocket(
    `${LIVEKIT.url}/rtc?access_token=${token}&protocol=15&auto_subscribe=1&sdk=js`,
  );
  ws.binaryType = "arraybuffer";
  const state = { in: false, over: false };
  await new Promise<void>((done) => {
    ws.onmessage = () => {
      state.in = true;
      done();
    };
    ws.onerror = () => done();
    ws.onclose = () => {
      state.over = true;
      done();
    };
  });
  return { state, ws };
}

Deno.test({
  name: "media-sfu: LiveKit, MongoDB, engine-auth and two Zeniths",
  ignore: !READY,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async (t) => {
    const lab = await sfuLab();
    const sfu = await liveKit(
      { type: "livekit", url: LIVEKIT.url, apiKey: LIVEKIT.key },
      LIVEKIT.secret,
      { allowInsecure: true, policy: { allowHttp: true, allowPrivate: true } },
    );
    const step = (name: string, fn: () => Promise<void>) =>
      t.step({ name, fn, sanitizeOps: false, sanitizeResources: false });
    const join = async (on: typeof lab.a, token: string, room = "r1", extra = {}) => {
      const c = await wsClient(on.srv.url(`/media/${room}?appId=${lab.appId}`));
      c.send({ type: "join", sessionToken: token, ...extra });
      return c;
    };
    const joined = async (...args: Parameters<typeof join>) => {
      const c = await join(...args);
      const m = await c.nextOf("joined", WAIT);
      const v = claims(m.sfu.token);
      return { ...c, joined: m, token: m.sfu.token, room: v.video.room, identity: v.sub };
    };
    const inside = async (room: string, identity: string) =>
      (await sfu.identities(room)).includes(identity);
    try {
      const [ana, bob, eve] = [
        await lab.signup("ana"),
        await lab.signup("bob"),
        await lab.signup("eve"),
      ];

      await step(
        "members of two replicas get the same room, and their token opens it",
        async () => {
          const x = await joined(lab.a, ana.token), y = await joined(lab.b, bob.token);
          assertEquals(x.room, y.room);
          assertEquals(y.joined.participants.map((p: any) => p.participantId), [ana.id]);
          const lk = await enter(x.token);
          assert(lk.state.in);
          await until(() => inside(x.room, x.identity), "ana is in LiveKit");
          // The secret is nowhere near a client.
          assert(!JSON.stringify(x.joined).includes(LIVEKIT.secret));

          // Leaving Zenith leaves LiveKit.
          await x.close();
          await until(() => lk.state.over, "LiveKit closed ana's connection");
          assert(!await inside(x.room, x.identity));
          await y.close();
        },
      );

      await step(
        "a removed member is out, and the token LiveKit gave them does not bring them back",
        async () => {
          const x = await joined(lab.a, ana.token, "r2"), y = await joined(lab.b, bob.token, "r2");
          const lk = await enter(y.token);
          await until(() => inside(y.room, y.identity), "bob is in LiveKit");
          // From the other replica.
          const r = await lab.a.call("POST", "/zen/calls/r2/remove", {
            master: true,
            body: { participantId: bob.id },
          });
          assertEquals([r.status, r.body], [200, { removed: 1 }]);
          assertEquals((await y.closed).code, 4003);
          await until(() => lk.state.over, "LiveKit closed bob's connection");
          const no = await join(lab.b, bob.token, "r2");
          assertEquals((await no.nextOf("error", WAIT)).code, 355);

          // The token still opens LiveKit's door for its minute; the check finds him.
          const back = await enter(y.token);
          assert(back.state.in, "LiveKit itself lets him in: self-hosted, it does not revoke");
          await until(() => back.state.over, "the check took him out");
          assert(!await inside(y.room, y.identity));
          await x.close();
        },
      );

      await step("an ended session ends the call, on the replica that has it", async () => {
        const x = await joined(lab.b, eve.token, "r3");
        const lk = await enter(x.token);
        assertEquals((await lab.a.call("POST", "/logout", { token: eve.token })).status, 200);
        assertEquals((await x.closed).code, 4001);
        await until(() => lk.state.over, "LiveKit closed eve's connection");
      });

      await step(
        "a customer's room: only members, another room for LiveKit, and leaving the customer ends it",
        async () => {
          for (const id of ["acme", "globex"]) {
            const r = await lab.a.call("POST", "/tenants", {
              master: true,
              body: { tenantId: id, name: id },
            });
            assert(r.status < 300, JSON.stringify(r.body));
            const m = await lab.a.call("POST", `/tenants/${id}/members`, {
              master: true,
              body: { userId: id === "acme" ? ana.id : bob.id, role: "member" },
            });
            assert(m.status < 300, JSON.stringify(m.body));
          }
          const no = await join(lab.a, bob.token, "r4", { tenantId: "acme" });
          assertEquals((await no.nextOf("error", WAIT)).code, 119);
          const x = await joined(lab.a, ana.token, "r4", { tenantId: "acme" });
          const y = await joined(lab.b, bob.token, "r4", { tenantId: "globex" });
          const z = await joined(lab.b, bob.token, "r4");
          assertEquals(new Set([x.room, y.room, z.room]).size, 3);
          assertEquals([y.joined.participants, z.joined.participants], [[], []]);
          const lk = await enter(x.token);
          const out = await lab.b.call("DELETE", `/tenants/acme/members/${ana.id}`, {
            master: true,
          });
          assert(out.status < 300, JSON.stringify(out.body));
          assertEquals((await x.closed).code, 4003);
          await until(() => lk.state.over, "LiveKit closed ana's connection");
          await y.close();
          await z.close();
        },
      );

      await step(
        "with LiveKit away, joining fails at once and clearly; a removal is done later",
        async () => {
          const x = await joined(lab.a, bob.token, "r5");
          const lk = await enter(x.token);
          lab.api.down = true;
          const c = await join(lab.b, ana.token, "r5");
          const m = await c.nextOf("error", WAIT);
          assertEquals([m.code, m.error], [
            100,
            "The media server is not available. Try again in a moment.",
          ]);
          assertEquals((await c.closed).code, 1013);
          await lab.b.call("POST", "/zen/calls/r5/remove", {
            master: true,
            body: { participantId: bob.id, forSeconds: 0 },
          });
          assertEquals((await x.closed).code, 4003);
          assert(!lk.state.over);
          lab.api.down = false;
          await until(() => lk.state.over, "taken out once LiveKit answers");
        },
      );

      await step(
        "closing the room ends it for everybody, and LiveKit's webhooks are all accepted",
        async () => {
          const x = await joined(lab.a, ana.token, "r6"), y = await joined(lab.b, bob.token, "r6");
          const lk = await enter(x.token);
          const r = await lab.b.call("DELETE", "/zen/calls/r6", { master: true });
          assertEquals([r.status, r.body], [200, { removed: 2 }]);
          assertEquals([(await x.closed).code, (await y.closed).code], [4006, 4006]);
          await until(() => lk.state.over, "LiveKit closed the room");
          await until(() => lab.hooks.some((h) => h.event === "room_finished"), "room_finished");
          assertEquals(lab.hooks.filter((h) => h.status !== 200), []);
          // Nobody else can send one.
          const forged = await lab.a.call("POST", `/sfu/webhook`, {
            body: { id: "x", event: "participant_joined", room: { name: x.room } },
          });
          assertEquals([forged.status, forged.body.code], [401, 143]);
        },
      );

      await step(
        "a customer's own server: its key proves it, its secret is sealed, and its rooms use it",
        async () => {
          const made = await lab.a.call("POST", "/t/globex/keys", {
            master: true,
            body: { name: "ops", scopes: ["tenant:admin"] },
          });
          assert(made.status < 300, JSON.stringify(made.body));
          const key = made.body.key ?? made.body.apiKey ?? made.body.secret;
          const body = {
            url: LIVEKIT.url,
            apiUrl: lab.apiUrl,
            apiKey: LIVEKIT.key,
            apiSecret: LIVEKIT.secret,
          };
          const wrong = await lab.a.call("PUT", "/t/globex/media-server", {
            key,
            body: { ...body, apiSecret: "w".repeat(40) },
          });
          assertEquals(wrong.status, 400);
          assertEquals(
            (await lab.a.call("PUT", "/t/acme/media-server", { key, body })).status,
            403,
          );
          const put = await lab.a.call("PUT", "/t/globex/media-server", { key, body });
          assertEquals([put.status, put.body.server?.apiKey], [200, LIVEKIT.key]);
          const got = await lab.b.call("GET", "/t/globex/media-server", { key });
          assert(!JSON.stringify([put.body, got.body]).includes(LIVEKIT.secret));
          const stored = JSON.stringify(await lab.db.collection("_MediaServer").find().toArray());
          assert(stored.includes("globex") && !stored.includes(LIVEKIT.secret));

          const x = await joined(lab.b, bob.token, "r7", { tenantId: "globex" });
          assert((await enter(x.token)).state.in);
          // The class is the engine's, and so are the other two.
          for (const c of ["_MediaServer", "_MediaSession", "_MediaRule", "_MediaRecording"]) {
            assertEquals(
              (await lab.a.call("GET", `/classes/${c}`, { token: bob.token })).status,
              403,
            );
          }
          const gone = await lab.a.call("DELETE", "/tenants/globex", { master: true });
          assert(gone.status < 300, JSON.stringify(gone.body));
          assertEquals((await x.closed).code, 4003);
          await until(
            async () => !await lab.db.collection("_MediaServer").findOne({ tenantId: "globex" }),
            "the server of a deleted customer is forgotten",
          );
        },
      );
    } finally {
      await lab.stop();
    }
  },
});
