// validateUsername gives engine-auth's answer for every case of its shared vectors (test/data/username-vectors.json,
// vendored from engine-auth 0.1.14), and the username methods use their routes. Runs on the build: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Zenith, ZenithErrorCode, ZenithUser, validateUsername } from "../dist/index.js";

const vectors = JSON.parse(readFileSync(new URL("./data/username-vectors.json", import.meta.url), "utf8"));

test("the vectors are engine-auth 0.1.14's and hold only user name cases", () => {
  assert.equal(vectors.version, "engine-auth 0.1.14");
  assert.ok(vectors.cases.length >= 20);
  for (const c of vectors.cases) {
    assert.deepEqual(Object.keys(c).filter((k) => !["input", "ok", "display", "key", "error"].includes(k)), []);
  }
});

test("validateUsername agrees with engine-auth on every shared vector", () => {
  for (const c of vectors.cases) {
    const r = validateUsername(c.input);
    if (c.ok) assert.deepEqual(r, { ok: true, display: c.display, key: c.key }, JSON.stringify(c.input));
    else assert.deepEqual(r, { ok: false, error: c.error }, JSON.stringify(c.input));
  }
});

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

test("checkUsername asks the server only for a valid name, in its stored form; the reason travels on data", async () => {
  const calls = await capture({
    "/account/username/check": { status: 200, body: { available: false, username: "ABC" } },
  }, async () => {
    assert.deepEqual(await ZenithUser.checkUsername(" ＡＢＣ "), { available: false, username: "ABC" });
    await assert.rejects(
      () => ZenithUser.checkUsername("juan pérez"),
      (e) => e.code === ZenithErrorCode.VALIDATION_ERROR && e.data.reason === "username_character",
    );
  });
  assert.deepEqual(calls.map((c) => [c.method, c.path, c.body]), [["POST", "/account/username/check", { username: "ABC" }]]);
  await capture({
    "/account/username/check": { status: 400, body: { code: 142, error: "A user name uses one alphabet.", reason: "username_mixed_script" } },
  }, async () => {
    await assert.rejects(() => ZenithUser.checkUsername("abc"), (e) => e.code === 142 && e.data.reason === "username_mixed_script");
  });
});

test("usernameRequired and usernameSuggestion reflect the server's prompt", () => {
  const u = new ZenithUser({ usernameRequired: true, usernameSuggestion: "juan-pérez" });
  assert.equal(u.usernameRequired, true);
  assert.equal(u.usernameSuggestion, "juan-pérez");
  assert.equal(new ZenithUser({}).usernameRequired, false);
  assert.equal(new ZenithUser({}).usernameSuggestion, undefined);
});

test("emailVerified and verifyBy read the grace mode's deadline", () => {
  const u = new ZenithUser({ emailVerified: false, verifyBy: { __type: "Date", iso: "2026-12-16T18:00:00.000Z" } });
  assert.equal(u.emailVerified, false);
  assert.equal(u.verifyBy?.toISOString(), "2026-12-16T18:00:00.000Z");
  const done = new ZenithUser({ emailVerified: true });
  assert.equal(done.emailVerified, true);
  assert.equal(done.verifyBy, undefined);
});
