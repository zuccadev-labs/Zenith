// Cookie sessions (persist: "cookie"): the sign-in asks for one with the browser key, the access token stays in memory,
// renewals carry a signed proof, one tab renews at a time and shares the token. Runs on the build: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";

class FakeStorage {
  #m = new Map();
  getItem(k) { return this.#m.has(k) ? this.#m.get(k) : null; }
  setItem(k, v) { this.#m.set(k, String(v)); }
  removeItem(k) { this.#m.delete(k); }
  clear() { this.#m.clear(); }
}
globalThis.window = { localStorage: new FakeStorage(), sessionStorage: new FakeStorage() };
globalThis.location = { origin: "https://app.example.com" };

const { Zenith, ZenithUser, ZenithError, SESSION_PROOF_CTX } = await import("../dist/index.js");

const APP = "cookie-app";
const TOKEN_KEY = `Zenith/${APP}/sessionToken`;
const MARKER_KEY = `Zenith/${APP}/cookieSession`;
const { localStorage } = globalThis.window;
const PUB = "A".repeat(2646); // 1984 bytes in base64url

const signed = [];
const signer = {
  alg: "mldsa65-ed25519",
  rotations: 0,
  async rotate() { this.rotations++; },
  async publicKey() { return { pub: PUB, kid: "kid-1" }; },
  async sign(message, ctx) {
    signed.push({ message: new TextDecoder().decode(message), ctx });
    return new Uint8Array([1, 2, 3]);
  },
};

const date = (ms) => ({ __type: "Date", iso: new Date(Date.now() + ms).toISOString() });
const grant = (token, accessMs = 300_000) => ({ sessionToken: token, accessExpiresAt: date(accessMs), sessionExpiresAt: date(86_400_000) });

function serve(answer) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const call = { method: init?.method, path: new URL(String(url)).pathname, headers: init?.headers ?? {}, credentials: init?.credentials, body: init?.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const a = await answer(call, calls.length);
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return calls;
}

const ME = { objectId: "u1", username: "ana" };

async function signIn(token = "acc-1") {
  serve(() => ({ body: { ...ME, ...grant(token) } }));
  return await ZenithUser.logIn("ana", "secret");
}

test("without a signer, a cookie sign-in fails before sending anything", async () => {
  Zenith.initialize({ appId: APP, serverURL: "https://api.example.com", persist: "cookie" });
  const calls = serve(() => ({ body: {} }));
  await assert.rejects(() => ZenithUser.logIn("ana", "secret"), (e) => e instanceof ZenithError && e.code === 108);
  assert.equal(calls.length, 0);
});

test("sign-in asks for a cookie session and keeps the access token in memory only", async () => {
  localStorage.setItem(TOKEN_KEY, "r:old-long-lived");
  Zenith.initialize({ appId: APP, serverURL: "https://api.example.com", persist: "cookie", sessionSigner: () => Promise.resolve(signer) });
  // A long-lived token left by an earlier "local" session is removed.
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(localStorage.getItem(TOKEN_KEY), null);
  assert.equal(Zenith.persistence, "cookie");

  const calls = serve(() => ({ body: { ...ME, ...grant("acc-1") } }));
  const user = await ZenithUser.logIn("ana", "secret");
  assert.equal(user.id ?? user.get("objectId"), "u1");
  assert.equal(calls[0].path, "/login");
  assert.equal(calls[0].headers["Zen-Session-Mode"], "cookie");
  assert.equal(calls[0].credentials, "include");
  assert.deepEqual(calls[0].body, { username: "ana", password: "secret", sessionKey: { alg: "mldsa65-ed25519", pub: PUB } });
  assert.equal(signer.rotations, 1);
  assert.equal(Zenith.sessionToken, "acc-1");
  assert.equal(localStorage.getItem(TOKEN_KEY), null);
  assert.ok(JSON.parse(localStorage.getItem(MARKER_KEY)).sessionUntil > Date.now());
  await assert.rejects(() => Zenith.setPersistence("local"), (e) => e.code === 119);
});

test("a renewal sends the cookie and a proof signed by the browser key", async () => {
  await signIn("acc-1");
  signed.length = 0;
  const calls = serve(() => ({ body: { ...ME, ...grant("acc-2") } }));
  const reasons = [];
  const stop = Zenith.onSessionChange((r) => reasons.push(r));
  assert.equal(await Zenith.refreshSession(), true);
  stop();
  assert.equal(calls.length, 1);
  const c = calls[0];
  assert.equal(c.path, "/session/refresh");
  assert.equal(c.credentials, "include");
  assert.equal(c.headers["X-Parse-Session-Token"], undefined);
  const [payload, sig] = c.headers["Zen-Session-Proof"].split(".");
  assert.equal(sig, "AQID"); // base64url of [1, 2, 3], no padding
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
  assert.equal(claims.htm, "POST");
  assert.equal(claims.htu, "/session/refresh");
  assert.equal(claims.origin, "https://app.example.com");
  assert.equal(claims.kid, "kid-1");
  assert.match(claims.jti, /^[A-Za-z0-9_-]{16,64}$/);
  assert.ok(Math.abs(claims.iat - Date.now() / 1000) < 5);
  // The signature covers the payload part as sent, with the refresh context.
  assert.deepEqual(signed, [{ message: payload, ctx: SESSION_PROOF_CTX }]);
  assert.equal(SESSION_PROOF_CTX, "zenith-session-refresh-v1");
  assert.equal(Zenith.sessionToken, "acc-2");
  assert.deepEqual(reasons, ["refresh"]);
});

test("concurrent renewals in a tab make one request, and a 409 race is retried", async () => {
  await signIn("acc-1");
  let n = 0;
  const calls = serve(async () => {
    await new Promise((r) => setTimeout(r, 10));
    return ++n === 1 ? { status: 409, body: { code: 137, error: "Raced.", reason: "refresh_raced" } } : { body: grant("acc-3") };
  });
  const [a, b] = await Promise.all([Zenith.refreshSession(), Zenith.refreshSession()]);
  assert.equal(a && b, true);
  assert.equal(calls.length, 2); // the 409, then one retry
  assert.equal(Zenith.sessionToken, "acc-3");
});

test("a request that gets 209 renews once and is retried with the new token", async () => {
  await signIn("acc-1");
  const calls = serve((c) => {
    if (c.path === "/session/refresh") return { body: grant("acc-4") };
    assert.deepEqual(c.body, { q: 1 }); // the retry sends the same body
    return c.headers["X-Parse-Session-Token"] === "acc-4"
      ? { body: { result: 42 } }
      : { status: 400, body: { code: 209, error: "Invalid session token." } };
  });
  const { ZenithCloud } = await import("../dist/index.js");
  assert.equal(await ZenithCloud.run("answer", { q: 1 }), 42);
  assert.deepEqual(calls.map((c) => c.path), ["/functions/answer", "/session/refresh", "/functions/answer"]);
});

test("after a reload the token is renewed from the cookie before the first request", async () => {
  await signIn("acc-1");
  // A reloaded page: nothing in memory, only the marker in localStorage.
  Zenith.initialize({ appId: APP, serverURL: "https://api.example.com", persist: "cookie", sessionSigner: signer });
  Zenith.getContext().sessionToken = undefined;
  const calls = serve((c) => (c.path === "/session/refresh" ? { body: { ...ME, ...grant("acc-5") } } : { body: { result: c.headers["X-Parse-Session-Token"] } }));
  const { ZenithCloud } = await import("../dist/index.js");
  assert.equal(await ZenithCloud.run("whoami"), "acc-5");
  assert.deepEqual(calls.map((c) => c.path), ["/session/refresh", "/functions/whoami"]);
});

test("another tab's renewal reaches this one on the BroadcastChannel", async () => {
  await signIn("acc-1");
  const other = new BroadcastChannel(`Zenith/${APP}/cookie-session`);
  other.postMessage({ kind: "grant", token: "acc-tab2", accessUntil: Date.now() + 600_000, sessionUntil: Date.now() + 86_400_000 });
  // Delivery is asynchronous (and slow on a loaded machine): wait for it, up to 3 s.
  for (let i = 0; i < 150 && Zenith.sessionToken !== "acc-tab2"; i++) await new Promise((r) => setTimeout(r, 20));
  other.close();
  assert.equal(Zenith.sessionToken, "acc-tab2");
});

test("a refused cookie ends the session; logOut uses /session/logout", async () => {
  await signIn("acc-1");
  serve(() => ({ status: 400, body: { code: 209, error: "Invalid session token." } }));
  assert.equal(await Zenith.refreshSession(), false);
  assert.equal(Zenith.sessionToken, undefined);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(localStorage.getItem(MARKER_KEY), null);

  await signIn("acc-1");
  const calls = serve(() => ({ body: {} }));
  await ZenithUser.logOut();
  assert.deepEqual(calls.map((c) => [c.path, c.credentials]), [["/session/logout", "include"]]);
  assert.equal(Zenith.sessionToken, undefined);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(localStorage.getItem(MARKER_KEY), null);
});
