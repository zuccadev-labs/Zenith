// What the browser tests of large calls share: two Zeniths with a LiveKit (sfu.ts), and pages in Chrome with fake
// cameras and microphones where people enter with the SDK.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { launch } from "./browser.mjs";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
const root = new URL("../", import.meta.url);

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
  // With a key, encrypted end to end.
  async enter(appId, serverURL, user, name, { roomId = "town-hall", key, publish = true } = {}) {
    Zenith.initialize({ appId, serverURL });
    Zenith.getContext().sessionToken = user.token;
    const p = { streams: new Map(), players: new Map(), left: [], signals: [], recorded: [], pcs };
    p.room = new ZenithMediaRoom({
      roomId, username: name,
      ...(key ? { e2ee: { key, worker: () => new Worker("/node_modules/livekit-client/dist/livekit-client.e2ee.worker.mjs", { type: "module" }) } } : {}),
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
      onRecording: (on) => p.recorded.push(on),
    });
    const from = pcs.length;
    await p.room.join();
    if (publish) await p.room.publishLocalStream(true, true);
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

/** `people`, users; `pages`, tabs; `env`, for the Zeniths. */
export async function startCall({ people, pages: tabs, env = {} }) {
  let site, browser;
  const pages = [];
  const engine = spawn("deno", ["run", "-A", "--unstable-kv", "--config", `${repo}/zenith-backend/deno.json`, `${repo}/sdk/Typescript/e2e/sfu.ts`, String(people)], { env: { ...process.env, ...env } });
  const stop = async () => {
    await browser?.close();
    site?.closeAllConnections();
    site?.close();
    if (engine.exitCode === null) {
      const over = new Promise((r) => engine.once("exit", r));
      engine.kill("SIGTERM");
      await over;
    }
  };
  try {
    const zenith = await new Promise((resolve, reject) => {
      let text = "";
      const read = (chunk) => {
        if (process.env.E2E_LOG) process.stderr.write(chunk);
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
    browser = await launch({ media: true });
    for (let i = 0; i < tabs; i++) {
      const page = await browser.newPage();
      page.on("pageerror", (e) => console.error("page:", e.message));
      await page.goto(`http://127.0.0.1:${site.address().port}/`);
      await page.waitForFunction(() => window.ready);
      pages.push(page);
    }
    return { zenith, pages, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

export const eventually = async (what, ok, ms = 60_000) => {
  let got;
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
    if (ok(got = await what())) return got;
  }
  assert.fail(`not in ${ms} ms: ${JSON.stringify(got)}`);
};
