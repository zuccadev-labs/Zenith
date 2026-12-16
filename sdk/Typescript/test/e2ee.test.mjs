// ZenithE2EE against a fake key directory behind fetch (same routes and shapes as the server's /e2ee/keys).
// Runs on the build: `npm test` (tsc, then node --test). Node has no IndexedDB, so keys go to memory stores.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryE2EEKeyStore, Zenith, ZenithE2EE, ZenithError } from "../dist/index.js";

Zenith.initialize({ appId: "test-app", serverURL: "http://zenith.invalid" });

/** A fake /e2ee/keys: one active key per user and device; the session token names the user. */
function fakeDirectory() {
  const keys = [];
  const calls = [];
  let seq = 0;
  const reply = (status, body) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const view = ({ keyId, userId, deviceId, algorithm, publicKey, createdAt }) => ({
    keyId, userId, deviceId, algorithm, publicKey, createdAt,
  });
  const fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const method = init.method ?? "GET";
    const me = init.headers?.["X-Parse-Session-Token"];
    calls.push({ method, pathname, body: init.body ? JSON.parse(init.body) : undefined });
    if (!me) return reply(401, { code: 209, error: "Unauthorized" });
    if (method === "POST" && pathname === "/e2ee/keys") {
      const b = JSON.parse(init.body);
      for (const k of keys) {
        if (k.userId === me && k.deviceId === (b.deviceId ?? "default") && k.status === "active") {
          k.status = "rotated";
        }
      }
      const k = {
        keyId: `k${++seq}`, userId: me, deviceId: b.deviceId ?? "default", algorithm: b.algorithm,
        publicKey: b.publicKey, createdAt: new Date(Date.now() + seq).toISOString(), status: "active",
      };
      keys.push(k);
      return reply(201, view(k));
    }
    const get = pathname.match(/^\/e2ee\/keys\/([^/]+)$/);
    if (method === "GET" && get) {
      const active = keys.filter((k) => k.userId === get[1] && k.status === "active").reverse();
      if (!active.length) return reply(404, { code: 101, error: "Object not found." });
      return reply(200, { userId: get[1], publicKey: active[0].publicKey, keys: active.map(view) });
    }
    if (method === "DELETE" && get) {
      const k = keys.find((x) => x.keyId === get[1] && x.status === "active" && x.userId === me);
      if (!k) return reply(404, { code: 101, error: "Object not found." });
      k.status = "revoked";
      return reply(204);
    }
    return reply(404, { code: 101, error: "no route" });
  };
  return { fetch, keys, calls };
}

async function as(userId, dir, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = dir.fetch;
  Zenith.setSessionToken(userId);
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
    Zenith.setSessionToken(undefined);
  }
}

test("createDeviceKey uploads only the public key and keeps a non-extractable private key", async () => {
  const dir = fakeDirectory();
  const e2ee = new ZenithE2EE({ store: new MemoryE2EEKeyStore() });
  const key = await as("ana", dir, () => e2ee.createDeviceKey({ deviceId: "laptop" }));
  assert.equal(key.algorithm, "ECDH-P256");
  assert.equal(key.deviceId, "laptop");
  assert.equal(key.privateKey.type, "private");
  assert.equal(key.privateKey.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("pkcs8", key.privateKey));
  const sent = dir.calls[0].body;
  assert.deepEqual(Object.keys(sent).sort(), ["algorithm", "deviceId", "publicKey"]);
  // What went up is a valid SPKI public key.
  const pub = await crypto.subtle.importKey(
    "spki",
    Buffer.from(sent.publicKey, "base64"),
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [],
  );
  assert.equal(pub.type, "public");
  assert.equal((await e2ee.getDeviceKey("laptop")).keyId, key.keyId);
});

test("two users derive the same AES-GCM key from their own private key and the peer's public key", async () => {
  for (const algorithm of ["ECDH-P256", "ECDH-P384", "X25519"]) {
    const dir = fakeDirectory();
    const anaSide = new ZenithE2EE({ store: new MemoryE2EEKeyStore() });
    const benSide = new ZenithE2EE({ store: new MemoryE2EEKeyStore() });
    const ana = await as("ana", dir, () => anaSide.createDeviceKey({ algorithm }));
    const ben = await as("ben", dir, () => benSide.createDeviceKey({ algorithm }));
    const [benPub] = await as("ana", dir, () => anaSide.getPeerKeys("ben"));
    const [anaPub] = await as("ben", dir, () => benSide.getPeerKeys("ana"));
    assert.equal(benPub.keyId, ben.keyId);
    const k1 = await ZenithE2EE.deriveSharedKey(ana.privateKey, benPub.key, algorithm, { info: "room-1" });
    const k2 = await ZenithE2EE.deriveSharedKey(ben.privateKey, anaPub.key, algorithm, { info: "room-1" });
    assert.equal(k1.extractable, false);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k1, new TextEncoder().encode("hola"));
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, k2, ct);
    assert.equal(new TextDecoder().decode(pt), "hola", algorithm);
    // Another `info` gives another key.
    const k3 = await ZenithE2EE.deriveSharedKey(ben.privateKey, anaPub.key, algorithm, { info: "room-2" });
    await assert.rejects(crypto.subtle.decrypt({ name: "AES-GCM", iv }, k3, ct));
  }
});

test("rotation replaces the device key on the server and in the store", async () => {
  const dir = fakeDirectory();
  const e2ee = new ZenithE2EE({ store: new MemoryE2EEKeyStore() });
  const first = await as("ana", dir, () => e2ee.createDeviceKey({ deviceId: "phone" }));
  const second = await as("ana", dir, () => e2ee.rotateDeviceKey({ deviceId: "phone" }));
  assert.notEqual(first.keyId, second.keyId);
  assert.equal((await e2ee.getDeviceKey("phone")).keyId, second.keyId);
  const peers = await as("ben", dir, () => new ZenithE2EE({ store: null }).getPeerKeys("ana"));
  assert.deepEqual(peers.map((k) => k.keyId), [second.keyId]);
  // ensureDeviceKey reuses the stored key.
  const again = await as("ana", dir, () => e2ee.ensureDeviceKey({ deviceId: "phone" }));
  assert.equal(again.keyId, second.keyId);
});

test("revokeKey revokes on the server and forgets the local key; a user without keys is an empty list", async () => {
  const dir = fakeDirectory();
  const e2ee = new ZenithE2EE({ store: new MemoryE2EEKeyStore() });
  const key = await as("ana", dir, () => e2ee.createDeviceKey());
  await as("ana", dir, () => e2ee.revokeKey(key.keyId, "default"));
  assert.equal(await e2ee.getDeviceKey(), null);
  assert.deepEqual(await as("ben", dir, () => e2ee.getPeerKeys("ana")), []);
  await assert.rejects(as("ana", dir, () => e2ee.revokeKey(key.keyId)), ZenithError);
});

test("signature keys: Ed25519 and ECDSA sign locally and verify with the published key", async () => {
  for (const algorithm of ["Ed25519", "ECDSA-P256"]) {
    const dir = fakeDirectory();
    const e2ee = new ZenithE2EE({ store: null });
    const key = await as("ana", dir, () => e2ee.createDeviceKey({ algorithm }));
    const [pub] = await as("ben", dir, () => e2ee.getPeerKeys("ana"));
    const alg = algorithm === "Ed25519" ? { name: "Ed25519" } : { name: "ECDSA", hash: "SHA-256" };
    const data = new TextEncoder().encode("mensaje");
    const sig = await crypto.subtle.sign(alg, key.privateKey, data);
    assert.ok(await crypto.subtle.verify(alg, pub.key, sig, data), algorithm);
    await assert.rejects(ZenithE2EE.deriveSharedKey(key.privateKey, pub.key, algorithm), /signature/);
  }
});

test("bad deviceId and unknown algorithm fail before any request", async () => {
  const dir = fakeDirectory();
  const e2ee = new ZenithE2EE({ store: null });
  await assert.rejects(as("ana", dir, () => e2ee.createDeviceKey({ deviceId: "a b" })), /deviceId/);
  await assert.rejects(as("ana", dir, () => e2ee.createDeviceKey({ algorithm: "RSA" })), /Unsupported/);
  assert.equal(dir.calls.length, 0);
});

test("post-quantum keys: publishPostQuantumKey sends raw base64url; getPeerPostQuantumKeys returns the bytes", async () => {
  const dir = fakeDirectory();
  const e2ee = new ZenithE2EE({ store: new MemoryE2EEKeyStore() });
  const xwing = crypto.getRandomValues(new Uint8Array(1216));
  const composite = crypto.getRandomValues(new Uint8Array(1984));
  await as("ana", dir, async () => {
    await e2ee.publishPostQuantumKey({ publicKey: xwing, algorithm: "X-Wing", deviceId: "laptop" });
    await e2ee.publishPostQuantumKey({ publicKey: composite, algorithm: "MLDSA65-Ed25519", deviceId: "laptop-sign" });
    await assert.rejects(
      () => e2ee.publishPostQuantumKey({ publicKey: new Uint8Array(1215), algorithm: "X-Wing" }),
      /1216 bytes/,
    );
    await assert.rejects(() => e2ee.publishPostQuantumKey({ publicKey: xwing, algorithm: "X25519" }));
  });
  const sent = dir.calls.filter((c) => c.method === "POST").map((c) => c.body);
  assert.equal(sent.length, 2);
  assert.match(sent[0].publicKey, /^[A-Za-z0-9_-]+$/);
  assert.equal(sent[0].algorithm, "X-Wing");

  await as("ben", dir, async () => {
    const all = await e2ee.getPeerPostQuantumKeys("ana");
    assert.deepEqual(all.map((k) => k.algorithm).sort(), ["MLDSA65-Ed25519", "X-Wing"]);
    const [kem] = await e2ee.getPeerPostQuantumKeys("ana", "X-Wing");
    assert.deepEqual(kem.raw, xwing);
    // The WebCrypto view leaves post-quantum keys out.
    assert.equal((await e2ee.getPeerKeys("ana")).length, 0);
  });
});
