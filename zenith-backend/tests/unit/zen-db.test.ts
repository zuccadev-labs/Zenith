/**
 * Zen.DB (Cloud Code): resolves the app's adapter from ZenAppRegistry, filters reads and checks writes with the
 * object ACL as /classes does, and tells LiveQuery about its writes.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { ZenAppRegistry, ZenDB, zenithContext } from "../../src/core/cloud.ts";
import { ZenithError } from "../../src/core/errors.ts";

type Doc = Record<string, any>;

function rig() {
  const rows: Doc[] = [
    { objectId: "mine", title: "a", ACL: { u1: { r: true, w: true } } },
    { objectId: "theirs", title: "b", ACL: { u2: { r: true, w: true } } },
    { objectId: "shared", title: "c", ACL: { "*": { r: true }, "role:editors": { w: true } } },
  ];
  const queries: Doc[] = [];
  const published: Array<[string, string, Doc, Doc | undefined]> = [];
  const writes: Doc[] = [];
  const adapter: Doc = {
    find: (c: string, q: Doc) => {
      // _Role and its _Join collections: the user's roles, resolved before a read.
      if (c !== "_Role" && !c.startsWith("_Join:")) queries.push(q);
      return Promise.resolve([]);
    },
    findOne: (_c: string, q: Doc) =>
      Promise.resolve(structuredClone(rows.find((r) => r.objectId === q.where?.objectId) ?? null)),
    insert: (_c: string, d: Doc) => Promise.resolve({ objectId: "new", ...d }),
    update: (_c: string, id: string, d: Doc) => {
      const row = rows.find((r) => r.objectId === id)!;
      Object.assign(row, d);
      return Promise.resolve(structuredClone(row));
    },
    delete: (_c: string, id: string) => {
      rows.splice(rows.findIndex((r) => r.objectId === id), 1);
      return Promise.resolve();
    },
  };
  const liveQuery = {
    publish: (op: string, c: string, o: Doc, p?: Doc) => {
      published.push([op, c, o, p]);
      return Promise.resolve();
    },
  };
  ZenAppRegistry.set("zdb", { db: adapter, liveQuery });
  const as = <T>(auth: Doc | undefined, fn: () => Promise<T>) =>
    zenithContext.run({ appId: "zdb", auth: auth as any }, fn);
  return { queries, published, writes, adapter, as, done: () => ZenAppRegistry.delete("zdb") };
}

const U1 = { userId: "u1", roles: [] };
const U2_EDITOR = { userId: "u2", roles: ["editors"] };

Deno.test("Zen.DB: reads carry the object ACL, also without a where", async () => {
  const r = rig();
  try {
    await r.as(U1, () => ZenDB.find("Note", {}));
    const where = r.queries[0].where;
    assertEquals(where.$or, [{ ACL: { $exists: false } }, { "ACL.*.r": true }, {
      "ACL.u1.r": true,
    }]);
    await r.as(undefined, () => ZenDB.find("Note", { where: { title: "a" } }));
    assertEquals(r.queries[1].where, {
      title: "a",
      $or: [{ ACL: { $exists: false } }, { "ACL.*.r": true }],
    });
    await r.as(U1, () => ZenDB.find("Note", { where: { title: "a" } }, { useMasterKey: true }));
    assertEquals(r.queries[2].where, { title: "a" }, "the master key reads everything");
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB: writes need the ACL's write permission (user or role)", async () => {
  const r = rig();
  try {
    await r.as(U1, () => ZenDB.update("Note", "mine", { title: "a2" }));
    await assertRejects(() => r.as(U1, () => ZenDB.update("Note", "theirs", { title: "x" })));
    await assertRejects(() => r.as(U1, () => ZenDB.delete("Note", "shared")));
    await assertRejects(() => r.as(undefined, () => ZenDB.update("Note", "mine", { title: "x" })));
    await r.as(U2_EDITOR, () => ZenDB.update("Note", "shared", { title: "c2" }));
    await r.as(U1, () => ZenDB.update("Note", "theirs", { title: "b2" }, { useMasterKey: true }));
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB: inserts, updates and deletes reach LiveQuery with the object before the write", async () => {
  const r = rig();
  try {
    await r.as(U1, () => ZenDB.insert("Note", { title: "n" }));
    await r.as(U1, () => ZenDB.update("Note", "mine", { title: "a2" }));
    await r.as(U1, () => ZenDB.delete("Note", "mine"));
    await new Promise((res) => setTimeout(res, 0));
    assertEquals(r.published.map(([op]) => op), ["create", "update", "delete"]);
    assertEquals(r.published[0][2].title, "n");
    assertEquals(r.published[1][2].title, "a2");
    assertEquals(r.published[1][3]!.title, "a", "update carries the original");
    assertEquals(r.published[2][2].objectId, "mine");
    assert(r.published.every(([, c]) => c === "Note"));
  } finally {
    r.done();
  }
});

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

Deno.test("Zen.DB: insert sets createdAt and updatedAt as ISO strings, as the CRUD does", async () => {
  const r = rig();
  try {
    const created = await r.as(U1, () => ZenDB.insert("Note", { title: "n" }));
    assert(ISO.test(created.createdAt), created.createdAt);
    assertEquals(created.updatedAt, created.createdAt);
    const imported = await r.as(
      U1,
      () => ZenDB.insert("Note", { title: "old", createdAt: "2020-01-01T00:00:00.000Z" }),
    );
    assertEquals(imported.createdAt, "2020-01-01T00:00:00.000Z", "a given createdAt is kept");
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB: update and updateIf set updatedAt and never overwrite createdAt", async () => {
  const r = rig();
  try {
    const updated = await r.as(
      U1,
      () => ZenDB.update("Note", "mine", { title: "a2", createdAt: "1999-01-01T00:00:00.000Z" }),
    );
    assert(ISO.test(updated.updatedAt), updated.updatedAt);
    assertEquals(updated.createdAt, undefined, "createdAt is not written");
    r.adapter.updateIf = (_c: string, _id: string, _cond: Doc, d: Doc) => {
      r.writes.push(d);
      return Promise.resolve({ objectId: "mine", ...d });
    };
    await r.as(U1, () => ZenDB.updateIf("Note", "mine", {}, { createdAt: "x", n: undefined }));
    assertEquals(Object.keys(r.writes[0]), ["updatedAt"]);
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB: undefined fields are dropped, at the top level and in nested objects", async () => {
  const r = rig();
  try {
    const created = await r.as(U1, () =>
      ZenDB.insert("Note", {
        title: "n",
        gone: undefined,
        meta: { a: 1, b: undefined, deep: { c: undefined, d: null } },
        list: [{ x: undefined, y: 2 }],
        when: new Date(0),
      }));
    assert(!("gone" in created));
    assertEquals(created.meta, { a: 1, deep: { d: null } }, "null stays: only undefined goes");
    assertEquals(created.list, [{ y: 2 }]);
    assert(created.when instanceof Date, "a Date is not a plain object");
    const updated = await r.as(
      U1,
      () => ZenDB.update("Note", "mine", { title: undefined, note: "x" }),
    );
    assertEquals(updated.title, "a", "an undefined field leaves the stored value alone");
    assertEquals(updated.note, "x");
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB: a read whose query is a bare filter fails instead of matching every row", async () => {
  const r = rig();
  try {
    for (const read of [ZenDB.find, ZenDB.findOne]) {
      const e = await assertRejects(
        () => r.as(U1, () => read("_License", { tenantId: "acme", app: "memory" })),
        ZenithError,
      );
      assertEquals(e.code, 102);
      assert(e.message.includes("tenantId, app") && e.message.includes("where"), e.message);
      await assertRejects(() => r.as(U1, () => read("Note", null as any)), ZenithError);
      await assertRejects(() => r.as(U1, () => read("Note", { where: "x" } as any)), ZenithError);
    }
    assertEquals(r.queries.length, 0, "nothing reached the database");
    await r.as(U1, () =>
      ZenDB.find("Note", {
        where: { tenantId: "acme" },
        limit: 10,
        skip: 0,
        order: "-createdAt",
        keys: ["title"],
        include: ["owner"],
        count: true,
      }));
    await r.as(U1, () => ZenDB.find("Note", {}));
    assertEquals(r.queries.length, 2);
    // findOne reaches the adapter's findOne (not recorded in `queries`): it just must not throw.
    await r.as(U1, () => ZenDB.findOne("Note", { where: { title: "a" } }));
  } finally {
    r.done();
  }
});
