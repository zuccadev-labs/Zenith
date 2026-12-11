/**
 * The MongoDB key store removes a field patched to undefined ($unset) instead of storing null: a revocation ends a
 * rotation grace by clearing rotationExpiresAt, and the document must not keep a null in the TTL-indexed field.
 *
 *   ZENITH_TEST_MONGO_URI=mongodb://127.0.0.1:27999/?directConnection=true
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { MongoDBStore } from "../../src/security/api-keys/store.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";

const URI = Deno.env.get("ZENITH_TEST_MONGO_URI");
const silent = { info: () => {}, warn: () => {}, error: () => {} };

Deno.test({
  name: "api key store (MongoDB): revoking a key in rotation grace unsets rotationExpiresAt",
  ignore: !URI,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const dbName = `zenith_keys_unset_${Date.now()}`;
    const store = new MongoDBStore({ uri: URI!, dbName, logger: silent });
    const raw = new MongoClient(URI!);
    try {
      await store.init();
      await raw.connect();
      const col = raw.db(dbName).collection("api_keys");
      const keys = new ApiKeyManager(store);
      const made = await keys.create({
        appId: "app",
        prefix: "sk",
        env: "test",
        scopes: ["data:read"],
        name: "old",
        createdBy: "test",
      });
      const oldId = made.record.id;

      // Rotation: the old key gets a grace.
      const rotated = await keys.rotate(oldId, { createdBy: "test", gracePeriodMs: 3_600_000 });
      const inGrace = await col.findOne({ id: oldId });
      assert(inGrace?.rotationExpiresAt, "grace stored");
      assertEquals(inGrace?.rotatedFrom, rotated.record.id);

      // Revocation ends the grace: the field is gone from the document, not null.
      await keys.revoke(oldId, "test", "leaked");
      const revoked = await col.findOne({ id: oldId });
      assert(revoked, "the record stays");
      assert(
        !("rotationExpiresAt" in revoked),
        `rotationExpiresAt removed: ${revoked.rotationExpiresAt}`,
      );
      assertEquals(revoked.revokedReason, "leaked");
      assert(typeof revoked.revokedAt === "string" && typeof revoked.updatedAt === "string");
      assertEquals(revoked.rotatedFrom, rotated.record.id, "the other fields are kept");
      assertEquals(
        await col.countDocuments({ id: oldId, rotationExpiresAt: null }),
        1,
        "matches null only because the field is missing",
      );
      assertEquals(
        await col.countDocuments({ id: oldId, rotationExpiresAt: { $type: "null" } }),
        0,
      );

      const back = await store.get(oldId);
      assert(
        back && !("rotationExpiresAt" in back),
        "the record read back has no rotationExpiresAt",
      );
      assertEquals((await keys.verify(made.plaintext, "127.0.0.1")).valid, false, "revoked");

      // A patch with only undefined fields is a plain $unset (plus updatedAt), and an absent field is fine.
      await store.update(oldId, { revokedBy: undefined, rotationExpiresAt: undefined });
      const again = await col.findOne({ id: oldId });
      assert(again && !("revokedBy" in again) && !("rotationExpiresAt" in again));
      assertEquals(again.revokedReason, "leaked");
    } finally {
      await raw.db(dbName).dropDatabase().catch(() => {});
      await raw.close();
      await store.close();
    }
  },
});
