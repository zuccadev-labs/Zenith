/**
 * fieldEncryption through syncbin's real engine-vault (0.3.2: vault_keywrap 0.4.0, vault 1.3.1) against a real
 * MongoDB, with a `local` keyring and, when a Vault is given, a `hashicorp` one (keyring_hashicorp 0.1.2): seal and
 * read a sensitive field, an equality query through the blind index, a data key rotation with re-encryption and a rewrap,
 * then a shred: the values read as null, and `dek.unwrap`, `dek.new` and `blind` fail with "tenant key destroyed",
 * even after a restore that brings the wrapped keys back without the tombstone. Skipped without the libraries or
 * MongoDB; the `hashicorp` run without a Vault. Apart, the boot's keyring check (`keyring.check`) with the real
 * libraries and no MongoDB or Vault: a `hashicorp` keyring without its connector stops the boot, with it and with
 * `local` the boot logs which connector serves it.
 *
 *   SYNCBIN_LIB_DIR=<dir with libzutool_vault_keywrap.so, libzutool_vault.so (and libzutool_keyring_hashicorp.so)>
 *   ZENITH_TEST_MONGO_URI=mongodb://127.0.0.1:27999/?directConnection=true
 *   ZENITH_TEST_VAULT_TRANSIT=<Transit mount path> with SYNCBIN_KEYRING_VAULT_ADDR and SYNCBIN_KEYRING_VAULT_TOKEN
 *   (keyring_hashicorp 0.1.1+ reads them first; without SYNCBIN_KEYRING_VAULT_ADDR, VAULT_ADDR and VAULT_TOKEN or
 *   ~/.vault-token, never a mix of the two sets)
 */
import { assert, assertEquals, assertMatch, assertRejects } from "@std/assert";
import { MongoClient } from "mongodb";
import { openPinnedFeature } from "../../src/core/native-feature.ts";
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
const TRANSIT = Deno.env.get("ZENITH_TEST_VAULT_TRANSIT");
// The connector's own variables first (they keep the keyring apart from Zenith's Vault plugin, which reads VAULT_ADDR).
const VAULT = !!TRANSIT &&
  !!(Deno.env.get("SYNCBIN_KEYRING_VAULT_ADDR") ?? Deno.env.get("VAULT_ADDR"));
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

for (const provider of ["local", "hashicorp"] as const) {
  Deno.test({
    name:
      `fieldEncryption (engine-vault + MongoDB, ${provider} keyring): seal, blind, rotate, rewrap and shred for real`,
    ignore: !LIB_DIR || !URI || (provider === "hashicorp" && !VAULT),
    sanitizeResources: false,
    sanitizeOps: false,
    fn: () => run(provider),
  });
}

async function run(kind: "local" | "hashicorp") {
  const tmp = await Deno.makeTempDir({ prefix: "zenith-keyring-" });
  const local = kind === "local";
  const keyring = local
    ? { provider: "local", ref: `${tmp}/keyring` }
    : { provider: "hashicorp", ref: TRANSIT! };
  // The tenants of one run: a Transit mount outlives it, so each run takes its own.
  const stamp = Date.now().toString(36);
  const acme = `acme-${stamp}`, globex = `globex-${stamp}`;
  const ALG = local ? "aes256gcm-wrap" : "hc-transit";
  const client = new MongoClient(URI!);
  await client.connect();
  const mdb = client.db(`zenith_fenc_vault_${kind}_${Date.now()}`);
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
      tenantId: acme,
      ssn: "A-1",
      notes: { dx: "acme-sentinel ñ" },
      label: "a",
    });
    const g = await db.insert("VChart", { tenantId: globex, ssn: "G-1", label: "g" });
    const stored = await mdb.collection("VChart").findOne({ tenantId: acme });
    assert(isEncrypted(stored?.ssn) && isEncrypted(stored?.notes));
    assertMatch(stored!.ssn.ct, /^zseal:v1:[A-Za-z0-9+/]{16}:/);
    assertMatch(stored!._bi_ssn, /^[A-Za-z0-9_-]{22}$/);
    assert(
      !JSON.stringify(await mdb.collection("VChart").find({}).toArray()).includes("sentinel"),
    );
    const keys = await mdb.collection(TENANT_KEY_CLASS).find({}).toArray();
    assertEquals(keys.length, 2);
    for (const k of keys) {
      assertMatch(k.wrapped, new RegExp(`^zwrap:v2:${ALG}:[0-9a-f]{16}:`));
      assertEquals(k.alg, ALG);
    }
    const row = await db.findOne("VChart", { where: { objectId: a.objectId } });
    assertEquals([row.ssn, row.notes, row.label], ["A-1", { dx: "acme-sentinel ñ" }, "a"]);

    if (local) {
      // The local keyring: a 0700 directory, master.key 0600 (unless $SYNCBIN_KEYRING_MASTER).
      assertEquals((await Deno.stat(keyring.ref)).mode! & 0o777, 0o700);
      const masterFile = await Deno.stat(`${keyring.ref}/master.key`).catch(() => null);
      if (Deno.env.get("SYNCBIN_KEYRING_MASTER")) assertEquals(masterFile, null, "no file then");
      else assertEquals(masterFile!.mode! & 0o777, 0o600);
    }

    // Equality through the blind index, per tenant.
    assertEquals(
      (await db.find("VChart", { where: { tenantId: acme, ssn: "A-1" } })).length,
      1,
    );
    assertEquals(await db.find("VChart", { where: { tenantId: globex, ssn: "A-1" } }), []);
    assertEquals((await db.find("VChart", { where: { ssn: "G-1" } })).length, 1);

    // A new data key for acme, and the values moved to it (envelope.open with previousKeys).
    const { kid } = await fe.rotate({ tenantId: acme });
    assertEquals((await fe.reencryptStep({ className: "VChart" })).done, true);
    const moved = await mdb.collection("VChart").findOne({ tenantId: acme });
    assertEquals([moved?.ssn.kid, moved?.notes.kid], [kid, kid]);
    assertEquals((await db.findOne("VChart", { where: { objectId: a.objectId } })).ssn, "A-1");
    assertEquals(
      (await db.find("VChart", { where: { tenantId: acme, ssn: "A-1" } })).length,
      1,
    );
    // Every stored data key goes through dek.unwrap (and dek.rewrap if not current).
    const rewrap = await fe.rewrap();
    assertEquals([rewrap.total, rewrap.rewrapped], [3, 0], "one KEK per tenant: nothing to move");
    const provider = await loadSyncbinKeyWrapProvider({ libDir: LIB_DIR, keyring });
    const acmeKey = (await mdb.collection(TENANT_KEY_CLASS).findOne({
      tenant: `app/${acme}`,
      generation: 2,
    }))!;
    const rewrapped = await provider.rewrapDek(`app/${acme}`, acmeKey.wrapped);
    assertMatch(rewrapped.wrapped, new RegExp(`^zwrap:v2:${ALG}:`));
    // A wrapped key presented under another tenant: code invalid, never "destroyed".
    const wrong = await provider.unwrapDek(`app/${globex}`, acmeKey.wrapped).catch((e) => e);
    assertEquals([wrong.code, wrong instanceof TenantKeyDestroyedError], ["invalid", false]);
    // envelope.open goes strict: a value that is not an envelope is refused.
    const dek = (await provider.unwrapDek(`app/${acme}`, acmeKey.wrapped)).dek;
    await assertRejects(
      () => provider.open(dek, new Uint8Array(), "plain text"),
      Error,
      "not an envelope",
    );
    const unwrapped = await provider.unwrapDek(`app/${acme}`, rewrapped.wrapped);
    assertEquals([unwrapped.dek.length, unwrapped.current], [32, true]);

    // Shred: the tenant's KEK goes, its values read as null, globex is untouched.
    const backup = await mdb.collection(TENANT_KEY_CLASS).find({ tenant: `app/${acme}` }).toArray();
    const r = await fe.shred({ tenantId: acme }, { actor: "master" });
    assertEquals([r.keyring, r.deleted, r.keyringImmediate], ["destroyed", 2, undefined]);
    assertMatch(r.keyringKid, /^[0-9a-f]{16}$/);
    const gone = await db.findOne("VChart", { where: { objectId: a.objectId } });
    assertEquals([gone.ssn, gone.notes, gone.label], [null, null, "a"]);
    assertEquals((await db.findOne("VChart", { where: { objectId: g.objectId } })).ssn, "G-1");

    // A backup of _TenantKey no longer unwraps: "tenant key destroyed (<kid>)", code invalid. The keyring refuses
    // a new key and a blind index too, unless allowRecreate, which Zenith never sends.
    await assertRejects(
      () => provider.unwrapDek(`app/${acme}`, backup[0].wrapped),
      TenantKeyDestroyedError,
    );
    await assertRejects(() => provider.newDek(`app/${acme}`), TenantKeyDestroyedError);
    await assertRejects(
      () => provider.blind(`app/${acme}`, "VChart.ssn", "s:A-1"),
      TenantKeyDestroyedError,
    );
    const keywrap = openPinnedFeature("vault_keywrap", { dir: LIB_DIR });
    try {
      const call = (op: string, args: Doc) =>
        keywrap.callAsync(op, { tenant: `app/${acme}`, keyring, ...args }).catch((e) =>
          e
        ) as Promise<Doc>;
      const err = await call("dek.unwrap", { wrapped: backup[0].wrapped });
      assertEquals([err?.code, err?.message], [
        "invalid",
        `tenant key destroyed (${r.keyringKid})`,
      ]);
      for (
        const [op, args] of [["dek.new", {}], ["blind", {
          field: "VChart.ssn",
          value: "x",
        }]] as const
      ) {
        const e = await call(op, args);
        assertEquals(e?.code, "invalid", op);
        assertMatch(
          e?.message,
          new RegExp(`^tenant key destroyed \\(${r.keyringKid}\\): pass allowRecreate`),
          op,
        );
      }
    } finally {
      keywrap.close();
    }
    // Restoring the backup and dropping the tombstone, as a database restore would: the keyring still refuses.
    await mdb.collection(TENANT_KEY_CLASS).insertMany(backup);
    await mdb.collection("_TenantKeyShred").deleteMany({});
    fe.crypto().keys.close();
    assertEquals((await fe.status()).shredded, []);
    const restored = await db.findOne("VChart", { where: { objectId: a.objectId } });
    assertEquals([restored.ssn, restored.notes], [null, null]);
    assertEquals(await db.find("VChart", { where: { tenantId: acme, ssn: "A-1" } }), []);
    const code = (p: Promise<unknown>) => p.then(() => 0, (e) => e?.code);
    assertEquals(await code(db.insert("VChart", { tenantId: acme, ssn: "A-2" })), 119);
    assertEquals(await code(db.update("VChart", a.objectId, { ssn: "A-3" })), 119);
    assertEquals(await code(fe.rotate({ tenantId: acme })), 119);
    assertEquals(
      await mdb.collection(TENANT_KEY_CLASS).countDocuments({ tenant: `app/${acme}` }),
      backup.length,
      "no new data key",
    );
    assertEquals((await fe.reencryptStep({ className: "VChart" })).done, true);
    // globex goes on; a second shred is harmless.
    await db.insert("VChart", { tenantId: globex, ssn: "G-2" });
    assertEquals((await db.find("VChart", { where: { tenantId: globex, ssn: "G-2" } })).length, 1);
    assertEquals((await fe.shred({ tenantId: acme })).keyring, "destroyed");
  } finally {
    await mdb.dropDatabase().catch(() => {});
    await client.close();
    await Deno.remove(tmp, { recursive: true }).catch(() => {});
  }
}

/** Runs `fn` with console.log and console.warn captured, and these variables unset. */
async function quiet(unset: string[], fn: () => Promise<void>) {
  const out = { log: [] as string[], warn: [] as string[] };
  const { log, warn } = console;
  const saved = unset.map((k) => [k, Deno.env.get(k)] as const);
  for (const k of unset) Deno.env.delete(k);
  console.log = (...a: unknown[]) => void out.log.push(a.join(" "));
  console.warn = (...a: unknown[]) => void out.warn.push(a.join(" "));
  try {
    await fn();
  } finally {
    console.log = log;
    console.warn = warn;
    for (const [k, v] of saved) if (v !== undefined) Deno.env.set(k, v);
  }
  return out;
}

Deno.test({
  name: "fieldEncryption boot checks the keyring with the real vault_keywrap (keyring.check)",
  ignore: !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const probe = openPinnedFeature("vault_keywrap", { dir: LIB_DIR });
    const info = probe.info();
    probe.close();
    const hasCheck = info.operations.some((o) => o.name === "keyring.check");
    const boot = async (libDir: string, keyring: Doc) => {
      const fe = (FieldEncryptionTrait as any).create({ traits: {} })["field-encryption"];
      fe.configure({ appId: "app", production: true, config: { libDir, keyring } });
      let error: Error | null = null;
      // vault_keywrap also looks for a connector in SYNCBIN_KEYRING_DIR and SYNCBIN_LIB_DIR: only libDir counts here.
      const logs = await quiet(
        ["SYNCBIN_KEYRING_DIR", "SYNCBIN_LIB_DIR"],
        () =>
          fe.load().catch((e: Error) => {
            error = e;
          }),
      );
      return { ...logs, error: error as Error | null };
    };
    const tmp = await Deno.makeTempDir({ prefix: "zenith-keyring-check-" });
    try {
      // Each case in its own folder: a copied library is a new load, with no connector cached by an earlier one.
      const libsIn = async (name: string, files: string[]) => {
        const dir = `${tmp}/${name}`;
        await Deno.mkdir(dir);
        for (const f of files) await Deno.copyFile(`${LIB_DIR}/${f}`, `${dir}/${f}`);
        return dir;
      };
      const CORE = ["libzutool_vault_keywrap.so", "libzutool_vault.so"];
      const hashicorp = { provider: "hashicorp", ref: "transit" };

      // local: nothing to load.
      const local = await boot(await libsIn("local", CORE), {
        provider: "local",
        ref: `${tmp}/keyring`,
      });
      assertEquals(local.error, null);
      if (!hasCheck) {
        // An older vault_keywrap (engine-vault before 0.3.2): a warning, and the boot goes on.
        assertMatch(local.warn.join("\n"), /no keyring\.check/);
        return;
      }
      assertEquals(local.warn, []);
      assertEquals(local.log, [
        `[fieldEncryption] keyring checked: provider=local feature=vault_keywrap ` +
        `version=${info.version} path=none (built in)`,
      ]);

      // hashicorp without its connector: refused, with engine-vault's message.
      const none = await boot(await libsIn("none", CORE), hashicorp);
      assertMatch(
        none.error?.message ?? "",
        /the keyring provider `hashicorp` is not installed: keyring_hashicorp is in none of these folders/,
      );
      assertMatch(
        none.error!.message,
        /SYNCBIN_KEYRING_DIR; sensitive fields are never stored in plaintext/,
      );
      // The library without engine-vault's features.json: refused, and the message says why.
      const bare = await boot(
        await libsIn("bare", [...CORE, "libzutool_keyring_hashicorp.so"]),
        hashicorp,
      );
      assertMatch(
        bare.error?.message ?? "",
        /the keyring provider `hashicorp` is not installed: there is libzutool_keyring_hashicorp\.so in .* but no features\.json/,
      );

      // hashicorp with the connector and features.json: checked without touching a key (no Vault needed).
      const dir = await libsIn("full", [
        ...CORE,
        "libzutool_keyring_hashicorp.so",
        "features.json",
      ]);
      const ok = await boot(dir, hashicorp);
      assertEquals(ok.error, null);
      assertEquals(ok.warn, []);
      const pinned = JSON.parse(await Deno.readTextFile(`${dir}/features.json`)).features
        .find((f: Doc) => f.id === "keyring_hashicorp");
      assertEquals(ok.log, [
        `[fieldEncryption] keyring checked: provider=hashicorp feature=keyring_hashicorp ` +
        `version=${pinned.version} path=${dir}/libzutool_keyring_hashicorp.so`,
      ]);
    } finally {
      await Deno.remove(tmp, { recursive: true }).catch(() => {});
    }
  },
});
