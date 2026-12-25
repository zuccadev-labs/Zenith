// The current user's cache: where the session is kept (persist), dropping it on a 209, its expiry from /sessions/me,
// and the other tabs (BroadcastChannel). Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";

// A browser's Web Storage, before the SDK loads: the default storage is chosen on import.
class FakeStorage {
  #m = new Map();
  getItem(k) { return this.#m.has(k) ? this.#m.get(k) : null; }
  setItem(k, v) { this.#m.set(k, String(v)); }
  removeItem(k) { this.#m.delete(k); }
  clear() { this.#m.clear(); }
}
globalThis.window = { localStorage: new FakeStorage(), sessionStorage: new FakeStorage() };

const { Zenith, ZenithUser, ZenithStorage } = await import("../dist/index.js");
const { userStore } = await import("../dist/react/userStore.js");

const APP = "cache-app";
const TOKEN_KEY = `Zenith/${APP}/sessionToken`;
const USER_KEY = `Zenith/${APP}/currentUser`;
const { localStorage, sessionStorage } = globalThis.window;

Zenith.initialize({ appId: APP, serverURL: "http://zenith.invalid" });

function serve(answers) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push({ method: init?.method, path, token: init?.headers?.["X-Parse-Session-Token"] });
    const a = typeof answers === "function" ? answers(path) : answers[path] ?? { status: 200, body: {} };
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  };
  return calls;
}

const ME = { objectId: "u1", username: "ana", sessionToken: "r:aaa" };

/**
 * Waits for what another tab, or a request in the background, is to do. A BroadcastChannel says nothing of when it
 * delivers: a busy machine takes hundreds of milliseconds, so a fixed wait only guesses. The limit is for a failure.
 */
async function until(done, what) {
  const limit = Date.now() + 30_000;
  while (!done()) {
    assert.ok(Date.now() < limit, `never happened: ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

async function signIn(token = "r:aaa") {
  serve({ "/login": { status: 200, body: { ...ME, sessionToken: token } } });
  return await ZenithUser.logIn("ana", "secret");
}

async function reset() {
  await Zenith.endSession("signout");
  await Zenith.setPersistence("local");
  localStorage.clear();
  sessionStorage.clear();
}

test("persist: local by default, session on demand, and setPersistence moves the session", async () => {
  await reset();
  assert.equal(Zenith.persistence, "local");
  await signIn();
  assert.equal(localStorage.getItem(TOKEN_KEY), "r:aaa");
  // The cached user does not carry the token: it lives under its own key.
  assert.equal(JSON.parse(localStorage.getItem(USER_KEY)).sessionToken, undefined);

  await Zenith.setPersistence("session");
  assert.equal(Zenith.persistence, "session");
  assert.equal(localStorage.getItem(TOKEN_KEY), null);
  assert.equal(localStorage.getItem(USER_KEY), null);
  assert.equal(sessionStorage.getItem(TOKEN_KEY), "r:aaa");
  assert.ok(sessionStorage.getItem(USER_KEY));
  assert.equal(Zenith.sessionToken, "r:aaa");
});

test("currentAsync rebuilds the user with its token, and drops a stored user without one", async () => {
  await reset();
  await signIn("r:bbb");
  // A fresh page: nothing in memory.
  ZenithUser._currentUser = null;
  Zenith.getContext().sessionToken = undefined;
  const user = await ZenithUser.currentAsync();
  assert.equal(user?.id, "u1");
  assert.equal(user?.sessionToken, "r:bbb");
  assert.equal(Zenith.sessionToken, "r:bbb");

  ZenithUser._currentUser = null;
  Zenith.getContext().sessionToken = undefined;
  localStorage.removeItem(TOKEN_KEY);
  assert.equal(await ZenithUser.currentAsync(), null);
  assert.equal(localStorage.getItem(USER_KEY), null);
});

test("a 209 on any request drops the session, the cached user and tells the listeners", async () => {
  await reset();
  await signIn();
  const reasons = [];
  const stop = Zenith.onSessionChange((r) => reasons.push(r));
  serve({ "/classes/Note": { status: 400, body: { code: 209, error: "Invalid session token." } } });
  const { RESTController } = await import("../dist/index.js");
  await assert.rejects(() => RESTController.request("GET", "/classes/Note"), (e) => e.code === 209);
  stop();
  assert.deepEqual(reasons, ["invalid"]);
  assert.equal(Zenith.sessionToken, undefined);
  assert.equal(ZenithUser.current(), null);
  assert.equal(localStorage.getItem(TOKEN_KEY), null);
  assert.equal(localStorage.getItem(USER_KEY), null);
});

test("a 209 for a token passed to the call, or for a token already replaced, keeps the session", async () => {
  await reset();
  await signIn();
  const { RESTController } = await import("../dist/index.js");
  serve({ "/users/me": { status: 400, body: { code: 209, error: "Invalid session token." } } });
  await assert.rejects(() => ZenithUser.become("r:other"), (e) => e.code === 209);
  assert.equal(Zenith.sessionToken, "r:aaa");

  // The answer arrives after another sign-in replaced the token.
  globalThis.fetch = async () => {
    await Zenith.setSessionTokenAsync("r:new");
    return new Response(JSON.stringify({ code: 209, error: "Invalid session token." }), { status: 400 });
  };
  await assert.rejects(() => RESTController.request("GET", "/classes/Note"), (e) => e.code === 209);
  assert.equal(Zenith.sessionToken, "r:new");
});

test("fetchCurrent: null after a 209, throws and keeps the session when offline", async () => {
  await reset();
  await signIn();
  globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(() => ZenithUser.fetchCurrent(), TypeError);
  assert.equal(Zenith.sessionToken, "r:aaa");

  serve({ "/users/me": { status: 400, body: { code: 209, error: "Invalid session token." } } });
  assert.equal(await ZenithUser.fetchCurrent(), null);
  assert.equal(Zenith.sessionToken, undefined);
});

test("currentSession reads expiresAt from /sessions/me and never returns the token", async () => {
  await reset();
  assert.equal(await ZenithUser.currentSession(), null);
  await signIn();
  const calls = serve({
    "/sessions/me": {
      status: 200,
      body: {
        objectId: "s1",
        sessionToken: "r:aaa",
        restricted: false,
        mfa: true,
        createdWith: { action: "login", authProvider: "password" },
        expiresAt: { __type: "Date", iso: "2027-03-16T00:00:00.000Z" },
      },
    },
  });
  const session = await ZenithUser.currentSession();
  assert.equal(calls[0].path, "/sessions/me");
  assert.equal(session.objectId, "s1");
  assert.equal(session.expiresAt.toISOString(), "2027-03-16T00:00:00.000Z");
  assert.equal(session.mfa, true);
  assert.equal("sessionToken" in session, false);
});

test("logOut clears the session everywhere and says signout", async () => {
  await reset();
  await signIn();
  const reasons = [];
  const stop = Zenith.onSessionChange((r) => reasons.push(r));
  const calls = serve({ "/logout": { status: 200, body: {} } });
  await ZenithUser.logOut();
  stop();
  assert.deepEqual(calls.map((c) => c.path), ["/logout"]);
  assert.deepEqual(reasons, ["signout"]);
  assert.equal(localStorage.getItem(TOKEN_KEY), null);
  assert.equal(ZenithUser.current(), null);
});

test("another tab: its message makes this one read storage again, and this one announces its changes", async () => {
  await reset();
  const other = new BroadcastChannel(`Zenith/${APP}/session`);
  const heard = [];
  other.onmessage = (e) => heard.push(e.data);
  try {
    await signIn();
    await until(() => heard.length > 0, "the other tab hears of the sign-in");
    assert.deepEqual(heard, [{ kind: "signin" }]);
    // The message carries no token.
    assert.equal(JSON.stringify(heard).includes("r:aaa"), false);

    // The other tab signs out: it cleared the shared localStorage and says so.
    const reasons = [];
    const stop = Zenith.onSessionChange((r) => reasons.push(r));
    localStorage.removeItem(TOKEN_KEY);
    other.postMessage({ kind: "signout" });
    await until(() => reasons.length > 0, "this tab hears of the sign-out");
    stop();
    assert.deepEqual(reasons, ["remote"]);
    assert.equal(Zenith.sessionToken, undefined);
    assert.equal(ZenithUser.current(), null);
  } finally {
    other.close();
  }
});

test("the React store: validates the stored user, exposes expiresAt, and signs out on a 209 or at expiry", async () => {
  await reset();
  await signIn();
  const expires = new Date(Date.now() + 60_000).toISOString();
  serve({
    "/users/me": { status: 200, body: { objectId: "u1", username: "ana" } },
    "/sessions/me": { status: 200, body: { objectId: "s1", expiresAt: { __type: "Date", iso: expires } } },
  });
  await userStore.init();
  await until(() => userStore.getExpiresAt(), "the store learns when the session expires");
  assert.equal(userStore.getUser()?.id, "u1");
  assert.equal(userStore.getExpiresAt()?.toISOString(), expires);

  // A 209 on any later request.
  serve({ "/classes/Note": { status: 400, body: { code: 209, error: "Invalid session token." } } });
  const { RESTController } = await import("../dist/index.js");
  await assert.rejects(() => RESTController.request("GET", "/classes/Note"));
  await until(() => !userStore.getUser(), "the store drops the user");
  assert.equal(userStore.getExpiresAt(), null);

  // A session that has already expired is dropped as soon as the store learns its expiresAt. The store asks for it as
  // soon as it hears of the sign-in, so the answer is ready before.
  serve({
    "/login": { status: 200, body: { ...ME, sessionToken: "r:ccc" } },
    "/sessions/me": {
      status: 200,
      body: { objectId: "s2", expiresAt: { __type: "Date", iso: new Date(Date.now() - 1000).toISOString() } },
    },
  });
  const reasons = [];
  const stop = Zenith.onSessionChange((r) => reasons.push(r));
  await ZenithUser.logIn("ana", "secret");
  await until(() => reasons.includes("expired"), "the expired session is dropped");
  await until(() => !userStore.getUser(), "the store drops the user of the expired session");
  stop();
  assert.equal(Zenith.sessionToken, undefined);
  assert.equal(userStore.getUser(), null);
});

test("a storage of your own is kept: persist in initialize does not replace it", async () => {
  await reset();
  const { MemoryStorageAdapter } = await import("../dist/index.js");
  ZenithStorage.setController(new MemoryStorageAdapter());
  Zenith.initialize({ appId: APP, serverURL: "http://zenith.invalid", persist: "session" });
  assert.equal(Zenith.persistence, "custom");
});
