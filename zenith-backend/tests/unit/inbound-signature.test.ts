/**
 * `Zen.Crypto.verifyHmac` (security/inbound-signature.ts): the signature forms of GitHub, Gitea and Shopify over
 * raw bytes, and every way a signature fails closed.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { Zen } from "../../src/core/cloud.ts";
import {
  parseSignature,
  secretEquals,
  signHmac,
  verifyHmac,
} from "../../src/security/inbound-signature.ts";

const enc = new TextEncoder();
// GitHub's documented example (docs.github.com, "Validating webhook deliveries").
const GH_SECRET = "It's a Secret to Everybody";
const GH_BODY = "Hello, World!";
const GH_SIG = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";

Deno.test("verifyHmac: GitHub's published test vector, as bytes and as text", async () => {
  assert(await verifyHmac("sha256", GH_SECRET, enc.encode(GH_BODY), GH_SIG));
  assert(await verifyHmac("sha256", GH_SECRET, GH_BODY, GH_SIG));
  assert(
    await verifyHmac(
      "sha256",
      GH_SECRET,
      GH_BODY,
      GH_SIG.toUpperCase().replace("SHA256", "sha256"),
    ),
  );
  assert(await Zen.Crypto.verifyHmac("sha256", enc.encode(GH_SECRET), GH_BODY, ` ${GH_SIG} `));
});

Deno.test("verifyHmac: plain hex (Gitea), base64 and base64url (Shopify), every algorithm", async () => {
  const body = enc.encode('{"ref":"refs/heads/main","n":"ñ€"}');
  for (const alg of ["sha1", "sha256", "sha384", "sha512"] as const) {
    const hex = await signHmac(alg, "k", body);
    const b64 = await signHmac(alg, "k", body, "base64");
    assert(await verifyHmac(alg, "k", body, hex), `${alg} hex`);
    assert(await verifyHmac(alg, "k", body, `${alg}=${hex}`), `${alg} prefixed`);
    assert(await verifyHmac(alg, "k", body, b64), `${alg} base64`);
    const url = b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    assert(await verifyHmac(alg, "k", body, url), `${alg} base64url`);
    // The prefixed form is hex only.
    assertEquals(await verifyHmac(alg, "k", body, `${alg}=${b64}`), false);
  }
});

Deno.test("verifyHmac: fails closed on every mismatch or malformed header", async () => {
  const body = enc.encode("payload");
  const good = await signHmac("sha256", "secret", body);
  const flip = (h: string) => (h[0] === "0" ? "1" : "0") + h.slice(1);
  const cases: Array<[string, string | null | undefined, Uint8Array | string]> = [
    ["null header", null, body],
    ["undefined header", undefined, body],
    ["empty header", "", body],
    ["whitespace", "   ", body],
    ["one hex digit changed", flip(good), body],
    ["truncated", good.slice(0, 62), body],
    ["extended", good + "00", body],
    ["another algorithm's prefix (downgrade)", `sha1=${good}`, body],
    ["sha1 digest where sha256 is expected", await signHmac("sha1", "secret", body), body],
    ["unknown prefix", `v0=${good}`, body],
    ["other body", good, enc.encode("payload ")],
    ["other secret", await signHmac("sha256", "secreT", body), body],
    ["not hex nor base64", "z".repeat(64), body],
    ["oversize", "a".repeat(10_000), body],
    ["two signatures", `${good} ${good}`, body],
  ];
  for (const [why, header, data] of cases) {
    assertEquals(await verifyHmac("sha256", "secret", data, header), false, why);
  }
});

Deno.test("verifyHmac: a missing secret or an unknown algorithm is a programming error", async () => {
  await assertRejects(() => verifyHmac("sha256", "", "x", "00"), TypeError, "secret");
  await assertRejects(
    () => verifyHmac("sha256", new Uint8Array(0), "x", "00"),
    TypeError,
    "secret",
  );
  await assertRejects(() => verifyHmac("md5" as never, "k", "x", "00"), TypeError, "algorithm");
  await assertRejects(() => verifyHmac("sha256", "k", 42 as never, "00"), TypeError, "rawBody");
});

Deno.test("parseSignature: digest length is checked per algorithm", () => {
  assertEquals(parseSignature("sha256", "ab".repeat(32))?.length, 32);
  assertEquals(parseSignature("sha256", "ab".repeat(20)), null);
  assertEquals(parseSignature("sha1", "ab".repeat(20))?.length, 20);
  assertEquals(parseSignature("sha512", "SHA512=" + "ab".repeat(64))?.length, 64);
});

Deno.test("secretEquals: shared tokens (GitLab's X-Gitlab-Token) in constant time", async () => {
  assert(await secretEquals("tok-123", "tok-123"));
  assert(await Zen.Crypto.secretEquals("tok-123", "tok-123"));
  assertEquals(await secretEquals("tok-123", "tok-124"), false);
  assertEquals(await secretEquals("tok-123", "tok-1234"), false);
  assertEquals(await secretEquals(null, "tok"), false);
  assertEquals(await secretEquals("", ""), false);
});
