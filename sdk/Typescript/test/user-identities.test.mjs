// Sign-in providers (Parse's authData) and passkeys: each method calls its route with its body, a second factor owed
// throws ZenithMfaRequiredError, and malformed passkey answers are refused before any request.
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
    const a = answers[`${init?.method} ${path}`] ?? answers[path] ?? { status: 200, body: {} };
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
  return calls;
}

const signedIn = { status: 201, body: { objectId: "u1", sessionToken: "r:one", email: "ana@example.com" } };

test("logInWith signs in with Parse's authData; linkWith and unlinkFrom write the current user's; socials lists them", async () => {
  const calls = await capture({
    "/users": signedIn,
    "GET /account/socials": {
      status: 200,
      body: { results: [{ provider: "google", id: "g-1", email: "ana@example.com", linked: false, createdAt: null }] },
    },
  }, async () => {
    const user = await ZenithUser.logInWith("google", { id: "g-1", id_token: "eyJ.a.b", nonce: "n" });
    assert.equal(user.sessionToken, "r:one");
    assert.equal(ZenithUser.current(), user);
    assert.equal(await ZenithUser.linkWith("github", { id: "7", code: "c-1", redirect_uri: "https://app/cb" }), user);
    await ZenithUser.unlinkFrom("google");
    const list = await ZenithUser.socials();
    assert.deepEqual(list.map((s) => [s.provider, s.id]), [["google", "g-1"]]);
  });
  assert.deepEqual(calls.map((c) => [c.method, c.path, c.body]), [
    ["POST", "/users", { authData: { google: { id: "g-1", id_token: "eyJ.a.b", nonce: "n" } } }],
    ["PUT", "/users/u1", { authData: { github: { id: "7", code: "c-1", redirect_uri: "https://app/cb" } } }],
    ["PUT", "/users/u1", { authData: { google: null } }],
    ["GET", "/account/socials", undefined],
  ]);
});

test("logInWith of an account with a second factor throws ZenithMfaRequiredError; a passkey finishes it", async () => {
  let caught;
  const calls = await capture({
    "/users": {
      status: 401,
      body: { code: 210, error: "Two-factor authentication code required.", mfaToken: "zmt_1", methods: ["totp", "webauthn"] },
    },
    "/login/mfa/webauthn/options": { status: 200, body: { ceremony: "zrt_m", options: { challenge: "c" } } },
    "/login/mfa": { status: 200, body: { objectId: "u1", sessionToken: "r:two" } },
  }, async () => {
    try {
      await ZenithUser.logInWith("github", { id: "7", code: "c-1", redirect_uri: "https://app/cb" });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof ZenithMfaRequiredError);
    assert.deepEqual(caught.methods, ["totp", "webauthn"]);
    const { ceremony } = await ZenithUser.mfaPasskeyOptions(caught.mfaToken);
    const user = await ZenithUser.logInWithMfa(caught.mfaToken, { webauthn: { ceremony, response: { id: "cred" } } });
    assert.equal(user.sessionToken, "r:two");
  });
  assert.deepEqual(calls.slice(1).map((c) => [c.path, c.body]), [
    ["/login/mfa/webauthn/options", { mfaToken: "zmt_1" }],
    ["/login/mfa", { mfaToken: "zmt_1", webauthn: { ceremony: "zrt_m", response: { id: "cred" } } }],
  ]);
});

test("passkeys: sign-in, register, list, rename and delete use their routes", async () => {
  const calls = await capture({
    "/login/passkey/options": { status: 200, body: { ceremony: "zrt_c", options: { challenge: "c", allowCredentials: [] } } },
    "/login/passkey": { status: 200, body: { objectId: "u1", sessionToken: "r:pk" } },
    "/account/passkeys/register/options": { status: 200, body: { ceremony: "zrt_r", options: { challenge: "r" } } },
    "/account/passkeys/register/verify": { status: 200, body: { passkey: { id: "pk-1", name: "Laptop" } } },
    "GET /account/passkeys": { status: 200, body: { results: [{ id: "pk-1", name: "Laptop" }] } },
  }, async () => {
    const o = await ZenithUser.passkeyLoginOptions();
    const user = await ZenithUser.logInWithPasskey({ ceremony: o.ceremony, response: { id: "cred" } });
    assert.equal(user.sessionToken, "r:pk");
    const r = await ZenithUser.passkeyRegisterOptions();
    assert.equal((await ZenithUser.registerPasskey({ ceremony: r.ceremony, response: { id: "n" } }, "Laptop")).id, "pk-1");
    assert.equal((await ZenithUser.passkeys()).length, 1);
    await ZenithUser.renamePasskey("pk-1", "Work");
    await ZenithUser.deletePasskey("pk/1");
  });
  assert.deepEqual(calls.map((c) => [c.method, c.path, c.body]), [
    ["POST", "/login/passkey/options", {}],
    ["POST", "/login/passkey", { ceremony: "zrt_c", response: { id: "cred" } }],
    ["POST", "/account/passkeys/register/options", {}],
    ["POST", "/account/passkeys/register/verify", { ceremony: "zrt_r", response: { id: "n" }, name: "Laptop" }],
    ["GET", "/account/passkeys", undefined],
    ["PUT", "/account/passkeys/pk-1", { name: "Work" }],
    ["DELETE", "/account/passkeys/pk%2F1", undefined],
  ]);
});

test("a malformed passkey answer is refused before any request; a refused passkey keeps the server's code", async () => {
  const calls = await capture({
    "/login/passkey": { status: 404, body: { code: 101, error: "The passkey was not accepted." } },
  }, async () => {
    const validation = (e) => e instanceof ZenithError && e.code === ZenithErrorCode.VALIDATION_ERROR;
    await assert.rejects(() => ZenithUser.logInWithPasskey({ ceremony: "", response: {} }), validation);
    await assert.rejects(() => ZenithUser.logInWithMfa("t", { webauthn: { ceremony: "c" } }), validation);
    await assert.rejects(
      () => ZenithUser.logInWithPasskey({ ceremony: "c", response: { id: "x" } }),
      (e) => e instanceof ZenithError && e.code === 101,
    );
  });
  assert.equal(calls.length, 1);
});
