// The signed-in user's sessions: sessions(), revokeSession() and revokeOtherSessions() use the /account/sessions routes.
// Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Zenith, ZenithUser } from "../dist/index.js";

Zenith.initialize({ appId: "test-app", serverURL: "http://zenith.invalid" });

async function capture(answers, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push({ method: init?.method, path, body: init?.body ? JSON.parse(init.body) : undefined });
    const a = answers[path] ?? { status: 200, body: {} };
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
  return calls;
}

test("the session methods of the signed-in user use the /account/sessions routes", async () => {
  const row = { sid: "eas_1", current: true, clientId: "zenith", provider: "local", amr: ["pwd"], parentSid: null };
  const calls = await capture({
    "/account/sessions": { status: 200, body: { results: [row] } },
    "/account/sessions/eas_2": { status: 200, body: { revoked: 2 } },
    "/account/sessions/revoke-others": { status: 200, body: { revoked: 3 } },
    "/account/sessions/a%2Fb": { status: 404, body: { code: 101, error: "Session not found." } },
  }, async () => {
    assert.deepEqual(await ZenithUser.sessions(), [row]);
    assert.equal((await ZenithUser.revokeSession("eas_2")).revoked, 2);
    assert.equal((await ZenithUser.revokeOtherSessions()).revoked, 3);
    await assert.rejects(() => ZenithUser.revokeSession("a/b"), (e) => e.code === 101);
  });
  assert.deepEqual(calls.map((c) => [c.method, c.path, c.body]), [
    ["GET", "/account/sessions", undefined],
    ["DELETE", "/account/sessions/eas_2", undefined],
    ["POST", "/account/sessions/revoke-others", {}],
    ["DELETE", "/account/sessions/a%2Fb", undefined],
  ]);
});
