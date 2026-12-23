// The device flow (RFC 8628) and device keys: requestDeviceCode, pollDeviceToken, the approval routes, and a device
// key sent instead of the session. Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approveDevice,
  denyDevice,
  listDeviceKeys,
  pollDeviceToken,
  requestDeviceCode,
  revokeDeviceKey,
  verifyDeviceCode,
  Zenith,
  ZenithCloud,
  ZenithDeviceFlowError,
  ZenithDeviceKeyExpiredError,
  ZenithError,
  ZenithReauthRequiredError,
  ZenithUser,
} from "../dist/index.js";

Zenith.initialize({ appId: "device-app", serverURL: "http://zenith.invalid" });

function serve(answer) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    const call = { method: init?.method, path: u.pathname, query: u.search, headers: init?.headers ?? {}, body: init?.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const a = answer(call, calls.length);
    return new Response(a.status === 204 ? null : JSON.stringify(a.body ?? {}), {
      status: a.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return calls;
}

const pending = { status: 400, body: { code: 124, error: "authorization_pending", error_description: "Waiting." } };
const slowDown = { status: 400, body: { code: 155, error: "slow_down", error_description: "Poll every 10 seconds.", interval: 10 } };
const KEY = { apiKey: "dk_live_abc", keyId: "ABCD2345", tenantId: "acme", app: "memory", expiresAt: "2027-03-23T10:00:00.000Z", scopes: ["functions:invoke:memory_*"] };

test("requestDeviceCode sends no session, and pollDeviceToken honours interval and slow_down", async () => {
  Zenith.getContext().sessionToken = "r:person";
  const code = { device_code: "dc", user_code: "BCDF-GHJK", verification_uri: "https://p/_/acceso", verification_uri_complete: "https://p/_/acceso?user_code=BCDF-GHJK", expires_in: 600, interval: 5 };
  const calls = serve((c, n) => {
    if (c.path === "/device/code") return { body: code };
    return [pending, slowDown, pending, { status: 200, body: KEY }][n - 2];
  });
  const got = await requestDeviceCode({ app: "memory", name: "Ana's laptop", platform: "linux" });
  assert.deepEqual(got, code);
  const waits = [];
  const pendingSeen = [];
  const key = await pollDeviceToken(got, {
    sleep: async (ms) => void waits.push(ms),
    onPending: (i) => pendingSeen.push(i.interval),
  });
  assert.deepEqual(key, KEY);
  // 5 s, then 5 s, then 10 s after slow_down (5 more, or what the server says), and it stays there.
  assert.deepEqual(waits, [5000, 5000, 10000, 10000]);
  assert.deepEqual(pendingSeen, [5, 10, 10]);
  assert.deepEqual(calls.map((c) => [c.method, c.path, c.body]), [
    ["POST", "/device/code", { app: "memory", name: "Ana's laptop", platform: "linux" }],
    ["POST", "/device/token", { device_code: "dc" }],
    ["POST", "/device/token", { device_code: "dc" }],
    ["POST", "/device/token", { device_code: "dc" }],
    ["POST", "/device/token", { device_code: "dc" }],
  ]);
  // Public routes: the person's session never goes with the device's requests.
  for (const c of calls) {
    assert.equal(c.headers["X-Parse-Session-Token"], undefined);
    assert.equal(c.headers["Authorization"], undefined);
  }
  Zenith.getContext().sessionToken = undefined;
});

test("pollDeviceToken stops on access_denied and expired_token with a typed error", async () => {
  for (const [error, code] of [["access_denied", 119], ["expired_token", 101]]) {
    let polls = 0;
    serve(() => (++polls === 1 ? pending : { status: 400, body: { code, error, error_description: `${error}!` } }));
    await assert.rejects(
      () => pollDeviceToken({ device_code: "dc", interval: 1 }, { sleep: async () => {} }),
      (e) => e instanceof ZenithDeviceFlowError && e instanceof ZenithError && e.error === error && e.code === code &&
        e.message === `${error}!`,
    );
    assert.equal(polls, 2);
  }
});

test("pollDeviceToken gives up when the code's lifetime runs out, and honours an abort signal", async () => {
  serve(() => pending);
  await assert.rejects(
    () => pollDeviceToken({ device_code: "dc", interval: 0, expires_in: 0 }, { sleep: () => new Promise((r) => setTimeout(r, 5)) }),
    (e) => e instanceof ZenithDeviceFlowError && e.error === "expired_token",
  );
  const ac = new AbortController();
  const p = pollDeviceToken({ device_code: "dc", interval: 60 }, { signal: ac.signal });
  ac.abort(new Error("stopped"));
  await assert.rejects(() => p, /stopped/);
});

test("the approval routes send the user code and the choices, and approve surfaces reauth_required", async () => {
  Zenith.getContext().sessionToken = "r:person";
  const calls = serve((c) => {
    if (c.path === "/device/verify") return { body: { app: "memory", name: "Laptop", platform: "linux", createdAt: "a", expiresAt: "b" } };
    if (c.path === "/device/approve" && c.body.tenantId === "old") {
      return { status: 403, body: { code: 210, error: "Sign in again.", reason: "reauth_required" } };
    }
    if (c.path === "/device/approve") return { body: { approved: true, app: "memory", tenantId: "acme", scopes: [], expiresInDays: 30 } };
    if (c.path === "/device/deny") return { body: { denied: true } };
    if (c.path === "/account/device-keys") return { body: { results: [{ keyId: "ABCD2345", name: "Laptop" }] } };
    return { status: 204 };
  });
  assert.equal((await verifyDeviceCode("bcdf-ghjk")).app, "memory");
  assert.equal((await approveDevice({ userCode: "BCDF-GHJK", tenantId: "acme", expiresInDays: 30 })).approved, true);
  await assert.rejects(
    () => approveDevice({ userCode: "BCDF-GHJK", tenantId: "old" }),
    (e) => e instanceof ZenithReauthRequiredError && e.code === 210 && e.reason === "reauth_required",
  );
  assert.equal((await denyDevice("BCDF-GHJK")).denied, true);
  assert.equal((await listDeviceKeys())[0].keyId, "ABCD2345");
  await revokeDeviceKey("ABCD/2345");
  assert.deepEqual(calls.map((c) => [c.method, c.path + c.query, c.body]), [
    ["GET", "/device/verify?user_code=bcdf-ghjk", undefined],
    ["POST", "/device/approve", { user_code: "BCDF-GHJK", tenantId: "acme", expiresInDays: 30 }],
    ["POST", "/device/approve", { user_code: "BCDF-GHJK", tenantId: "old" }],
    ["POST", "/device/deny", { user_code: "BCDF-GHJK" }],
    ["GET", "/account/device-keys", undefined],
    ["DELETE", "/account/device-keys/ABCD%2F2345", undefined],
  ]);
  assert.equal(calls[1].headers["X-Parse-Session-Token"], "r:person");
  Zenith.getContext().sessionToken = undefined;
});

test("a device key goes as the API key instead of the session, and its expiry is a typed error", async () => {
  Zenith.getContext().sessionToken = "r:person";
  Zenith.useDeviceKey("dk_live_abc");
  assert.equal(Zenith.deviceKey, "dk_live_abc");
  const calls = serve(() => ({ status: 401, body: { code: 212, error: "Device key expired.", reason: "device_key_expired" } }));
  await assert.rejects(
    () => ZenithCloud.run("memory_search", { q: "x" }),
    (e) => e instanceof ZenithDeviceKeyExpiredError && e.code === 212 && e.reason === "device_key_expired",
  );
  assert.equal(calls[0].headers["Authorization"], "Bearer dk_live_abc");
  assert.equal(calls[0].headers["Zen-Api-Key"], "dk_live_abc");
  assert.equal(calls[0].headers["X-Parse-Session-Token"], undefined);
  // A 212 is not a 209: the person's session is left alone.
  assert.equal(Zenith.sessionToken, "r:person");
  Zenith.useDeviceKey(null);
  assert.equal(Zenith.deviceKey, undefined);
  Zenith.getContext().sessionToken = undefined;
});

test("withRecentAuth signs in again once and retries; other errors pass through", async () => {
  let runs = 0;
  let reauths = 0;
  serve(() => (++runs === 1
    ? { status: 400, body: { code: 210, error: "Sign in again.", reason: "reauth_required" } }
    : { body: { result: "ok" } }));
  const out = await ZenithUser.withRecentAuth(
    () => ZenithCloud.run("approveProdRun"),
    async (e) => {
      assert.ok(e instanceof ZenithReauthRequiredError);
      reauths++;
    },
  );
  assert.equal(out, "ok");
  assert.equal(reauths, 1);

  // A 210 with an mfaToken (a sign-in's second step) is not a reauth.
  serve(() => ({ status: 400, body: { code: 210, error: "MFA", mfaToken: "m" } }));
  await assert.rejects(
    () => ZenithUser.withRecentAuth(() => ZenithCloud.run("x"), async () => assert.fail("no reauth")),
    (e) => e instanceof ZenithError && !(e instanceof ZenithReauthRequiredError),
  );
});
