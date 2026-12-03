/**
 * Zen.DB (Cloud Code): resolves the app's adapter from ZenAppRegistry, filters reads and checks writes with the
 * object ACL as /classes does, and tells LiveQuery about its writes.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { ZenAppRegistry, ZenDB, zenithContext } from "../../src/core/cloud.ts";

type Doc = Record<string, any>;

function rig() {
  const rows: Doc[] = [
    { objectId: "mine", title: "a", ACL: { u1: { r: true, w: true } } },
    { objectId: "theirs", title: "b", ACL: { u2: { r: true, w: true } } },
    { objectId: "shared", title: "c", ACL: { "*": { r: true }, "role:editors": { w: true } } },
  ];
  const queries: Doc[] = [];
  const published: Array<[string, string, Doc, Doc | undefined]> = [];
  const adapter = {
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
  return { queries, published, as, done: () => ZenAppRegistry.delete("zdb") };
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
