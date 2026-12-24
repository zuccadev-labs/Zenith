/** Replicas that start together on an empty store end up with the same signing pair. */
import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  type AppKeys,
  appKeysOf,
  type AppKeyStore,
  loadOrCreateAppKeys,
} from "../../src/security/app-keys.ts";

function sharedStore(): AppKeyStore & { doc: AppKeys | null } {
  const store = {
    doc: null as AppKeys | null,
    read: () => Promise.resolve(store.doc),
    create: async (keys: AppKeys) => {
      await Promise.resolve();
      if (store.doc) return false;
      store.doc = keys;
      return true;
    },
  };
  return store;
}

Deno.test("app keys: replicas starting together share one pair, created once", async () => {
  const store = sharedStore();
  const all = await Promise.all([1, 2, 3].map(() => loadOrCreateAppKeys(store)));
  assertEquals(all.filter((r) => r.created).length, 1);
  assertEquals(new Set(all.map((r) => r.keys.privateKey)).size, 1);
  assertEquals(all[0].keys.publicKey, store.doc!.publicKey);
  const later = await loadOrCreateAppKeys(store);
  assertEquals([later.created, later.keys.privateKey], [false, store.doc!.privateKey]);
});

Deno.test("app keys: a store that fails, or loses the pair, stops the boot", async () => {
  const failing = { ...sharedStore(), create: () => Promise.reject(new Error("no access")) };
  await assertRejects(() => loadOrCreateAppKeys(failing), Error, "no access");
  const lost = { read: () => Promise.resolve(null), create: () => Promise.resolve(false) };
  await assertRejects(() => loadOrCreateAppKeys(lost), Error, "cannot be read");
});

Deno.test("app keys: the rotated public key is kept, and half a pair is none", () => {
  const doc = { _id: "jwt_keys", privateKey: "a", publicKey: "b", previousPublicKey: "c" };
  assertEquals(appKeysOf(doc), { privateKey: "a", publicKey: "b", previousPublicKey: "c" });
  assert(!("previousPublicKey" in appKeysOf({ privateKey: "a", publicKey: "b" })!));
  assertEquals([appKeysOf({ publicKey: "b" }), appKeysOf(null), appKeysOf(undefined)], [
    null,
    null,
    null,
  ]);
});
