// ZenithUser methods the Zenith server does not support fail at once, with a clear error and no request.
// Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Zenith, ZenithError, ZenithErrorCode, ZenithUser } from "../dist/index.js";

Zenith.initialize({ appId: "test-app", serverURL: "http://zenith.invalid" });

function withoutNetwork(fn) {
  return async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      throw new Error("no request expected");
    };
    try {
      await fn();
    } finally {
      globalThis.fetch = original;
    }
    assert.equal(calls, 0, "nothing was sent to the server");
  };
}

const unsupported = (method) => (e) => {
  assert.ok(e instanceof ZenithError);
  assert.equal(e.code, ZenithErrorCode.COMMAND_UNAVAILABLE);
  assert.match(e.message, new RegExp(`ZenithUser\\.${method}.*not supported by the Zenith server`));
  return true;
};

test("linkWith rejects with COMMAND_UNAVAILABLE and sends nothing", withoutNetwork(async () => {
  await assert.rejects(ZenithUser.linkWith("google", { id: "1", access_token: "t" }), unsupported("linkWith"));
}));

test("verifyEmail(token) without the e-mail rejects with COMMAND_UNAVAILABLE and sends nothing", withoutNetwork(async () => {
  await assert.rejects(ZenithUser.verifyEmail("token"), unsupported("verifyEmail"));
}));
