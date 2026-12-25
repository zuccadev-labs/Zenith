/**
 * Pointer permissions of a CLP (`readUserFields`, `writeUserFields`, `pointerFields`), as Parse Server applies them:
 * an operation the CLP does not grant by itself reaches only the objects whose pointer names the caller. In find,
 * get, count, include, subqueries, relations, update, delete, addField, /batch, GraphQL, LiveQuery and Zen.DB.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { GraphQLTrait } from "../../src/traits/graphql/graphql.trait.ts";
import {
  type Caller,
  clpAllows,
  type ClpOp,
  clpRowAllows,
  isImplicitDefaultClp,
} from "../../src/traits/rest/crud.guard.ts";
import { validateClpFields } from "../../src/traits/rest/protected-fields.ts";
import { canReadRecord } from "../../src/traits/rest/record-access.ts";
import { createLiveQueryServer } from "../../src/traits/realtime/livequery.ts";
import { ZenAppRegistry, ZenDB, zenithContext } from "../../src/core/cloud.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { anon, keyOnly, master, routerFor, user } from "./_route_harness.ts";
import { cloudStub, queryDb, schemaOf } from "./_query_db.ts";
import { serve, wsClient } from "../integration/_ws.ts";

type Doc = Record<string, any>;

const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });
const u = (id: string) => ptr("_User", id);
const PUBLIC = { "*": { r: true, w: true } };
const FIELDS = {
  title: { type: "String" },
  owner: { type: "Pointer", targetClass: "_User" },
  team: { type: "Array" },
  next: { type: "Pointer", targetClass: "Case" },
};
const NONE = { find: {}, get: {}, count: {}, create: {}, update: {}, delete: {}, addField: {} };

function setup(clp: Doc, extra: Record<string, Doc> = {}) {
  const db = queryDb({
    Case: [
      { objectId: "a", title: "ana's", owner: u("ana"), ACL: PUBLIC },
      { objectId: "b", title: "ben's", owner: u("ben"), team: [u("ana")], ACL: PUBLIC },
      { objectId: "c", title: "nobody's", ACL: PUBLIC },
      // The ACL still applies on top: Ana owns it and may not read it.
      { objectId: "d", title: "closed", owner: u("ana"), ACL: { zoe: { r: true } } },
      // The same id in a pointer to another class is not the user.
      { objectId: "e", title: "alias", owner: ptr("Post", "ana"), team: [ptr("Post", "ana")] },
    ],
    Link: [{ objectId: "l1", to: ptr("Case", "a"), other: ptr("Case", "c"), ACL: PUBLIC }],
  });
  const schema = schemaOf({
    Case: { clp, fields: FIELDS },
    Link: { fields: { to: { type: "Pointer", targetClass: "Case" } } },
    ...extra,
  });
  const cloud = cloudStub();
  const caps = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  const g = (GraphQLTrait as any).create({ traits: { crud: caps.crud } });
  const route = routerFor([...caps["crud-routes"], ...g["graphql-routes"]]);
  const call: typeof route = async (...args) => {
    try {
      return await route(...args);
    } catch (e) {
      if (!(e instanceof ZenithError)) throw e;
      return { status: e.httpStatus, body: e.toJSON() };
    }
  };
  return { db, schema, crud: caps.crud, call };
}
const ids = (r: { body: any }) => r.body.results.map((x: Doc) => x.objectId).sort();
const ana = user("ana");
const zoe = user("zoe");
const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));

Deno.test("pointer permissions: what each caller gets, without a database", () => {
  const caller = (id: string | null, roles: string[] = []): Caller => ({
    master: false,
    user: id ? { objectId: id, roles } : null,
  });
  const mine = { owner: u("ana") };
  const at = (clp: Doc, op: ClpOp, c: Caller, row: Doc = mine) => clpRowAllows(clp, op, c, row);
  const legacy = { ...NONE, readUserFields: ["owner"], writeUserFields: ["team"] };
  for (const op of ["find", "get", "count"] as const) {
    assertEquals([at(legacy, op, caller("ana")), at(legacy, op, caller("zoe"))], [true, false], op);
  }
  for (const op of ["update", "delete", "addField"] as const) {
    assertEquals(at(legacy, op, caller("ana")), false, "owner is not a write field");
    assertEquals(at(legacy, op, caller("ana"), { team: [u("x"), u("ana")] }), true, op);
  }
  // create is never granted by a pointer, not even its own pointerFields.
  assertEquals(clpAllows(legacy, "create", caller("ana")), false);
  assertEquals(clpAllows({ create: { pointerFields: ["owner"] } }, "create", caller("ana")), false);
  // A grant of the CLP itself lifts the pointers; requiresAuthentication does not.
  const op = (rule: Doc) => ({ get: { ...rule, pointerFields: ["owner"] } });
  assertEquals(at(op({ "*": true }), "get", caller("zoe")), true);
  assertEquals(at(op({ zoe: true }), "get", caller("zoe")), true);
  assertEquals(at(op({ "role:hr": true }), "get", caller("zoe", ["hr"])), true);
  assertEquals(at(op({ requiresAuthentication: true }), "get", caller("zoe")), false);
  assertEquals(at(op({ requiresAuthentication: true }), "get", caller("ana")), true);
  // An operation without a rule is public, as in Parse: the groups do not close it.
  assertEquals(at({ readUserFields: ["owner"] }, "get", caller("zoe")), true);
  // Nobody signed in, an API key, an empty list, a malformed value.
  assertEquals(at(legacy, "get", caller(null)), false);
  assertEquals(at(legacy, "get", { ...caller(null), anonymous: true }), false);
  assertEquals(clpAllows(legacy, "update", caller(null)), false);
  assertEquals(clpAllows({ ...NONE, readUserFields: [] }, "find", caller("ana")), false);
  assertEquals(at({ get: { pointerFields: "owner" } }, "get", caller("ana")), false);
  for (const v of ["ana", { objectId: "ana" }, ptr("Post", "ana"), [ptr("Post", "ana")], null]) {
    assertEquals(at(legacy, "get", caller("ana"), { owner: v }), false, JSON.stringify(v));
  }
  assertEquals(at(legacy, "get", { master: true, user: null }, {}), true);
});

Deno.test("pointer permissions: find, count and get return only the caller's objects", async () => {
  const { call } = setup({
    ...NONE,
    find: { pointerFields: ["team"] },
    count: {},
    readUserFields: ["owner"],
  });
  assertEquals(ids(await call(ana, "GET", "/classes/Case")), ["a", "b"], "owner or team");
  assertEquals(ids(await call(user("ben"), "GET", "/classes/Case")), ["b"]);
  assertEquals(ids(await call(zoe, "GET", "/classes/Case")), []);
  assertEquals(ids(await call(anon, "GET", "/classes/Case")), []);
  assertEquals(ids(await call(keyOnly, "GET", "/classes/Case")), []);
  assertEquals(ids(await call(master, "GET", "/classes/Case")).length, 5);
  // `count` has its own rule: only the owner, not the team.
  assertEquals((await call(ana, "GET", "/classes/Case?count=1&limit=0")).body.count, 1);
  assertEquals((await call(zoe, "GET", "/classes/Case?count=1&limit=0")).body.count, 0);

  assertEquals((await call(ana, "GET", "/classes/Case/a")).status, 200);
  for (const [who, id] of [[ana, "b"], [ana, "c"], [ana, "d"], [ana, "e"], [zoe, "a"]] as const) {
    const r = await call(who, "GET", `/classes/Case/${id}`);
    assertEquals([r.status, r.body.code], [404, 101], id);
  }
  // A caller cannot widen the query past the pointers.
  const where = q({ $or: [{ title: "ben's" }, { title: "nobody's" }, { objectId: "d" }] });
  assertEquals(ids(await call(ana, "GET", `/classes/Case?where=${where}`)), ["b"]);
});

Deno.test("pointer permissions: include, subqueries and relations read the other class with its own rules", async () => {
  const { call, db } = setup({ ...NONE, readUserFields: ["owner"] });
  const link = async (who: any) =>
    (await call(who, "GET", "/classes/Link/l1?include=to,other")).body;
  assertEquals((await link(ana)).to.title, "ana's");
  assertEquals((await link(zoe)).to, ptr("Case", "a"), "stays a pointer");
  assertEquals((await link(ana)).other.title, undefined);

  const inQuery = q({ to: { $inQuery: { className: "Case", where: { title: "ana's" } } } });
  assertEquals(ids(await call(ana, "GET", `/classes/Link?where=${inQuery}`)), ["l1"]);
  assertEquals(ids(await call(zoe, "GET", `/classes/Link?where=${inQuery}`)), []);

  // $relatedTo: the owner of the relation has to be readable.
  db.rows["_Join:links:Case"] = [{ objectId: "j", owningId: "a", relatedId: "l1" }];
  const related = q({ $relatedTo: { object: ptr("Case", "a"), key: "links" } });
  assertEquals(ids(await call(ana, "GET", `/classes/Link?where=${related}`)), ["l1"]);
  assertEquals((await call(zoe, "GET", `/classes/Link?where=${related}`)).body.code, 101);

  // Relating an object the caller may not read is refused.
  const relate = (who: any, id: string) =>
    call(who, "POST", "/classes/Link", {
      cases: { __op: "AddRelation", objects: [ptr("Case", id)] },
    });
  assertEquals((await relate(ana, "a")).status, 201);
  assertEquals((await relate(ana, "c")).body.code, 101);
});

Deno.test("pointer permissions: update, delete and addField, alone and inside /batch", async () => {
  const { call, db } = setup({
    ...NONE,
    update: { pointerFields: ["owner", "team"] },
    writeUserFields: ["owner"],
  });
  const put = (who: any, id: string, body: Doc = { title: "x" }) =>
    call(who, "PUT", `/classes/Case/${id}`, body);
  assertEquals((await put(ana, "a")).status, 200);
  assertEquals((await put(ana, "b")).status, 200, "in the team");
  for (const [who, id] of [[ana, "c"], [ana, "d"], [ana, "e"], [zoe, "a"]] as const) {
    assertEquals((await put(who, id)).body.code, 101, id);
  }
  for (const who of [anon, keyOnly]) assertEquals((await put(who, "a")).body.code, 119);
  // A caller cannot name itself owner of someone else's object to pass the check.
  assertEquals((await put(zoe, "a", { owner: u("zoe") })).body.code, 101);

  // addField: only where the pointer grants it (owner), not in an object of its team.
  assertEquals((await put(ana, "a", { extra: 1 })).status, 200);
  assertEquals((await put(ana, "b", { extra: 1 })).body.code, 119);

  assertEquals(
    (await call(ana, "DELETE", "/classes/Case/b")).body.code,
    101,
    "team may not delete",
  );
  assertEquals((await call(zoe, "DELETE", "/classes/Case/a")).body.code, 101);
  assertEquals((await call(ana, "POST", "/classes/Case", { owner: u("ana") })).body.code, 119);

  const batch = await call(ana, "POST", "/batch", {
    requests: [
      { method: "PUT", path: "/classes/Case/c", body: { title: "y" } },
      { method: "DELETE", path: "/classes/Case/b" },
      { method: "GET", path: "/classes/Case/a" },
      { method: "DELETE", path: "/classes/Case/a" },
    ],
  });
  assertEquals(batch.body.map((r: Doc) => r.error?.code ?? "ok"), [101, 101, 119, "ok"]);
  assertEquals(db.rows.Case.map((r) => r.objectId), ["b", "c", "d", "e"]);
  assertEquals(db.rows.Case.find((r) => r.objectId === "c")!.title, "nobody's");
});

Deno.test("pointer permissions: a new object with an undeclared field needs addField from the CLP itself", async () => {
  const make = async (addField: Doc) =>
    (await setup({ ...NONE, create: { requiresAuthentication: true }, addField }).call(
      ana,
      "POST",
      "/classes/Case",
      { title: "n", owner: u("ana"), extra: 1 },
    )).status;
  assertEquals(await make({ pointerFields: ["owner"] }), 403);
  assertEquals(await make({ requiresAuthentication: true, pointerFields: ["owner"] }), 201);
});

Deno.test("pointer permissions: GraphQL and the records of other pieces", async () => {
  const { call, db, schema } = setup({ ...NONE, readUserFields: ["owner"] });
  const gql = async (who: any) =>
    (await call(who, "POST", "/graphql", {
      query: `{ find(className: "Case") { results } }`,
    })).body.data.find.results.map((x: Doc) => x.objectId);
  assertEquals(await gql(ana), ["a"]);
  assertEquals(await gql(zoe), []);
  const reads = (id: string, who: string) =>
    canReadRecord({ db, schema } as any, "Case", id, {
      master: false,
      user: { objectId: who, roles: [] },
    });
  assertEquals([await reads("a", "ana"), await reads("a", "zoe"), await reads("c", "ana")], [
    true,
    false,
    false,
  ]);
});

Deno.test("pointer permissions: Zen.DB as the request's user, reads and atomic writes included", async () => {
  const APP = "ptrdb";
  const { db, crud } = setup({
    ...NONE,
    readUserFields: ["owner"],
    writeUserFields: ["owner"],
  });
  let writes = 0;
  ZenAppRegistry.set(APP, {
    crud,
    db: {
      find: (c: string, o: Doc) => db.find(c, o.where ?? {}, o),
      findOne: (c: string, o: Doc) => db.findOne(c, o.where ?? {}),
      count: async (c: string, where: Doc) => (await db.find(c, where)).length,
      updateIf: async (c: string, id: string, _w: Doc, d: Doc) => (writes++, db.update(c, id, d)),
      increment: async () => (writes++, 1),
    },
  } as any);
  const as = <T>(id: string | null, fn: () => Promise<T>) =>
    zenithContext.run(
      { appId: APP, ...(id ? { auth: { userId: id, roles: [] } } : {}) } as any,
      fn,
    );
  const refused = async (p: Promise<unknown>) =>
    (await assertRejects(() => p, ZenithError) as ZenithError).code;
  try {
    const list = await as("ana", () => ZenDB.find("Case", {}));
    assertEquals(list.map((x) => x.objectId), ["a"]);
    assertEquals(await as("zoe", () => ZenDB.find("Case", {})), []);
    assertEquals(await as(null, () => ZenDB.find("Case", {})), []);
    assertEquals(await as("zoe", () => ZenDB.findOne("Case", { where: { objectId: "a" } })), null);
    assertEquals(await as("ana", () => ZenDB.count("Case", {})), 1);
    assertEquals((await as("zoe", () => ZenDB.find("Case", {}, { useMasterKey: true }))).length, 5);
    // Outside a request it is the server, which the pointers do not limit.
    const outside = await zenithContext.exit(() => ZenDB.find("Case", {}, { targetAppId: APP }));
    assertEquals(outside.map((x) => x.objectId), ["a", "b", "c", "e"]);

    assertEquals(await refused(as("zoe", () => ZenDB.update("Case", "a", { title: "z" }))), 101);
    assertEquals(await refused(as("zoe", () => ZenDB.delete("Case", "a"))), 101);
    const cond = { title: "ana's" };
    assertEquals(
      await refused(as("zoe", () => ZenDB.updateIf("Case", "a", cond, { title: "z" }))),
      101,
    );
    assertEquals(await refused(as("zoe", () => ZenDB.increment("Case", "a", "n"))), 101);
    assertEquals(writes, 0);
    await as("ana", () => ZenDB.updateIf("Case", "a", cond, { title: "z" }));
    assertEquals(writes, 1);
  } finally {
    ZenAppRegistry.delete(APP);
  }
});

Deno.test("pointer permissions: LiveQuery sends an object only while its pointer names the subscriber", async () => {
  const caller = (id: string) => ({ master: false, user: { objectId: id, roles: [] } });
  let clp: Doc = { ...NONE, readUserFields: ["owner"] };
  const lq = createLiveQueryServer({
    schema: { resolve: async (c) => ({ className: c, clp }) },
    authenticate: async (t) => caller(t) as any,
    runTrigger: async () => ({ ran: false }),
    log: () => {},
  });
  const srv = serve((req) => lq.handleUpgrade(req, { appId: "app" } as any));
  try {
    const c = await wsClient(srv.url("/livequery"));
    c.send({ op: "connect", applicationId: "app", sessionToken: "ana" });
    await c.nextOf("connected");
    c.send({ op: "subscribe", requestId: 1, query: { className: "Case", where: {} } });
    await c.nextOf("subscribed");
    const row = (objectId: string, owner: string, title = "t") => ({
      objectId,
      title,
      owner: u(owner),
      ACL: PUBLIC,
    });
    await lq.publish("create", "Case", row("hidden", "ben"));
    await lq.publish("delete", "Case", row("hidden", "ben"));
    await lq.publish("update", "Case", row("hidden", "ben"), row("hidden", "ben"));
    await lq.publish("create", "Case", row("mine", "ana"));
    const first = await c.next();
    assertEquals([first.op, first.object.objectId], ["create", "mine"], "nothing about `hidden`");
    // Handed over to Ana: it enters, without what it was. Handed away: it leaves, without what it is now.
    await lq.publish("update", "Case", row("x", "ana", "now"), row("x", "ben", "secret"));
    const enter = await c.next();
    assertEquals([enter.op, enter.original], ["enter", undefined]);
    await lq.publish("update", "Case", row("x", "ben", "secret"), row("x", "ana", "now"));
    const leave = await c.next();
    assertEquals([leave.op, leave.object.title, leave.original.title], ["leave", undefined, "now"]);
    // A CLP that changes meanwhile applies to the next event.
    clp = { ...NONE };
    await lq.publish("create", "Case", row("late", "ana"));
    clp = { ...NONE, readUserFields: ["owner"] };
    await lq.publish("create", "Case", row("last", "ana"));
    assertEquals((await c.next()).object.objectId, "last");
    await c.close();
  } finally {
    await srv.server.shutdown();
  }
});

Deno.test("pointer permissions: a schema refuses what Parse refuses (107)", () => {
  const bad = (clp: Doc) => {
    const e = assertThrows(() => validateClpFields(clp, FIELDS), ZenithError) as ZenithError;
    assertEquals(e.code, 107, JSON.stringify(clp));
  };
  bad({ readUserFields: "owner" });
  bad({ readUserFields: ["title"] });
  bad({ writeUserFields: ["missing"] });
  bad({ writeUserFields: ["next"] }); // a pointer to another class
  bad({ readUserFields: [{ a: 1 }] });
  bad({ readUserFields: ["constructor"] });
  bad({ find: { pointerFields: "owner" } });
  bad({ update: { pointerFields: ["owner", "title"] } });
  bad({ protectedFields: { "userField:title": [] } });
  validateClpFields({
    readUserFields: ["owner", "team"],
    writeUserFields: [],
    find: { pointerFields: ["team"], "role:x": true },
    protectedFields: { "userField:owner": ["title"] },
  }, FIELDS);

  // Pointer lists beside "everything to *" do not turn the default CLP into an explicit grant for anonymous writes.
  const all = Object.fromEntries(Object.keys(NONE).map((op) => [op, { "*": true }]));
  assertEquals(isImplicitDefaultClp({ ...all, readUserFields: [], writeUserFields: [] }), true);
});
