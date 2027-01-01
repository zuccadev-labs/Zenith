/**
 * fieldEncryption against a real MongoDB: the decorated adapter (MongoDB adapter + schema + REST CRUD) stores only
 * sealed values and blind indexes, answers equality through them, migrates a populated field with conditional
 * writes, re-encrypts under a new data key and keeps `_TenantKey` out of reach. engine-vault is the test double
 * (tests/unit/_keywrap_double.ts); field-encryption-engine-vault.test.ts runs the same paths through the real
 * library.
 *
 *   ZENITH_TEST_MONGO_URI=mongodb://127.0.0.1:27999/?directConnection=true
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import {
  FieldEncryptionTrait,
  MIGRATION_SETTLE_MS,
} from "../../src/traits/fieldencryption/field-encryption.trait.ts";
import {
  isEncrypted,
  SETTINGS_CLASS,
  SHRED_CLASS,
  TENANT_KEY_CLASS,
} from "../../src/traits/fieldencryption/field-crypto.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { keyWrapDouble, TEST_KEYRING } from "../unit/_keywrap_double.ts";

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
const master = { master: true };

Deno.test({
  name:
    "fieldEncryption (MongoDB): sealed at rest, equality by blind index, migration and rotation",
  ignore: !URI,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const client = new MongoClient(URI!);
    await client.connect();
    const mdb = client.db(`zenith_fenc_${Date.now()}`);
    try {
      const raw = createMongoAdapter(mdb) as unknown as Doc;
      const traits: Doc = {};
      let adapter: Doc = raw;
      traits.db = createDb(() => adapter as never);
      traits.schema = (SchemaManagementTrait as any).create({ traits }).schema;
      const fe = (FieldEncryptionTrait as any).create({ traits })["field-encryption"];
      traits["field-encryption"] = fe;
      fe.configure({ appId: "app", config: { keyring: TEST_KEYRING } });
      fe.useProvider(keyWrapDouble());
      await fe.load();
      adapter = fe.wrapAdapter(raw as never);
      const noop = async () => {};
      const cloud = {
        runBeforeSave: noop,
        runAfterSave: noop,
        runBeforeFind: noop,
        runAfterFind: noop,
        runBeforeDelete: noop,
        runAfterDelete: noop,
      };
      const crud = (RestCrudTrait as any).create({
        traits: { db: traits.db, schema: traits.schema, cloud },
      }).crud;
      await traits.schema.defineClass("Patient", {
        name: { type: "String" },
        ssn: { type: "String", sensitive: true, searchable: true },
        notes: { type: "Object", sensitive: true },
        born: { type: "Date", sensitive: true },
      }, { clp: OPEN, indexes: { ssn_unique: { ssn: 1 } } });

      // Two first writes at once share one data key.
      const born = { __type: "Date", iso: "1980-02-03T00:00:00.000Z" };
      const [a] = await Promise.all([
        crud.createObject(
          "Patient",
          { name: "A", ssn: "ssn-111-a", notes: { k: "secret-a" }, born },
          master,
        ),
        crud.createObject(
          "Patient",
          { name: "B", ssn: "ssn-222-b", notes: { k: "secret-b" } },
          master,
        ),
      ]);
      assertEquals(await mdb.collection(TENANT_KEY_CLASS).countDocuments(), 1);

      const stored = await mdb.collection("Patient").find({}).toArray();
      const dump = JSON.stringify(stored);
      for (const secret of ["ssn-111-a", "ssn-222-b", "secret-a", "1980-02-03"]) {
        assert(!dump.includes(secret), secret);
      }
      assert(stored.every((d) => isEncrypted(d.ssn) && typeof d._bi_ssn === "string"));
      const indexes = await mdb.collection("Patient").indexes();
      assert(
        indexes.some((i) => i.name === "ssn_unique" && "_bi_ssn" in i.key),
        "index on the blind index",
      );

      const got = await crud.getObject("Patient", a.objectId, {}, master);
      assertEquals([got.ssn, got.notes, got.born], ["ssn-111-a", { k: "secret-a" }, born]);
      const find = async (where: Doc) =>
        (await crud.listClass("Patient", { where }, master)).results.map((r: Doc) => r.name).sort();
      assertEquals(await find({ ssn: "ssn-222-b" }), ["B"]);
      assertEquals(await find({ ssn: { $in: ["ssn-111-a", "ssn-222-b"] } }), ["A", "B"]);
      assertEquals(await find({ ssn: { $ne: "ssn-111-a" } }), ["B"]);
      assertEquals(await find({ born: { $exists: true } }), ["A"]);
      await assertRejects(() => find({ ssn: { $regex: "^1" } }), ZenithError, "encrypted");
      await crud.updateObject("Patient", a.objectId, { ssn: "333" }, master);
      assertEquals(await find({ ssn: "333" }), ["A"]);
      // A path into an encrypted field would leave its value in the clear.
      await assertRejects(
        () => crud.updateObject("Patient", a.objectId, { "notes.k": "clear" }, master),
        ZenithError,
        "encrypted",
      );
      await assertRejects(
        () => traits.db.update("Patient", { objectId: a.objectId }, { "notes.k": "clear" }),
        ZenithError,
        "encrypted",
      );
      await assertRejects(
        () => crud.listClass(TENANT_KEY_CLASS, {}, master),
        ZenithError,
        "is internal",
      );

      // Migration of a populated field, with conditional writes on real documents.
      await traits.schema.defineClass("Contact", {
        email: { type: "String" },
        tags: { type: "Array" },
      }, { clp: OPEN });
      for (let i = 0; i < 5; i++) {
        await crud.createObject(
          "Contact",
          { email: `p${i}@pii-sentinel`, tags: [`t${i}`] },
          master,
        );
      }
      let step = await fe.encryptStep({
        className: "Contact",
        field: "email",
        searchable: true,
        limit: 3,
      });
      while (!step.done && !step.waitMs) {
        step = await fe.encryptStep({
          className: "Contact",
          field: "email",
          skip: step.next,
          limit: 3,
        });
      }
      await mdb.collection("_FieldEncryptionState").updateOne({}, {
        $set: { since: new Date(Date.now() - MIGRATION_SETTLE_MS - 1).toISOString() },
      });
      step = await fe.encryptStep({ className: "Contact", field: "email" });
      assertEquals(step.done, true);
      const tagsStep = await (async () => {
        let s = await fe.encryptStep({ className: "Contact", field: "tags" });
        await mdb.collection("_FieldEncryptionState").updateMany({}, {
          $set: { since: new Date(Date.now() - MIGRATION_SETTLE_MS - 1).toISOString() },
        });
        s = await fe.encryptStep({ className: "Contact", field: "tags" });
        return s;
      })();
      assertEquals(tagsStep.done, true, "arrays migrate with the updatedAt condition");
      const contacts = JSON.stringify(await mdb.collection("Contact").find({}).toArray());
      assert(!contacts.includes("pii-sentinel") && !contacts.includes('"t1"'));
      assertEquals(
        (await crud.listClass("Contact", { where: { email: "p3@pii-sentinel" } }, master))
          .results[0].tags,
        ["t3"],
      );

      // Rotation.
      const { kid } = await fe.rotate({});
      for (const c of ["Patient", "Contact"]) {
        assertEquals((await fe.reencryptStep({ className: c })).done, true);
      }
      const kids = new Set(
        (await mdb.collection("Patient").find({}).toArray()).flatMap((d) =>
          ["ssn", "notes", "born"].filter((f) => d[f]).map((f) => d[f].kid)
        ),
      );
      assertEquals([...kids], [kid]);
      assertEquals(await find({ ssn: "ssn-222-b" }), ["B"]);
    } finally {
      await mdb.dropDatabase().catch(() => {});
      await client.close();
    }
  },
});

Deno.test({
  name: "fieldEncryption (MongoDB): shredding a tenant and the stored LiveQuery setting",
  ignore: !URI,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const client = new MongoClient(URI!);
    await client.connect();
    const mdb = client.db(`zenith_fenc_shred_${Date.now()}`);
    try {
      defineSchema("MChart", {}, { tenantScoped: true });
      const raw = createMongoAdapter(mdb) as unknown as Doc;
      let first = true;
      const boot = async (config: Doc = {}) => {
        const traits: Doc = {};
        let adapter: Doc = raw;
        traits.db = createDb(() => adapter as never);
        traits.schema = (SchemaManagementTrait as any).create({ traits }).schema;
        const fe = (FieldEncryptionTrait as any).create({ traits })["field-encryption"];
        traits["field-encryption"] = fe;
        fe.configure({ appId: "app", config: { keyring: TEST_KEYRING, ...config } });
        fe.useProvider(provider);
        await fe.load();
        adapter = fe.wrapAdapter(raw as never);
        // The second instance reads the class from _SCHEMA, as a replica does.
        if (first) {
          first = false;
          await traits.schema.defineClass("MChart", {
            ssn: { type: "String", sensitive: true, searchable: true },
            label: { type: "String" },
          }, { clp: OPEN });
        }
        return { fe, db: adapter };
      };
      const provider = keyWrapDouble();
      const one = await boot();
      const two = await boot({ liveQueryOnSensitive: "any" });

      const a = await one.db.insert("MChart", { tenantId: "acme", ssn: "A-1", label: "a" });
      await one.db.insert("MChart", { tenantId: "globex", ssn: "G-1" });
      assert(isEncrypted((await mdb.collection("MChart").findOne({ tenantId: "acme" }))?.ssn));
      // The second instance caches acme's key.
      assertEquals(
        (await two.db.findOne("MChart", { where: { objectId: a.objectId } })).ssn,
        "A-1",
      );

      const r = await one.fe.shred({ tenantId: "acme" }, { actor: "master" });
      assertEquals([r.deleted, r.keyring, r.already], [1, "destroyed", false]);
      assertEquals(
        await mdb.collection(TENANT_KEY_CLASS).countDocuments({ tenant: "app/acme" }),
        0,
      );
      assertEquals(await mdb.collection(SHRED_CLASS).countDocuments(), 1);
      assertEquals((await one.fe.shred({ tenantId: "acme" })).already, true, "unique tombstone");
      assertEquals(await mdb.collection(SHRED_CLASS).countDocuments(), 1);

      // The other instance sees it within its tombstone memo (5 s).
      await new Promise((res) => setTimeout(res, 5_100));
      const row = await two.db.findOne("MChart", { where: { objectId: a.objectId } });
      assertEquals([row.ssn, row.label], [null, "a"]);
      await assertRejects(
        () => two.db.update("MChart", a.objectId, { ssn: "A-2" }),
        ZenithError,
        "shredded",
      );
      assertEquals(await two.fe.isTenantShredded("acme"), true);
      assertEquals(
        (await two.db.find("MChart", { where: { tenantId: "globex", ssn: "G-1" } })).length,
        1,
      );

      // The LiveQuery setting: the stored value wins over the second instance's configuration.
      assertEquals((await two.fe.settings()).source, "config");
      await one.fe.changeSettings({ liveQueryOnSensitive: "equality" }, { actor: "master" });
      await one.fe.changeSettings({ liveQueryOnSensitive: "any" }, { actor: "master" });
      await one.fe.changeSettings({ liveQueryOnSensitive: "equality" }, { actor: "master" });
      assertEquals(await mdb.collection(SETTINGS_CLASS).countDocuments(), 1);
      const s = await two.fe.settings();
      assertEquals([s.liveQueryOnSensitive, s.source], ["equality", "stored"]);
    } finally {
      await mdb.dropDatabase().catch(() => {});
      await client.close();
    }
  },
});
