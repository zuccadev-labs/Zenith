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
  isEncrypted,
  STATE_CLASS,
  TENANT_KEY_CLASS,
} from "../../src/traits/fieldencryption/field-crypto.ts";
import {
  BLIND_PURPOSE,
  syncbinKeyWrapProvider,
} from "../../src/traits/fieldencryption/key-wrap-provider.ts";
import { fieldEncryptionBootChecks } from "../../src/traits/fieldencryption/boot.ts";
import { codecFanout, type LiveQueryEvent } from "../../src/traits/realtime/fanout.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { keyWrapDouble } from "./_keywrap_double.ts";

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

async function setup(opts: { production?: boolean } = {}) {
  const raw = memoryAdapter();
  const provider = keyWrapDouble();
  const traits: Doc = {};
  let adapter: Doc = raw;
  traits.db = createDb(() => adapter as never);
  traits.schema = (SchemaManagementTrait as any).create({ traits }).schema;
  const fe = (FieldEncryptionTrait as any).create({ traits })["field-encryption"];
  traits["field-encryption"] = fe;
  fe.configure({ appId: "app", production: opts.production });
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
  assert(key.wrapped.startsWith("v1."), "stored wrapped");
  assertEquals(key.dek, undefined, "never the raw key");
  const db = adapter() as any;
  assertEquals(await db.find(TENANT_KEY_CLASS, {}), []);
  assertEquals(await db.findOne(STATE_CLASS, {}), null);
  assertEquals(await db.count(TENANT_KEY_CLASS, {}), 0);
  assert(!(await db.listClasses()).includes(TENANT_KEY_CLASS));
  assertEquals((await crud.listClass(TENANT_KEY_CLASS, {}, master)).results, []);
  assertEquals(await codeOf(crud.createObject(TENANT_KEY_CLASS, { tenant: "x" }, master)), 119);
  const batch = await crud.batch([{ method: "GET", path: `/classes/${TENANT_KEY_CLASS}` }], master);
  assertEquals(batch[0].success.results, []);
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
  await assertRejects(() => (adapter() as any).createIndex("Patient", { notes: 1 }), ZenithError);
});

Deno.test("rotation: a rotated key-encryption key rewraps the data key; a new data key re-encrypts the data", async () => {
  const { raw, crud, fe, provider } = await setup();
  const o = await crud.createObject("Patient", { ssn: "1", notes: "keep me" }, ana);
  const firstKid = raw.rows.Patient[0].ssn.kid;

  provider.rotateKek();
  fe.crypto().keys.close(); // forget the unwrapped key, as after its TTL
  assertEquals((await crud.getObject("Patient", o.objectId, {}, ana)).notes, "keep me");
  assertEquals(provider.calls["dek.rewrap"], 1);
  assert(raw.rows[TENANT_KEY_CLASS][0].wrapped.startsWith("v2."), "rewrapped under the new KEK");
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
  fe.configure({ appId: "app", production: true });
  assertThrows(() => fe.useProvider(keyWrapDouble()), Error, "production");
  const empty = await Deno.makeTempDir();
  try {
    fe.configure({ appId: "app", production: true, config: { libDir: empty } });
    await assertRejects(() => fe.load(), Error, "vault_keywrap");
  } finally {
    await Deno.remove(empty, { recursive: true });
  }
});

Deno.test("LiveQuery events crossing replicas carry sealed values", async () => {
  const { fe, crud } = await setup();
  const o = await crud.createObject("Patient", { ssn: "777" }, ana);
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
  assert(isEncrypted(stored[0].object.ssn) && !JSON.stringify(stored).includes("777"));
  await deliver!(stored[0]);
  assertEquals(got[0].object.ssn, "777");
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

Deno.test("the syncbin adapter speaks the agreed contract", async () => {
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
  const p = syncbinKeyWrapProvider({
    keywrap: feature({
      "dek.new": { kid: "k1", alg: "x25519-mlkem768", wrapped: "W", dek: "AQID" },
      "dek.unwrap": { dek: "AQID", kid: "k1", current: false },
      "dek.rewrap": { wrapped: "W2", kid: "k2" },
      "blind": { mac: "M" },
    }) as never,
    vault: feature({
      "envelope.seal": "zseal:v1:abc",
      "envelope.open": { value: "aGk", sealed: "zseal:v1:abc", current: true },
    }) as never,
  });
  const fresh = await p.newDek("app");
  assertEquals([fresh.alg, [...fresh.dek]], ["x25519-mlkem768", [1, 2, 3]]);
  assertEquals((await p.unwrapDek("app", "W")).current, false);
  assertEquals(await p.rewrapDek("app", "W"), { wrapped: "W2", kid: "k2" });
  assertEquals(await p.blind("app", "Patient.ssn", "s:1"), "M");
  const key = new Uint8Array([1, 2, 3]);
  assertEquals(await p.seal(key, new Uint8Array([4]), new Uint8Array([104, 105])), "zseal:v1:abc");
  const opened = await p.open(key, new Uint8Array([4]), "zseal:v1:abc", [new Uint8Array([9])]);
  assertEquals(new TextDecoder().decode(opened.value), "hi");
  const byOp = Object.fromEntries(sent);
  assertEquals(byOp["blind"], {
    tenant: "app",
    field: "Patient.ssn",
    value: "s:1",
    purpose: BLIND_PURPOSE,
  });
  assertEquals(byOp["dek.new"], { tenant: "app" });
  assertEquals(byOp["envelope.seal"], { key: "AQID", aad: "BA", plaintext: "aGk" });
  assertEquals(byOp["envelope.open"], {
    key: "AQID",
    previousKeys: ["CQ"],
    aad: "BA",
    sealed: "zseal:v1:abc",
  });
});
