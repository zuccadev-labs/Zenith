/**
 * Zen.DB writes through the app's CRUD (rest/crud.trait.ts), as /classes writes: the default ACL, the class and its
 * CLP, beforeSave/afterSave and the delete triggers, LiveQuery, as the request's user or, with useMasterKey, as the
 * server. A trigger that writes what it guards does not run itself again.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { ZenAppRegistry, ZenDB, zenithContext } from "../../src/core/cloud.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { CLOSED, queryDb, schemaOf } from "./_query_db.ts";

type Doc = Record<string, any>;
const APP = "zdbpipe";
const U1 = { userId: "u1", roles: [] };
const SERVER = { useMasterKey: true, targetAppId: APP };
const OPEN = {
  find: { "*": true },
  get: { "*": true },
  create: { "*": true },
  addField: { "*": true },
};

function rig(seed: Record<string, Doc[]> = {}) {
  const db: any = queryDb(seed);
  const schema = schemaOf({
    Note: { fields: {}, clp: { ...OPEN, update: { "*": true }, delete: { "*": true } } },
    Closed: { fields: {}, clp: CLOSED },
    Loop: { fields: {} },
  });
  const cloud = (CloudCodeTrait as any).create({ traits: {} }).cloud;
  const published: Array<[string, string, Doc]> = [];
  const liveQuery = {
    publish: (op: string, c: string, o: Doc) => {
      published.push([op, c, o]);
      return Promise.resolve();
    },
  };
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud, liveQuery } });
  // Zen.DB reads through the adapter (find/findOne with `{ where }`); its writes go through the CRUD.
  const adapter = {
    find: (c: string, q: Doc) => db.find(c, q.where ?? {}, q),
    findOne: (c: string, q: Doc) => db.findOne(c, q.where ?? {}),
  };
  ZenAppRegistry.set(APP, { db: adapter, crud, liveQuery });
  const as = <T>(auth: Doc | undefined, fn: () => Promise<T>, extra: Doc = {}) =>
    zenithContext.run({ appId: APP, auth: auth as any, ...extra }, fn);
  return { db, cloud, published, as, done: () => ZenAppRegistry.delete(APP) };
}

const code = async (p: Promise<unknown>) =>
  (await assertRejects(() => p, ZenithError) as ZenithError).code;

Deno.test("Zen.DB.insert as the request's user: default ACL, beforeSave and afterSave once, LiveQuery", async () => {
  const r = rig();
  const seen: string[] = [];
  r.cloud.beforeSave("Note", (req: Doc) => {
    seen.push(`before:${req.user?.objectId}:${req.master}`);
    req.object.slug = String(req.object.title).toLowerCase();
  });
  r.cloud.afterSave("Note", (req: Doc) => void seen.push(`after:${req.object.objectId}`));
  try {
    const created = await r.as(U1, () => ZenDB.insert("Note", { title: "Hi" }));
    assertEquals(created.ACL, { u1: { r: true, w: true } }, "the creator alone, as /classes");
    assertEquals(created.slug, "hi", "what beforeSave changed is stored");
    assertEquals(seen, ["before:u1:false", `after:${created.objectId}`]);
    assertEquals(r.published.map(([op, c]) => `${op}:${c}`), ["create:Note"]);
    assertEquals(r.db.rows.Note[0].ACL, { u1: { r: true, w: true } });

    // An ACL in the Parse shape is stored as the readers check it.
    const shared = await r.as(
      U1,
      () => ZenDB.insert("Note", { title: "S", ACL: { "*": { read: true }, u1: { write: true } } }),
    );
    assertEquals(shared.ACL, { "*": { r: true }, u1: { w: true } });
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB.insert without the master key: the class and its CLP decide (119), no session needs an ACL (123)", async () => {
  const r = rig();
  try {
    assertEquals(await code(r.as(U1, () => ZenDB.insert("Closed", { a: 1 }))), 119);
    assertEquals(await code(r.as(U1, () => ZenDB.insert("Undeclared", { a: 1 }))), 119);
    assertEquals(await code(r.as(U1, () => ZenDB.insert("_Role", { name: "x" }))), 119);
    // Anonymous Cloud Code (a public function): the CLP lets `*` create, but there is no one to own the object.
    assertEquals(await code(r.as(undefined, () => ZenDB.insert("Note", { a: 1 }))), 123);
    const pub = await r.as(
      undefined,
      () => ZenDB.insert("Note", { a: 1, ACL: { "*": { r: true } } }),
    );
    assertEquals(pub.ACL, { "*": { r: true } });
    assertEquals(r.db.rows.Closed, undefined, "nothing was written");
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB with useMasterKey (or outside a request): no CLP or default ACL, the triggers still run", async () => {
  const r = rig();
  const seen: string[] = [];
  r.cloud.beforeSave("Closed", (req: Doc) => void seen.push(`before:${req.master}`));
  r.cloud.afterSave("Closed", () => void seen.push("after"));
  try {
    const a = await r.as(U1, () => ZenDB.insert("Closed", { a: 1 }, { useMasterKey: true }));
    assertEquals(a.ACL, undefined, "the server's objects get no default ACL, as on /classes");
    assertEquals(seen, ["before:true", "after"]);
    // A job, a timer: no request context, the server.
    await ZenDB.insert("Closed", { a: 2 }, { targetAppId: APP });
    assertEquals(seen.length, 4);
    // triggers: false is the server's opt-out (the write as Zen.DB did it before), never a user's.
    await r.as(U1, () => ZenDB.insert("Closed", { a: 3 }, { useMasterKey: true, triggers: false }));
    assertEquals(seen.length, 4);
    assertEquals(
      await code(r.as(U1, () => ZenDB.insert("Note", { a: 4 }, { triggers: false }))),
      119,
    );
    assertEquals(r.db.rows.Closed.length, 3);
    // Cloud Code may date what it imports; a client's createdAt is never kept.
    const old = "2020-01-01T00:00:00.000Z";
    const imported = await ZenDB.insert("Closed", { a: 5, createdAt: old }, { targetAppId: APP });
    assertEquals(imported.createdAt, old);
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB.insert keeps an objectId the server chose; a user cannot choose one", async () => {
  const r = rig();
  try {
    const a = await r.as(
      U1,
      () => ZenDB.insert("Closed", { objectId: "card-0001", a: 1 }, { useMasterKey: true }),
    );
    assertEquals(a.objectId, "card-0001");
    const b = await ZenDB.insert("Closed", { objectId: "Job42", a: 2 }, {
      targetAppId: APP,
      triggers: false,
    });
    assertEquals(b.objectId, "Job42");
    assertEquals(r.db.rows.Closed.map((x: Doc) => x.objectId), ["card-0001", "Job42"]);
    // A user's Cloud Code is refused, not silently given another id.
    assertEquals(
      await code(r.as(U1, () => ZenDB.insert("Note", { objectId: "mine1", a: 3 }))),
      119,
    );
    for (const bad of ["", "has space", "x".repeat(65), 42]) {
      assertEquals(
        await code(ZenDB.insert("Closed", { objectId: bad, a: 4 }, { targetAppId: APP })),
        111,
      );
    }
    assertEquals(r.db.rows.Closed.length, 2);
  } finally {
    r.done();
  }
});

Deno.test("Zen.DB.update and delete: CLP, the object's ACL (101) and the save and delete triggers", async () => {
  const r = rig({
    Note: [
      { objectId: "mine", title: "a", ACL: { u1: { r: true, w: true } } },
      { objectId: "theirs", title: "b", ACL: { u2: { r: true, w: true } } },
    ],
    Closed: [{ objectId: "c1", title: "c" }],
  });
  const seen: string[] = [];
  r.cloud.beforeSave("Note", (req: Doc) => void seen.push(`beforeSave:${req.original?.title}`));
  r.cloud.afterSave("Note", (req: Doc) => void seen.push(`afterSave:${req.object.title}`));
  r.cloud.beforeDelete("Note", (req: Doc) => void seen.push(`beforeDelete:${req.object.objectId}`));
  r.cloud.afterDelete("Note", (req: Doc) => void seen.push(`afterDelete:${req.object.objectId}`));
  try {
    const up = await r.as(U1, () => ZenDB.update("Note", "mine", { title: "a2" }));
    assertEquals(up.title, "a2");
    assertEquals(await code(r.as(U1, () => ZenDB.update("Note", "theirs", { title: "x" }))), 101);
    assertEquals(await code(r.as(U1, () => ZenDB.update("Closed", "c1", { title: "x" }))), 119);
    assertEquals(await code(r.as(U1, () => ZenDB.delete("Note", "theirs"))), 101);
    assertEquals(
      await code(r.as(U1, () => ZenDB.updateIf("Closed", "c1", {}, { title: "x" }))),
      119,
      "updateIf checks the CLP too",
    );
    await r.as(U1, () => ZenDB.delete("Note", "mine"));
    assertEquals(seen, [
      "beforeSave:a",
      "afterSave:a2",
      "beforeDelete:mine",
      "afterDelete:mine",
    ]);
    // The master key removes an ACL (the object becomes public) and deletes what is not its own.
    await r.as(
      U1,
      () => ZenDB.update("Note", "theirs", { ACL: { __op: "Delete" } }, { useMasterKey: true }),
    );
    assertEquals(r.db.rows.Note.find((x: Doc) => x.objectId === "theirs").ACL, undefined);
    await r.as(U1, () => ZenDB.delete("Closed", "c1", { useMasterKey: true }));
    assertEquals(r.db.rows.Closed, []);
    assertEquals(r.published.map(([op]) => op), ["update", "delete", "update", "delete"]);
  } finally {
    r.done();
  }
});

Deno.test("a trigger that writes its own class or object does not run itself again", async () => {
  const r = rig();
  let before = 0, after = 0, beforeDelete = 0;
  r.cloud.beforeSave("Loop", async (req: Doc) => {
    before++;
    // A beforeSave that records a copy in its own class.
    if (!req.object.copy) await ZenDB.insert("Loop", { copy: true }, SERVER);
  });
  r.cloud.afterSave("Loop", async (req: Doc) => {
    after++;
    // An afterSave that saves the object it guards: without the guard, every save would start another.
    await ZenDB.update("Loop", req.object.objectId, { seen: true }, SERVER);
  });
  r.cloud.beforeDelete("Loop", async (req: Doc) => {
    beforeDelete++;
    // A cascade over its own class: the other object's triggers run; its own delete does not start again.
    const others = await ZenDB.find("Loop", { where: { copy: true } }, SERVER);
    for (const o of others) {
      if (o.objectId !== req.object.objectId) {
        await ZenDB.delete("Loop", o.objectId, SERVER);
      }
    }
  });
  try {
    const first = await ZenDB.insert("Loop", { title: "x" }, { targetAppId: APP });
    assertEquals([before, after], [1, 1], "each trigger ran once for the outer write");
    assertEquals(r.db.rows.Loop.length, 2, "the copy the trigger made was stored");
    assert(r.db.rows.Loop.find((x: Doc) => x.objectId === first.objectId).seen);
    await ZenDB.delete("Loop", first.objectId, { targetAppId: APP });
    assertEquals(beforeDelete, 2, "the cascaded delete ran its own beforeDelete");
    assertEquals(r.db.rows.Loop, []);
  } finally {
    r.done();
  }
});
