// A call encrypted end to end, in Chrome, through LiveKit: with the same key people hear and see each other; with
// another one, no; and what LiveKit forwards is ciphertext. `npm run e2e:sfu` runs it with sfu.e2e.mjs.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { eventually, startCall } from "./_call.mjs";

const KEY = "correct horse battery staple, and a lot more", roomId = "secret";
let zenith, pages, stop;
before(async () => {
  // The last one only listens (sfu.ts): four who speak.
  ({ zenith, pages, stop } = await startCall({ people: 5, pages: 4 }));
});
after(() => stop?.());

const enter = (i, options) =>
  pages[i].evaluate(([a, u, x, n, o]) => call.enter(a, u, x, n, o).then(() => "in", (e) => e.message), [
    zenith.appId, zenith.urls[i % 2], zenith.users[i], `Person ${i}`, options,
  ]);
const receives = (i) => pages[i].evaluate((id) => call.receives(id), zenith.users[i].id);
const signals = (i) => pages[i].evaluate((id) => people[id].signals, zenith.users[i].id);

/** What LiveKit sends to a subscriber: a client of its own, without Zenith and without the key, that reads the frames. */
const wiretap = async (room) => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({
    iss: process.env.ZENITH_TEST_LIVEKIT_KEY,
    sub: "wiretap",
    exp: Math.floor(Date.now() / 1000) + 60,
    video: { room, roomJoin: true, canSubscribe: true, canPublish: false },
  })}`;
  const token = `${body}.${createHmac("sha256", process.env.ZENITH_TEST_LIVEKIT_SECRET).update(body).digest("base64url")}`;
  return await pages[3].evaluate(async ([url, token]) => {
    const { Room } = await import("livekit-client");
    const Before = window.RTCPeerConnection;
    const seen = { audio: [], video: [] };
    window.RTCPeerConnection = class extends Before {
      constructor(config) {
        super({ ...config, encodedInsertableStreams: true });
        this.addEventListener("track", ({ track, receiver }) => {
          receiver.createEncodedStreams().readable.pipeTo(new WritableStream({
            write: (frame) => {
              const list = seen[track.kind];
              if (list.length < 30) list.push([...new Uint8Array(frame.data).slice(-2)]);
            },
          }));
        });
      }
      setConfiguration(config) {
        super.setConfiguration({ ...config, encodedInsertableStreams: true });
      }
    };
    const room = new Room();
    await room.connect(url, token);
    window.RTCPeerConnection = Before;
    for (let i = 0; i < 60 && (seen.audio.length < 30 || seen.video.length < 30); i++) {
      await new Promise((r) => setTimeout(r, 500));
    }
    await room.disconnect();
    return seen;
  }, [process.env.ZENITH_TEST_LIVEKIT, token]);
};
/** The room's name in LiveKit, which Zenith keeps to itself: from the token of a member. */
const roomOf = async (i) => {
  const { token } = (await signals(i)).find((s) => s.type === "joined").sfu;
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url")).video.room;
};
/** A frame encrypted by LiveKit's client ends with the length of its nonce, 12, and the number of the key, 0. */
const encrypted = (tails) => tails.filter(([n, k]) => n === 12 && k === 0).length;

test("in the room that requires it nobody enters in clear", async () => {
  assert.match(await enter(0, { roomId }), /needs end-to-end encryption/);
});

test("with the same key they hear and see each other; with another, neither side does, and is told", async () => {
  assert.equal(await enter(0, { roomId, key: KEY }), "in");
  assert.equal(await enter(1, { roomId, key: KEY }), "in");
  for (const i of [0, 1]) await eventually(() => receives(i), (r) => r.audio === 1 && r.video === 1);

  assert.equal(await enter(2, { roomId, key: "another key" }), "in");
  // The bytes of both arrive, and nothing comes out of them.
  await eventually(() => signals(2), (s) => s.filter((x) => x.type === "e2ee_error").length >= 1);
  const before = await receives(2);
  await new Promise((r) => setTimeout(r, 5000));
  const now = await receives(2);
  assert.ok(now.bytes > before.bytes + 10_000, `${before.bytes} → ${now.bytes}`);
  assert.deepEqual([now.audio, now.video], [0, 0]);
  // And the others go on with each other, without the one of the other key.
  for (const i of [0, 1]) {
    const r = await receives(i);
    assert.deepEqual([r.audio, r.video], [1, 1]);
    assert.ok((await signals(i)).some((s) => s.type === "e2ee_error" && s.participantId === zenith.users[2].id));
  }
});

test("what goes through LiveKit is encrypted, and without a key it is not", async () => {
  const secret = await wiretap(await roomOf(0));
  assert.deepEqual([secret.audio.length, secret.video.length], [30, 30]);
  console.log("encrypted frames seen by LiveKit:", encrypted(secret.audio), encrypted(secret.video), "of 30");
  // LiveKit adds a frame of silence, in clear, now and then.
  assert.ok(encrypted(secret.audio) >= 25 && encrypted(secret.video) >= 25);

  assert.equal(await enter(0, { roomId: "open" }), "in");
  const open = await wiretap(await roomOf(0));
  assert.deepEqual([open.audio.length, open.video.length], [30, 30]);
  assert.ok(encrypted(open.audio) <= 2 && encrypted(open.video) <= 2);
  assert.match(await enter(1, { roomId: "open", key: KEY }), /do not use end-to-end encryption/);
});
