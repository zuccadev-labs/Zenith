/** verifyInternalToken: each broken token is refused for its own reason (the pipeline turns all of them into 401). */
import { assertEquals } from "@std/assert";
import { createHmac, createSign, generateKeyPairSync } from "node:crypto";
import { Buffer } from "node:buffer";
import { signInternalToken, verifyInternalToken } from "../../src/security/internal-token.ts";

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
) => {
  const h = b64url(JSON.stringify(header));
  const b = b64url(JSON.stringify(claims));
  return `${h}.${b}.${b64url(createSign("RSA-SHA256").update(`${h}.${b}`).sign(good.privateKey))}`;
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
  assertEquals(check(signInternalToken(other.privateKey, { sub: "n", now: NOW })), "bad_signature");
  const h = b64url(JSON.stringify({ alg: "RS256" }));
  const b = b64url(JSON.stringify({ sub: "n", iat: NOW, exp: NOW + 60 }));
  const hmac = b64url(createHmac("sha256", good.publicKey).update(`${h}.${b}`).digest());
  assertEquals(check(`${h}.${b}.${hmac}`), "bad_signature", "HMAC with the public key as secret");
  assertEquals(check("a.b"), "malformed");
  assertEquals(check("a.b."), "malformed");
});
