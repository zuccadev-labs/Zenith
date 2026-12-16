/**
 * E2EE public key directory: the client uploads only its public key (SPKI or public JWK of an allowed curve),
 * the server checks and stores it and never holds a private key; one active key per user and device, rotated by
 * a new upload; users read anyone's active keys and write or revoke only their own.
 */
import { assert, assertEquals, assertNotEquals } from "@std/assert";
import { E2EEKeysTrait, normalizePublicKey } from "../../src/traits/media/e2ee-keys.trait.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

function setup() {
  const db = memDb();
  const e = (E2EEKeysTrait as any).create({ traits: { db } });
  return { db, call: routerFor(e["e2ee-keys-routes"]) };
}

const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));

async function p256() {
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]) as CryptoKeyPair;
  return {
    spki: b64(await crypto.subtle.exportKey("spki", kp.publicKey)),
    jwk: await crypto.subtle.exportKey("jwk", kp.publicKey),
    privateJwk: await crypto.subtle.exportKey("jwk", kp.privateKey),
    pkcs8: b64(await crypto.subtle.exportKey("pkcs8", kp.privateKey)),
  };
}

Deno.test("e2ee: SPKI and public JWK are accepted and stored as SPKI; private material is refused", async () => {
  const k = await p256();
  assertEquals(await normalizePublicKey(k.spki, "ECDH-P256"), k.spki);
  assertEquals(await normalizePublicKey(k.jwk, "ECDH-P256"), k.spki);
  const ed = await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ]) as CryptoKeyPair;
  const edSpki = b64(await crypto.subtle.exportKey("spki", ed.publicKey));
  assertEquals(await normalizePublicKey(edSpki, "Ed25519"), edSpki);

  for (
    const [input, alg] of [
      [k.privateJwk, "ECDH-P256"], // a private JWK
      [k.pkcs8, "ECDH-P256"], // a private key in PKCS#8
      [k.spki, "ECDH-P384"], // wrong curve
      [k.spki, "RSA-OAEP"], // not an allowed algorithm
      ["not base64!", "ECDH-P256"],
      [42, "ECDH-P256"],
    ] as const
  ) {
    let refused = false;
    try {
      await normalizePublicKey(input, alg);
    } catch (e) {
      refused = (e as any).httpStatus === 400;
    }
    assert(refused, `accepted ${JSON.stringify(input).slice(0, 40)} as ${alg}`);
  }
});

Deno.test("e2ee: a user publishes its own keys, one active per device, and anyone signed in reads them", async () => {
  const { call, db } = setup();
  const a = await p256(), b = await p256(), c = await p256();
  const first = await call(user("u1"), "POST", "/e2ee/keys", {
    publicKey: a.spki,
    algorithm: "ECDH-P256",
    deviceId: "phone",
  });
  assertEquals(first.status, 201);
  assertEquals(first.body.userId, "u1");
  assertEquals(first.body.publicKey, a.spki);
  // The answer and the stored row carry no private key.
  assertEquals(Object.keys(db.rows._E2EEKey[0]).some((k) => /priv|secret|^d$/i.test(k)), false);

  await call(user("u1"), "POST", "/e2ee/keys", {
    publicKey: c.jwk,
    algorithm: "ECDH-P256",
    deviceId: "laptop",
  });
  await new Promise((r) => setTimeout(r, 2)); // "newest" is by createdAt
  // Rotation: a new key for the phone retires the old one.
  const rotated = await call(user("u1"), "POST", "/e2ee/keys", {
    publicKey: b.spki,
    algorithm: "ECDH-P256",
    deviceId: "phone",
  });
  assertNotEquals(rotated.body.keyId, first.body.keyId);

  const read = await call(user("u2"), "GET", "/e2ee/keys/u1");
  assertEquals(read.status, 200);
  assertEquals(read.body.keys.length, 2);
  assertEquals(
    read.body.keys.map((k: any) => k.publicKey).sort(),
    [b.spki, c.spki].sort(),
  );
  assertEquals(read.body.publicKey, b.spki);

  // Not for someone else, not with a private key, not anonymous or with a bare API key.
  assertEquals(
    (await call(user("u2"), "POST", "/e2ee/keys", {
      publicKey: a.spki,
      algorithm: "ECDH-P256",
      userId: "u1",
    })).status,
    403,
  );
  assertEquals(
    (await call(user("u2"), "POST", "/e2ee/keys", {
      publicKey: a.spki,
      algorithm: "ECDH-P256",
      privateKey: a.pkcs8,
    })).status,
    400,
  );
  assertEquals(
    (await call(anon, "POST", "/e2ee/keys", { publicKey: a.spki, algorithm: "ECDH-P256" })).status,
    401,
  );
  assertEquals((await call(keyOnly, "GET", "/e2ee/keys/u1")).status, 403);

  // Revoking: the owner (or the master key) only; another user's key is a 404.
  assertEquals((await call(user("u2"), "DELETE", `/e2ee/keys/${rotated.body.keyId}`)).status, 404);
  assertEquals((await call(user("u1"), "DELETE", `/e2ee/keys/${rotated.body.keyId}`)).status, 204);
  assertEquals((await call(user("u2"), "GET", "/e2ee/keys/u1")).body.keys.length, 1);

  // The master key publishes for a user it names.
  const m = await call(master, "POST", "/e2ee/keys", {
    publicKey: a.spki,
    algorithm: "ECDH-P256",
    userId: "u3",
  });
  assertEquals(m.body.userId, "u3");
  assertEquals((await call(user("u1"), "GET", "/e2ee/keys/u9")).status, 404);
});

Deno.test("e2ee: keys generated on the server before this design (no status) are not served", async () => {
  const { call, db } = setup();
  await db.create("_E2EEKey", {
    userId: "old",
    keyId: "k",
    publicKey: "x",
    algorithm: "ECDSA-P256",
  });
  assertEquals((await call(user("u1"), "GET", "/e2ee/keys/old")).status, 404);
});

const b64url = (bytes: Uint8Array) => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

Deno.test("e2ee: post-quantum keys (X-Wing, MLDSA65-Ed25519) are raw base64url of their exact size", async () => {
  const xwing = b64url(crypto.getRandomValues(new Uint8Array(1216)));
  assertEquals(await normalizePublicKey(xwing, "X-Wing"), xwing);
  const composite = crypto.getRandomValues(new Uint8Array(1984));
  assertEquals(await normalizePublicKey(b64url(composite), "MLDSA65-Ed25519"), b64url(composite));

  const refused = [
    [b64url(new Uint8Array(1215)), "X-Wing"], // one byte short
    [b64url(new Uint8Array(1217)), "X-Wing"], // one byte long
    [btoa("x".repeat(1216)), "X-Wing"], // standard base64 with padding is not base64url
    [b64url(new Uint8Array(1216)), "MLDSA65-Ed25519"], // the size of another algorithm
    [{ kty: "OKP" }, "X-Wing"], // no JWK for raw keys
    [xwing, "toString"], // inherited names are not algorithms
  ] as const;
  for (const [input, alg] of refused) {
    let code = 0;
    try {
      await normalizePublicKey(input, alg);
    } catch (e) {
      code = (e as { code?: number }).code ?? -1;
    }
    assertEquals(code, 142, `${alg} ${typeof input === "string" ? input.length : "object"}`);
  }
});

Deno.test("e2ee: the route publishes an X-Wing key and serves it back unchanged", async () => {
  const { call } = setup();
  const xwing = b64url(crypto.getRandomValues(new Uint8Array(1216)));
  const res = await call(user("u1"), "POST", "/e2ee/keys", {
    publicKey: xwing,
    algorithm: "X-Wing",
  });
  assertEquals(res.status, 201);
  const got = await call(user("u2"), "GET", "/e2ee/keys/u1");
  assertEquals(got.body.publicKey, xwing);
  assertEquals(got.body.keys[0].algorithm, "X-Wing");
});
