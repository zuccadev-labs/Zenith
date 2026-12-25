// A call of more people than a mesh takes, in Chrome with fake cameras and microphones, through LiveKit and two
// Zeniths: everybody receives everybody's audio and video. `npm run e2e:sfu` builds first; what it needs is in
// zenith-backend/tests/integration/_sfu_lab.ts. E2E_HOLD_MS keeps the full room open, to measure it.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const PEOPLE = 18, PER_PAGE = 6;
const repo = fileURLToPath(new URL("../../..", import.meta.url));
const root = new URL("../", import.meta.url);

let zenith, engine, site, browser;
const pages = [];

// Several people in one page: each enters with their own session, one after the other.
const PAGE = `<!doctype html><title>call</title>
<script type="importmap">{"imports":{"livekit-client":"/node_modules/livekit-client/dist/livekit-client.esm.mjs"}}</script>
<script type="module">
const pcs = [];
const Native = window.RTCPeerConnection;
window.RTCPeerConnection = class extends Native { constructor(...a) { super(...a); pcs.push(this); } };
const media = navigator.mediaDevices, get = media.getUserMedia.bind(media);
media.getUserMedia = (c) => get({ audio: c.audio, video: c.video && { width: 160, height: 120, frameRate: 5 } });
const { Zenith, ZenithMediaRoom } = await import("/dist/index.js");
await import("/dist/livekit/mod.js");
const people = window.people = {};
window.call = {
  async enter(appId, serverURL, user, name) {
    Zenith.initialize({ appId, serverURL });
    Zenith.getContext().sessionToken = user.token;
    const p = { streams: new Map(), players: new Map(), left: [], signals: [], pcs };
    p.room = new ZenithMediaRoom({
      roomId: "town-hall", username: name,
      onRemoteStream: (id, stream) => {
        p.streams.set(id, stream);
        // As an app does: Chrome only decodes the sound that somebody plays.
        const el = p.players.get(id) ?? new Audio();
        p.players.set(id, el);
        el.srcObject = stream;
        el.play().catch(() => {});
      },
      onPeerLeft: (id) => { p.streams.delete(id); p.left.push(id); },
      onSignalData: (d) => p.signals.push(d),
    });
    const from = pcs.length;
    await p.room.join();
    await p.room.publishLocalStream(true, true);
    p.pcs = pcs.slice(from);
    people[user.id] = p;
  },
  // Whose sound and picture arrive: packets with energy, and frames.
  async receives(id) {
    const out = { audio: 0, video: 0, bytes: 0 };
    for (const pc of people[id].pcs) {
      for (const s of (await pc.getStats()).values()) {
        if (s.type !== "inbound-rtp") continue;
        out.bytes += s.bytesReceived;
        if (s.kind === "audio" && s.packetsReceived > 0 && s.totalAudioEnergy > 0) out.audio++;
        if (s.kind === "video" && s.framesDecoded > 0) out.video++;
      }
    }
    return out;
  },
  tracks: (id, who) => people[id].streams.get(who)?.getTracks().map((t) => t.kind).sort(),
};
window.ready = true;
</script>`;

before(async () => {
  engine = spawn("deno", ["run", "-A", "--unstable-kv", "--config", `${repo}/zenith-backend/deno.json`, `${repo}/sdk/Typescript/e2e/sfu.ts`, String(PEOPLE)]);
  zenith = await new Promise((resolve, reject) => {
    let text = "";
    const read = (chunk) => {
      const ready = (text += chunk).match(/^ready (\{.*\})$/m);
      if (ready) resolve(JSON.parse(ready[1]));
    };
    engine.stdout.on("data", read);
    engine.stderr.on("data", read);
    engine.once("exit", (code) => reject(new Error(`Zenith ended with ${code}:\n${text.slice(-3000)}`)));
  });
  site = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, "http://x");
    if (!/^\/(dist|node_modules\/livekit-client\/dist)\/[\w./-]+$/.test(pathname)) {
      return res.writeHead(200, { "content-type": "text/html" }).end(PAGE);
    }
    const code = await readFile(new URL(`.${pathname}`, root)).catch(() => null);
    res.writeHead(code ? 200 : 404, { "content-type": "text/javascript" }).end(code);
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  browser = await chromium.launch({
    executablePath: process.env.E2E_CHROME ?? "/usr/bin/google-chrome",
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  for (let i = 0; i < PEOPLE / PER_PAGE; i++) {
    const page = await browser.newPage();
    page.on("pageerror", (e) => console.error("page:", e.message));
    await page.goto(`http://127.0.0.1:${site.address().port}/`);
    await page.waitForFunction(() => window.ready);
    pages.push(page);
  }
});
after(async () => {
  await browser?.close();
  site?.closeAllConnections();
  site?.close();
  if (engine?.exitCode === null) {
    const over = new Promise((r) => engine.once("exit", r));
    engine.kill("SIGTERM");
    await over;
  }
});

const pageOf = (i) => pages[Math.floor(i / PER_PAGE)];
const eventually = async (what, ok, ms = 60_000) => {
  let got;
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
    if (ok(got = await what())) return got;
  }
  assert.fail(`not in ${ms} ms: ${JSON.stringify(got)}`);
};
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
