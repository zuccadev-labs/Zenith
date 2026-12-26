// The post-quantum subpaths with syncbin's real WebAssembly: the signer of cookie sessions and E2EE with X-Wing over a
// fake key directory. Node has no IndexedDB, so keys are in memory; the browser is in e2e/pq.e2e.mjs.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fromBase64url, thumbprint, toBase64url, verify } from "@jsr/zuccadev-labs__syncbin-sign";
import { SESSION_PROOF_CTX, Zenith } from "../dist/index.js";
import { MemoryPQKeyStore, sessionSigner } from "../dist/pq/mod.js";
import { ZenithPostQuantumE2EE } from "../dist/pq/e2ee.js";

const packages = new URL("../node_modules/@jsr/", import.meta.url);
const signWasm = await readFile(new URL("zuccadev-labs__syncbin-sign/wasm/syncbin_sign_bg.wasm", packages));
const kemWasm = await readFile(new URL("zuccadev-labs__syncbin-kem/pkg/syncbin_kem_bg.wasm", packages));

Zenith.initialize({ appId: "pq-app", serverURL: "http://zenith.invalid" });

test("the signer signs what the server checks: composite signature, 1984-byte key, its thumbprint", async () => {
  const signer = sessionSigner({ store: new MemoryPQKeyStore(), wasm: signWasm });
  const { pub, kid } = await signer.publicKey();
  assert.equal(fromBase64url(pub).length, 1984);
  assert.equal(kid, await thumbprint("mldsa65-ed25519", pub));
  const message = new TextEncoder().encode("payload");
  const sig = await signer.sign(message, SESSION_PROOF_CTX);
  assert.equal(await verify("mldsa65-ed25519", pub, toBase64url(message), sig, SESSION_PROOF_CTX), true);
  assert.equal(await verify("mldsa65-ed25519", pub, toBase64url(message), sig, "another-context"), false);
});

test("a sign-in's key replaces the one in use only when it is accepted, and other tabs see it", async () => {
  const store = new MemoryPQKeyStore();
  const signer = sessionSigner({ store, wasm: signWasm }), otherTab = sessionSigner({ store, wasm: signWasm });
  const first = await signer.publicKey();
  const refused = await signer.rotate();
  assert.notEqual(refused.kid, first.kid);
  assert.equal((await signer.publicKey()).kid, first.kid);
  const [a, b] = [await signer.rotate(), await signer.rotate()]; // a double click: the answers come in any order
  await signer.commit(a.kid);
  assert.equal((await signer.publicKey()).kid, a.kid);
  assert.equal((await otherTab.publicKey()).kid, a.kid);
  await signer.commit(b.kid);
  assert.equal((await signer.publicKey()).kid, b.kid);
  await signer.commit("unknown");
  assert.equal((await otherTab.publicKey()).kid, b.kid);
});

test("a cookie sign-in commits its key, and a refused one keeps the open session's", async () => {
  globalThis.location = { origin: "https://app.example.com" };
  const { ZenithUser } = await import("../dist/index.js");
  const signer = sessionSigner({ store: new MemoryPQKeyStore(), wasm: signWasm });
  Zenith.initialize({ appId: "pq-cookie", serverURL: "https://api.example.com", persist: "cookie", sessionSigner: signer });
  const date = (ms) => ({ __type: "Date", iso: new Date(Date.now() + ms).toISOString() });
  let offered;
  const answers = (status, body) => {
    globalThis.fetch = async (_url, init) => {
      offered = JSON.parse(init.body).sessionKey.pub;
      return new Response(JSON.stringify(body), { status });
    };
  };
  answers(200, { objectId: "u1", sessionToken: "t", accessExpiresAt: date(300_000), sessionExpiresAt: date(86_400_000) });
  await ZenithUser.logIn("ana", "right");
  const mine = offered;
  assert.equal((await signer.publicKey()).pub, mine);
  answers(404, { code: 101, error: "Invalid username/password." });
  await assert.rejects(() => ZenithUser.logIn("ana", "wrong"));
  assert.notEqual(offered, mine);
  assert.equal((await signer.publicKey()).pub, mine);
  globalThis.fetch = async () => new Response("{}");
  await ZenithUser.logOut();
  Zenith.initialize({ appId: "pq-app", serverURL: "http://zenith.invalid" });
});

// ─── E2EE ────────────────────────────────────────────────────────────────────

let keys, seq;
beforeEach(() => {
  keys = [];
  seq = 0;
});
/** Runs as `me` against a key directory with the server's rules: one active key per device. */
async function as(me, fn) {
  const real = globalThis.fetch;
  Zenith.getContext().sessionToken = me;
  globalThis.fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const answer = (status, body) => new Response(body ? JSON.stringify(body) : null, { status });
    const id = pathname.slice("/e2ee/keys/".length);
    if (init.method === "POST") {
      const b = JSON.parse(init.body);
      keys = keys.filter((k) => k.userId !== me || k.deviceId !== b.deviceId);
      keys.unshift({ keyId: `k${++seq}`, userId: me, createdAt: new Date().toISOString(), ...b });
      return answer(201, keys[0]);
    }
    if (init.method === "DELETE") {
      keys = keys.filter((k) => k.keyId !== id);
      return answer(204);
    }
    const found = keys.filter((k) => k.userId === id);
    return found.length ? answer(200, { userId: id, keys: found }) : answer(404, { code: 101, error: "Object not found." });
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = real;
  }
}
const device = (user) => new ZenithPostQuantumE2EE({ store: new MemoryPQKeyStore(), namespace: user, wasm: kemWasm });
const text = (bytes) => new TextDecoder().decode(bytes);

test("only the person it is for reads a message, and any change in it is refused", async () => {
  const ana = device("ana"), bob = device("bob"), eve = device("eve");
  const key = await as("bob", () => bob.ensureDeviceKey());
  assert.equal(key.deviceId, "default.xwing");
  await as("eve", () => eve.ensureDeviceKey());
  const sealed = await as("ana", async () => {
    const [peer] = await ana.getPeerKeys("bob");
    assert.equal(peer.kid, key.kid);
    return JSON.parse(JSON.stringify(await ana.encrypt(peer, "hola")));
  });
  assert.equal(text(await bob.decrypt(sealed)), "hola");
  await assert.rejects(() => eve.decrypt(sealed), /not on this device/);
  const flip = (s) => (s[0] === "A" ? "B" : "A") + s.slice(1);
  for (const field of ["ct", "iv", "data", "from"]) {
    await assert.rejects(() => bob.decrypt({ ...sealed, [field]: flip(sealed[field]) }), field);
  }
  await assert.rejects(() => bob.decrypt({ ...sealed, v: 2 }), /Not a message/);
  await assert.rejects(() => bob.decrypt(null), /Not a message/);
});

test("a new key retires the old one, which still reads what it was sent until it is forgotten", async () => {
  const ana = device("ana"), bob = device("bob");
  const old = await as("bob", () => bob.ensureDeviceKey());
  assert.deepEqual(await as("bob", () => bob.ensureDeviceKey()), old);
  const send = (data) => as("ana", async () => await ana.encrypt((await ana.getPeerKeys("bob"))[0], data));
  const before = await send(new Uint8Array([1, 2, 3]));
  const fresh = await as("bob", () => bob.createDeviceKey());
  const after = await send("later");
  assert.deepEqual([before.to, after.to], [old.kid, fresh.kid]);
  assert.deepEqual([...await bob.decrypt(before)], [1, 2, 3]);
  assert.equal(text(await bob.decrypt(after)), "later");
  await bob.forgetKey(old.kid);
  await assert.rejects(() => bob.decrypt(before), /not on this device/);
  await as("bob", () => bob.revokeDeviceKey());
  assert.equal(await bob.getDeviceKey(), null);
  assert.deepEqual(await as("ana", () => ana.getPeerKeys("bob")), []);
  assert.equal(text(await bob.decrypt(after)), "later");
});

test("the seed is never kept in the clear, and nothing works without knowing whose keys they are", async () => {
  const values = new Map();
  const store = { get: async (k) => values.get(k), set: async (k, v) => void values.set(k, v), delete: async (k) => void values.delete(k) };
  const e2ee = new ZenithPostQuantumE2EE({ store, namespace: "ana", wasm: kemWasm });
  const { kid } = await as("ana", () => e2ee.ensureDeviceKey());
  const kept = values.get(`ana/key/${kid}`);
  assert.equal(kept.wrap.extractable, false);
  assert.equal(kept.seed.byteLength, 32 + 16); // the seed and the AES-GCM tag
  await assert.rejects(() => new ZenithPostQuantumE2EE({ store, wasm: kemWasm }).getDeviceKey(), /signed-in user/);
});
