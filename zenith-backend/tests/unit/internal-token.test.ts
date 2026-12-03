/** verifyInternalToken: each broken token is refused for its own reason (the pipeline turns all of them into 401). */
import { assertEquals } from "@std/assert";
import { createHmac, createSign, generateKeyPairSync } from "node:crypto";
import { Buffer } from "node:buffer";
import {
  INTERNAL_TOKEN_ISSUER,
  internalTokenKeyId,
  InternalTokenReplayCache,
  signInternalToken,
  verifyInternalToken,
} from "../../src/security/internal-token.ts";

const pemPair = () =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
const good = pemPair();
const other = pemPair();
const b64url = (v: string | Uint8Array) =>
  Buffer.from(v).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const raw = (
  claims: Record<string, unknown>,
  header: Record<string, unknown> = { alg: "RS256" },
  keys = good,
) => {
  const h = b64url(JSON.stringify(header));
  const b = b64url(JSON.stringify({ aud: "app1", iss: INTERNAL_TOKEN_ISSUER, ...claims }));
  return `${h}.${b}.${b64url(createSign("RSA-SHA256").update(`${h}.${b}`).sign(keys.privateKey))}`;
};
const NOW = 1_800_000_000;
const check = (t: string) => {
  const r = verifyInternalToken(t, good.publicKey, { appId: "app1", now: NOW });
  return r.ok ? "ok" : r.reason;
};

Deno.test("internal token: accepted and refused, each for its reason", () => {
  assertEquals(
    check(signInternalToken(good.privateKey, { sub: "n", appId: "app1", now: NOW })),
    "ok",
  );
  assertEquals(check(raw({ sub: "n", iat: NOW, exp: NOW + 300 })), "ok");
  assertEquals(check(raw({ sub: "n", iat: NOW, exp: NOW + 301 })), "lifetime_too_long");
  assertEquals(check(raw({ sub: "n", iat: NOW - 400, exp: NOW - 100 })), "expired");
  assertEquals(check(raw({ sub: "n", iat: NOW - 100, exp: NOW - 10 })), "ok", "30 s of clock skew");
  assertEquals(check(raw({ sub: "n", iat: NOW + 120, exp: NOW + 180 })), "issued_in_future");
  assertEquals(check(raw({ sub: "n", iat: NOW })), "missing_exp");
  assertEquals(check(raw({ sub: "n", exp: NOW + 60 })), "missing_iat");
  assertEquals(check(raw({ iat: NOW, exp: NOW + 60 })), "missing_sub");
  assertEquals(check(raw({ sub: "n", iat: NOW, exp: NOW + 60, aud: "app2" })), "wrong_audience");
  assertEquals(check(raw({ sub: "n", iat: NOW, exp: NOW + 60 }, { alg: "none" })), "bad_alg");
  assertEquals(check(raw({ sub: "n", iat: NOW, exp: NOW + 60 }, { alg: "HS256" })), "bad_alg");
  assertEquals(
    check(signInternalToken(other.privateKey, { sub: "n", appId: "app1", now: NOW })),
    "unknown_key",
    "its kid names a key the server does not have",
  );
  assertEquals(
    check(raw({ sub: "n", iat: NOW, exp: NOW + 60 }, { alg: "RS256" }, other)),
    "bad_signature",
  );
  const h = b64url(JSON.stringify({ alg: "RS256" }));
  const b = b64url(
    JSON.stringify({ sub: "n", iat: NOW, exp: NOW + 60, aud: "app1", iss: INTERNAL_TOKEN_ISSUER }),
  );
  const hmac = b64url(createHmac("sha256", good.publicKey).update(`${h}.${b}`).digest());
  assertEquals(check(`${h}.${b}.${hmac}`), "bad_signature", "HMAC with the public key as secret");
  assertEquals(check("a.b"), "malformed");
  assertEquals(check("a.b."), "malformed");
});

Deno.test("internal token: aud and iss are required; kid picks the key, so a rotated-out key still verifies", () => {
  const claims = { sub: "n", iat: NOW, exp: NOW + 60 };
  assertEquals(check(raw({ ...claims, aud: undefined })), "wrong_audience", "no aud");
  assertEquals(check(raw({ ...claims, iss: undefined })), "wrong_issuer", "no iss");
  assertEquals(check(raw({ ...claims, iss: "someone-else" })), "wrong_issuer");
  assertEquals(
    verifyInternalToken(raw(claims), good.publicKey, { now: NOW }).ok,
    false,
    "a server without an appId accepts nothing",
  );
  // Rotation: the new pair is current, the old public key is still listed.
  const oldToken = signInternalToken(other.privateKey, { sub: "n", appId: "app1", now: NOW });
  const both = verifyInternalToken(oldToken, [good.publicKey, other.publicKey], {
    appId: "app1",
    now: NOW,
  });
  assertEquals(both.ok, true);
  assertEquals(internalTokenKeyId(other.privateKey), internalTokenKeyId(other.publicKey));
  assertEquals(check(raw(claims, { alg: "RS256", kid: "nope" })), "unknown_key");
  // Without kid only the current key is tried.
  assertEquals(
    verifyInternalToken(raw(claims, { alg: "RS256" }, other), [good.publicKey, other.publicKey], {
      appId: "app1",
      now: NOW,
    }).ok,
    false,
  );
});

Deno.test("internal token: with a replay cache each jti works once; the cache is bounded", () => {
  const replay = new InternalTokenReplayCache(2);
  const verify = (t: string, now = NOW) => {
    const r = verifyInternalToken(t, good.publicKey, { appId: "app1", now, replay });
    return r.ok ? "ok" : r.reason;
  };
  const t1 = signInternalToken(good.privateKey, { sub: "n", appId: "app1", now: NOW });
  assertEquals(verify(t1), "ok");
  assertEquals(verify(t1), "replayed");
  assertEquals(verify(raw({ sub: "n", iat: NOW, exp: NOW + 60 })), "missing_jti");
  assertEquals(
    verify(signInternalToken(good.privateKey, { sub: "n", appId: "app1", now: NOW })),
    "ok",
  );
  // Full of live tokens: refused rather than forgetting one.
  assertEquals(
    verify(signInternalToken(good.privateKey, { sub: "n", appId: "app1", now: NOW })),
    "replayed",
  );
  // Once the first ones have expired, there is room again.
  const later = NOW + 200;
  assertEquals(
    verify(signInternalToken(good.privateKey, { sub: "n", appId: "app1", now: later }), later),
    "ok",
  );
});
