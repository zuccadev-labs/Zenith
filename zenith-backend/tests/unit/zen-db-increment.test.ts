/**
 * Zen.DB.increment: one atomic step in the database (the adapter's `increment`, else `updateIf` with an
 * `Increment`), the class, CLP and write ACL checked as `updateIf` checks them, the stored value returned, 101 for a
 * missing object and LiveQuery told with the whole row.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { ZenAppRegistry, ZenDB, zenithContext } from "../../src/core/cloud.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { CLOSED, queryDb, schemaOf } from "./_query_db.ts";

type Doc = Record<string, any>;
const APP = "zdbinc";
const U1 = { userId: "u1", roles: [] };

/** An adapter over `rows` whose `updateIf` applies `Increment` in one synchronous step (as a database would). */
function memAdapter(rows: Doc[], withIncrement: boolean) {
  const at = (id: string) => rows.find((r) => r.objectId === id);
  const matches = (r: Doc, cond: Doc) => Object.entries(cond).every(([k, v]) => r[k] === v);
  const calls: string[] = [];
  const adapter: Doc = {
    find: () => Promise.resolve([]),
    findOne: (_c: string, q: Doc) =>
      Promise.resolve(structuredClone(at(q.where?.objectId) ?? null)),
    updateIf: async (_c: string, id: string, cond: Doc, data: Doc) => {
      calls.push("updateIf");
      await Promise.resolve(); // yields like a database round trip; the write itself stays one step
      const r = at(id);
      if (!r || !matches(r, cond)) return null;
      for (const [k, v] of Object.entries(data)) {
        r[k] = v?.__op === "Increment" ? (r[k] ?? 0) + v.amount : v;
      }
      return { objectId: id, ...data }; // as MongoDB's: the operation, not the value
    },
  };
  if (withIncrement) {
    adapter.increment = async (_c: string, id: string, cond: Doc, field: string, n: number) => {
      calls.push("increment");
      await Promise.resolve();
      const r = at(id);
      if (!r || !matches(r, cond)) return null;
      r[field] = (r[field] ?? 0) + n;
      return r[field];
    };
  }
  return { adapter, calls };
}

function rig(withIncrement = true) {
  const rows: Doc[] = [
    { objectId: "mine", n: 5, ACL: { u1: { r: true, w: true } } },
    { objectId: "theirs", n: 0, ACL: { u2: { r: true, w: true } } },
    { objectId: "acme1", n: 0, tenantId: "acme" },
  ];
  const { adapter, calls } = memAdapter(rows, withIncrement);
  const published: Array<[string, Doc]> = [];
  const liveQuery = {
    publish: (op: string, _c: string, o: Doc) => {
      published.push([op, o]);
      return Promise.resolve();
    },
  };
  ZenAppRegistry.set(APP, { db: adapter, liveQuery });
  const as = <T>(auth: Doc | undefined, fn: () => Promise<T>) =>
    zenithContext.run({ appId: APP, auth: auth as any }, fn);
  return { rows, calls, published, as, done: () => ZenAppRegistry.delete(APP) };
}

const code = async (p: Promise<unknown>) =>
  (await assertRejects(() => p, ZenithError) as ZenithError).code;

Deno.test("Zen.DB.increment: returns the stored value; the default amount is 1, negative subtracts", async () => {
  for (const withIncrement of [true, false]) {
    const r = rig(withIncrement);
    try {
      assertEquals(await r.as(U1, () => ZenDB.increment("Counter", "mine", "n")), 6);
      assertEquals(await r.as(U1, () => ZenDB.increment("Counter", "mine", "n", -3)), 3);
      assertEquals(await r.as(U1, () => ZenDB.increment("Counter", "mine", "fresh", 2)), 2);
      assertEquals(r.calls[0], withIncrement ? "increment" : "updateIf");
      await new Promise((res) => setTimeout(res, 0));
      assertEquals(r.published.length, 3);
      assertEquals(r.published[2][0], "update");
      assertEquals(r.published[2][1].fresh, 2, "LiveQuery gets the whole row after the write");
    } finally {
      r.done();
    }
  }
});

Deno.test("Zen.DB.increment: concurrent increments lose nothing and never answer the same value", async () => {
  for (const withIncrement of [true, false]) {
    const r = rig(withIncrement);
    try {
      const values = await r.as(
        undefined,
        () =>
          Promise.all(
            Array.from(
              { length: 50 },
              () => ZenDB.increment("Counter", "mine", "n", 1, { useMasterKey: true }),
            ),
          ),
      );
      assertEquals(r.rows[0].n, 55);
      if (withIncrement) assertEquals(new Set(values).size, 50, "each caller sees its own value");
    } finally {
      r.done();
    }
  }
});

Deno.test("Zen.DB.increment: the write ACL, a missing object and the customer's rows", async () => {
  const r = rig();
  try {
    await assertRejects(() => r.as(U1, () => ZenDB.increment("Counter", "theirs", "n")));
    assertEquals(r.rows[1].n, 0, "nothing written without write permission");
    assertEquals(
      await r.as(U1, () => ZenDB.increment("Counter", "theirs", "n", 1, { useMasterKey: true })),
      1,
    );
    assertEquals(await code(r.as(U1, () => ZenDB.increment("Counter", "nope", "n"))), 101);
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB.increment: refuses server-owned fields, bad names and non-finite amounts", async () => {
  const r = rig();
  try {
    for (const f of ["objectId", "createdAt", "updatedAt", "ACL", "tenantId", "a.b", "$inc", ""]) {
      assertEquals(await code(r.as(U1, () => ZenDB.increment("Counter", "mine", f))), 105, f);
    }
    for (const n of [NaN, Infinity, "2" as unknown as number]) {
      assertEquals(await code(r.as(U1, () => ZenDB.increment("Counter", "mine", "n", n))), 107);
    }
    assertEquals(r.rows[0].n, 5);
    assertEquals(r.calls.length, 0, "nothing reached the database");
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB.increment: checks the class and its CLP as update does (119)", async () => {
  const db: any = queryDb({ Closed: [{ objectId: "c1", n: 1 }] });
  const schema = schemaOf({ Closed: { fields: {}, clp: CLOSED } });
  const cloud = (CloudCodeTrait as any).create({ traits: {} }).cloud;
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  const { adapter } = memAdapter([{ objectId: "c1", n: 1 }], true);
  ZenAppRegistry.set(APP, { db: adapter, crud });
  try {
    const run = <T>(fn: () => Promise<T>) => zenithContext.run({ appId: APP, auth: U1 as any }, fn);
    assertEquals(await code(run(() => ZenDB.increment("Closed", "c1", "n"))), 119);
    assertEquals(
      await run(() => ZenDB.increment("Closed", "c1", "n", 1, { useMasterKey: true })),
      2,
      "the server skips the CLP",
    );
    assert(true);
  } finally {
    ZenAppRegistry.delete(APP);
  }
});
