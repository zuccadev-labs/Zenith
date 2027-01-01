/**
 * fieldEncryption: sensitive fields sealed at rest by a decorated database adapter, with the test double of
 * engine-vault (tests/unit/_keywrap_double.ts). The REST CRUD, the schema and the piece are the real ones; only the
 * adapter is in memory.
 */
import { assert, assertEquals, assertNotEquals, assertRejects, assertThrows } from "@std/assert";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import {
  FieldEncryptionTrait,
  MIGRATION_SETTLE_MS,
} from "../../src/traits/fieldencryption/field-encryption.trait.ts";
import {
  canonical,
  FieldCrypto,
  isEncrypted,
  KeyRing,
  SETTINGS_CLASS,
  SHRED_CLASS,
  STATE_CLASS,
  TENANT_KEY_CLASS,
} from "../../src/traits/fieldencryption/field-crypto.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";
import {
  BLIND_PURPOSE,
  KEYWRAP_FEATURE,
  REQUIRED_OPERATIONS,
  syncbinKeyWrapProvider,
  TenantKeyDestroyedError,
} from "../../src/traits/fieldencryption/key-wrap-provider.ts";
import { fieldEncryptionBootChecks } from "../../src/traits/fieldencryption/boot.ts";
import { codecFanout, type LiveQueryEvent } from "../../src/traits/realtime/fanout.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { keyWrapDouble, TEST_KEYRING } from "./_keywrap_double.ts";

type Doc = Record<string, any>;

// ─── An in-memory database adapter (database-crud) ────────────────────────────

const get = (o: Doc, path: string): unknown =>
  path.split(".").reduce<any>((x, k) => (x == null ? undefined : x[k]), o);
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a instanceof Date ? a.toISOString() : a ?? null) ===
    JSON.stringify(b instanceof Date ? b.toISOString() : b ?? null);
const isOps = (v: unknown) =>
  !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) &&
  Object.keys(v).length > 0 && Object.keys(v).every((k) => k.startsWith("$"));

function matches(r: Doc, where: Doc = {}): boolean {
  return Object.entries(where).every(([k, c]) => {
    if (k === "$or") return (c as Doc[]).some((w) => matches(r, w));
    if (k === "$and") return (c as Doc[]).every((w) => matches(r, w));
    if (k === "$nor") return !(c as Doc[]).some((w) => matches(r, w));
    const x = get(r, k);
    if (!isOps(c)) return Array.isArray(x) && !Array.isArray(c) ? x.includes(c) : same(x, c);
    return Object.entries(c as Doc).every(([op, v]) => {
      switch (op) {
        case "$eq":
          return same(x, v);
        case "$ne":
          return !same(x, v);
        case "$in":
          return (v as unknown[]).some((y) => same(x, y));
        case "$nin":
          return !(v as unknown[]).some((y) => same(x, y));
        case "$exists":
          return (x !== undefined) === v;
        case "$gt":
          return (x as any) > (v as any);
        case "$regex":
          return new RegExp(String(v)).test(String(x));
        default:
          throw new Error(`memory adapter: ${op}`);
      }
    });
  });
}

function memoryAdapter() {
  const rows: Record<string, Doc[]> = {};
  const indexes: Array<{ c: string; spec: Doc }> = [];
  let seq = 0;
  const t = (c: string) => (rows[c] ??= []);
  const apply = (r: Doc, data: Doc) => {
    for (const [k, v] of Object.entries(structuredClone(data))) {
      if (v && typeof v === "object" && (v as Doc).__op === "Delete") delete r[k];
      else r[k] = v;
    }
  };
  const sort = (list: Doc[], order?: string) => {
    if (!order) return list;
    const keys = order.split(",").map((f) => [f.replace(/^-/, ""), f.startsWith("-") ? -1 : 1]);
    return [...list].sort((a, b) => {
      for (const [k, d] of keys as [string, number][]) {
        const x = get(a, k) as any, y = get(b, k) as any;
        if (x !== y) return (x < y ? -1 : 1) * d;
      }
      return 0;
    });
  };
  return {
    rows,
    indexes,
    find: async (c: string, q: Doc = {}) => {
      const all = sort(t(c).filter((r) => matches(r, q.where)), q.order);
      const skip = q.skip ?? 0;
      return structuredClone(all.slice(skip, q.limit ? skip + q.limit : undefined));
    },
    findOne: async (c: string, q: Doc = {}) =>
      structuredClone(t(c).find((r) => matches(r, q.where)) ?? null),
    insert: async (c: string, data: Doc) => {
      if (data.objectId && t(c).some((r) => r.objectId === data.objectId)) {
        throw Object.assign(new Error("E11000 duplicate key"), { code: 11000 });
      }
      const row = { ...structuredClone(data), objectId: data.objectId ?? `id${++seq}` };
      t(c).push(row);
      return { ...data, objectId: row.objectId };
    },
    update: async (c: string, id: string, data: Doc) => {
      const r = t(c).find((x) => x.objectId === id);
      if (r) apply(r, data);
      return { objectId: id, ...data };
    },
    updateAndRead: async (c: string, id: string, data: Doc) => {
      const r = t(c).find((x) => x.objectId === id);
      if (!r) return null;
      apply(r, data);
      return structuredClone(r);
    },
    updateIf: async (c: string, id: string, cond: Doc, data: Doc) => {
      const r = t(c).find((x) => x.objectId === id && matches(x, cond));
      if (!r) return null;
      apply(r, data);
      return { objectId: id, ...data };
    },
    deleteIf: async (c: string, id: string, cond: Doc) => {
      const i = t(c).findIndex((x) => x.objectId === id && matches(x, cond));
      if (i < 0) return false;
      t(c).splice(i, 1);
      return true;
    },
    delete: async (c: string, id: string) => {
      rows[c] = t(c).filter((x) => x.objectId !== id);
    },
    count: async (c: string, where: Doc = {}) => t(c).filter((r) => matches(r, where)).length,
    distinct: async (c: string, f: string, where: Doc = {}) => [
      ...new Set(t(c).filter((r) => matches(r, where)).map((r) => r[f])),
    ],
    aggregate: async (c: string, _p: Doc[]) => structuredClone(t(c)),
    listClasses: async () => Object.keys(rows),
    createIndex: async (c: string, spec: Doc) => {
      indexes.push({ c, spec });
      return "ix";
    },
    listIndexes: async (c: string) =>
      indexes.filter((i) => i.c === c).map((i) => ({ name: "ix", fields: i.spec, unique: false })),
  };
}

// ─── The real schema, CRUD and piece over it ─────────────────────────────────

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

async function setup(
  opts: { production?: boolean; immediate?: boolean; config?: Doc } = {},
) {
  const raw = memoryAdapter();
  const provider = keyWrapDouble({ immediate: opts.immediate });
  const traits: Doc = {};
  let adapter: Doc = raw;
  traits.db = createDb(() => adapter as never);
  traits.schema = (SchemaManagementTrait as any).create({ traits }).schema;
  const fe = (FieldEncryptionTrait as any).create({ traits })["field-encryption"];
  traits["field-encryption"] = fe;
  fe.configure({
    appId: "app",
    production: opts.production,
    config: { keyring: TEST_KEYRING, ...opts.config },
  });
  fe.useProvider(provider);
  await fe.load();
  adapter = fe.wrapAdapter(raw);
  const seen: Doc = { beforeSave: [], afterSave: [], liveQuery: [] };
  const cloud = {
    runBeforeSave: async (_c: string, r: Doc) =>
      void seen.beforeSave.push(structuredClone(r.object)),
    runAfterSave: async (_c: string, r: Doc) => void seen.afterSave.push(structuredClone(r.object)),
    runBeforeFind: async () => {},
    runAfterFind: async () => {},
    runBeforeDelete: async () => {},
    runAfterDelete: async () => {},
  };
  const liveQuery = { publish: (...a: unknown[]) => void seen.liveQuery.push(a) };
  const crud = (RestCrudTrait as any).create({
    traits: { db: traits.db, schema: traits.schema, cloud, liveQuery },
  }).crud;
  await traits.schema.defineClass("Patient", {
    name: { type: "String" },
    ssn: { type: "String", sensitive: true, searchable: true },
    notes: { type: "String", sensitive: true },
    born: { type: "Date", sensitive: true, searchable: true },
  }, { clp: OPEN });
  return { raw, provider, traits, fe, crud, seen, adapter: () => adapter };
}

const master = { master: true };
const ana = { user: { objectId: "u1", roles: [] } };
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof ZenithError ? e.code : `not a ZenithError: ${e}`;
  }
  return "no error";
};

// ─── Tests ────────────────────────────────────────────────────────────────────

Deno.test("round trip: clients see plaintext, the database holds only sealed values", async () => {
  const { raw, crud, provider } = await setup();
  const born = { __type: "Date", iso: "1990-05-01T00:00:00.000Z" };
  const created = await crud.createObject(
    "Patient",
    { name: "Ana", ssn: "123-45-6789", notes: "allergic to penicillin", born },
    ana,
  );
  assertEquals(created.ssn, "123-45-6789");
  assertEquals(created.notes, "allergic to penicillin");
  assert(!Object.keys(created).some((k) => k.startsWith("_bi_")));

  const stored = raw.rows.Patient[0];
  assert(isEncrypted(stored.ssn) && isEncrypted(stored.notes) && isEncrypted(stored.born));
  assertEquals(stored.ssn.v, 1);
  assert(stored.ssn.ct.startsWith("zseal:v1:"));
  assertEquals(typeof stored._bi_ssn, "string");
  assertEquals(stored._bi_notes, undefined, "notes is not searchable");
  assertEquals(stored.name, "Ana", "fields that are not sensitive stay as they are");
  const dump = JSON.stringify(raw.rows);
  for (const secret of ["123-45-6789", "penicillin", "1990-05-01"]) {
    assert(!dump.includes(secret), `${secret} is not in the database`);
  }
  assert(provider.sealed.some((s) => s.includes("penicillin")), "sealed by the provider");

  const got = await crud.getObject("Patient", created.objectId, {}, ana);
  assertEquals(got.ssn, "123-45-6789");
  assertEquals(got.born, born, "a Date comes back as a Parse Date");
  const list = await crud.listClass("Patient", {}, ana);
  assertEquals(list.results[0].notes, "allergic to penicillin");
  assert(!JSON.stringify(list).includes("_bi_"));
});

Deno.test("an update seals what it writes and answers the whole row open, without the blind index", async () => {
  const { raw, crud } = await setup();
  const made = await crud.createObject(
    "Patient",
    { name: "Ana", ssn: "111-11-1111", notes: "penicillin" },
    ana,
  );
  const updated = await crud.updateObject(
    "Patient",
    made.objectId,
    { ssn: "222-22-2222" },
    ana,
  );
  assertEquals(
    [updated.ssn, updated.notes, updated.name],
    ["222-22-2222", "penicillin", "Ana"],
  );
  assert(!JSON.stringify(updated).includes("_bi_"));
  const dump = JSON.stringify(raw.rows);
  for (const secret of ["111-11-1111", "222-22-2222", "penicillin"]) {
    assert(!dump.includes(secret), `${secret} is not in the database`);
  }
});

Deno.test("triggers and LiveQuery see plaintext, never the blind index", async () => {
  const { crud, seen } = await setup();
  const o = await crud.createObject("Patient", { ssn: "111" }, ana);
  await crud.updateObject("Patient", o.objectId, { ssn: "222" }, ana);
  assertEquals(seen.beforeSave[0].ssn, "111");
  assertEquals(seen.afterSave[0].ssn, "111");
  assertEquals(seen.beforeSave[1].ssn, "222");
  assertEquals(seen.afterSave[1].ssn, "222");
  const [create, update] = seen.liveQuery as unknown[][];
  assertEquals((create[2] as Doc).ssn, "111");
  assertEquals((update[2] as Doc).ssn, "222");
  assertEquals((update[3] as Doc).ssn, "111", "the original too");
  assert(!JSON.stringify(seen).includes("_bi_") && !JSON.stringify(seen).includes("zseal"));
});

Deno.test("AAD binding: a sealed value moved to another row or field does not open", async () => {
  const { raw, crud } = await setup();
  const a = await crud.createObject("Patient", { ssn: "aaa", notes: "note a" }, ana);
  const b = await crud.createObject("Patient", { ssn: "bbb", notes: "note b" }, ana);
  const [ra, rb] = raw.rows.Patient;
  // Another row's value, same field.
  const saved = rb.ssn;
  rb.ssn = structuredClone(ra.ssn);
  assertEquals(await codeOf(crud.getObject("Patient", b.objectId, {}, ana)), 1);
  rb.ssn = saved;
  // Another field's value, same row.
  ra.notes = structuredClone(ra.ssn);
  assertEquals(await codeOf(crud.getObject("Patient", a.objectId, {}, ana)), 1);
  // Another class.
  raw.rows.Other = [{ objectId: a.objectId, ssn: structuredClone(ra.ssn) }];
  await assertRejects(
    () => crud.getObject("Other", a.objectId, {}, master),
    ZenithError,
    "could not be decrypted",
  );
});

Deno.test("a value of one tenant does not open as another's", async () => {
  const { fe } = await setup();
  const fc = fe.crypto();
  const sealed = await fc.encryptValue("app/acme", "Patient", "x1", "ssn", "secret");
  assertEquals(await fc.decryptValue("app/acme", "Patient", "x1", "ssn", sealed), "secret");
  await assertRejects(
    () => fc.decryptValue("app/globex", "Patient", "x1", "ssn", sealed),
    ZenithError,
  );
  assertNotEquals(
    (await fc.encryptValue("app/globex", "Patient", "x1", "ssn", "secret")).kid,
    sealed.kid,
    "each tenant has its own data key",
  );
});

Deno.test("equality on a searchable field goes through the blind index", async () => {
  const { raw, crud } = await setup();
  for (const ssn of ["1", "2", "3"]) await crud.createObject("Patient", { ssn }, ana);
  await crud.createObject("Patient", { name: "no ssn" }, ana);
  const ssns = async (where: Doc) =>
    (await crud.listClass("Patient", { where }, ana)).results.map((r: Doc) => r.ssn ?? "-")
      .sort();
  assertEquals(await ssns({ ssn: "2" }), ["2"]);
  assertEquals(await ssns({ ssn: { $eq: "3" } }), ["3"]);
  assertEquals(await ssns({ ssn: { $in: ["1", "3", "9"] } }), ["1", "3"]);
  assertEquals(await ssns({ ssn: { $ne: "1" } }), ["-", "2", "3"]);
  assertEquals(await ssns({ ssn: { $nin: ["1", "2"] } }), ["-", "3"]);
  assertEquals(await ssns({ ssn: { $exists: false } }), ["-"]);
  assertEquals(await ssns({ $or: [{ ssn: "1" }, { name: "no ssn" }] }), ["-", "1"]);
  const counted = await crud.listClass("Patient", { where: { ssn: "2" }, count: 1, limit: 0 }, ana);
  assertEquals(counted.count, 1);
  // Dates compare by instant, whatever form the query uses.
  await crud.createObject(
    "Patient",
    { born: { __type: "Date", iso: "2000-01-01T00:00:00Z" } },
    ana,
  );
  const byDate = await crud.listClass("Patient", {
    where: { born: { __type: "Date", iso: "2000-01-01T00:00:00.000Z" } },
  }, ana);
  assertEquals(byDate.results.length, 1);
  assert(raw.rows.Patient.every((r) => !("ssn" in r) || isEncrypted(r.ssn)));
});

Deno.test("other operators, sorting and paths on a sensitive field are 102", async () => {
  const { crud } = await setup();
  await crud.createObject("Patient", { ssn: "1", notes: "n" }, ana);
  const list = (q: Doc) => codeOf(crud.listClass("Patient", q, ana));
  assertEquals(await list({ where: { ssn: { $regex: "1" } } }), 102);
  assertEquals(await list({ where: { ssn: { $gt: "0" } } }), 102);
  assertEquals(await list({ where: { notes: "n" } }), 102, "notes is not searchable");
  assertEquals(await list({ order: "ssn" }), 102);
  assertEquals(await list({ order: "-born" }), 102);
  assertEquals(await list({ where: { "notes.x": 1 } }), 102);
  assertEquals(await codeOf(crud.listClass("Patient", { where: { _bi_ssn: "x" } }, master)), 102);
  assertEquals(
    (await crud.listClass("Patient", { where: { notes: { $exists: true } } }, ana))
      .results.length,
    1,
  );
});

Deno.test("writes cannot forge sealed values or blind indexes; operations other than Delete are 111", async () => {
  const { raw, crud, adapter } = await setup();
  const forged = { __type: "Encrypted", v: 1, kid: "k", ct: "zseal:v1:x" };
  assertEquals(await codeOf(crud.createObject("Patient", { other: forged }, master)), 111);
  assertEquals(await codeOf(crud.createObject("Patient", { _bi_ssn: "x" }, master)), 105);
  assertEquals(await codeOf((adapter() as any).insert("Patient", { _bi_ssn: "x" })), 111);
  assertEquals(await codeOf((adapter() as any).update("Patient", "x", { other: forged })), 111);
  const o = await crud.createObject("Patient", { ssn: "1" }, ana);
  assertEquals(
    await codeOf(
      crud.updateObject("Patient", o.objectId, { ssn: { __op: "Increment", amount: 1 } }, ana),
    ),
    111,
  );
  await crud.updateObject("Patient", o.objectId, { ssn: { __op: "Delete" } }, ana);
  assertEquals(raw.rows.Patient[0].ssn, undefined);
  assertEquals(raw.rows.Patient[0]._bi_ssn, undefined, "its blind index goes too");
});

Deno.test("_TenantKey and _FieldEncryptionState never leave the adapter", async () => {
  const { raw, crud, adapter } = await setup();
  await crud.createObject("Patient", { ssn: "1" }, ana);
  assertEquals(raw.rows[TENANT_KEY_CLASS].length, 1);
  const key = raw.rows[TENANT_KEY_CLASS][0];
  assert(key.wrapped.startsWith("zwrap:v2:aes256gcm-wrap:"), "stored wrapped");
  assertEquals(key.dek, undefined, "never the raw key");
  const db = adapter() as any;
  assertEquals(await db.find(TENANT_KEY_CLASS, {}), []);
  assertEquals(await db.findOne(STATE_CLASS, {}), null);
  assertEquals(await db.count(TENANT_KEY_CLASS, {}), 0);
  assert(!(await db.listClasses()).includes(TENANT_KEY_CLASS));
  assertEquals(await codeOf(crud.listClass(TENANT_KEY_CLASS, {}, master)), 119);
  assertEquals(await codeOf(crud.createObject(TENANT_KEY_CLASS, { tenant: "x" }, master)), 119);
  const batch = await crud.batch([{ method: "GET", path: `/classes/${TENANT_KEY_CLASS}` }], master);
  assertEquals(batch[0].error.code, 119);
});

Deno.test("aggregate and distinct cannot read sensitive fields; their output carries none", async () => {
  const { crud, adapter } = await setup();
  await crud.createObject("Patient", { name: "Ana", ssn: "1" }, ana);
  const q = (pipeline: unknown) => crud.aggregate("Patient", { pipeline }, master);
  assertEquals(await codeOf(q([{ $group: { _id: "$ssn" } }])), 102);
  assertEquals(await codeOf(q([{ $match: { notes: "x" } }])), 102);
  assertEquals(await codeOf(crud.aggregate("Patient", { distinct: "ssn" }, master)), 102);
  const out = await q([{ $match: { name: "Ana" } }]);
  assert(!JSON.stringify(out).includes("zseal") && !JSON.stringify(out).includes("_bi_"));
  assertEquals(await (adapter() as any).distinct("Patient", "name"), ["Ana"]);
});

Deno.test("an index on a searchable field goes to its blind index; on another sensitive field it is refused", async () => {
  const { raw, adapter } = await setup();
  await (adapter() as any).createIndex("Patient", { ssn: 1 }, { unique: true });
  assertEquals(raw.indexes.at(-1), { c: "Patient", spec: { _bi_ssn: 1 } });
  // Listed under the field's own name.
  assertEquals((await (adapter() as any).listIndexes("Patient")).at(-1).fields, { ssn: 1 });
  await assertRejects(() => (adapter() as any).createIndex("Patient", { notes: 1 }), ZenithError);
});

Deno.test("rotation: a rotated key-encryption key rewraps the data key; a new data key re-encrypts the data", async () => {
  const { raw, crud, fe, provider } = await setup();
  const o = await crud.createObject("Patient", { ssn: "1", notes: "keep me" }, ana);
  const firstKid = raw.rows.Patient[0].ssn.kid;
  const firstWrap = raw.rows[TENANT_KEY_CLASS][0].wrapped.split(":")[3];

  provider.rotateKek();
  fe.crypto().keys.close(); // forget the unwrapped key, as after its TTL
  assertEquals((await crud.getObject("Patient", o.objectId, {}, ana)).notes, "keep me");
  assertEquals(provider.calls["dek.rewrap"], 1);
  assertNotEquals(
    raw.rows[TENANT_KEY_CLASS][0].wrapped.split(":")[3],
    firstWrap,
    "rewrapped under the new KEK",
  );
  assertEquals((await fe.rewrap()).total, 1);

  const { kid } = await fe.rotate({});
  assertNotEquals(kid, firstKid);
  assertEquals(
    raw.rows.Patient[0].ssn.kid,
    firstKid,
    "old values keep their key until re-encrypted",
  );
  const step = await fe.reencryptStep({ className: "Patient" });
  assertEquals(step.done, true);
  assertEquals(step.written, 2);
  assertEquals(raw.rows.Patient[0].ssn.kid, kid);
  assertEquals(raw.rows.Patient[0].notes.kid, kid);
  const got = await crud.getObject("Patient", o.objectId, {}, ana);
  assertEquals([got.ssn, got.notes], ["1", "keep me"]);
  assertEquals((await crud.listClass("Patient", { where: { ssn: "1" } }, ana)).results.length, 1);
  const status = await fe.status();
  assertEquals(status.keys.map((k: Doc) => k.generation), [1, 2]);
  assert(!JSON.stringify(status).includes("wrapped"), "the status never shows wrapped keys");
});

Deno.test("a populated field becomes sensitive only through the migration, and plaintext is never mixed", async () => {
  const { raw, crud, fe, traits } = await setup();
  await traits.schema.defineClass("Contact", { email: { type: "String" } }, { clp: OPEN });
  for (const email of ["a@pii-sentinel", "b@pii-sentinel", "c@pii-sentinel"]) {
    await crud.createObject("Contact", { email }, ana);
  }
  // Straight through the schema: refused, the values would stay in plaintext.
  assertEquals(
    await codeOf(traits.schema.addColumn("Contact", "email", "String", { sensitive: true })),
    119,
  );

  let step = await fe.encryptStep({
    className: "Contact",
    field: "email",
    searchable: true,
    limit: 2,
  });
  assertEquals([step.done, step.next], [false, 2]);
  // Half migrated: both kinds of rows read and match.
  assertEquals((await crud.listClass("Contact", {}, ana)).results.length, 3);
  assertEquals(
    (await crud.listClass("Contact", { where: { email: "c@pii-sentinel" } }, ana)).results.length,
    1,
  );
  step = await fe.encryptStep({ className: "Contact", field: "email", skip: 2, limit: 2 });
  assertEquals(step.done, false);
  assert(step.waitMs > 0 && step.waitMs <= MIGRATION_SETTLE_MS, "waits for every instance");
  raw.rows[STATE_CLASS][0].since = new Date(Date.now() - MIGRATION_SETTLE_MS - 1).toISOString();
  step = await fe.encryptStep({ className: "Contact", field: "email" });
  assertEquals(step.done, true);
  assert(raw.rows.Contact.every((r) => isEncrypted(r.email) && typeof r._bi_email === "string"));
  assertEquals(raw.rows[STATE_CLASS], []);
  assert(!JSON.stringify(raw.rows.Contact).includes("pii-sentinel"));

  // A plaintext value appearing afterwards is an error, not a silent mix.
  raw.rows.Contact.push({ objectId: "rogue", email: "plain@pii-sentinel" });
  await assertRejects(
    () => crud.getObject("Contact", "rogue", {}, master),
    ZenithError,
    "not encrypted",
  );
  // And the flag cannot be dropped while values exist.
  assertEquals(
    await codeOf(traits.schema.addColumn("Contact", "email", "String", {})),
    119,
  );
  assertEquals(await codeOf(traits.schema.deleteColumn("Contact", "email")), 119);
});

Deno.test("schema options: sensitive and searchable are checked", async () => {
  const { traits } = await setup();
  const define = (fields: Doc, c = "Thing") => codeOf(traits.schema.defineClass(c, fields));
  assertEquals(await define({ a: { type: "String", searchable: true } }), 111);
  assertEquals(await define({ a: { type: "String", sensitive: "yes" } }), 111);
  assertEquals(await define({ a: { type: "Pointer", targetClass: "X", sensitive: true } }), 111);
  assertEquals(await define({ a: { type: "Object", sensitive: true, searchable: true } }), 111);
  assertEquals(await define({ tenantId: { type: "String", sensitive: true } }), 111);
  assertEquals(await define({ _bi_a: { type: "String" } }), 111);
  assertEquals(await define({ a: { type: "Object", sensitive: true } }), "no error");

  // Without the piece, nothing can be declared sensitive.
  const traits2: Doc = { db: createDb(() => memoryAdapter() as never) };
  const schema2 = (SchemaManagementTrait as any).create({ traits: traits2 }).schema;
  assertEquals(
    await codeOf(schema2.defineClass("T", { a: { type: "String", sensitive: true } })),
    119,
  );
});

Deno.test("boot: a sensitive field without the piece stops it", async () => {
  const raw = memoryAdapter();
  raw.rows._SCHEMA = [{
    className: "Patient",
    fields: { ssn: { type: "String", sensitive: true } },
  }];
  const traits: Doc = { db: createDb(() => raw as never) };
  traits.schema = (SchemaManagementTrait as any).create({ traits }).schema;
  await assertRejects(() => fieldEncryptionBootChecks(traits), Error, "Patient.ssn");
});

Deno.test("production refuses the test double; a missing library stops load()", async () => {
  const fe = (FieldEncryptionTrait as any).create({ traits: {} })["field-encryption"];
  fe.configure({ appId: "app", production: true, config: { keyring: TEST_KEYRING } });
  assertThrows(() => fe.useProvider(keyWrapDouble()), Error, "production");
  const empty = await Deno.makeTempDir();
  try {
    fe.configure({
      appId: "app",
      production: true,
      config: { libDir: empty, keyring: TEST_KEYRING },
    });
    await assertRejects(() => fe.load(), Error, "vault_keywrap");
  } finally {
    await Deno.remove(empty, { recursive: true });
  }
});

Deno.test("LiveQuery events crossing replicas carry sealed values", async () => {
  const { fe, crud } = await setup();
  const o = await crud.createObject("Patient", { ssn: "ssn 777-00-1234" }, ana);
  const stored: LiveQueryEvent[] = [];
  let deliver: ((e: LiveQueryEvent) => Promise<void> | void) | undefined;
  const fanout = codecFanout({
    kind: "mongo",
    publish: async (e) => void stored.push(e),
    start: async (on) => void (deliver = on),
    stop: async () => {},
  }, { encode: (e) => fe.sealEvent(e), decode: (e) => fe.openEvent(e) });
  const got: LiveQueryEvent[] = [];
  await fanout.start((e) => void got.push(e));
  await fanout.publish({ op: "create", className: "Patient", object: o });
  assert(isEncrypted(stored[0].object.ssn) && !JSON.stringify(stored).includes("ssn 777-00-1234"));
  await deliver!(stored[0]);
  assertEquals(got[0].object.ssn, "ssn 777-00-1234");
  assert(!("_bi_ssn" in got[0].object));
});

Deno.test("no plaintext, key or sealed text in the logs when a value does not open", async () => {
  const { raw, crud } = await setup();
  const o = await crud.createObject("Patient", { notes: "top secret" }, ana);
  raw.rows.Patient[0].notes.ct = raw.rows.Patient[0].notes.ct.slice(0, -4) + "AAAA";
  const lines: string[] = [];
  const orig = { error: console.error, warn: console.warn, info: console.info, log: console.log };
  for (const k of ["error", "warn", "info", "log"] as const) {
    console[k] = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  }
  try {
    await assertRejects(() => crud.getObject("Patient", o.objectId, {}, ana), ZenithError);
  } finally {
    Object.assign(console, orig);
  }
  const all = lines.join("\n");
  assert(all.includes("Patient.notes"), "says where");
  assert(!all.includes("top secret") && !all.includes("zseal") && !all.includes("v1."));
});

Deno.test("blind index canonical forms", () => {
  assertEquals(canonical("a"), "s:a");
  assertEquals(canonical(2), "n:2");
  assertEquals(canonical(true), "b:true");
  assertEquals(canonical(new Date("2000-01-01T00:00:00Z")), "d:2000-01-01T00:00:00.000Z");
  assertEquals(canonical("2000-01-01T00:00:00Z", "Date"), "d:2000-01-01T00:00:00.000Z");
  assertThrows(() => canonical({ a: 1 }), ZenithError);
});

Deno.test("the syncbin adapter speaks engine-vault 0.3.0's contract", async () => {
  const sent: Array<[string, Doc]> = [];
  const feature = (answers: Record<string, unknown>) => ({
    call: <T>(op: string, args: unknown) => {
      sent.push([op, args as Doc]);
      return answers[op] as T;
    },
    callAsync: <T>(op: string, args: unknown) => {
      sent.push([op, args as Doc]);
      return Promise.resolve(answers[op] as T);
    },
  });
  const dekHex = "01".repeat(32);
  const keyring = { provider: "local", ref: "/var/lib/zenith/keyring" };
  const p = syncbinKeyWrapProvider({
    keywrap: feature({
      "dek.new": { kid: "k1", alg: "aes256gcm-wrap", wrapped: "zwrap:v2:W", dek: dekHex },
      "dek.unwrap": { dek: dekHex, kid: "k1", current: false },
      "dek.rewrap": { wrapped: "zwrap:v2:W2", kid: "k2" },
      "dek.destroy": { destroyed: true, kid: null, immediate: true },
      "blind": { mac: "M" },
    }) as never,
    vault: feature({
      "envelope.seal": "zseal:v1:new",
      "envelope.open": { value: "hi", sealed: true, current: false },
    }) as never,
    keyring,
  });
  const fresh = await p.newDek("app");
  assertEquals([fresh.alg, fresh.dek.length, fresh.dek[0]], ["aes256gcm-wrap", 32, 1]);
  assertEquals((await p.unwrapDek("app", "zwrap:v2:W")).current, false);
  assertEquals(await p.rewrapDek("app", "zwrap:v2:W"), { wrapped: "zwrap:v2:W2", kid: "k2" });
  assertEquals(await p.destroyTenant("app/acme"), { destroyed: true, kid: null, immediate: true });
  assertEquals(await p.blind("app", "Patient.ssn", "s:1"), "M");
  const key = new Uint8Array(32).fill(0xab);
  const aad = new TextEncoder().encode("app|Patient|id|ssn");
  assertEquals(await p.seal(key, aad, new TextEncoder().encode('"hi"')), "zseal:v1:new");
  const opened = await p.open(key, aad, "zseal:v1:old", [new Uint8Array(32).fill(0xcd)]);
  assertEquals(new TextDecoder().decode(opened.value), "hi");
  // Opened with a previous key: sealed again under `key` by the adapter.
  assertEquals([opened.current, opened.sealed], [false, "zseal:v1:new"]);
  const byOp = (op: string) => sent.filter(([o]) => o === op).map(([, a]) => a);
  // Every key operation names the keyring; none carries a master key.
  for (const op of ["dek.new", "dek.unwrap", "dek.rewrap", "dek.destroy", "blind"]) {
    assertEquals(byOp(op)[0].keyring, keyring, op);
    assert(!("key" in byOp(op)[0]) && !("keyPath" in byOp(op)[0]), op);
  }
  assertEquals(byOp("blind")[0], {
    tenant: "app",
    field: "Patient.ssn",
    value: "s:1",
    purpose: BLIND_PURPOSE,
    keyring,
  });
  assertEquals(byOp("dek.new")[0], { tenant: "app", keyring });
  // aad and plaintext as UTF-8 text, keys as 64 hex.
  assertEquals(byOp("envelope.seal")[0], {
    key: "ab".repeat(32),
    aad: "app|Patient|id|ssn",
    plaintext: '"hi"',
  });
  assertEquals(byOp("envelope.open")[0], {
    key: "ab".repeat(32),
    previousKeys: ["cd".repeat(32)],
    aad: "app|Patient|id|ssn",
    sealed: "zseal:v1:old",
    strict: true,
  });
  // Zenith never asks the keyring to give a destroyed tenant a new key.
  for (const [op, args] of sent) assert(!("allowRecreate" in args), op);
  // Defence in depth: an answer of `sealed: false` (a value that is not an envelope) is refused all the same.
  const plain = syncbinKeyWrapProvider({
    keywrap: feature({}) as never,
    vault: feature({ "envelope.open": { value: "x", sealed: false, current: true } }) as never,
    keyring,
  });
  await assertRejects(() => plain.open(key, aad, "x"), Error, "not a sealed value");
  // A malformed data key is refused.
  const short = syncbinKeyWrapProvider({
    keywrap: feature({ "dek.new": { kid: "k", alg: "a", wrapped: "w", dek: "AQID" } }) as never,
    vault: feature({}) as never,
    keyring,
  });
  await assertRejects(() => short.newDek("app"), Error, "malformed dek");
});

// ─── Crypto-shredding ─────────────────────────────────────────────────────────

/** `Chart` is tenant-scoped: each customer's rows are sealed under its own data keys. */
async function tenantSetup(
  opts: { immediate?: boolean; config?: Doc } = {},
) {
  defineSchema("Chart", {}, { tenantScoped: true });
  const t = await setup(opts);
  await t.traits.schema.defineClass("Chart", {
    ssn: { type: "String", sensitive: true, searchable: true },
    notes: { type: "String", sensitive: true },
    label: { type: "String" },
  }, { clp: OPEN });
  const db = t.adapter();
  const a = await db.insert("Chart", {
    tenantId: "acme",
    ssn: "A-1",
    notes: "acme note",
    label: "a",
  });
  const g = await db.insert("Chart", { tenantId: "globex", ssn: "G-1", notes: "globex note" });
  return { ...t, db, a, g };
}

/** What `fn` writes with console.log, as parsed JSON lines. */
async function logged(fn: () => Promise<unknown>): Promise<Doc[]> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    await fn();
  } finally {
    console.log = log;
  }
  return lines.flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch (_e) {
      return [];
    }
  });
}

Deno.test("shred: a tenant's keys go, its sensitive values read as null, and it never gets a key again", async () => {
  const { raw, fe, db, a, g, provider } = await tenantSetup();
  assertEquals((await db.findOne("Chart", { where: { objectId: a.objectId } })).ssn, "A-1");
  const before = JSON.stringify(raw.rows[TENANT_KEY_CLASS]);

  const r = await fe.shred({ tenantId: "acme" }, { actor: "master" });
  assertEquals([r.tenant, r.deleted, r.already, r.keyring], ["app/acme", 1, false, "destroyed"]);
  assertEquals(r.keyringKid?.length, 16, "the tenant's KEK id, never key material");
  assertEquals(raw.rows[TENANT_KEY_CLASS].map((k: Doc) => k.tenant), ["app/globex"]);
  assertEquals(raw.rows[SHRED_CLASS].length, 1);
  assert(before.includes("app/acme"));

  const row = await db.findOne("Chart", { where: { objectId: a.objectId } });
  assertEquals([row.ssn, row.notes, row.label], [null, null, "a"], "erased, not an error");
  assert(!Object.keys(row).some((k) => k.startsWith("_bi_")));
  assertEquals(
    (await db.findOne("Chart", { where: { objectId: g.objectId } })).ssn,
    "G-1",
    "another tenant is untouched",
  );
  // Equality matches nothing of the shredded tenant, even pinned to it.
  assertEquals(await db.find("Chart", { where: { tenantId: "acme", ssn: "A-1" } }), []);
  assertEquals((await db.find("Chart", { where: { tenantId: "globex", ssn: "G-1" } })).length, 1);

  // Writes of a sensitive field are 119, without asking the keyring for a key; others still work.
  const newBefore = provider.calls["dek.new"];
  assertEquals(await codeOf(db.update("Chart", a.objectId, { ssn: "A-2" })), 119);
  assertEquals(await codeOf(db.insert("Chart", { tenantId: "acme", notes: "new" })), 119);
  assertEquals(await codeOf(fe.rotate({ tenantId: "acme" })), 119);
  assertEquals(provider.calls["dek.new"], newBefore, "dek.new is never called for it");
  await db.update("Chart", a.objectId, { label: "b", notes: null });
  assertEquals((await db.findOne("Chart", { where: { objectId: a.objectId } })).label, "b");

  // Re-encryption skips it; a second shred is harmless; the app's own keys cannot be shredded.
  assertEquals((await fe.reencryptStep({ className: "Chart" })).done, true);
  assertEquals((await fe.shred({ tenantId: "acme" })).already, true);
  assertEquals(await codeOf(fe.shred({})), 102);
  assertEquals(await codeOf(fe.shred({ tenantId: "../x" })), 102);

  const status = await fe.status();
  assertEquals(status.shredded.map((s: Doc) => s.tenant), ["app/acme"]);
  assertEquals(await fe.isTenantShredded("acme"), true);
  assertEquals(await fe.isTenantShredded("globex"), false);
  // The tombstone and the settings never leave the adapter.
  assertEquals(await db.find(SHRED_CLASS, {}), []);
  assertEquals(await codeOf(db.delete(SHRED_CLASS, "x")), 119);
  assert(!(await db.listClasses()).includes(SHRED_CLASS));
});

Deno.test("shred: another instance stops using its cached data key within shredCheckMs", async () => {
  const { raw, provider, traits } = await tenantSetup();
  const fields = async (c: string) => (await traits.schema.resolve(c))?.fields;
  const mk = () =>
    new FieldCrypto({ provider, store: raw as never, appId: "app", fields, shredCheckMs: 40 });
  const one = mk(), two = mk();
  const sealed = await two.encryptValue("app/acme", "Chart", "x1", "notes", "cached");
  assertEquals(await two.decryptValue("app/acme", "Chart", "x1", "notes", sealed), "cached");
  await one.keys.shred("app/acme");
  await new Promise((r) => setTimeout(r, 60));
  const row = { objectId: "x1", tenantId: "acme", notes: sealed };
  assertEquals((await two.revealRow("Chart", row, await two.policy("Chart"))).notes, null);
  assertEquals(await codeOf(two.keys.dek(sealed.kid, "app/acme")), 119);
  assertEquals(await codeOf(two.encryptValue("app/acme", "Chart", "x2", "notes", "v")), 119);
  one.close();
  two.close();
});

Deno.test("shred: a key created while the tenant is being shredded is deleted and never used", async () => {
  const { raw, provider, traits } = await tenantSetup();
  const fields = async (c: string) => (await traits.schema.resolve(c))?.fields;
  const other = new FieldCrypto({ provider, store: raw as never, appId: "app", fields });
  let raced = false;
  // The shred lands between this instance's tombstone check and its insert of a new key.
  const racing = {
    ...raw,
    insert: async (c: string, d: Doc) => {
      if (c === TENANT_KEY_CLASS && !raced) {
        raced = true;
        await other.keys.shred(String(d.tenant));
      }
      return await raw.insert(c, d);
    },
  };
  const fc = new FieldCrypto({ provider, store: racing as never, appId: "app", fields });
  assertEquals(await codeOf(fc.encryptValue("app/initech", "Chart", "x", "notes", "v")), 119);
  assert(raced);
  assert(!raw.rows[TENANT_KEY_CLASS].some((k: Doc) => k.tenant === "app/initech"));
  fc.close();
  other.close();
});

Deno.test("shred: after dek.destroy a backup of _TenantKey no longer opens", async () => {
  const { raw, fe, db, a, g, provider } = await tenantSetup();
  const backup = structuredClone(raw.rows[TENANT_KEY_CLASS]);
  const r = await fe.shred({ tenantId: "acme" });
  assertEquals(r.keyring, "destroyed");
  assertEquals(r.keyringImmediate, undefined, "immediate: only a scheduled destroy says so");
  assertEquals(provider.calls["dek.destroy"], 1);
  assertEquals((await fe.status()).keyring, "local");
  // Restore the wrapped keys and drop the tombstone, as a restored backup would.
  raw.rows[TENANT_KEY_CLASS] = backup;
  raw.rows[SHRED_CLASS] = [];
  fe.crypto().keys.close();
  // "tenant key destroyed" from the keyring reads as erased, like a shredded tenant; others still open.
  const row = await db.findOne("Chart", { where: { objectId: a.objectId } });
  assertEquals([row.ssn, row.notes, row.label], [null, null, "a"]);
  assertEquals((await db.findOne("Chart", { where: { objectId: g.objectId } })).ssn, "G-1");
  // The blind key was derived from the destroyed KEK: the keyring refuses `blind`, so nothing matches.
  assertEquals(await db.find("Chart", { where: { tenantId: "acme", ssn: "A-1" } }), []);
  // A second shred retries dek.destroy (idempotent): nothing is left to destroy.
  const again = await fe.shred({ tenantId: "acme" });
  assertEquals([again.keyring, again.keyringKid], ["destroyed", undefined]);
  assertEquals(provider.recreated(), 0);
});

Deno.test("shred: a keyring that only schedules the destroy says so in the answer and the audit", async () => {
  const { fe } = await tenantSetup({ immediate: false });
  const lines = await logged(async () => {
    const r = await fe.shred({ tenantId: "acme" });
    assertEquals([r.keyring, r.keyringImmediate], ["destroyed", false]);
  });
  const line = lines.find((l) => l["event.action"] === "field_encryption.shred");
  assertEquals(line?.["zenith.keyring_immediate"], false);
});

Deno.test("shred: one audit line with who, which tenant and when; never key material", async () => {
  const { raw, fe } = await tenantSetup();
  const wrapped = raw.rows[TENANT_KEY_CLASS].map((k: Doc) => k.wrapped);
  const lines = await logged(() =>
    fe.shred({ tenantId: "acme" }, { actor: "master", clientIp: "127.0.0.1" })
  );
  const line = lines.find((l) => l["event.action"] === "field_encryption.shred");
  assert(line, "audited");
  assertEquals(line["event.dataset"], "zenith.field_encryption");
  assertEquals(line["event.outcome"], "success");
  assertEquals([line["tenant.id"], line["zenith.actor"]], ["acme", "master"]);
  assertEquals([line["zenith.keys_deleted"], line["zenith.keyring"]], [1, "destroyed"]);
  assert(!Number.isNaN(Date.parse(line["@timestamp"])));
  const text = JSON.stringify(lines);
  for (const w of wrapped) assert(!text.includes(w), "no wrapped key in the log");
});

Deno.test("shred: a migration erases what a shredded tenant's rows hold in plaintext instead of hanging", async () => {
  const { raw, fe, traits } = await tenantSetup();
  defineSchema("Visit", {}, { tenantScoped: true });
  await traits.schema.defineClass("Visit", { reason: { type: "String" } }, { clp: OPEN });
  raw.rows.Visit = [
    { objectId: "v1", tenantId: "acme", reason: "acme reason" },
    { objectId: "v2", tenantId: "globex", reason: "globex reason" },
  ];
  await fe.shred({ tenantId: "acme" });
  const realNow = Date.now;
  try {
    let r = await fe.encryptStep({ className: "Visit", field: "reason" });
    Date.now = () => realNow() + MIGRATION_SETTLE_MS + 1000;
    r = await fe.encryptStep({ className: "Visit", field: "reason" });
    assertEquals(r.done, true);
  } finally {
    Date.now = realNow;
  }
  assertEquals(raw.rows.Visit[0].reason, null);
  assert(isEncrypted(raw.rows.Visit[1].reason));
});

// ─── LiveQuery on sensitive fields ────────────────────────────────────────────

Deno.test("LiveQuery: by default a sensitive field answers only what /classes answers", async () => {
  const { fe } = await setup();
  const ok = (where: Doc) => fe.checkLiveQueryWhere("Patient", where);
  const refused = async (where: Doc) => assertEquals(await codeOf(ok(where)), 102);
  for (
    const where of [
      { ssn: "1" },
      { ssn: { $eq: "1" } },
      { ssn: { $in: ["1", "2"] }, name: { $regex: "^A" } },
      { ssn: { $ne: "1" } },
      { ssn: { $nin: ["1"] } },
      { notes: { $exists: true } },
      { notes: null },
      { $or: [{ ssn: "1" }, { born: { $exists: false } }] },
      { name: { $gt: "a" } },
    ]
  ) await ok(where);
  for (
    const where of [
      { ssn: { $regex: "^12" } },
      { ssn: { $gt: "1" } },
      { born: { $lt: { __type: "Date", iso: "2000-01-01T00:00:00Z" } } },
      { notes: "x" }, // not searchable: no equality either
      { notes: { $in: ["x"] } },
      { "notes.a": 1 },
      { _bi_ssn: "x" },
      { $and: [{ $or: [{ ssn: { $regex: "1" } }] }] },
    ]
  ) await refused(where);
  assertEquals(await fe.checkLiveQueryWhere("Other", { x: { $regex: "a" } }), undefined);
});

Deno.test("LiveQuery setting: config gives the first value, a stored one wins, changes are audited", async () => {
  const { raw, fe } = await setup({ config: { liveQueryOnSensitive: "any" } });
  assertEquals(await fe.settings(), { liveQueryOnSensitive: "any", source: "config" });
  await fe.checkLiveQueryWhere("Patient", { ssn: { $regex: "^1" } });

  const lines = await logged(() =>
    fe.changeSettings({ liveQueryOnSensitive: "equality" }, { actor: "master" })
  );
  const line = lines.find((l) => l["event.action"] === "field_encryption.settings.change");
  assertEquals(
    [line?.["zenith.previous"], line?.["zenith.value"], line?.["zenith.actor"]],
    ["any", "equality", "master"],
  );
  const s = await fe.settings();
  assertEquals([s.liveQueryOnSensitive, s.source], ["equality", "stored"]);
  assertEquals(raw.rows[SETTINGS_CLASS].length, 1);
  assertEquals(await codeOf(fe.checkLiveQueryWhere("Patient", { ssn: { $regex: "^1" } })), 102);
  assertEquals(await codeOf(fe.changeSettings({ liveQueryOnSensitive: "some" })), 102);

  // Another instance over the same database (configured with "any") follows the stored value.
  const traits: Doc = {};
  traits.db = createDb(() => raw as never);
  traits.schema = (SchemaManagementTrait as any).create({ traits }).schema;
  const other = (FieldEncryptionTrait as any).create({ traits })["field-encryption"];
  other.configure({
    appId: "app",
    config: { liveQueryOnSensitive: "any", keyring: TEST_KEYRING },
  });
  other.useProvider(keyWrapDouble());
  await other.load();
  other.wrapAdapter(raw);
  assertEquals((await other.settings()).liveQueryOnSensitive, "equality");
  assertThrows(
    () =>
      other.configure({
        appId: "app",
        config: { liveQueryOnSensitive: "range", keyring: TEST_KEYRING },
      }),
    Error,
    "liveQueryOnSensitive",
  );
});

Deno.test("the keyring is required, never carries a master key, and blind refuses |", async () => {
  const feature = {
    call: () => ({}),
    callAsync: () => Promise.resolve({}),
  };
  const make = (keyring: unknown) => () =>
    syncbinKeyWrapProvider({
      keywrap: feature as never,
      vault: feature as never,
      keyring: keyring as never,
    });
  assertThrows(make(undefined), Error, "no keyring");
  assertThrows(make({ provider: "local" }), Error, "keyring.ref");
  assertThrows(make({ ref: "/x" }), Error, "keyring.provider");
  assertThrows(make({ provider: "local", ref: "/x", key: "00".repeat(32) }), Error, "master key");
  assertThrows(make({ provider: "local", ref: "/x", keyPath: "/k" }), Error, "master key");
  // local and hashicorp only; credentials never go in the config.
  make({ provider: "hashicorp", ref: "transit" })();
  assertThrows(make({ provider: "aws", ref: "x" }), Error, "local or hashicorp");
  assertThrows(make({ provider: "Local", ref: "/x" }), Error, "local or hashicorp");
  for (const f of ["token", "address", "namespace", "allowRecreate"]) {
    assertThrows(make({ provider: "hashicorp", ref: "transit", [f]: "x" }), Error, "VAULT_TOKEN");
  }
  assertEquals(REQUIRED_OPERATIONS[KEYWRAP_FEATURE].includes("dek.destroy"), true);

  const fe = (FieldEncryptionTrait as any).create({ traits: {} })["field-encryption"];
  assertThrows(() => fe.configure({ appId: "app" }), Error, "no keyring");
  assertThrows(
    () => fe.configure({ appId: "app", config: { keyring: TEST_KEYRING, key: "00".repeat(32) } }),
    Error,
    "never holds a master key",
  );
  assertThrows(
    () => fe.configure({ appId: "a|b", config: { keyring: TEST_KEYRING } }),
    Error,
    '"|"',
  );

  const p = keyWrapDouble();
  await assertRejects(() => p.blind("app|x", "Patient.ssn", "s:1"), Error, '"|"');
  await assertRejects(() => p.blind("app", "Patient|ssn", "s:1"), Error, '"|"');
  const mac = await p.blind("app", "Patient.ssn", "s:1");
  assertEquals(mac.length, 22);
});

Deno.test("dek.unwrap of a destroyed tenant key is TenantKeyDestroyedError", async () => {
  const p = keyWrapDouble();
  const fresh = await p.newDek("app/acme");
  assertEquals(fresh.wrapped.startsWith(`zwrap:v2:aes256gcm-wrap:${fresh.kid}:`), true);
  assertEquals((await p.unwrapDek("app/acme", fresh.wrapped)).kid, fresh.kid);
  assertEquals((await p.destroyTenant("app/acme")).kid, fresh.kid);
  assert(
    (await p.unwrapDek("app/acme", fresh.wrapped).catch((e) => e)) instanceof
      TenantKeyDestroyedError,
  );
  assert(
    (await p.rewrapDek("app/acme", fresh.wrapped).catch((e) => e)) instanceof
      TenantKeyDestroyedError,
  );
  assertEquals(await p.destroyTenant("app/acme"), { destroyed: true, kid: null, immediate: true });
});

Deno.test("dek.new and blind of a destroyed tenant are TenantKeyDestroyedError; another tenant's key is invalid", async () => {
  const p = keyWrapDouble();
  const fresh = await p.newDek("app/acme");
  // A wrapped key presented under another tenant: code invalid, never read as destroyed.
  const wrong = await p.unwrapDek("app/globex", fresh.wrapped).catch((e) => e);
  assertEquals([wrong.code, wrong instanceof TenantKeyDestroyedError], ["invalid", false]);
  await p.destroyTenant("app/acme");
  assert((await p.newDek("app/acme").catch((e) => e)) instanceof TenantKeyDestroyedError);
  assert(
    (await p.blind("app/acme", "C.f", "s:1").catch((e) => e)) instanceof TenantKeyDestroyedError,
  );
  // Other tenants go on as before; Zenith never sent allowRecreate.
  assertEquals((await p.blind("app/globex", "C.f", "s:1")).length, 22);
  assertEquals(p.recreated(), 0);
});

Deno.test("shred: a restore without the tombstone does not bring the tenant back", async () => {
  const { raw, fe, db, a, g, provider } = await tenantSetup();
  const backup = structuredClone(raw.rows[TENANT_KEY_CLASS]);
  await fe.shred({ tenantId: "acme" });
  // A database restored from before the shred: acme's wrapped keys are back and its tombstone is gone.
  raw.rows[TENANT_KEY_CLASS] = backup;
  raw.rows[SHRED_CLASS] = [];
  fe.crypto().keys.close();
  assertEquals((await fe.status()).shredded, []);
  // Reads are null, equality matches nothing, and globex is untouched.
  const row = await db.findOne("Chart", { where: { objectId: a.objectId } });
  assertEquals([row.ssn, row.notes, row.label], [null, null, "a"]);
  assertEquals(await db.find("Chart", { where: { tenantId: "acme", ssn: "A-1" } }), []);
  assertEquals((await db.find("Chart", { where: { ssn: "G-1" } })).map((r: Doc) => r.objectId), [
    g.objectId,
  ]);
  // The keyring refuses to unwrap the old keys and to issue a new one: a write and a rotation are 119.
  assertEquals(
    await codeOf(db.insert("Chart", { tenantId: "acme", ssn: "A-2", label: "b" })),
    119,
  );
  assertEquals(await codeOf(db.update("Chart", a.objectId, { ssn: "A-3" })), 119);
  assertEquals(await codeOf(fe.rotate({ tenantId: "acme" })), 119);
  assertEquals(
    raw.rows[TENANT_KEY_CLASS].filter((r: Doc) => r.tenant === "app/acme").length,
    backup.filter((r: Doc) => r.tenant === "app/acme").length,
    "no new data key for acme",
  );
  // Re-encryption skips it; globex still writes.
  assertEquals((await fe.reencryptStep({ className: "Chart" })).done, true);
  await db.insert("Chart", { tenantId: "globex", ssn: "G-2" });
  assertEquals(provider.recreated(), 0);
});

/** Runs `fn` with console.log and console.warn captured. */
async function captureLogs(fn: () => Promise<void>): Promise<{ log: string[]; warn: string[] }> {
  const out = { log: [] as string[], warn: [] as string[] };
  const { log, warn } = console;
  console.log = (...a: unknown[]) => void out.log.push(a.join(" "));
  console.warn = (...a: unknown[]) => void out.warn.push(a.join(" "));
  try {
    await fn();
  } finally {
    console.log = log;
    console.warn = warn;
  }
  return out;
}

Deno.test("boot checks the keyring (keyring.check) and logs which connector serves it", async () => {
  const fe = (FieldEncryptionTrait as any).create({ traits: {} })["field-encryption"];
  fe.configure({ appId: "app", config: { keyring: TEST_KEYRING } });
  const p = keyWrapDouble();
  fe.useProvider(p);
  const { log, warn } = await captureLogs(() => fe.load());
  assertEquals(p.calls["keyring.check"], 1);
  assertEquals(warn, []);
  assertEquals(log, [
    "[fieldEncryption] keyring checked: provider=local feature=vault_keywrap version=0.4.0 path=none (built in)",
  ]);
});

Deno.test("boot with a vault_keywrap without keyring.check warns and goes on", async () => {
  const fe = (FieldEncryptionTrait as any).create({ traits: {} })["field-encryption"];
  fe.configure({ appId: "app", config: { keyring: TEST_KEYRING } });
  const p = keyWrapDouble({ keyringCheck: false });
  fe.useProvider(p);
  const { log, warn } = await captureLogs(() => fe.load());
  assertEquals(p.calls["keyring.check"], 1);
  assertEquals(log, []);
  assertEquals(warn.length, 1);
  assert(warn[0].includes("no keyring.check") && warn[0].includes("local keyring"), warn[0]);
  // And it works as before.
  assertEquals((await p.newDek("app")).dek.length, 32);
});

Deno.test("keyring.check: a connector that is not installed stops the boot with engine-vault's message", async () => {
  const notInstalled =
    "the keyring provider `hashicorp` is not installed: keyring_hashicorp is in none of these folders: " +
    "/lib (vault_keywrap's folder)";
  const sent: Doc[] = [];
  const keywrap = {
    call: () => ({}),
    callAsync: (op: string, args: Doc) => {
      sent.push({ op, ...args });
      return Promise.reject(Object.assign(new Error(notInstalled), { code: "bad_args" }));
    },
  };
  const keyring = { provider: "hashicorp", ref: "transit" };
  const p = syncbinKeyWrapProvider({ keywrap: keywrap as never, vault: keywrap as never, keyring });
  const fe = (FieldEncryptionTrait as any).create({ traits: {} })["field-encryption"];
  fe.configure({ appId: "app", config: { keyring } });
  fe.useProvider(p);
  const err = await assertRejects(() => fe.load(), Error);
  assert(err.message.includes(notInstalled), err.message);
  assert(err.message.includes("features.json") && err.message.includes("SYNCBIN_LIB_DIR"));
  // Only the keyring goes: no tenant, no key.
  assertEquals(sent, [{ op: "keyring.check", keyring }]);
});

Deno.test("fieldEncryption: a key in use is not wiped when it leaves the cache", async () => {
  const stored: Record<string, Uint8Array> = {};
  const rows = new Map<string, Doc>();
  const ring = new KeyRing(
    {
      newDek: () => {
        const dek = crypto.getRandomValues(new Uint8Array(32));
        const wrapped = `w${Object.keys(stored).length}`;
        stored[wrapped] = dek.slice();
        return Promise.resolve({ dek, wrapped, kid: "k", alg: "x" });
      },
      unwrapDek: (_t: string, w: string) =>
        Promise.resolve({ dek: stored[w].slice(), current: true }),
    } as any,
    {
      findOne: (_c: string, q: Doc) => Promise.resolve(rows.get(q.where.objectId) ?? null),
      find: (_c: string, q: Doc) =>
        Promise.resolve([...rows.values()].filter((r) => r.tenant === q.where.tenant)),
      insert: (_c: string, d: Doc) => Promise.resolve(void rows.set(d.objectId, d)),
    } as any,
  );
  const fresh = await ring.active("t");
  const cached = await ring.active("t");
  ring.close();
  const loaded = await ring.active("t");
  ring.close();
  for (const { dek } of [fresh, cached, loaded]) assertEquals(dek, stored.w0);
});
