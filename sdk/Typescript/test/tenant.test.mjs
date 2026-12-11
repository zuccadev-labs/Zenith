// The customer (tenant) travels as Zen-Tenant-Id: from initialize, from Zenith.setTenant() or per call.
// Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { RESTController, Zenith, ZenithCloud, ZenithQuery } from "../dist/index.js";

async function capture(fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), tenant: init?.headers?.["Zen-Tenant-Id"] });
    return new Response('{"result":null,"results":[]}', { headers: { "content-type": "application/json" } });
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
  return calls.map((c) => c.tenant);
}

test("no tenant: no Zen-Tenant-Id header", async () => {
  Zenith.initialize({ appId: "t", serverURL: "http://zenith.invalid" });
  Zenith.setTenant(undefined);
  assert.deepEqual(await capture(() => ZenithCloud.run("f", {})), [undefined]);
});

test("initialize({ tenantId }) sends it on functions and classes", async () => {
  Zenith.initialize({ appId: "t", serverURL: "http://zenith.invalid", tenantId: "acme" });
  Zenith.setTenant(undefined);
  assert.equal(Zenith.tenantId, "acme");
  assert.deepEqual(await capture(async () => {
    await ZenithCloud.run("f", {});
    await new ZenithQuery("Item").find();
  }), ["acme", "acme"]);
});

test("setTenant switches it, null removes it, and a call can override it", async () => {
  Zenith.initialize({ appId: "t", serverURL: "http://zenith.invalid", tenantId: "acme" });
  Zenith.setTenant("globex");
  assert.deepEqual(await capture(() => ZenithCloud.run("f", {})), ["globex"]);
  assert.deepEqual(await capture(() => ZenithCloud.run("f", {}, { tenantId: "initech" })), ["initech"]);
  assert.deepEqual(await capture(() => RESTController.request("GET", "/classes/Item", undefined, { tenantId: "x" })), ["x"]);
  Zenith.setTenant(null);
  assert.equal(Zenith.tenantId, undefined);
  assert.deepEqual(await capture(() => ZenithCloud.run("f", {})), [undefined]);
  Zenith.setTenant(undefined);
});

test("LiveQuery sends the customer in connect", async () => {
  const { LiveQueryClient } = await import("../dist/index.js");
  const sent = [];
  const Original = globalThis.WebSocket;
  globalThis.WebSocket = class {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 0;
    constructor() {
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(m) {
      sent.push(JSON.parse(m));
    }
    close() {}
  };
  try {
    Zenith.initialize({ appId: "t", serverURL: "http://zenith.invalid", tenantId: "acme" });
    Zenith.setTenant(undefined);
    LiveQueryClient.open();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(sent[0].op, "connect");
    assert.equal(sent[0].tenantId, "acme");
  } finally {
    LiveQueryClient.close?.();
    globalThis.WebSocket = Original;
  }
});

test("LiveQuery does not reconnect by itself after a 4003 or 4001 close", async () => {
  const { LiveQueryClient } = await import("../dist/index.js");
  let opened = 0;
  const sockets = [];
  const Original = globalThis.WebSocket;
  globalThis.WebSocket = class {
    static OPEN = 1;
    static CONNECTING = 0;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    constructor() {
      opened++;
      sockets.push(this);
    }
    send() {}
    close() {}
  };
  try {
    Zenith.initialize({ appId: "t", serverURL: "http://zenith.invalid" });
    for (const code of [4003, 4001]) {
      const before = opened;
      LiveQueryClient.open();
      const ws = sockets[sockets.length - 1];
      ws.readyState = 3;
      ws.onclose?.({ code });
      await new Promise((r) => setTimeout(r, 1200));
      assert.equal(opened, before + 1, `no reconnect after ${code}`);
    }
  } finally {
    globalThis.WebSocket = Original;
  }
});
