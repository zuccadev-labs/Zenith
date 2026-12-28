// A call of more people than a mesh takes, in Chrome with fake cameras and microphones, through LiveKit and two
// Zeniths: everybody receives everybody's audio and video. `npm run e2e:sfu` builds first; what it needs is in
// zenith-backend/tests/integration/_sfu_lab.ts. E2E_HOLD_MS keeps the full room open, to measure it;
// E2E_PEOPLE (18) makes the call smaller, for a computer that does more things.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { eventually, startCall } from "./_call.mjs";

const PEOPLE = Number(process.env.E2E_PEOPLE ?? 18), PER_PAGE = 6;
let zenith, pages, stop;
before(async () => {
  ({ zenith, pages, stop } = await startCall({ people: PEOPLE, pages: PEOPLE / PER_PAGE }));
});
after(() => stop?.());

const pageOf = (i) => pages[Math.floor(i / PER_PAGE)];
const all = (fn) => Promise.all(zenith.users.map((u, i) => pageOf(i).evaluate(fn, u.id)));

test(`${PEOPLE} people in one call receive each other`, async () => {
  for (const [i, user] of zenith.users.entries()) {
    // Half on each Zenith.
    await pageOf(i).evaluate(([a, u, x, n]) => call.enter(a, u, x, n), [
      zenith.appId, zenith.urls[i % 2], user, `Person ${i}`,
    ]);
  }
  // The last one only listens: the others receive everybody but themselves and them.
  const got = await eventually(
    () => all((id) => call.receives(id)),
    (r) => r.every((x, i) => {
      const from = i === PEOPLE - 1 ? PEOPLE - 1 : PEOPLE - 2;
      return x.audio >= from && x.video >= from;
    }),
  );
  console.log("received by each:", JSON.stringify(got.map((x) => [x.audio, x.video])));
  if (process.env.E2E_HOLD_MS) {
    const start = await all((id) => call.receives(id));
    await new Promise((r) => setTimeout(r, Number(process.env.E2E_HOLD_MS)));
    const end = await all((id) => call.receives(id));
    const s = Number(process.env.E2E_HOLD_MS) / 1000;
    console.log("kbit/s received by each:", end.map((x, i) => Math.round((x.bytes - start[i].bytes) * 8 / 1000 / s)).join(" "));
  }
});

test("who moderates mutes: the sound stops for everybody, and comes back", async () => {
  const [mod, bob] = zenith.users;
  const last = PEOPLE - 2;
  const tracks = () => pageOf(last).evaluate(([me, who]) => call.tracks(me, who), [zenith.users[last].id, bob.id]);
  await pageOf(0).evaluate(([m, b]) => people[m].room.muteParticipant(b), [mod.id, bob.id]);
  await eventually(tracks, (t) => t?.join() === "video");
  await pageOf(0).evaluate(([m, b]) => people[m].room.muteParticipant(b, { muted: false }), [mod.id, bob.id]);
  await eventually(tracks, (t) => t?.join() === "audio,video");
  // Who does not moderate cannot.
  const no = await pageOf(1).evaluate(([b, m]) => people[b].room.muteParticipant(m).catch((e) => e.code), [bob.id, mod.id]);
  assert.equal(no, 355);
});

test("who moderates takes somebody out, for good", async () => {
  const [mod, , eve] = zenith.users;
  await pageOf(0).evaluate(([m, e]) => people[m].room.removeParticipant(e), [mod.id, eve.id]);
  const closed = await eventually(
    () => pageOf(2).evaluate((e) => people[e].signals.find((s) => s.type === "closed"), eve.id),
    (s) => !!s,
  );
  assert.equal(closed.code, 4003);
  // Each of the others is told once, and nothing of hers is left.
  await eventually(
    () => Promise.all(zenith.users.filter((u) => u !== eve).map((u) =>
      pageOf(zenith.users.indexOf(u)).evaluate(([u, e]) => [people[u].left.filter((x) => x === e).length, people[u].streams.has(e)], [u.id, eve.id])
    )),
    (r) => r.every(([n, there]) => n === 1 && !there),
  );
  const again = await pageOf(2).evaluate(([a, u, e]) => call.enter(a, u, e, "Eve").then(() => "in", (x) => x.message), [zenith.appId, zenith.urls[0], eve]);
  assert.match(again, /removed/);
});

test("closing the room ends it, and each person's time was counted once", async () => {
  const mod = zenith.users[0];
  await pageOf(0).evaluate((m) => people[m].room.closeRoom(), mod.id);
  await eventually(
    () => all((id) => people[id].signals.filter((s) => s.type === "closed").length),
    (r) => r.every((n) => n === 1),
  );
  const { rows, hooks } = await eventually(
    () => fetch(zenith.usage).then((r) => r.json()),
    (u) => new Set(u.rows.map((r) => r.subject)).size === PEOPLE,
  );
  assert.deepEqual([...new Set(hooks.map((h) => h.status))], [200]);
  for (const r of rows) assert.ok(r.units > 0 && r.units < 900, `${r.subject}: ${r.units} s`);
  console.log("webhooks:", hooks.length, "seconds counted:", rows.reduce((n, r) => n + r.units, 0));
});
