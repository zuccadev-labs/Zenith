/**
 * The CLP's `protectedFields`, as Parse Server applies them (traits/rest/protected-fields.ts): reads leave out the
 * fields protected from the caller (get, find, include, the answer to a write, LiveQuery), a query may not filter,
 * sort or `$select` by them, the master key sees everything, and `/schemas` refuses a malformed list. Before, the
 * CLP stored `protectedFields` and no read applied it.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import {
  classProtectedFields,
  rowProtectedFields,
  validateProtectedFields,
} from "../../src/traits/rest/protected-fields.ts";
import { createLiveQueryServer } from "../../src/traits/realtime/livequery.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { fakeDb } from "./_fake_db.ts";
import { serve, wsClient } from "../integration/_ws.ts";

type Doc = Record<string, any>;

const get = (o: Doc, path: string): unknown =>
  path.split(".").reduce<any>((x, k) => (x == null ? undefined : x[k]), o);

/** The subset of MongoDB filters the CRUD produces. */
function matches(o: Doc, where: Doc): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (k === "$or") return (cond as Doc[]).some((w) => matches(o, w));
    if (k === "$and") return (cond as Doc[]).every((w) => matches(o, w));
    const v = get(o, k);
    if (cond && typeof cond === "object" && !Array.isArray(cond) && !("__type" in cond)) {
      return Object.entries(cond).every(([op, x]) => {
        if (op === "$in") return (x as unknown[]).includes(v);
        if (op === "$exists") return (v !== undefined) === x;
        throw new Error(`fake db: unexpected operator ${op}`);
      });
    }
    return v === cond;
  });
}

const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });
const PUBLIC = { "*": { r: true, w: true } };

const PERSON_CLP = {
  find: { "*": true },
  get: { "*": true },
  create: { "*": true },
  update: { "*": true },
  protectedFields: {
    "*": ["email", "phone", "salary"],
    authenticated: ["email", "salary"],
    "role:hr": ["email"],
    "userField:manager": ["salary"],
  },
};

function setup() {
  const rows: Record<string, Doc[]> = {
    Person: [
      {
        objectId: "p1",
        name: "Ana",
        email: "ana@x",
        phone: "1",
        salary: 10,
        manager: ptr("_User", "boss"),
        ACL: PUBLIC,
      },
      { objectId: "p2", name: "Ben", email: "ben@x", phone: "2", salary: 20, ACL: PUBLIC },
    ],
    Desk: [{ objectId: "d1", owner: ptr("Person", "p1"), ACL: PUBLIC }],
  };
  const clps: Record<string, Doc> = {
    Person: PERSON_CLP,
    Desk: { find: { "*": true }, get: { "*": true } },
  };
  const db = {
    find: async (c: string, where: Doc, opts: { limit?: number } = {}) => {
      const out = (rows[c] ?? []).filter((r) => matches(r, where));
      return structuredClone(out.slice(0, opts.limit ?? out.length));
    },
    count: async (c: string, where: Doc) => (rows[c] ?? []).filter((r) => matches(r, where)).length,
    read: async (c: string, id: string) =>
      structuredClone((rows[c] ?? []).find((r) => r.objectId === id) ?? null),
    create: async (c: string, data: Doc) => {
      const row = { ...structuredClone(data), objectId: `n${(rows[c] ??= []).length}` };
      rows[c].push(row);
      return structuredClone(row);
    },
    update: async (c: string, id: string, data: Doc) => {
      const r = rows[c].find((x) => x.objectId === id)!;
      Object.assign(r, structuredClone(data));
      return structuredClone(r);
    },
  };
  const schema = {
    resolve: async (c: string) => (rows[c] ? { className: c, clp: clps[c], fields: {} } : null),
  };
  const cloud = {
    runBeforeFind: async () => {},
    runAfterFind: async () => {},
    runBeforeSave: async () => {},
    runAfterSave: async () => {},
  };
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  return { crud, rows };
}

const ANON = { anonymous: true };
const ana = { user: { objectId: "ana", roles: [] } };
const hr = { user: { objectId: "hr1", roles: ["hr"] } };
const boss = { user: { objectId: "boss", roles: [] } };
const MASTER = { master: true };
const byId = (r: { results: Doc[] }) => Object.fromEntries(r.results.map((x) => [x.objectId, x]));

Deno.test("protectedFields: the intersection of every key that applies to the caller", () => {
  const anyone = { master: false, user: null };
  assertEquals(classProtectedFields(PERSON_CLP, anyone).sort(), ["email", "phone", "salary"]);
  assertEquals(classProtectedFields(PERSON_CLP, { master: false, user: ana.user }).sort(), [
    "email",
    "salary",
  ]);
  assertEquals(classProtectedFields(PERSON_CLP, { master: false, user: hr.user }), ["email"]);
  assertEquals(classProtectedFields(PERSON_CLP, { master: true, user: null }), []);
  // A key for the user's own id shows it everything that key does not list.
  const own = { ...PERSON_CLP, protectedFields: { ...PERSON_CLP.protectedFields, ana: [] } };
  assertEquals(classProtectedFields(own, { master: false, user: ana.user }), []);
  // Without `*`, a caller no key names sees everything.
  assertEquals(classProtectedFields({ protectedFields: { "role:x": ["email"] } }, anyone), []);
});

Deno.test("protectedFields: userField narrows per object, and a user's own _User row is never filtered", () => {
  const b = { master: false, user: boss.user };
  const p1 = { objectId: "p1", manager: ptr("_User", "boss") };
  const p2 = { objectId: "p2" };
  assertEquals(rowProtectedFields("Person", PERSON_CLP, b, p1), ["salary"]);
  assertEquals(rowProtectedFields("Person", PERSON_CLP, b, p2).sort(), ["email", "salary"]);
  // An array of pointers counts too.
  const team = { objectId: "p3", manager: [ptr("_User", "x"), ptr("_User", "boss")] };
  assertEquals(rowProtectedFields("Person", PERSON_CLP, b, team), ["salary"]);
  const userClp = { protectedFields: { "*": ["email"] } };
  assertEquals(rowProtectedFields("_User", userClp, b, { objectId: "boss" }), []);
  assertEquals(rowProtectedFields("_User", userClp, b, { objectId: "other" }), ["email"]);
});

Deno.test("protectedFields: find and get leave out what is protected; the master key sees it", async () => {
  const { crud } = setup();
  const anon = byId(await crud.listClass("Person", {}, ANON));
  assertEquals(Object.keys(anon.p1).sort(), ["ACL", "manager", "name", "objectId"]);
  const signed = byId(await crud.listClass("Person", {}, ana));
  assertEquals(signed.p1.phone, "1");
  assert(!("email" in signed.p1) && !("salary" in signed.p1));
  const asHr = await crud.getObject("Person", "p2", {}, hr);
  assertEquals([asHr.phone, asHr.salary, asHr.email], ["2", 20, undefined]);
  // The manager the object points to: its userField list (salary) narrows what stays hidden, so it sees the email.
  const asBoss = byId(await crud.listClass("Person", {}, boss));
  assertEquals([asBoss.p1.email, asBoss.p1.salary, asBoss.p2.email], [
    "ana@x",
    undefined,
    undefined,
  ]);
  // keys cannot ask for a protected field; a userField still applies when keys leaves its pointer out.
  const keyed = byId(await crud.listClass("Person", { keys: "salary,email" }, boss));
  assertEquals(keyed.p1, { objectId: "p1", email: "ana@x" });
  const all = await crud.getObject("Person", "p1", {}, MASTER);
  assertEquals([all.email, all.salary], ["ana@x", 10]);
});

Deno.test("protectedFields: an included object hides what its own class protects", async () => {
  const { crud } = setup();
  const [desk] = (await crud.listClass("Desk", { include: "owner" }, ana)).results;
  assertEquals(desk.owner.__type, "Object");
  assertEquals(desk.owner.name, "Ana");
  assert(!("email" in desk.owner) && !("salary" in desk.owner));
  const one = await crud.getObject("Desk", "d1", { include: "owner" }, ANON);
  assert(!("phone" in one.owner));
});

Deno.test("protectedFields: no filtering, sorting or $select on a protected field (119)", async () => {
  const { crud } = setup();
  const refused = async (q: Doc, who: Doc = ana, className = "Person") => {
    const e = await assertRejects(() => crud.listClass(className, q, who), ZenithError);
    assertEquals(e.code, 119);
    return e.message;
  };
  assertEquals(
    await refused({ where: { email: "ana@x" } }),
    "This user is not allowed to query email on class Person",
  );
  await refused({ where: { $or: [{ name: "x" }, { salary: { $gt: 5 } }] } });
  await refused({ order: "-salary" });
  await refused({ where: { email: { $exists: true } }, count: 1 });
  // Through a subquery on the protected class, or collecting its values with $select.
  await refused(
    { where: { owner: { $inQuery: { className: "Person", where: { email: "ana@x" } } } } },
    ana,
    "Desk",
  );
  await refused(
    { where: { owner: { $select: { query: { className: "Person", where: {} }, key: "salary" } } } },
    ana,
    "Desk",
  );
  // What the caller may see stays queryable; the master key queries anything.
  assertEquals((await crud.listClass("Person", { where: { phone: "1" } }, ana)).results.length, 1);
  await refused({ where: { email: "ben@x" } }, hr);
  assertEquals(
    (await crud.listClass("Person", { where: { salary: 20 } }, MASTER)).results.length,
    1,
  );
});

Deno.test("protectedFields: the answer to a write leaves them out too", async () => {
  const { crud } = setup();
  const made = await crud.createObject("Person", { name: "Cy", salary: 5, ACL: PUBLIC }, ana);
  assert(made.objectId && !("salary" in made));
  const changed = await crud.updateObject("Person", "p2", { phone: "9" }, ana);
  assertEquals(changed.phone, "9");
  assert(!("email" in changed) && !("salary" in changed));
});

Deno.test("protectedFields: /schemas refuses what Parse refuses (107)", async () => {
  const fields = { email: { type: "String" }, manager: { type: "Pointer", targetClass: "_User" } };
  validateProtectedFields(
    { "*": ["email"], "userField:manager": [], "role:Content Editors": [] },
    fields,
  );
  const bad = (pf: unknown, f: Doc | null = fields) => {
    const e = assertThrows(() => validateProtectedFields(pf, f), ZenithError);
    assertEquals(e.code, 107);
  };
  bad([]);
  bad({ "*": "email" });
  bad({ "nope:x": ["email"] });
  bad({ "*": ["objectId"] });
  bad({ "*": ["missing"] });
  bad({ "userField:email": ["email"] }); // not a pointer to _User
  validateProtectedFields({ "*": ["anything"] }, null); // server classes: names not checked

  const base = fakeDb();
  const db = { ...base, listClasses: async () => Object.keys(base.rows) };
  const { "schema-routes": routes } = (SchemaManagementTrait as any).create({ traits: { db } });
  const route = (m: string) =>
    routes.find((r: any) => r.method === m && r.path === "/schemas/:className");
  const call = (m: string, body: unknown) =>
    route(m).handler(
      new Request("http://x/schemas/Card", { method: m, body: JSON.stringify(body) }),
      { params: { className: "Card" } },
    );
  await assertRejects(
    () =>
      call("POST", { fields: {}, classLevelPermissions: { protectedFields: { "*": ["pin"] } } }),
    ZenithError,
  );
  assertEquals((await call("POST", { fields: { pin: { type: "String" } } })).status, 200);
  // A field the same PUT adds may be protected at once.
  const res = await call("PUT", {
    fields: { cvv: { type: "String" } },
    classLevelPermissions: { protectedFields: { "*": ["pin", "cvv"] } },
  });
  assertEquals(res.status, 200);
  assertEquals((await res.json()).classLevelPermissions.protectedFields, { "*": ["pin", "cvv"] });
});

Deno.test("protectedFields: LiveQuery events leave them out and a subscription may not match on them", async () => {
  const callers: Record<string, Doc> = {
    ana: { master: false, user: { objectId: "ana", roles: [] } },
  };
  const lq = createLiveQueryServer({
    schema: { resolve: async (c) => ({ className: c, clp: PERSON_CLP }) },
    authenticate: async (t) => (callers[t] ?? null) as any,
    runTrigger: async () => ({ ran: false }),
    log: () => {},
  });
  const srv = serve((req) => lq.handleUpgrade(req, { appId: "app" } as any));
  try {
    const c = await wsClient(srv.url("/livequery"));
    c.send({ op: "connect", applicationId: "app", sessionToken: "ana" });
    assertEquals((await c.next()).op, "connected");
    c.send({
      op: "subscribe",
      requestId: 1,
      query: { className: "Person", where: { salary: 10 } },
    });
    const err = await c.nextOf("error");
    assertEquals([err.code, err.requestId], [119, 1]);
    c.send({ op: "subscribe", requestId: 2, query: { className: "Person", where: {} } });
    assertEquals((await c.nextOf("subscribed")).requestId, 2);
    await lq.publish("create", "Person", {
      objectId: "p9",
      name: "Di",
      email: "di@x",
      phone: "3",
      salary: 7,
      ACL: PUBLIC,
    });
    const ev = await c.nextOf("create");
    assertEquals(ev.object.phone, "3");
    assert(!("email" in ev.object) && !("salary" in ev.object));
    await lq.publish(
      "update",
      "Person",
      { objectId: "p9", name: "Di", email: "new@x", salary: 8, ACL: PUBLIC },
      { objectId: "p9", name: "Di", email: "di@x", salary: 7, ACL: PUBLIC },
    );
    const up = await c.nextOf("update");
    assert(!("email" in up.object) && !("email" in up.original) && !("salary" in up.original));
    await c.close();
  } finally {
    await srv.server.shutdown();
  }
});

Deno.test("an update answers only its date to who may write the object and not read it", async () => {
  const { crud, rows } = setup();
  rows.Person.push({
    objectId: "p3",
    name: "Dee",
    salary: 30,
    ACL: { ana: { w: true }, boss: { r: true, w: true } },
  });
  const blind = await crud.updateObject("Person", "p3", { phone: "9" }, ana);
  assertEquals(Object.keys(blind).sort(), ["objectId", "updatedAt"]);
  assertEquals((await crud.updateObject("Person", "p3", { phone: "8" }, boss)).name, "Dee");
});

Deno.test("/schemas refuses a mistyped operation or grant instead of leaving the class open (107)", async () => {
  const { validateClpFields } = await import("../../src/traits/rest/protected-fields.ts");
  for (
    const clp of [
      { fnd: { "*": true } },
      { find: true },
      { find: { "*": false } },
      { get: { "role:x": "yes" } },
    ]
  ) {
    assertThrows(() => validateClpFields(clp as never, {}), ZenithError);
  }
  validateClpFields({
    find: { "role:x": true, requiresAuthentication: true },
    get: {},
    readUserFields: [],
    protectedFields: {},
  }, {});
});
