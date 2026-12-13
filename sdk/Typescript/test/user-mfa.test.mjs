// Two-factor sign-in: logIn exposes the mfaToken, logInWithMfa finishes it, and the MFA methods use their routes.
// Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Zenith, ZenithError, ZenithErrorCode, ZenithMfaRequiredError, ZenithUser } from "../dist/index.js";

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

const mfa401 = {
  status: 401,
  body: { code: 210, error: "Two-factor authentication code required.", mfaToken: "zmt_1", expiresIn: 300, methods: ["totp", "recovery"] },
};

test("logIn of an account with a second factor throws ZenithMfaRequiredError with the mfaToken; logInWithMfa signs in", async () => {
  let caught;
  const calls = await capture({
    "/login": mfa401,
    "/login/mfa": { status: 200, body: { objectId: "u1", username: "ana", sessionToken: "r:two" } },
  }, async () => {
    try {
      await ZenithUser.logIn("ana", "secret");
    } catch (e) {
      caught = e;
    }
    const user = await ZenithUser.logInWithMfa(caught.mfaToken, { code: "123456" });
    assert.equal(user.sessionToken, "r:two");
    assert.equal(ZenithUser.current()?.id ?? ZenithUser.current()?.get("objectId"), "u1");
    await ZenithUser.logInWithMfa("zmt_1", { recoveryCode: "abcd-efgh" });
  });
  assert.ok(caught instanceof ZenithMfaRequiredError);
  assert.ok(caught instanceof ZenithError, "still a ZenithError");
  assert.equal(caught.code, ZenithErrorCode.MFA_REQUIRED);
  assert.deepEqual([caught.mfaToken, caught.expiresIn, caught.methods], ["zmt_1", 300, ["totp", "recovery"]]);
  assert.deepEqual(calls.slice(1).map((c) => [c.path, c.body]), [
    ["/login/mfa", { mfaToken: "zmt_1", code: "123456" }],
    ["/login/mfa", { mfaToken: "zmt_1", recoveryCode: "abcd-efgh" }],
  ]);
});

test("other login errors are unchanged, and a 210 without mfaToken stays a plain ZenithError with data", async () => {
  await capture({ "/login": { status: 404, body: { code: 101, error: "Invalid username/password." } } }, async () => {
    await assert.rejects(() => ZenithUser.logIn("ana", "x"), (e) => e instanceof ZenithError && !(e instanceof ZenithMfaRequiredError) && e.code === 101 && e.data === undefined);
  });
  await capture({ "/classes/Note": { status: 403, body: { code: 210, error: "required", mfaSetupRequired: true } } }, async () => {
    const { RESTController } = await import("../dist/rest/RESTController.js");
    await assert.rejects(() => RESTController.request("GET", "/classes/Note"), (e) => e.code === 210 && e.data.mfaSetupRequired === true);
  });
});

test("the MFA methods of the signed-in user use the /account/mfa routes", async () => {
  const calls = await capture({
    "/account/mfa": { status: 200, body: { available: true, totp: false, pending: false, recoveryLeft: 0, sessionMfa: false, required: true } },
    "/account/mfa/totp/enroll": { status: 200, body: { secret: "S", otpauthUri: "otpauth://totp/x" } },
    "/account/mfa/totp/confirm": { status: 200, body: { recoveryCodes: ["a"] } },
    "/account/mfa/recovery": { status: 200, body: { recoveryCodes: ["b"] } },
    "/account/mfa/disable": { status: 200, body: { disabled: true } },
  }, async () => {
    assert.equal((await ZenithUser.mfaStatus()).required, true);
    assert.equal((await ZenithUser.enrollTotp()).secret, "S");
    assert.deepEqual((await ZenithUser.confirmTotp("123456")).recoveryCodes, ["a"]);
    assert.deepEqual((await ZenithUser.regenerateRecoveryCodes({ code: "654321" })).recoveryCodes, ["b"]);
    assert.equal((await ZenithUser.disableMfa({ recoveryCode: "r-1" })).disabled, true);
    await assert.rejects(() => ZenithUser.disableMfa({}), (e) => e.code === ZenithErrorCode.VALIDATION_ERROR);
  });
  assert.deepEqual(calls.map((c) => [c.method, c.path, c.body]), [
    ["GET", "/account/mfa", undefined],
    ["POST", "/account/mfa/totp/enroll", {}],
    ["POST", "/account/mfa/totp/confirm", { code: "123456" }],
    ["POST", "/account/mfa/recovery", { code: "654321" }],
    ["POST", "/account/mfa/disable", { recoveryCode: "r-1" }],
  ]);
});

test("mfaSetupRequired reflects the server's flag", () => {
  assert.equal(new ZenithUser({ mfaSetupRequired: true }).mfaSetupRequired, true);
  assert.equal(new ZenithUser({}).mfaSetupRequired, false);
});
