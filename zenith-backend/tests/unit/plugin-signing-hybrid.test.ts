/**
 * Hybrid plugin signatures (ML-DSA-65 and Ed25519, syncbin-sign): signed and verified end to end, valid only with both
 * halves, never checked with a weaker algorithm than the key's, and the WebAssembly is the one of the pinned version.
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import config from "../../deno.json" with { type: "json" };
import {
  addKey,
  algOf,
  buildKeyId,
  buildPluginArtifact,
  emptyTrustStore,
  generateHybrid,
  generateKeyPair,
  HYBRID_ALG,
  parseManifest,
  publicKeyFromPrivate,
  sha256OfFile,
  type SignedPluginManifest,
  signPlugin,
  validatePublicKey,
  validateTrustStore,
  verifyPlugin,
} from "../../src/security/plugin-signing/mod.ts";

async function signed(key: { publicKey: string; privateKey: string }) {
  const dir = await Deno.makeTempDir();
  const pluginPath = `${dir}/crm.plugin.ts`;
  await Deno.writeTextFile(pluginPath, "export default 1;\n");
  const keyId = buildKeyId("acme", key.publicKey);
  const manifest = parseManifest(JSON.stringify(
    await signPlugin({
      artifact: buildPluginArtifact({
        name: "crm.plugin.ts",
        version: "1.0.0",
        ...await sha256OfFile(pluginPath),
        permissions: ["data:read"],
        author: { id: "acme", keyId },
      }),
      privateKeyB64: key.privateKey,
      authorId: "acme",
      keyId,
    }),
  ));
  const trust = validateTrustStore(addKey(emptyTrustStore(), {
    keyId,
    publicKey: key.publicKey,
    alg: algOf(key.publicKey),
    addedAt: new Date().toISOString(),
    addedBy: "user",
  }));
  const check = async (signature: Partial<SignedPluginManifest["signature"]> = {}) => {
    const m = { ...manifest, signature: { ...manifest.signature, ...signature } };
    const r = await verifyPlugin({ pluginPath, manifest: m, trust });
    return r.ok ? "ok" : r.reason;
  };
  return { dir, pluginPath, keyId, manifest, trust, check };
}

Deno.test("hybrid signature: both halves must hold, and the file must be the signed one", async () => {
  const key = await generateHybrid();
  assertEquals(await publicKeyFromPrivate(key.privateKey), key.publicKey);
  assert(await validatePublicKey(key.publicKey));
  assertEquals(await validatePublicKey(key.publicKey.slice(0, -8)), false);
  const s = await signed(key);
  assertEquals(s.manifest.signature.alg, HYBRID_ALG);
  assertStringIncludes(s.keyId, "acme-mldsa65-ed25519-");
  assertEquals(await s.check(), "ok");
  // ML-DSA half first, Ed25519 half last: either one broken is enough to refuse.
  const { value } = s.manifest.signature;
  const flip = (i: number) =>
    value.slice(0, i) + (value[i] === "A" ? "B" : "A") + value.slice(i + 1);
  assertEquals(await s.check({ value: flip(100) }), "signature_invalid");
  assertEquals(await s.check({ value: flip(value.length - 20) }), "signature_invalid");
  await Deno.writeTextFile(s.pluginPath, "export default 2;\n");
  assertEquals(await s.check(), "plugin_sha256_mismatch");
  await Deno.remove(s.dir, { recursive: true });
});

Deno.test("hybrid signature: the trusted key decides the algorithm, not the manifest", async () => {
  const key = await generateHybrid(), weak = await generateKeyPair();
  const s = await signed(key), e = await signed(weak);
  assertEquals(await e.check(), "ok", "Ed25519 manifests keep working");
  // Signed with an Ed25519 key under the hybrid key's id.
  assertEquals(
    await s.check({ alg: "Ed25519", value: e.manifest.signature.value }),
    "signature_invalid",
  );
  assertEquals(await e.check({ alg: HYBRID_ALG }), "signature_invalid");
  const [entry] = s.trust.keys;
  assertThrows(() => validateTrustStore({ version: "1.0", keys: [{ ...entry, alg: "Ed25519" }] }));
  // A private key whose public half is another key's signs nothing.
  const other = await generateHybrid();
  const mixed = `${key.privateKey.split(".").slice(0, 2).join(".")}.${
    other.publicKey.split(".")[1]
  }`;
  await assertRejects(
    () => signed({ publicKey: other.publicKey, privateKey: mixed }),
    Error,
    "match",
  );
  for (const d of [s.dir, e.dir]) await Deno.remove(d, { recursive: true });
});

Deno.test("hybrid signature: the WebAssembly is pinned for the version in deno.json, and what the cache holds is checked", async () => {
  const src = await Deno.readTextFile(
    new URL("../../src/security/plugin-signing/hybrid.ts", import.meta.url),
  );
  const version = config.imports["@zuccadev-labs/syncbin-sign"].split("@").at(-1);
  assertStringIncludes(src, `/syncbin-sign/${version}/wasm/`);
  const home = await Deno.makeTempDir();
  const sha = src.match(/sha256: "(\w{64})"/)![1];
  await Deno.mkdir(`${home}/.zenith/cache`, { recursive: true });
  const file = `${home}/.zenith/cache/syncbin-sign-${sha.slice(0, 16)}.wasm`;
  await Deno.writeTextFile(file, "not it");
  const run = async () =>
    (await new Deno.Command(Deno.execPath(), {
      args: [
        "eval",
        "--config",
        new URL("../../deno.json", import.meta.url).pathname,
        `import { generateHybrid } from "${new URL(
          "../../src/security/plugin-signing/hybrid.ts",
          import.meta.url,
        )}"; await generateHybrid();`,
      ],
      env: {
        HOME: home,
        DENO_DIR: Deno.env.get("DENO_DIR") ?? `${Deno.env.get("HOME")}/.cache/deno`,
      },
    }).output()).success;
  assert(await run(), "a bad copy is replaced");
  assertEquals((await Deno.stat(file)).size, 403496);
  await Deno.remove(home, { recursive: true });
});
