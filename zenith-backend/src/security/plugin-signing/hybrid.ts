/**
 * Hybrid signatures: ML-DSA-65 and Ed25519 together (RFC 10073), valid only if both halves are. Whoever breaks one of
 * the two, with a quantum computer or without, still cannot sign. They are syncbin's (`syncbin-sign`).
 *
 * A key names its algorithm, `mldsa65-ed25519.<public key>` and `mldsa65-ed25519.<seed>.<public key>` (base64url), so it
 * is never read as an Ed25519 one.
 */
import { sha256Hex } from "../../core/crypto.ts";

/** The hybrid algorithm, as manifests and trust stores name it. */
export const HYBRID_ALG = "mldsa65-ed25519";
const PREFIX = `${HYBRID_ALG}.`;
/** ML-DSA-65 (1952 bytes) and Ed25519 (32). */
const PUBLIC_BYTES = 1984;
/** What these signatures are for: one made for anything else is not valid here. */
const CONTEXT = "zenith-plugin-v1";

/**
 * The WebAssembly of the version in deno.json. The package downloads it on first use without checking it, so it is
 * read here, checked and handed over. Changing the version means changing the digest (a test says so).
 */
const WASM = {
  url: "https://jsr.io/@zuccadev-labs/syncbin-sign/1.0.0/wasm/syncbin_sign_bg.wasm",
  sha256: "8848c9bda903cb6406eb20dd337721637bbf656db23b3bc4f7b748888f2620e6",
};

/** Whether a key, public or private, is hybrid. */
export const isHybrid = (key: string): boolean => key.startsWith(PREFIX);

/** Kept in `~/.zenith/cache`: after the first time no network is needed. What is there is checked on every read. */
async function wasmBytes(): Promise<Uint8Array<ArrayBuffer>> {
  const home = Deno.env.get("HOME") || Deno.env.get("USERPROFILE");
  const dir = home && `${home}/.zenith/cache`;
  const file = `${dir}/syncbin-sign-${WASM.sha256.slice(0, 16)}.wasm`;
  if (dir) {
    const kept = await Deno.readFile(file).catch(() => null);
    if (kept && await sha256Hex(kept) === WASM.sha256) return kept;
  }
  const r = await fetch(WASM.url, { signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`${WASM.url}: HTTP ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (await sha256Hex(bytes) !== WASM.sha256) {
    throw new Error(`${WASM.url} is not the file this version of Zenith expects.`);
  }
  if (dir) {
    // Written aside and renamed: another process never reads half of it. Without a cache, the next one downloads it.
    const aside = `${file}.${crypto.randomUUID()}`;
    await Deno.mkdir(dir, { recursive: true })
      .then(() => Deno.writeFile(aside, bytes))
      .then(() => Deno.rename(aside, file))
      .catch(() => {});
  }
  return bytes;
}

let ready: Promise<typeof import("@zuccadev-labs/syncbin-sign")> | undefined;
/** The library, loaded only by who uses a hybrid key. */
const library = () =>
  ready ??= (async () => {
    const lib = await import("@zuccadev-labs/syncbin-sign");
    await lib.init(await wasmBytes());
    return lib;
  })().catch((e) => {
    ready = undefined; // the network may be back the next time
    throw e;
  });

/** A new hybrid key. */
export async function generateHybrid(): Promise<{ publicKey: string; privateKey: string }> {
  const { pub, seed } = await (await library()).keypair(HYBRID_ALG);
  return { publicKey: PREFIX + pub, privateKey: `${PREFIX}${seed}.${pub}` };
}

/** The public half a private hybrid key carries. */
export function hybridPublic(privateKey: string): string {
  const [, seed, pub] = privateKey.split(".");
  if (!seed || !pub) throw new Error("The hybrid private key is incomplete.");
  return PREFIX + pub;
}

/** Signs `data`. Throws if the key's two halves are not of the same key. */
export async function signHybrid(privateKey: string, data: Uint8Array): Promise<string> {
  const lib = await library();
  const pub = hybridPublic(privateKey).slice(PREFIX.length);
  const message = lib.toBase64url(data);
  const value = await lib.sign(HYBRID_ALG, privateKey.split(".")[1], message, CONTEXT);
  if (!await lib.verify(HYBRID_ALG, pub, message, value, CONTEXT)) {
    throw new Error("The hybrid private key does not match the public key it carries.");
  }
  return value;
}

/** Whether `value` is a signature of `data` by `publicKey`: both halves. */
export async function verifyHybrid(
  publicKey: string,
  data: Uint8Array,
  value: string,
): Promise<boolean> {
  const lib = await library();
  return await lib.verify(
    HYBRID_ALG,
    publicKey.slice(PREFIX.length),
    lib.toBase64url(data),
    value,
    CONTEXT,
  );
}

/** Whether a hybrid public key has the shape of one. */
export function validHybridPublic(publicKey: string): boolean {
  const pub = publicKey.slice(PREFIX.length);
  return /^[\w-]+$/.test(pub) && Math.floor(pub.length * 3 / 4) === PUBLIC_BYTES;
}
