/**
 * fieldEncryption through syncbin's real engine-vault (vault_keywrap 0.2.0, vault 1.2.0) with a `local` keyring,
 * against a real MongoDB: seal and read a sensitive field, an equality query through the blind index, a data key
 * rotation with re-encryption and a rewrap, then a shred: the values read as null and `dek.unwrap` fails with
 * "tenant key destroyed". Skipped without the libraries or MongoDB.
 *
 *   SYNCBIN_LIB_DIR=<dir with libzutool_vault_keywrap.so and libzutool_vault.so>
 *   ZENITH_TEST_MONGO_URI=mongodb://127.0.0.1:27999/?directConnection=true
 */
import { assert, assertEquals, assertMatch, assertRejects } from "@std/assert";
import { MongoClient } from "mongodb";
import { openFeature } from "@zuccadev-labs/syncbin-ffi";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { FieldEncryptionTrait } from "../../src/traits/fieldencryption/field-encryption.trait.ts";
import { isEncrypted, TENANT_KEY_CLASS } from "../../src/traits/fieldencryption/field-crypto.ts";
import {
  loadSyncbinKeyWrapProvider,
  TenantKeyDestroyedError,
} from "../../src/traits/fieldencryption/key-wrap-provider.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";

const LIB_DIR = Deno.env.get("SYNCBIN_LIB_DIR");
const URI = Deno.env.get("ZENITH_TEST_MONGO_URI");
type Doc = Record<string, any>;
const OPEN = {
  find: { "*": true },
  count: { "*": true },
  get: { "*": true },
  create: { "*": true },
  update: { "*": true },
  delete: { "*": true },
  addField: {},
  protectedFields: {},
};

Deno.test({
  name: "fieldEncryption (engine-vault + MongoDB): seal, blind, rotate, rewrap and shred for real",
  ignore: !LIB_DIR || !URI,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const tmp = await Deno.makeTempDir({ prefix: "zenith-keyring-" });
    const keyring = { provider: "local", ref: `${tmp}/keyring` };
    const client = new MongoClient(URI!);
    await client.connect();
    const mdb = client.db(`zenith_fenc_vault_${Date.now()}`);
    try {
      // No keyring: the boot stops.
      const bare = (FieldEncryptionTrait as any).create({ traits: {} })["field-encryption"];
      let refused = "";
      try {
        bare.configure({ appId: "app", config: { libDir: LIB_DIR } });
      } catch (e) {
        refused = (e as Error).message;
      }
      assertMatch(refused, /no keyring/);

      defineSchema("VChart", {}, { tenantScoped: true });
      const raw = createMongoAdapter(mdb) as unknown as Doc;
      const traits: Doc = {};
      let adapter: Doc = raw;
      traits.db = createDb(() => adapter as never);
      traits.schema = (SchemaManagementTrait as any).create({ traits }).schema;
      const fe = (FieldEncryptionTrait as any).create({ traits })["field-encryption"];
      traits["field-encryption"] = fe;
      fe.configure({ appId: "app", production: true, config: { libDir: LIB_DIR, keyring } });
      await fe.load();
      adapter = fe.wrapAdapter(raw as never);
      await traits.schema.defineClass("VChart", {
        ssn: { type: "String", sensitive: true, searchable: true },
        notes: { type: "Object", sensitive: true },
        label: { type: "String" },
      }, { clp: OPEN });
      const db = adapter;

      // Seal and read.
      const a = await db.insert("VChart", {
        tenantId: "acme",
        ssn: "A-1",
        notes: { dx: "acme-sentinel ñ" },
        label: "a",
      });
      const g = await db.insert("VChart", { tenantId: "globex", ssn: "G-1", label: "g" });
      const stored = await mdb.collection("VChart").findOne({ tenantId: "acme" });
      assert(isEncrypted(stored?.ssn) && isEncrypted(stored?.notes));
      assertMatch(stored!.ssn.ct, /^zseal:v1:[A-Za-z0-9+/]{16}:/);
      assertMatch(stored!._bi_ssn, /^[A-Za-z0-9_-]{22}$/);
      assert(
        !JSON.stringify(await mdb.collection("VChart").find({}).toArray()).includes("sentinel"),
      );
      const keys = await mdb.collection(TENANT_KEY_CLASS).find({}).toArray();
      assertEquals(keys.length, 2);
      for (const k of keys) assertMatch(k.wrapped, /^zwrap:v2:aes256gcm-wrap:[0-9a-f]{16}:/);
      const row = await db.findOne("VChart", { where: { objectId: a.objectId } });
      assertEquals([row.ssn, row.notes, row.label], ["A-1", { dx: "acme-sentinel ñ" }, "a"]);

      // The local keyring: a 0700 directory, master.key 0600 (unless $SYNCBIN_KEYRING_MASTER).
      assertEquals((await Deno.stat(keyring.ref)).mode! & 0o777, 0o700);
      const masterFile = await Deno.stat(`${keyring.ref}/master.key`).catch(() => null);
      if (Deno.env.get("SYNCBIN_KEYRING_MASTER")) assertEquals(masterFile, null, "no file then");
      else assertEquals(masterFile!.mode! & 0o777, 0o600);

      // Equality through the blind index, per tenant.
      assertEquals(
        (await db.find("VChart", { where: { tenantId: "acme", ssn: "A-1" } })).length,
        1,
      );
      assertEquals(await db.find("VChart", { where: { tenantId: "globex", ssn: "A-1" } }), []);
      assertEquals((await db.find("VChart", { where: { ssn: "G-1" } })).length, 1);

      // A new data key for acme, and the values moved to it (envelope.open with previousKeys).
      const { kid } = await fe.rotate({ tenantId: "acme" });
      assertEquals((await fe.reencryptStep({ className: "VChart" })).done, true);
      const moved = await mdb.collection("VChart").findOne({ tenantId: "acme" });
      assertEquals([moved?.ssn.kid, moved?.notes.kid], [kid, kid]);
      assertEquals((await db.findOne("VChart", { where: { objectId: a.objectId } })).ssn, "A-1");
      assertEquals(
        (await db.find("VChart", { where: { tenantId: "acme", ssn: "A-1" } })).length,
        1,
      );
      // Every stored data key goes through dek.unwrap (and dek.rewrap if not current).
      const rewrap = await fe.rewrap();
      assertEquals([rewrap.total, rewrap.rewrapped], [3, 0], "one KEK per tenant: nothing to move");
      const provider = await loadSyncbinKeyWrapProvider({ libDir: LIB_DIR, keyring });
      const acmeKey = (await mdb.collection(TENANT_KEY_CLASS).findOne({
        tenant: "app/acme",
        generation: 2,
      }))!;
      const rewrapped = await provider.rewrapDek("app/acme", acmeKey.wrapped);
      assertMatch(rewrapped.wrapped, /^zwrap:v2:/);
      const unwrapped = await provider.unwrapDek("app/acme", rewrapped.wrapped);
      assertEquals([unwrapped.dek.length, unwrapped.current], [32, true]);

      // Shred: the tenant's KEK goes, its values read as null, globex is untouched.
      const backup = await mdb.collection(TENANT_KEY_CLASS).find({ tenant: "app/acme" }).toArray();
      const r = await fe.shred({ tenantId: "acme" }, { actor: "master" });
      assertEquals([r.keyring, r.deleted, r.keyringImmediate], ["destroyed", 2, undefined]);
      assertMatch(r.keyringKid, /^[0-9a-f]{16}$/);
      const gone = await db.findOne("VChart", { where: { objectId: a.objectId } });
      assertEquals([gone.ssn, gone.notes, gone.label], [null, null, "a"]);
      assertEquals((await db.findOne("VChart", { where: { objectId: g.objectId } })).ssn, "G-1");

      // A backup of _TenantKey no longer unwraps: "tenant key destroyed (<kid>)", code invalid.
      await assertRejects(
        () => provider.unwrapDek("app/acme", backup[0].wrapped),
        TenantKeyDestroyedError,
      );
      const keywrap = openFeature("vault_keywrap", { dir: LIB_DIR });
      try {
        const err = await keywrap.callAsync("dek.unwrap", {
          tenant: "app/acme",
          wrapped: backup[0].wrapped,
          keyring,
        }).catch((e) => e);
        assertEquals(err?.code, "invalid");
        assertEquals(err?.message, `tenant key destroyed (${r.keyringKid})`);
      } finally {
        keywrap.close();
      }
      // Restoring the backup (and dropping the tombstone) still reads null; a second shred is harmless.
      await mdb.collection(TENANT_KEY_CLASS).insertMany(backup);
      await mdb.collection("_TenantKeyShred").deleteMany({});
      fe.crypto().keys.close();
      const restored = await db.findOne("VChart", { where: { objectId: a.objectId } });
      assertEquals([restored.ssn, restored.notes], [null, null]);
      assertEquals((await fe.shred({ tenantId: "acme" })).keyring, "destroyed");
    } finally {
      await mdb.dropDatabase().catch(() => {});
      await client.close();
      await Deno.remove(tmp, { recursive: true }).catch(() => {});
    }
  },
});
