/** Media rooms: who is called and when, crossing offers, reconnection and the ICE servers, on a fake RTCPeerConnection. */
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Zenith } from "../dist/core/Zenith.js";
import { ZenithMediaRoom } from "../dist/media/media.js";

const tick = () => new Promise((r) => setTimeout(r, 5));

/** The signalling state machine of WebRTC, with implicit rollback; no media. */
class FakePC {
  static all = [];
  signalingState = "stable";
  iceConnectionState = "new";
  localDescription = null;
  remoteDescription = null;
  senders = [];
  transceivers = 0;
  candidates = [];
  constructor(config) {
    this.config = config;
    FakePC.all.push(this);
  }
  /** Several changes at once are one event, and only with no operation under way, as in a browser. */
  need() {
    if (FakePC.deaf) return;
    this.needed = true;
    queueMicrotask(() => this.fire());
  }
  fire() {
    if (!this.needed || this.busy || this.signalingState !== "stable") return;
    this.needed = false;
    this.onnegotiationneeded?.();
  }
  getSenders() {
    return this.senders;
  }
  addTrack(track) {
    if (this.senders.some((s) => s.track === track)) throw new Error("sender already exists");
    this.senders.push({ track });
    this.need();
  }
  removeTrack(sender) {
    sender.track = null;
    this.need();
  }
  getTransceivers() {
    return this.senders.map((sender) => ({ sender, direction: "sendrecv", currentDirection: sender.agreed ? "sendrecv" : null }));
  }
  addTransceiver() {
    this.transceivers++;
    this.need();
  }
  restartIce() {
    this.need();
  }
  async setLocalDescription() {
    this.busy = true;
    await null;
    this.busy = this.needed = false;
    const type = this.signalingState === "have-remote-offer" ? "answer" : "offer";
    for (const s of this.senders) s.offered = true;
    this.localDescription = { type, sdp: `${type} of ${FakePC.all.indexOf(this)}` };
    this.signalingState = type === "answer" ? "stable" : "have-local-offer";
  }
  async setRemoteDescription(d) {
    this.busy = true;
    await null;
    this.busy = false;
    queueMicrotask(() => this.fire());
    if (d.sdp === "unusable" && this.remoteDescription) throw new Error("m-lines do not match");
    if (d.type === "answer" && this.signalingState !== "have-local-offer") throw new Error("wrong state");
    this.remoteDescription = d;
    this.signalingState = d.type === "offer" ? "have-remote-offer" : "stable";
    if (d.type === "answer") for (const s of this.senders) s.agreed = s.offered;
  }
  async addIceCandidate(c) {
    if (!this.remoteDescription) throw new Error("no remote description");
    this.candidates.push(c.candidate);
  }
  close() {
    this.signalingState = "closed";
  }
}

const before = {};
let sockets;
beforeEach(() => {
  FakePC.all = [];
  FakePC.deaf = false;
  sockets = [];
  for (const k of ["WebSocket", "RTCPeerConnection", "window"]) before[k] = globalThis[k];
  globalThis.RTCPeerConnection = FakePC;
  globalThis.window = { setTimeout: (f) => setTimeout(f, 0) };
  globalThis.WebSocket = class {
    readyState = 1;
    sent = [];
    constructor(url) {
      this.url = url;
      sockets.push(this);
      queueMicrotask(() => this.onopen());
    }
    send(m) {
      this.sent.push(JSON.parse(m));
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
    get(m) {
      this.onmessage({ data: JSON.stringify(m) });
    }
  };
  Zenith.initialize({ appId: "a", serverURL: "http://localhost:1/parse" });
});
afterEach(() => Object.assign(globalThis, before));

const track = (id) => ({ id, stopped: false, stop() { this.stopped = true; } });
const stream = (...tracks) => ({ getTracks: () => tracks });
const camera = (s) =>
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async () => s } },
  });
const inside = async (self, others, options = {}, extra = {}) => {
  const room = new ZenithMediaRoom({ roomId: "r", ...options });
  await room.join();
  sockets.at(-1).get({ type: "joined", participantId: self, participants: others.map((participantId) => ({ participantId })), ...extra });
  await tick();
  return { room, ws: sockets.at(-1), sent: (type) => sockets.at(-1).sent.filter((m) => m.type === type) };
};
const from = (senderId, payload) => ({ type: "standard_signal", senderId, payload });

test("publishing calls everybody inside, each once", async () => {
  camera(stream(track("mic")));
  const { room, sent } = await inside("m", ["b", "z"]);
  await room.publishLocalStream(false, true);
  await tick();
  assert.deepEqual(sent("offer").map((m) => m.target).sort(), ["b", "z"]);
});

test("a member who arrives is offered a connection, even with nothing to send", async () => {
  const { ws, sent } = await inside("m", []);
  ws.get({ type: "peer_joined", participantId: "b" });
  await tick();
  assert.equal(FakePC.all[0].transceivers, 2);
  assert.deepEqual(sent("offer").map((m) => m.target), ["b"]);
});

for (const [self, gives] of [["a", true], ["z", false]]) {
  test(`crossing offers: the smaller id gives way (${self})`, async () => {
    camera(stream(track("mic")));
    const { room, ws, sent } = await inside(self, ["m"]);
    await room.publishLocalStream(false, true);
    await tick();
    ws.get(from("m", { type: "offer", sdp: { type: "offer", sdp: "theirs" } }));
    ws.get(from("m", { type: "candidate", candidate: { candidate: "late" } }));
    await tick();
    assert.equal(sent("answer").length, gives ? 1 : 0);
    if (!gives) ws.get(from("m", { type: "answer", sdp: { type: "answer", sdp: "to ours" } }));
    await tick();
    // Nothing was agreed yet: giving way is a clean connection, with our track in the answer.
    assert.deepEqual(FakePC.all.map((p) => p.signalingState), gives ? ["closed", "stable"] : ["stable"]);
    assert.deepEqual(FakePC.all.at(-1).senders.map((s) => s.track.id), ["mic"]);
    assert.deepEqual(FakePC.all.at(-1).candidates, ["late"], "no candidate is lost");
  });
}

test("a second camera replaces the first, on the same connection", async () => {
  const [one, two] = [track("one"), track("two")];
  camera(stream(one));
  const { room, ws } = await inside("m", ["b"]);
  await room.publishLocalStream(true, false);
  await tick();
  ws.get(from("b", { type: "answer", sdp: { type: "answer", sdp: "x" } }));
  await tick();
  camera(stream(two));
  await room.publishLocalStream(true, false);
  await tick();
  assert.equal(FakePC.all.length, 1);
  assert.deepEqual(FakePC.all[0].senders.map((s) => s.track?.id), [undefined, "two"]);
  assert.equal(one.stopped, true);
});

test("a track the browser forgot to negotiate is offered again, and no more once agreed", async () => {
  camera(stream(track("mic")));
  const { room, ws, sent } = await inside("m", ["b"]);
  FakePC.deaf = true; // it never says that a negotiation is needed
  await room.publishLocalStream(false, true);
  await tick();
  assert.equal(sent("offer").length, 0);
  await new Promise((r) => setTimeout(r, 1050));
  assert.equal(sent("offer").length, 1);
  ws.get(from("b", { type: "answer", sdp: { type: "answer", sdp: "x" } }));
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(sent("offer").length, 1);
  room.leave();
});

test("back after a cut, it calls again those who are still inside", async () => {
  camera(stream(track("mic")));
  const { room, ws } = await inside("m", ["b", "c"]);
  await room.publishLocalStream(false, true);
  await tick();
  ws.close();
  await tick();
  assert.equal(sockets.length, 2);
  sockets[1].get({ type: "joined", participantId: "m2", participants: [{ participantId: "b" }] });
  await tick();
  assert.deepEqual(sockets[1].sent.filter((m) => m.type === "offer").map((m) => m.target), ["b"]);
  assert.deepEqual(FakePC.all.map((p) => p.signalingState), ["closed", "closed", "have-local-offer"]);
});

test("an answer to an offer of a connection already replaced is not taken", async () => {
  camera(stream(track("mic")));
  const { room, ws, sent } = await inside("m", ["b"]);
  await room.publishLocalStream(false, true);
  await tick();
  const [first] = sent("offer");
  ws.get({ type: "peer_joined", participantId: "b" });
  await tick();
  ws.get(from("b", { type: "answer", offer: first.offer, sdp: { type: "answer", sdp: "stale" } }));
  await tick();
  assert.equal(FakePC.all[1].signalingState, "have-local-offer");
  ws.get(from("b", { type: "answer", offer: sent("offer")[1].offer, sdp: { type: "answer", sdp: "good" } }));
  await tick();
  assert.equal(FakePC.all[1].remoteDescription.sdp, "good");
  ws.get(from("b", { type: "offer", offer: 7, sdp: { type: "offer", sdp: "theirs" } }));
  await tick();
  assert.equal(sent("answer")[0].offer, 7);
  room.leave();
});

test("an older SDK that starts over is followed, not refused", async () => {
  const { ws, sent } = await inside("m", ["b"]);
  ws.get(from("b", { type: "offer", sdp: { type: "offer", sdp: "first" } }));
  await tick();
  ws.get(from("b", { type: "offer", sdp: { type: "offer", sdp: "unusable" } }));
  await tick();
  assert.equal(sent("answer").length, 2);
  assert.equal(FakePC.all.length, 2);
});

test("ICE servers: the app's, or the server's, or a public STUN", async () => {
  const mine = [{ urls: "stun:mine" }], theirs = [{ urls: "turn:theirs", username: "u", credential: "c" }];
  for (const [options, extra, want] of [
    [{ iceServers: mine }, { iceServers: theirs }, "stun:mine"],
    [{}, { iceServers: theirs }, "turn:theirs"],
    [{}, {}, "stun:stun.l.google.com:19302"],
  ]) {
    const { ws } = await inside("m", [], options, extra);
    ws.get({ type: "peer_joined", participantId: "b" });
    await tick();
    assert.equal(FakePC.all.at(-1).config.iceServers[0].urls, want);
  }
});
