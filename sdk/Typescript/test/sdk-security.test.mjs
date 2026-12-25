// The SDK's safe defaults: no master key in a browser, no session token in a WebSocket URL, Parse Config and the
// user's tenant invitations. Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Zenith, ZenithAppConfig, ZenithFlags, ZenithError, ZenithMediaRoom, ZenithTenantInvitations } from "../dist/index.js";

test("initialize refuses a master key in a browser page, and takes it in a server script", () => {
  globalThis.window = {};
  globalThis.document = {};
  try {
    assert.throws(
      () => Zenith.initialize({ appId: "sec-app", serverURL: "http://zenith.invalid", masterKey: "mk" }),
      (e) => e instanceof ZenithError && e.code === 119,
    );
  } finally {
    delete globalThis.window;
    delete globalThis.document;
  }
  Zenith.initialize({ appId: "sec-app", serverURL: "http://zenith.invalid", masterKey: "mk" });
  assert.equal(Zenith.getConfig().masterKey, "mk");
  Zenith.initialize({ appId: "sec-app", serverURL: "http://zenith.invalid" });
});

test("a media room sends the session in its first message, never in the URL", async () => {
  Zenith.initialize({ appId: "sec-app", serverURL: "http://zenith.invalid" });
  Zenith.getContext().sessionToken = "r:secret";
  const opened = [];
  globalThis.WebSocket = class {
    constructor(url) {
      this.url = url;
      opened.push(this);
      this.sent = [];
      setTimeout(() => this.onopen?.(), 0);
    }
    send(m) {
      this.sent.push(JSON.parse(m));
      setTimeout(() => this.onmessage({ data: JSON.stringify({ type: "joined", participantId: "u" }) }), 0);
    }
    close() {}
  };
  const room = new ZenithMediaRoom({ roomId: "r/1", username: "ana" });
  await room.join();
  assert.equal(opened[0].url, "ws://zenith.invalid/media/r%2F1?appId=sec-app");
  assert.equal(opened[0].sent[0].sessionToken, "r:secret");
  delete globalThis.WebSocket;
  Zenith.getContext().sessionToken = undefined;
});

test("ZenithAppConfig reads /config and the invitations use /zen/tenant-invitations", async () => {
  Zenith.initialize({ appId: "sec-app", serverURL: "http://zenith.invalid" });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push([init?.method, path]);
    const body = path === "/config"
      ? { params: { theme: "dark" } }
      : path === "/zen/tenant-invitations"
      ? { results: [{ invitationId: "i1", tenantId: "acme", tenantName: "Acme", role: "member", expiresAt: "x" }], emailVerified: true }
      : { tenantId: "acme" };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  assert.deepEqual(await ZenithAppConfig.get(), { theme: "dark" });
  const mine = await ZenithTenantInvitations.list();
  assert.equal(mine.results[0].invitationId, "i1");
  assert.equal(mine.emailVerified, true);
  assert.equal((await ZenithTenantInvitations.accept("i1")).tenantId, "acme");
  assert.equal((await ZenithTenantInvitations.decline("i/2")).tenantId, "acme");
  assert.deepEqual(calls, [
    ["GET", "/config"],
    ["GET", "/zen/tenant-invitations"],
    ["POST", "/zen/tenant-invitations/i1/accept"],
    ["POST", "/zen/tenant-invitations/i%2F2/decline"],
  ]);
});

test("ZenithFlags asks /flags, and what the server does not answer is off", async () => {
  Zenith.initialize({ appId: "sec-app", serverURL: "http://zenith.invalid" });
  const paths = [];
  let body = { flags: { a: true, b: false } };
  globalThis.fetch = async (url) => {
    paths.push(new URL(String(url)).pathname);
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  assert.deepEqual(await ZenithFlags.all(), { a: true, b: false });
  assert.equal(await ZenithFlags.isEnabled("a"), true);
  assert.equal(await ZenithFlags.isEnabled("b"), false);
  assert.equal(await ZenithFlags.isEnabled("toString"), false);
  body = {};
  assert.deepEqual(await ZenithFlags.all(), {});
  assert.deepEqual([...new Set(paths)], ["/flags"]);
});
