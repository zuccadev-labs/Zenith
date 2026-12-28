// A call recorded by LiveKit's Egress into a bucket, in Chrome, with two Zeniths: who may start it, that everybody is
// told, one recording however many ask, and whose file it is afterwards. `npm run e2e:sfu-recording`; what it needs is in
// zenith-backend/tests/integration/_sfu_lab.ts.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { eventually, startCall } from "./_call.mjs";

const roomId = "town-hall";
let zenith, pages, stop, recording;
before(async () => {
  ({ zenith, pages, stop } = await startCall({ people: 5, pages: 4 }));
});
after(() => stop?.());

const enter = (i, options = {}) =>
  pages[i].evaluate(([a, u, x, n, o]) => call.enter(a, u, x, n, o).then(() => "in", (e) => e.message), [
    zenith.appId, zenith.urls[i % 2], zenith.users[i], `Person ${i}`, { roomId, ...options },
  ]);
const room = (i, method) =>
  pages[i].evaluate(([id, m]) => people[id].room[m]().catch((e) => ({ code: e.code, error: e.message })), [zenith.users[i].id, method]);
const told = (i) => pages[i].evaluate((id) => [people[id].recorded, people[id].room.isRecording], zenith.users[i].id);
/** A request to the server that person `i` is not on. */
const ask = async (i, method, path) => {
  const r = await fetch(zenith.urls[(i + 1) % 2] + path, {
    method,
    headers: { "X-Parse-Application-Id": zenith.appId, "X-Parse-Session-Token": zenith.users[i].token },
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const url = (i) => ask(i, "GET", `/zen/files/${recording.file}/url`);
/** The seconds an MP4 says that it lasts (`mvhd`), and the kinds of its tracks. */
const mp4 = (b) => {
  assert.equal(b.toString("latin1", 4, 8), "ftyp");
  const at = b.indexOf("mvhd") + 4;
  assert.ok(at > 4, "it has no mvhd");
  const long = b[at] === 1;
  const scale = b.readUInt32BE(at + (long ? 20 : 12));
  const length = long ? Number(b.readBigUInt64BE(at + 24)) : b.readUInt32BE(at + 16);
  return { seconds: length / scale, sound: b.includes("soun"), picture: b.includes("vide") };
};

test("only who moderates records; the others are told, also who arrives later, before sending anything", async () => {
  assert.equal(await enter(0), "in");
  assert.equal(await enter(1), "in");
  assert.equal((await room(1, "startRecording")).code, 355);
  assert.deepEqual(await told(1), [[], false]);

  // Asked twice: one.
  const both = await Promise.all([room(0, "startRecording"), room(0, "startRecording")]);
  recording = both[0];
  assert.ok(recording.recordingId, JSON.stringify(recording));
  assert.equal(both[1].recordingId, recording.recordingId);
  for (const i of [0, 1]) await eventually(() => told(i), ([, now]) => now, 90_000);
  assert.deepEqual(await told(1), [[true], true]);

  assert.equal(await enter(2, { publish: false }), "in");
  assert.deepEqual(await told(2), [[true], true]);
  // Encrypted, it would be a recording of noise.
  assert.match(await enter(3, { key: "a key" }), /do not use end-to-end encryption|being recorded/);
});

test("when it stops there is a file, of who started it and nobody else", async () => {
  await new Promise((r) => setTimeout(r, 8000));
  assert.equal((await room(0, "stopRecording")).status, "saving");
  await eventually(() => told(1), ([, now]) => !now);
  const { body } = await eventually(() => url(0), (r) => r.status === 200, 90_000);
  const seen = mp4(Buffer.from(await (await fetch(body.url)).arrayBuffer()));
  console.log("recorded:", JSON.stringify(seen));
  assert.ok(seen.sound && seen.picture && seen.seconds > 5 && seen.seconds < 120, JSON.stringify(seen));
  // A part of it, as a player asks for.
  const part = await fetch(body.url, { headers: { range: "bytes=4-7" } });
  assert.deepEqual([part.status, await part.text()], [206, "ftyp"]);

  // Not even somebody who was in the call, until its owner says so.
  assert.equal((await url(1)).status, 404);
  assert.equal((await ask(1, "DELETE", `/zen/files/${recording.file}`)).status, 404);
  const { recordings, contents, egress } = await fetch(zenith.usage).then((r) => r.json());
  assert.deepEqual(recordings.map((r) => [r.recordingId, r.status, r.file]), [[recording.recordingId, "ready", recording.file]]);
  assert.deepEqual([contents, egress], [1, 1]);

  assert.equal((await ask(0, "DELETE", `/zen/files/${recording.file}`)).status, 200);
  assert.ok([403, 404].includes((await fetch(body.url)).status));
  assert.equal((await fetch(zenith.usage).then((r) => r.json())).contents, 0);
});

test("a room that closes ends its recording, and the file is kept", async () => {
  recording = await eventually(() => room(0, "startRecording"), (r) => r.recordingId);
  await eventually(() => told(1), ([, now]) => now, 90_000);
  await new Promise((r) => setTimeout(r, 3000));
  await room(0, "closeRoom");
  await eventually(() => url(0), (r) => r.status === 200, 90_000);
});
