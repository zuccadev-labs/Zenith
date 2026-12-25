// ZenithChannel over the LiveQuery client: join, messages, presence, refusals and the join after a reconnection.
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { Zenith, ZenithLiveQueryClient } from "../dist/index.js";

Zenith.initialize({ appId: "test-app", serverURL: "http://zenith.invalid" });

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all = [];
  readyState = FakeSocket.CONNECTING;
  sent = [];
  constructor() {
    FakeSocket.all.push(this);
  }
  send(m) {
    this.sent.push(JSON.parse(m));
  }
  /** Opens it and answers `connect`. */
  connect() {
    this.readyState = FakeSocket.OPEN;
    this.onopen();
    this.message({ op: "connected", clientId: "me" });
  }
  message(m) {
    this.onmessage({ data: JSON.stringify(m) });
  }
  last(op) {
    return this.sent.filter((m) => m.op === op).at(-1);
  }
  drop() {
    this.readyState = FakeSocket.CLOSED;
    this.onclose({ code: 1006 });
  }
}

function setup(t) {
  FakeSocket.all = [];
  const original = globalThis.WebSocket;
  globalThis.WebSocket = FakeSocket;
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    mock.timers.reset();
    globalThis.WebSocket = original;
  });
  return new ZenithLiveQueryClient();
}

const ME = { clientId: "me", userId: "ana", joinedAt: "", state: { n: 1 } };
const BOB = { clientId: "c2", userId: "bob", joinedAt: "" };

async function joined(t) {
  const client = setup(t);
  const room = client.channel("room:1", { state: { n: 1 } });
  const ws = FakeSocket.all[0];
  ws.connect();
  const { requestId, state } = ws.last("channel_join");
  assert.deepEqual(state, { n: 1 });
  const ready = room.ready();
  ws.message({ op: "channel_joined", requestId, channel: "room:1", clientId: "me", members: [ME] });
  await ready;
  return { client, room, ws };
}

test("joins when connected, once, and follows who is there", async (t) => {
  const { client, room, ws } = await joined(t);
  assert.equal(client.channel("room:1"), room);
  assert.equal(ws.sent.filter((m) => m.op === "channel_join").length, 1);
  const seen = [];
  for (const e of ["join", "update", "leave"]) room.on(e, (m) => seen.push([e, m.userId]));
  for (const action of ["join", "update", "leave"]) {
    ws.message({ op: "channel_presence", channel: "room:1", action, members: [BOB] });
    if (action === "join") assert.equal(room.members.length, 2);
  }
  assert.deepEqual(seen, [["join", "bob"], ["update", "bob"], ["leave", "bob"]]);
  assert.deepEqual(room.members, [ME]);
});

test("send resolves with the server's answer and rejects with its error", async (t) => {
  const { room, ws } = await joined(t);
  const got = [];
  const stop = room.onMessage("chat", (p, from) => got.push([p, from.userId]));
  const ok = room.send("chat", { text: "hi" });
  const sent = ws.last("channel_broadcast");
  assert.deepEqual([sent.event, sent.payload], ["chat", { text: "hi" }]);
  ws.message({ op: "channel_sent", requestId: sent.requestId, channel: "room:1" });
  await ok;
  const refused = room.send("chat");
  ws.message({ op: "error", requestId: ws.last("channel_broadcast").requestId, code: 119, error: "no", reconnect: true });
  await assert.rejects(refused, { code: 119 });
  assert.equal(room.joined, true);
  ws.message({ op: "channel_message", channel: "room:1", event: "chat", payload: 7, clientId: "c2", userId: "bob" });
  stop();
  ws.message({ op: "channel_message", channel: "room:1", event: "chat", payload: 8 });
  assert.deepEqual(got, [[7, "bob"]]);
});

test("after a drop it joins again with its last state; what was waiting fails", async (t) => {
  const { room, ws } = await joined(t);
  const change = room.setState({ n: 2 });
  ws.message({ op: "channel_sent", requestId: ws.last("channel_state").requestId, channel: "room:1" });
  await change;
  assert.deepEqual(room.members[0].state, { n: 2 });
  const waiting = room.send("x");
  ws.drop();
  await assert.rejects(waiting, { code: 100 });
  await assert.rejects(room.send("x"), { code: 100 });
  mock.timers.tick(5000);
  const again = FakeSocket.all[1];
  again.connect();
  assert.deepEqual(again.last("channel_join").state, { n: 2 });
});

test("a refusal is an error and is not tried again; leave() neither", async (t) => {
  const client = setup(t);
  const closed = client.channel("closed");
  const ws = FakeSocket.all[0];
  ws.connect();
  const ready = closed.ready();
  ws.message({ op: "error", requestId: ws.last("channel_join").requestId, code: 119, error: "no", reconnect: true });
  await assert.rejects(ready, { code: 119 });
  const other = client.channel("other");
  other.leave();
  assert.equal(ws.last("channel_leave").channel, "other");
  // The answer to a join that was left is not taken as a new one.
  ws.message({ op: "channel_joined", requestId: ws.last("channel_join").requestId, channel: "other", members: [] });
  assert.equal(other.joined, false);
  ws.drop();
  mock.timers.tick(5000);
  FakeSocket.all[1].connect();
  assert.equal(FakeSocket.all[1].last("channel_join"), undefined);
});

test("someone the rule no longer allows is told and taken out", async (t) => {
  const { room, ws } = await joined(t);
  let error;
  room.on("error", (code, message) => error = [code, message]);
  ws.message({ op: "channel_left", channel: "room:1", code: 119, error: "no more" });
  assert.deepEqual(error, [119, "no more"]);
  assert.equal(room.joined, false);
});
