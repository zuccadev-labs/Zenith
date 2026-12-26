/**
 * The browser key of a cookie session, ready to use: `sessionSigner()` for `Zenith.initialize`.
 *
 *   Zenith.initialize({
 *     appId, serverURL, persist: "cookie",
 *     sessionSigner: () => import("@zuccadev-labs/zenith-client/pq").then((m) => m.sessionSigner()),
 *   });
 *
 * The signatures are syncbin's `syncbin-sign`, on JSR, an optional peer dependency: with
 * `@jsr:registry=https://npm.jsr.io` in `.npmrc`, `npm install @jsr/zuccadev-labs__syncbin-sign`. ML-DSA-65 runs in
 * WebAssembly and Ed25519 in WebCrypto, not extractable. That package has had no external audit.
 */
import { type BrowserKey, createBrowserKey, init, signWithBrowserKey } from "@jsr/zuccadev-labs__syncbin-sign";
import { SESSION_KEY_ALG, type ZenithSessionSigner } from "../auth/sessionSigner.js";
import { Zenith } from "../core/Zenith.js";
import { defaultKeyStore, exclusive, type PQKeyStore } from "./keyStore.js";

export { IndexedDBPQKeyStore, MemoryPQKeyStore } from "./keyStore.js";
export type { PQKeyStore } from "./keyStore.js";

export interface SessionSignerOptions {
  /** Where the key is kept. Default: IndexedDB when available, else memory. */
  store?: PQKeyStore;
  /** `syncbin_sign_bg.wasm`, its URL or its bytes, when the bundler does not leave it next to its module. */
  wasm?: Parameters<typeof init>[0];
}

/**
 * A signer for `persist: "cookie"`. Each sign-in gets a key of its own, and it replaces the one in use only when the
 * server accepts the sign-in: a wrong password leaves the open session as it was.
 */
export function sessionSigner(options: SessionSignerOptions = {}): ZenithSessionSigner {
  const store = options.store ?? defaultKeyStore();
  const id = `${Zenith.getConfig().appId}/session`;
  const ready = () => options.wasm === undefined ? Promise.resolve() : init(options.wasm);
  /** Keys of the sign-ins under way, by kid. */
  const offered = new Map<string, BrowserKey>();
  let current: BrowserKey | null = null;

  const create = async (): Promise<BrowserKey> => {
    await ready();
    return await createBrowserKey(SESSION_KEY_ALG);
  };
  /** Read each time: another tab may have signed in with another key. */
  const load = async (): Promise<BrowserKey> => {
    const read = async () => (await store.get(id)) as BrowserKey | undefined;
    current = await read() ?? await exclusive(`Zenith/${id}-key`, async () => {
      const other = await read();
      if (other) return other;
      const key = await create();
      await store.set(id, key);
      return key;
    });
    return current;
  };

  return {
    alg: SESSION_KEY_ALG,
    async publicKey() {
      const { pub, kid } = await load();
      return { pub, kid };
    },
    async sign(message, ctx) {
      const key = current ?? await load();
      await ready();
      return await signWithBrowserKey(key, message, ctx);
    },
    async rotate() {
      const key = await create();
      // Written now so that a browser that cannot keep it fails before the sign-in, not after.
      await store.set(`${id}/offered`, key);
      offered.set(key.kid, key);
      // Those of refused sign-ins stay here: the last few are enough for the ones still under way.
      if (offered.size > 8) offered.delete(offered.keys().next().value!);
      return { pub: key.pub, kid: key.kid };
    },
    async commit(kid) {
      const key = offered.get(kid);
      if (!key) return;
      await store.set(id, key);
      current = key;
      offered.delete(kid);
      await store.delete(`${id}/offered`);
    },
  };
}
