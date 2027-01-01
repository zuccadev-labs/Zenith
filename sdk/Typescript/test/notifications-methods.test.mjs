// ZenithNotifications sends the HTTP methods the engine declares (notifications.trait.ts):
// PUT /zen/notifications/:objectId/read and POST /zen/notifications/read-all.
// Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Zenith, ZenithNotifications } from "../dist/index.js";

Zenith.initialize({ appId: "test-app", serverURL: "http://zenith.invalid" });

async function capture(fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET" });
    return new Response("{}", { headers: { "content-type": "application/json" } });
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
  return calls;
}

test("markRead uses PUT on /zen/notifications/:objectId/read", async () => {
  const calls = await capture(() => new ZenithNotifications(Zenith).markRead("n1"));
  assert.deepEqual(calls, [{ url: "http://zenith.invalid/zen/notifications/n1/read", method: "PUT" }]);
});

test("markAllRead uses POST on /zen/notifications/read-all", async () => {
  const calls = await capture(() => new ZenithNotifications(Zenith).markAllRead());
  assert.deepEqual(calls, [{ url: "http://zenith.invalid/zen/notifications/read-all", method: "POST" }]);
});

test("subscribe hands over each notification, without the envelope of the stream", async () => {
  const sent = { objectId: "n1", type: "info", body: "Hola", isRead: false };
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(`: heartbeat\n\ndata: ${JSON.stringify({ event: "notification", data: sent })}\n\n`, { headers: { "content-type": "text/event-stream" } });
  try {
    const got = await new Promise((resolve, reject) => new ZenithNotifications(Zenith).subscribe(resolve, reject));
    assert.deepEqual(got, sent);
  } finally {
    globalThis.fetch = original;
  }
});
