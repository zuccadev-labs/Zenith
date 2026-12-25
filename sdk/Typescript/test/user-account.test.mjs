// ZenithUser account methods and the session handoff: each one's route and body, and the current user kept in step.
// Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Zenith, ZenithCloud, ZenithError, ZenithErrorCode, ZenithUser } from "../dist/index.js";

Zenith.initialize({ appId: "test-app", serverURL: "http://zenith.invalid" });

/** Answers each path with `answers[path]` (or `{}`) and records the calls. */
async function capture(answers, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push({
      method: init?.method,
      path,
      body: init?.body ? JSON.parse(init.body) : undefined,
      captcha: init?.headers?.["Zen-Captcha-Token"],
      session: init?.headers?.["Zen-Session-Token"] ?? init?.headers?.["X-Parse-Session-Token"],
    });
    const a = answers[path] ?? { status: 200, body: {} };
    return new Response(JSON.stringify(a.body), {
      status: a.status,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
  return calls;
}

const ok = (body) => ({ status: 200, body });

test("password reset and e-mail verification use the account routes; the requests keep Parse's", async () => {
  const calls = await capture({}, async () => {
    await ZenithUser.requestPasswordReset("ana@example.test");
    await ZenithUser.resetPassword("ana@example.test", "code-1", "una frase larga");
    await ZenithUser.requestEmailVerification("ana@example.test");
    await ZenithUser.verifyEmail("ana@example.test", "code-2");
  });
  assert.deepEqual(calls.map((c) => [c.method, c.path, c.body]), [
    ["POST", "/requestPasswordReset", { email: "ana@example.test" }],
    ["POST", "/account/resetPassword", { email: "ana@example.test", token: "code-1", password: "una frase larga" }],
    ["POST", "/verificationEmailRequest", { email: "ana@example.test" }],
    ["POST", "/account/verifyEmail", { email: "ana@example.test", token: "code-2" }],
  ]);
});

test("changePassword, changeEmail and changeUsername go with the session and update the current user", async () => {
  const calls = await capture({
    "/login": ok({ objectId: "u1", username: "ana", email: "ana@example.test", sessionToken: "r:one" }),
    "/account/email": ok({ email: "nueva@example.test", emailVerified: false }),
    "/account/username": ok({ username: "ana2" }),
  }, async () => {
    await ZenithUser.logIn("ana", "secret");
    await ZenithUser.changePassword("secret", "una frase nueva");
    const e = await ZenithUser.changeEmail("nueva@example.test", "una frase nueva");
    assert.deepEqual(e, { email: "nueva@example.test", emailVerified: false });
    assert.deepEqual(await ZenithUser.changeUsername("ana2"), { username: "ana2" });
  });
  assert.deepEqual(calls.slice(1).map((c) => [c.path, c.body, c.session]), [
    ["/account/password", { currentPassword: "secret", password: "una frase nueva" }, "r:one"],
    ["/account/email", { email: "nueva@example.test", currentPassword: "una frase nueva" }, "r:one"],
    ["/account/username", { username: "ana2" }, "r:one"],
  ]);
  const me = ZenithUser.current();
  assert.equal(me.email, "nueva@example.test");
  assert.equal(me.get("emailVerified"), false);
  assert.equal(me.username, "ana2");
  await capture({}, () => ZenithUser.logOut());
});

test("createHandoffVerifier: a 43-character verifier and its S256 challenge (RFC 7636)", async () => {
  const { codeVerifier, codeChallenge } = await ZenithUser.createHandoffVerifier();
  assert.match(codeVerifier, /^[A-Za-z0-9_-]{43}$/);
  const expected = createHash("sha256").update(codeVerifier).digest("base64url");
  assert.equal(codeChallenge, expected);
  assert.notEqual((await ZenithUser.createHandoffVerifier()).codeVerifier, codeVerifier);
});

test("handoff sends the challenge; redeemHandoff sends the verifier and signs in with a new session", async () => {
  let code;
  const pair = await ZenithUser.createHandoffVerifier();
  const calls = await capture({
    "/login": ok({ objectId: "u1", username: "ana", sessionToken: "r:one" }),
    "/account/handoff": ok({ code: "c".repeat(43), expiresIn: 60 }),
    "/account/handoff/redeem": ok({ objectId: "u1", username: "ana", sessionToken: "r:two" }),
  }, async () => {
    await ZenithUser.logIn("ana", "secret");
    ({ code } = await ZenithUser.handoff(pair.codeChallenge));
    await ZenithUser.logOut();
    const user = await ZenithUser.redeemHandoff(code, pair.codeVerifier);
    assert.equal(user.sessionToken, "r:two");
    assert.equal(ZenithUser.current(), user);
    assert.equal(Zenith.sessionToken, "r:two");
  });
  const handoff = calls.find((c) => c.path === "/account/handoff");
  assert.equal(handoff.session, "r:one");
  assert.deepEqual(handoff.body, { codeChallenge: pair.codeChallenge, codeChallengeMethod: "S256" });
  // The code and the verifier go in the body, never in the URL.
  const redeem = calls.find((c) => c.path === "/account/handoff/redeem");
  assert.deepEqual(redeem.body, { code, codeVerifier: pair.codeVerifier });
  assert.ok(calls.every((c) => !c.path.includes(code)));
  await capture({}, () => ZenithUser.logOut());
});

test("handoff with app sends it; the redeemed user tells the app its session is limited to", async () => {
  const pair = await ZenithUser.createHandoffVerifier();
  let user;
  const calls = await capture({
    "/login": ok({ objectId: "u1", username: "ana", sessionToken: "r:one" }),
    "/account/handoff": ok({ code: "c".repeat(43), expiresIn: 60 }),
    "/account/handoff/redeem": ok({ objectId: "u1", username: "ana", sessionToken: "r:two", sessionApp: "memory" }),
  }, async () => {
    const panel = await ZenithUser.logIn("ana", "secret");
    assert.equal(panel.sessionApp, undefined);
    const { code } = await ZenithUser.handoff(pair.codeChallenge, { app: "memory" });
    await ZenithUser.logOut();
    user = await ZenithUser.redeemHandoff(code, pair.codeVerifier);
  });
  assert.deepEqual(calls.find((c) => c.path === "/account/handoff").body, {
    codeChallenge: pair.codeChallenge,
    codeChallengeMethod: "S256",
    app: "memory",
  });
  assert.equal(user.sessionApp, "memory");
  await capture({}, () => ZenithUser.logOut());
});

test("a refused handoff code rejects with the server's Parse code", async () => {
  await capture({ "/account/handoff/redeem": { status: 400, body: { code: 101, error: "Invalid or expired handoff code." } } }, async () => {
    await assert.rejects(ZenithUser.redeemHandoff("x", "y"), (e) => e instanceof ZenithError && e.code === 101);
  });
});

test("the CAPTCHA answer goes in its header with the sign-in calls and functions, and never in the body", async () => {
  const captchaToken = "solved";
  const calls = await capture({ "/functions/contact": ok({ result: 1 }) }, async () => {
    const u = new ZenithUser({ username: "ana", email: "ana@example.test" });
    u.password = "una frase larga";
    await u.signUp({ captchaToken });
    await ZenithUser.logIn("ana", "una frase larga", { captchaToken });
    await ZenithUser.logInWith("google", { id: "1", id_token: "t" }, { captchaToken });
    await ZenithUser.requestPasswordReset("ana@example.test", { captchaToken });
    await ZenithUser.requestEmailVerification("ana@example.test", { captchaToken });
    await ZenithCloud.run("contact", { text: "hi" }, { captchaToken });
    await ZenithUser.logIn("ana", "una frase larga");
  });
  assert.deepEqual(calls.map((c) => [c.path, c.captcha]), [
    ["/users", "solved"],
    ["/login", "solved"],
    ["/users", "solved"],
    ["/requestPasswordReset", "solved"],
    ["/verificationEmailRequest", "solved"],
    ["/functions/contact", "solved"],
    ["/login", undefined],
  ]);
  assert.ok(!JSON.stringify(calls.map((c) => c.body)).includes("solved"));
});

test("a refused CAPTCHA is code 450 with its reason", async () => {
  const answer = { status: 400, body: { code: 450, error: "Solve it", reason: "missing" } };
  await capture({ "/login": answer }, async () => {
    await assert.rejects(ZenithUser.logIn("ana", "x"), (e) => {
      assert.ok(e instanceof ZenithError);
      assert.equal(e.code, ZenithErrorCode.CAPTCHA_FAILED);
      assert.equal(e.data.reason, "missing");
      return true;
    });
  });
});
