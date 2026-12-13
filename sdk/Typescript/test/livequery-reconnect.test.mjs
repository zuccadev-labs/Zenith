// ZenithLiveQueryClient: an explicit close() never reconnects, nor does a server error with reconnect: false;
// a dropped socket still reconnects, and 4001/4003 still do not.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { Zenith, ZenithLiveQueryClient } from "../dist/index.js";

Zenith.initialize({ appId: "test-app", serverURL: "http://zenith.invalid" });

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all = [];
  constructor(url) {
    this.url = url;
    this.readyState = FakeSocket.CONNECTING;
    this.sent = [];
    FakeSocket.all.push(this);
  }
  send(m) {
    this.sent.push(JSON.parse(m));
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  message(m) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  /** The server (or the network) closes it. */
  drop(code = 1006) {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code });
  }
  /** The client closes it: a normal close, reported asynchronously like a browser does. */
  close() {
    this.readyState = FakeSocket.CLOSING;
    queueMicrotask(() => {
      this.readyState = FakeSocket.CLOSED;
      this.onclose?.({ code: 1000 });
    });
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
  const client = new ZenithLiveQueryClient();
  const query = { className: "Note", _whereClause: {} };
  return { client, query };
}

const flush = () => new Promise((r) => setImmediate(r));

test("close() never reconnects, even with a normal close code", async (t) => {
  const { client, query } = setup(t);
  client.subscribe(query);
  FakeSocket.all[0].open();
  client.close();
  await flush();
  mock.timers.tick(60_000);
  assert.equal(FakeSocket.all.length, 1);
});

test("close() cancels a reconnect already scheduled", async (t) => {
  const { client, query } = setup(t);
  client.subscribe(query);
  FakeSocket.all[0].open();
  FakeSocket.all[0].drop(1006);
  client.close();
  mock.timers.tick(60_000);
  assert.equal(FakeSocket.all.length, 1);
});

test("a dropped socket reconnects; 4001 and 4003 do not", async (t) => {
  const { client, query } = setup(t);
  client.subscribe(query);
  FakeSocket.all[0].open();
  FakeSocket.all[0].drop(1006);
  mock.timers.tick(1000);
  assert.equal(FakeSocket.all.length, 2, "reconnected after a drop");
  FakeSocket.all[1].open();
  FakeSocket.all[1].drop(4001);
  mock.timers.tick(60_000);
  assert.equal(FakeSocket.all.length, 2, "4001: no reconnect");
  client.subscribe(query);
  assert.equal(FakeSocket.all.length, 3, "the next subscribe() opens a new socket");
  FakeSocket.all[2].open();
  FakeSocket.all[2].drop(4003);
  mock.timers.tick(60_000);
  assert.equal(FakeSocket.all.length, 3, "4003: no reconnect");
});

test("an error with reconnect: false (209) stops reconnecting; subscribe() after it opens again", async (t) => {
  const { client, query } = setup(t);
  const sub = client.subscribe(query);
  sub.on?.("error", () => {});
  FakeSocket.all[0].open();
  FakeSocket.all[0].message({ op: "error", code: 209, error: "Invalid session token", reconnect: false });
  FakeSocket.all[0].drop(1000);
  mock.timers.tick(60_000);
  assert.equal(FakeSocket.all.length, 1);
  client.subscribe(query);
  assert.equal(FakeSocket.all.length, 2);
});

test("close() then subscribe(): the old socket's late close does not disturb the new one", async (t) => {
  const { client, query } = setup(t);
  client.subscribe(query);
  FakeSocket.all[0].open();
  client.close();
  client.subscribe(query);
  await flush();
  mock.timers.tick(60_000);
  assert.equal(FakeSocket.all.length, 2);
});
