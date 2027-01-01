/**
 * The typed GraphQL schema without a database or engine-auth: who sees which class, what a caller without a session
 * may send, that every operation outside the CRUD goes to its REST route, the limits of nested work, the names that
 * GraphQL cannot take, and the switch. The parity with Parse Server is in graphql-parse-parity.test.ts and the whole
 * flow, in tests/integration/graphql-parse-mongo.test.ts.
 */
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { GraphQLTrait } from "../../src/traits/graphql/graphql.trait.ts";
import { classNames } from "../../src/traits/graphql/parse-schema.ts";
import {
  fromGlobalId,
  pageOf,
  restAcl,
  restWhere,
  shownAcl,
  toCursor,
  toGlobalId,
} from "../../src/traits/graphql/parse-values.ts";
import { MAX_CONNECTIONS } from "../../src/traits/graphql/parse-operations.ts";
import { ENTERED } from "../../src/traits/graphql/parse-request.ts";
import { anon, keyOnly, master, readOnly, routerFor, user } from "./_route_harness.ts";
import { CLOSED, cloudStub, queryDb, schemaOf } from "./_query_db.ts";

type Doc = Record<string, any>;
const string = { type: "String" };
const pointer = (targetClass: string) => ({ type: "Pointer", targetClass });

/** The routes behind `/graphql`: what reached them, and what each one answers. */
function fakeServer(answers: Record<string, (body: Doc, ctx: any) => [number, Doc]> = {}) {
  const calls: Doc[] = [];
  return {
    calls,
    maxBodyBytes: 2_000,
    authenticate: async (req: Request, ctx: any) => ({
      ...ctx,
      auth: { userId: req.headers.get("X-Parse-Session-Token")!.split(":")[1], roles: [] },
    }),
    dispatch: async (req: Request, ctx: any) => {
      const path = `${req.method} ${new URL(req.url).pathname}`;
      const text = await req.text();
      const body = req.headers.get("content-type") === "application/json" && text
        ? JSON.parse(text)
        : text;
      calls.push({ path, body, ctx, headers: Object.fromEntries(req.headers) });
      const [status, answer] = answers[path]?.(body, ctx) ?? [404, { code: 141, error: "none" }];
      return new Response(JSON.stringify(answer), { status });
    },
  };
}

function setup(o: { config?: Doc; answers?: Doc; classes?: Doc; functions?: Doc } = {}) {
  const db = queryDb({
    Note: [
      {
        objectId: "n1",
        title: "public",
        secret: { __type: "Pointer", className: "Secret", objectId: "s1" },
      },
      { objectId: "n2", title: "mine", ACL: { u1: { r: true, w: true } } },
    ],
    Secret: [{ objectId: "s1", code: "42" }],
    Staff: [{ objectId: "p1", pay: 1 }],
    _User: [{ objectId: "u1", username: "ana", nick: "A", ACL: { u1: { r: true, w: true } } }],
  });
  const onlyStaff = { "role:staff": true };
  const classes: Record<string, Doc> = {
    Note: { fields: { title: string, secret: pointer("Secret") } },
    Secret: { clp: CLOSED, fields: { code: string } },
    Staff: {
      clp: { ...CLOSED, find: onlyStaff, get: onlyStaff, count: onlyStaff },
      fields: { pay: { type: "Number" } },
    },
    _User: { fields: { username: string, email: string, password: string, nick: string } },
    _Role: { fields: { name: string } },
    _Session: { fields: { sessionToken: string } },
    ...o.classes,
  };
  let revision = 0;
  let reads = 0;
  const schema = {
    ...schemaOf(classes),
    revision: () => revision,
    readSchemas: async () => {
      reads++;
      return Object.entries(classes).map(([className, c]) => ({ className, ...c }));
    },
  };
  const functions: Doc = o.functions ?? {};
  const cloud = {
    ...cloudStub(),
    listFunctions: () => Object.keys(functions),
    entry: (n: string) => ({ validator: functions[n] }),
  };
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  const { "graphql-routes": routes, graphql } = (GraphQLTrait as any).create({
    traits: { crud, schema, cloud },
  });
  graphql.configure(o.config);
  const server = fakeServer(o.answers);
  graphql.connect(server);
  const call = routerFor(routes);
  const gql = async (ctx: any, query: string, variables?: unknown) =>
    (await call(ctx, "POST", "/graphql", { query, variables })).body;
  const change = (className: string, def: Doc) => {
    classes[className] = def;
    revision++;
  };
  return { gql, call, routes, graphql, server, db, change, reads: () => reads };
}
const errorOf = (r: Doc): string => r.errors?.[0]?.message ?? "";
const typesFor = async (gql: any, ctx: any): Promise<string[]> =>
  (await gql(ctx, "{ __schema { types { name } } }")).data.__schema.types.map((t: Doc) => t.name);

Deno.test("graphql: each caller sees the classes that REST lets it use, and no others by any name", async () => {
  const { gql } = setup({ config: { publicIntrospection: true } });
  const u1 = await typesFor(gql, user("u1"));
  assert(u1.includes("Note") && u1.includes("User") && u1.includes("NotePointerInput"));
  for (const t of ["CreateSecretInput", "Staff", "Role", "Session"]) assert(!u1.includes(t), t);
  assert((await typesFor(gql, user("u2", ["staff"]))).includes("Staff"), "a role opens its class");
  const all = await typesFor(gql, master);
  for (const t of ["Note", "Secret", "Staff", "Role", "Session"]) assert(all.includes(t), t);

  // A closed class behind a pointer: its id, as REST answers, and none of its fields.
  const id = toGlobalId("Secret", "s1");
  const note = `note(id: "n1")`;
  assertEquals(await gql(user("u1"), `{ ${note} { secret { id } } }`), {
    data: { note: { secret: { id } } },
  });
  assertStringIncludes(errorOf(await gql(user("u1"), `{ ${note} { secret { code } } }`)), "code");
  assertEquals(
    (await gql(user("u1"), `{ node(id: "${id}") { id } }`)).errors[0].extensions.code,
    119,
  );
  for (const other of ["Secret", "Nothing"]) {
    const node = await gql(user("u1"), `{ node(id: "${toGlobalId(other, "s1")}") { id } }`);
    assertEquals(errorOf(node), "Permission denied", other);
  }
  // Nor does the pointer say who may read what it points to.
  const acl = await gql(user("u1"), `{ ${note} { secret { ACL { public { read } } } } }`);
  assertEquals([acl.data.note.secret, acl.errors.length], [null, 1]);
  assertEquals(
    errorOf(await gql(user("u1"), `{ staffs { count } }`)),
    errorOf(await gql(user("u1"), `{ nobody { count } }`)).replace("nobody", "staffs"),
  );
});

Deno.test("graphql: introspection of the typed schema is for the master key; hints too", async () => {
  const { gql } = setup();
  const user1 = await typesFor(gql, user("u1"));
  assert(user1.includes("FindResult") && !user1.includes("Note"));
  const mixed = `{ __type(name: "Note") { name } notes { count } }`;
  assertEquals(errorOf(await gql(user("u1"), mixed)), "Introspection is not allowed");
  assert((await gql(master, mixed)).data.__type.name === "Note");
  assertStringIncludes(errorOf(await gql(master, `{ notez { count } }`)), "Did you mean");
  assert(!errorOf(await gql(user("u1"), `{ notez { count } }`)).includes("Did you mean"));
  const typo = `query ($w: NoteWhereInput) { notes(where: $w) { count } }`;
  const variable = await gql(user("u1"), typo, { w: { titel: { equalTo: "x" } } });
  assert(errorOf(variable) && !errorOf(variable).includes("Did you mean"));
  // Two introspections in one request, only for the master key.
  const open = setup({ config: { publicIntrospection: true } });
  const twice = `{ a: __type(name: "Note") { name } b: __type(name: "Note") { name } }`;
  assertStringIncludes(errorOf(await open.gql(user("u1"), twice)), "on its own");
});

Deno.test("graphql: without a session, one sign-in mutation and nothing else", async () => {
  const { call, gql, server, routes } = setup({
    answers: {
      "POST /login": () => [200, { objectId: "u1", username: "ana", sessionToken: "r:u1" }],
    },
  });
  assertEquals(routes.map((r: Doc) => [r.method, r.access]), [["POST", "public"], ["GET", "user"]]);
  const logIn =
    `logIn(input: { username: "ana", password: "p" }) { viewer { sessionToken user { username } } }`;
  const ok = await gql(anon, `mutation { ${logIn} }`);
  assertEquals(ok.data.logIn.viewer, { sessionToken: "r:u1", user: { username: "ana" } });
  assertEquals(server.calls.map((c) => [c.path, c.body]), [
    ["POST /login", { username: "ana", password: "p" }],
  ]);
  for (
    const query of [
      `{ notes { count } }`,
      `{ health }`,
      `{ __typename }`,
      `{ logIn }`,
      `mutation { delete(className: "Note", objectId: "n1") }`,
      `mutation { deleteNote(input: { id: "n1" }) { note { id } } }`,
      `mutation { createFile(input: { upload: null }) { fileInfo { name } } }`,
      `mutation { ${logIn} logOut(input: {}) { ok } }`,
      `mutation { a: ${logIn} b: ${logIn} }`,
      `mutation { ... on Mutation { ${logIn} } ...F } fragment F on Mutation { logOut(input: {}) { ok } }`,
      `mutation { ...F ...F } fragment F on Mutation { ${logIn} }`,
      `query A { notes { count } } mutation B { ${logIn} }`,
      `not graphql`,
    ]
  ) {
    const r = await call(anon, "POST", "/graphql", { query });
    assertEquals(
      [r.status, r.body],
      [401, { code: 209, error: "Authentication required." }],
      query,
    );
  }
  assertEquals((await call(anon, "GET", `/graphql?query={notes{count}}`)).status, 401);
  assertEquals(server.calls.length, 1, "none of them reached a route");
  // For a signed-in caller too, a sign-in goes alone: what follows it would run as someone else.
  assertEquals(
    errorOf(await gql(user("u2"), `mutation { ${logIn} logOut(input: {}) { ok } }`)),
    "Send a sign-in mutation on its own.",
  );
});

Deno.test("graphql: a new session reads only once /graphql lets that user in", async () => {
  let entry: (ctx: any) => number = () => 200;
  const { gql, server } = setup({
    answers: {
      "POST /users": () => [201, {
        objectId: "u1",
        createdAt: "2026-01-01T00:00:00.000Z",
        sessionToken: "r:u1",
      }],
      "GET /graphql": (_b: Doc, ctx: any) => {
        const status = entry(ctx);
        // What a gate adds to the context (the customer) is what the reads run with.
        if (status === 200) {
          ctx[ENTERED]({ ...ctx, user: { objectId: "u1", roles: [] }, tenantId: "t1" });
        }
        return [status, {}];
      },
    },
  });
  const signUp =
    `mutation { signUp(input: { fields: { username: "ana", password: "p", email: "a@b.c" } }) {
    viewer { sessionToken user { id nick } } } }`;
  const good = await gql(anon, signUp);
  assertEquals(good.data.signUp.viewer, {
    sessionToken: "r:u1",
    user: { id: toGlobalId("_User", "u1"), nick: "A" },
  });
  const entered = server.calls[1];
  assertEquals([entered.path, entered.ctx.auth.userId], ["GET /graphql", "u1"]);

  // The master key that signs somebody up does not read as the master key.
  await gql(master, signUp);
  assertEquals(server.calls.at(-1)!.ctx.masterKey, undefined);

  // Refused by a gate (the MFA policy): the session, and nothing read as that user.
  entry = () => 403;
  const refused = await gql(anon, signUp);
  assertEquals(refused.data.signUp.viewer.sessionToken, "r:u1");
  assertEquals(refused.data.signUp.viewer.user.nick, null);
});

Deno.test("graphql: sign-in, functions, files, classes and config are their REST routes, as the caller", async () => {
  const { gql, server, call } = setup({
    functions: {
      hello: { requireUser: true },
      hidden: { requireMaster: true },
      "not-a-name": { public: true },
    },
    answers: {
      "POST /login": () => [401, { code: 210, error: "MFA", mfaToken: "m1" }],
      "POST /functions/hello": (body: Doc) => [200, { result: { got: body } }],
      "GET /schemas": (_b: Doc, ctx: any) =>
        ctx.masterKey ? [200, { results: [] }] : [403, { code: 119, error: "master only" }],
      "POST /logout": () => [200, {}],
    },
  });
  const u1 = user("u1");
  const mfa = await gql(
    anon,
    `mutation { logIn(input: { username: "a", password: "b" }) { viewer { sessionToken } } }`,
  );
  assertEquals(mfa.errors[0].extensions, { mfaToken: "m1", code: 210 }, "what REST adds is kept");

  const called = await gql(
    u1,
    `mutation { callCloudCode(input: { functionName: hello, params: { a: [1, { b: 2 }] } }) { result } }`,
  );
  assertEquals(called.data.callCloudCode.result, { got: { a: [1, { b: 2 }] } });
  assertEquals(server.calls.at(-1)!.ctx.auth.userId, "u1");
  const secret = `mutation { callCloudCode(input: { functionName: hidden }) { result } }`;
  const other = secret.replace("hidden", "missing");
  assertEquals(
    errorOf(await gql(u1, secret)),
    errorOf(await gql(u1, other)).replace("missing", "hidden"),
  );
  assertEquals((await gql(u1, `{ classes { name } }`)).errors[0].extensions.code, 119);
  assertEquals((await gql(master, `{ classes { name } }`)).data, { classes: [] });

  // A read-only master key sends no mutation, not even one that a route would take.
  const out = await call(readOnly, "POST", "/graphql", {
    query: `mutation { logOut(input: {}) { ok } }`,
  });
  assertStringIncludes(JSON.stringify(out.body), "queries only");
  assert(!server.calls.some((c) => c.path === "POST /logout"));
});

Deno.test("graphql: API keys keep their scopes, and a class out of their reach is not there", async () => {
  const { gql } = setup({ config: { publicIntrospection: true } });
  assertEquals((await gql(keyOnly, `{ notes { count } }`)).data.notes.count, 1);
  const noDelete = await gql(
    keyOnly,
    `mutation { deleteNote(input: { id: "n1" }) { note { id } } }`,
  );
  assertEquals(noDelete.errors[0].extensions.code, 119);
  const none = { ...keyOnly, apiKey: { ...keyOnly.apiKey!, scopes: ["functions:invoke"] } };
  assert(!(await typesFor(gql, none)).includes("Note"));
  assert(!(await typesFor(gql, keyOnly)).includes("User"));
});

Deno.test("graphql: the connections nested in a request are bounded together, and so are its writes", async () => {
  const { gql, db } = setup({
    classes: {
      Note: { fields: { title: string, notes: { type: "Relation", targetClass: "Note" } } },
    },
  });
  db.rows.Note = Array.from({ length: 60 }, (_, i) => ({ objectId: `n${i}`, title: "x" }));
  const nested = (n: number) =>
    `{ notes { edges { node { ${
      Array.from({ length: n }, (_, i) => `r${i}: notes { count }`).join(" ")
    } } } } }`;
  assertEquals((await gql(user("u1"), nested(3))).errors, undefined);
  const wide = await gql(user("u1"), nested(4));
  assertStringIncludes(errorOf(wide), `At most ${MAX_CONNECTIONS} connections`);
  const create = (n: number) =>
    `mutation { createNote(input: { fields: { notes: { createAndAdd: [${
      Array.from({ length: n }, () => `{ title: "y" }`).join(" ")
    }] } } }) { note { id } } }`;
  const before = db.rows.Note.length;
  assertStringIncludes(errorOf(await gql(user("u1"), create(50))), "At most 50 operations");
  assert(db.rows.Note.length <= before + 50);

  // And so are the objects those connections return: eleven owners of the same thousand.
  db.rows.Note = Array.from({ length: 1000 }, (_, i) => ({ objectId: `n${i}`, title: "x" }));
  db.rows["_Join:notes:Note"] = Array.from({ length: 11_000 }, (_, i) => ({
    objectId: `j${i}`,
    owningId: `n${Math.floor(i / 1000)}`,
    relatedId: `n${i % 1000}`,
  }));
  const deep = (n: number) =>
    `{ notes(first: ${n}) { edges { node { notes(first: 1000) { edges { node { id } } } } } } }`;
  assertEquals((await gql(user("u1"), deep(9))).errors, undefined);
  assertStringIncludes(errorOf(await gql(user("u1"), deep(11))), "return more than 10000 objects");
});

Deno.test("graphql: the schema is built once per set of classes, and again when they change", async () => {
  const { gql, graphql, change, reads } = setup();
  const { stats } = graphql.typed;
  for (let i = 0; i < 5; i++) await gql(user(`u${i}`), `{ notes { count } }`);
  assertEquals([stats.builds, reads()], [1, 1], "every user sees the same classes");
  await gql(master, `{ notes { count } }`);
  assertEquals([stats.builds, reads()], [2, 1]);
  assertStringIncludes(errorOf(await gql(user("u1"), `{ cars { count } }`)), "cars");
  change("Car", { fields: { plate: string } });
  assertEquals((await gql(user("u1"), `{ cars { count } }`)).data, { cars: { count: 0 } });
  assertEquals([stats.builds, reads()], [3, 2]);
  change("Car", { fields: { plate: string }, clp: CLOSED });
  assertStringIncludes(errorOf(await gql(user("u1"), `{ cars { count } }`)), "cars");
});

Deno.test("graphql: a name GraphQL cannot take leaves out its class or its field, not the schema", async () => {
  const { names, left } = classNames([
    "Note",
    "note",
    "NoteWhereInput",
    "_User",
    "User",
    "Health",
    "Query",
    "__x",
    "Person",
    "People",
  ]);
  assertEquals(names.get("Note"), { type: "Note", get: "note", find: "notes" });
  assertEquals(names.get("_User")?.type, "User", "the server's class first");
  assertEquals(names.get("Health"), { type: "Health" });
  assertEquals(names.get("Person"), { type: "Person", get: "person" }, "People came first");
  assertEquals(
    [...names.keys()].filter((c) => ["note", "User", "NoteWhereInput", "Query"].includes(c)),
    [],
  );
  assertEquals(left.length, 8, left.join("\n"));

  const { gql } = setup({
    classes: {
      Odd: {
        fields: {
          "a-b": string,
          __c: string,
          id: string,
          "1st": string,
          ok: string,
          odd: { type: "Vector" },
        },
      },
      "Bad-Name": { fields: {} },
      Get: { fields: { ok: string } },
    },
  });
  const type = await gql(master, `{ __type(name: "Odd") { fields { name } } }`);
  assertEquals(type.data.__type.fields.map((f: Doc) => f.name).sort(), [
    "ACL",
    "createdAt",
    "id",
    "objectId",
    "ok",
    "updatedAt",
  ]);
  // A class called like a generic operation: both still work, told apart by their arguments.
  const typed = await gql(master, `{ get(id: "x") { ok } }`);
  assertEquals(typed.errors[0].extensions.code, 101);
  assertEquals(
    (await gql(master, `{ get(className: "Note", objectId: "n1") }`)).data.get.title,
    "public",
  );
});

Deno.test("graphql: generic and typed operations live together, and the typed ones can be turned off", async () => {
  const { gql } = setup();
  assertEquals(
    (await gql(user("u1"), `{ health }`)).data.health,
    "ok",
    "as before the typed schema",
  );
  assertEquals(
    (await gql(user("u1"), `{ health notes { count } find(className: "Note") { results } }`)).data
      .health,
    true,
  );
  const off = setup({ config: { parseSchema: false } });
  assertEquals((await off.gql(user("u1"), `{ health }`)).data.health, "ok");
  assertStringIncludes(errorOf(await off.gql(master, `{ notes { count } }`)), "notes");
  assert(!(await typesFor(off.gql, master)).includes("Note"));
  const logIn =
    `mutation { logIn(input: { username: "a", password: "b" }) { viewer { sessionToken } } }`;
  assertEquals((await off.call(anon, "POST", "/graphql", { query: logIn })).status, 401);
  assertThrows(() => off.graphql.configure({ parseSchema: "no" }), Error, "graphql.parseSchema");
  assertThrows(() => off.graphql.configure({ typed: true }), Error, "graphql.typed");
  // A schema of the project's own replaces both, as always.
  await off.graphql.buildSchema("type Query { mine: String }", { mine: () => "x" });
  assertEquals((await off.graphql.execute("{ mine }")).data.mine, "x");
});

Deno.test("graphql: a multipart form puts its files in the variables, and nowhere else", async () => {
  const { routes, server } = setup({
    answers: {
      "POST /files/a%20b.txt": (body: Doc) => [201, { name: "x_a b.txt", url: `u:${body}` }],
    },
  });
  const post = async (operations: unknown, map: unknown, file = "hi", ctx: any = user("u1")) => {
    const form = new FormData();
    form.set("operations", JSON.stringify(operations));
    form.set("map", JSON.stringify(map));
    form.set("0", new File([file], "a b.txt", { type: "text/plain" }));
    const req = new Request("http://x/graphql", { method: "POST", body: form });
    const res: Response = await routes[0].handler(req, { ...ctx, user: { objectId: "u1" } });
    return { status: res.status, body: await res.json() };
  };
  const query =
    `mutation ($u: Upload!) { createFile(input: { upload: $u }) { fileInfo { name url } } }`;
  const ok = await post({ query, variables: { u: null } }, { 0: ["variables.u"] });
  assertEquals(ok.body.data.createFile.fileInfo, { name: "x_a b.txt", url: "u:hi" });
  assertEquals(server.calls[0].headers["content-type"], "text/plain");
  for (
    const map of [
      { 0: ["query"] },
      { 0: ["operationName"] },
      { 0: ["variables.__proto__.u"] },
      { 0: ["variables.other"] },
      { 1: ["variables.u"] },
      { 0: "variables.u" },
    ]
  ) {
    assertEquals(
      (await post({ query, operationName: null, variables: { u: null } }, map)).status,
      400,
      JSON.stringify(map),
    );
  }
  const text = await post({ query, variables: { u: "not a file" } }, {});
  assertStringIncludes(text.body.errors[0].message, "not a valid Upload");
  assertEquals(server.calls.length, 1);
});

Deno.test("graphql: ids, cursors, pages, ACLs and constraints are Parse's", () => {
  assertEquals(toGlobalId("_User", "HUkCjWvQbU"), "X1VzZXI6SFVrQ2pXdlFiVQ==");
  assertEquals(fromGlobalId("X1VzZXI6SFVrQ2pXdlFiVQ=="), {
    className: "_User",
    objectId: "HUkCjWvQbU",
  });
  assertEquals(fromGlobalId("no"), { className: "", objectId: "" });
  assertEquals(toCursor(1), "YXJyYXljb25uZWN0aW9uOjE=");

  const page = (skip: number, limit: number, fromEnd = false) => ({ skip, limit, fromEnd });
  assertEquals(pageOf({}), page(0, 100));
  assertEquals(pageOf({ first: 5000 }), page(0, 1000));
  assertEquals(pageOf({ skip: 1, first: 3, after: toCursor(4) }), page(6, 3));
  assertEquals(pageOf({ first: 5, last: 2 }), page(3, 2));
  assertEquals(pageOf({ last: 2 }), page(0, 2, true));
  assertEquals(pageOf({ before: toCursor(3) }), page(0, 3));
  assertEquals(pageOf({ after: toCursor(1), before: toCursor(3) }), page(2, 1));
  for (const bad of [{ first: -1 }, { skip: -1 }, { last: -1 }, { after: "x" }]) {
    assertThrows(() => pageOf(bad));
  }

  const acl = { "*": { read: true, write: false }, u1: { read: true, write: true } };
  const input = {
    public: acl["*"],
    users: [{ userId: toGlobalId("_User", "u1"), ...acl.u1 }],
    roles: [{ roleName: "staff", read: true, write: false }],
  };
  assertEquals(restAcl(input), { ...acl, "role:staff": { read: true, write: false } });
  assertEquals(
    shownAcl({
      "*": { r: true },
      u1: { r: true, w: true },
      "role:staff": { r: true },
      "tenant:t": { r: true },
    }),
    input,
  );
  assertEquals(shownAcl(undefined).public, { read: true, write: true });

  const classes = new Map([["Note", {
    className: "Note",
    fields: { meta: { type: "Object" }, boss: pointer("Note") },
  }]]);
  const where = (w: Doc) => restWhere(w, "Note", classes);
  assertEquals(
    where({ meta: { lessThan: { key: "a", value: 2 }, greaterThan: { key: "a", value: 0 } } }),
    {
      $and: [{ "meta.a": { $lt: 2 } }, { "meta.a": { $gt: 0 } }],
    },
  );
  assertEquals(where({ boss: { have: { id: { equalTo: toGlobalId("Note", "n1") } } } }), {
    boss: { $inQuery: { className: "Note", where: { objectId: { $eq: "n1" } } } },
  });
  assertEquals(where({ OR: [{ title: { equalTo: "a" } }], title: null }), {
    $or: [{ title: { $eq: "a" } }],
  });
  assertEquals(where({ title: { text: { search: { term: "x", caseSensitive: true } } } }), {
    title: { $text: { $search: { $term: "x", $caseSensitive: true } } },
  });
});

Deno.test("graphql: a file the caller may not read keeps its name, with an empty url", async () => {
  const { gql, db } = setup({
    classes: { Doc: { fields: { title: string, photo: { type: "File" } } } },
  });
  // The CRUD signs the url of what the caller may read, and takes away the others.
  await db.create("Doc", { title: "a", photo: { __type: "File", name: "secret.png" } });
  await db.create("Doc", { title: "b", photo: { __type: "File", name: "mine.png", url: "u:1" } });
  const r = await gql(
    user("u1"),
    `{ docs(order: [title_ASC]) { edges { node { title photo { name url } } } } }`,
  );
  assertEquals(r, {
    data: {
      docs: {
        edges: [
          { node: { title: "a", photo: { name: "secret.png", url: "" } } },
          { node: { title: "b", photo: { name: "mine.png", url: "u:1" } } },
        ],
      },
    },
  });
});
