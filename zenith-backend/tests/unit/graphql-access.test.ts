/**
 * `/graphql` resolves through the CRUD as the caller: CLP, read/write ACL, `where` checked like `/classes`, default
 * ACL on create, triggers; server and closed classes for the master key only. Introspection works; GET runs
 * queries only; size, operation and depth limits.
 */
import { assert, assertEquals } from "@std/assert";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import {
  GraphQLTrait,
  MAX_FIELDS,
  MAX_ROOT_FIELDS,
} from "../../src/traits/graphql/graphql.trait.ts";
import { anon, keyOnly, master, routerFor, user } from "./_route_harness.ts";
import { CLOSED, cloudStub, queryDb, schemaOf } from "./_query_db.ts";

function setup() {
  const db = queryDb({
    Note: [
      { objectId: "n1", title: "public" },
      { objectId: "n2", title: "mine", ACL: { u1: { r: true, w: true } } },
    ],
    Contact: [{ objectId: "c1", name: "closed" }],
    _User: [{ objectId: "u1", username: "ana", email: "ana@example.test" }],
  });
  const schema = schemaOf({
    Note: { fields: { title: { type: "String" } } },
    Contact: { clp: CLOSED, fields: {} },
  });
  const cloud = cloudStub();
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  const g = (GraphQLTrait as any).create({ traits: { crud } });
  const call = routerFor(g["graphql-routes"]);
  const gql = (ctx: any, query: string, variables?: unknown) =>
    call(ctx, "POST", "/graphql", { query, variables });
  return { db, cloud, gql, call };
}

const FIND = `query($c: String!, $w: JSON) { find(className: $c, where: $w) { results } }`;
const ids = (r: any) => r.body.data.find.results.map((x: any) => x.objectId).sort();

Deno.test("graphql: find and get follow the read ACL and the CLP, as /classes", async () => {
  const { gql, cloud } = setup();
  assertEquals(ids(await gql(user("u2"), FIND, { c: "Note" })), ["n1"]);
  assertEquals(ids(await gql(user("u1"), FIND, { c: "Note" })), ["n1", "n2"]);
  assertEquals(ids(await gql(master, FIND, { c: "Note" })), ["n1", "n2"]);
  assert(cloud.log.includes("beforeFind:Note"), "triggers run");

  const hidden = await gql(user("u2"), `{ get(className: "Note", objectId: "n2") }`);
  assertEquals(hidden.body.data.get, null);
  assertEquals(hidden.body.errors[0].extensions.code, 101, "not found, as /classes");

  for (const c of ["Contact", "_User", "Ghost"]) {
    const r = await gql(user("u1"), FIND, { c });
    assertEquals(r.body.errors[0].extensions.code, 119, c);
  }
  assertEquals(
    ids(await gql(master, FIND, { c: "_User" })),
    ["u1"],
    "the master key keeps full access",
  );
});

Deno.test("graphql: where is checked like /classes", async () => {
  const { gql } = setup();
  const r = await gql(user("u1"), FIND, { c: "Note", w: { $where: "sleep(1000)" } });
  assertEquals(r.body.errors[0].extensions.code, 102);
  const acl = await gql(user("u2"), FIND, { c: "Note", w: { "ACL.u1.r": true } });
  assertEquals(acl.body.errors[0].extensions.code, 105, "the ACL is not queryable");
});

Deno.test("graphql: mutations go through the CRUD (default ACL, write ACL)", async () => {
  const { gql, db } = setup();
  const created = await gql(
    user("u2"),
    `mutation { create(className: "Note", fields: { title: "new" }) }`,
  );
  const id = created.body.data.create.objectId;
  assertEquals(db.rows.Note.find((r) => r.objectId === id)?.ACL, { u2: { r: true, w: true } });

  const denied = await gql(
    user("u2"),
    `mutation { update(className: "Note", objectId: "n2", fields: { title: "x" }) }`,
  );
  assertEquals(denied.body.errors[0].extensions.code, 101);
  assertEquals(db.rows.Note.find((r) => r.objectId === "n2")?.title, "mine");

  const del = await gql(user("u1"), `mutation { delete(className: "Note", objectId: "n2") }`);
  assertEquals(del.body.data.delete, true);
  const closed = await gql(user("u1"), `mutation { create(className: "Contact", fields: {}) }`);
  assertEquals(closed.body.errors[0].extensions.code, 119);
});

Deno.test("graphql: introspection works for users; anonymous is a 401; API keys go per class", async () => {
  const { gql, call } = setup();
  const r = await gql(user("u1"), "{ __schema { queryType { name } types { name } } }");
  assertEquals(r.body.data.__schema.queryType.name, "Query");
  assertEquals((await gql(anon, "{ health }")).status, 401);
  const k = await gql(keyOnly, FIND, { c: "Note" });
  assertEquals(ids(k), ["n1"]);
  const get = await call(user("u1"), "GET", `/graphql?query=${encodeURIComponent("{ health }")}`);
  assertEquals(get.body.data.health, "ok");
});

Deno.test("graphql: GET runs queries only; limits on operations, depth and size", async () => {
  const { gql, call, db } = setup();
  const m = encodeURIComponent(`mutation { delete(className: "Note", objectId: "n1") }`);
  const viaGet = await call(master, "GET", `/graphql?query=${m}`);
  assert(viaGet.body.errors[0].message.includes("queries only"));
  assert(db.rows.Note.some((r) => r.objectId === "n1"));

  const many = `{ ${
    Array.from({ length: MAX_ROOT_FIELDS + 1 }, (_, i) => `h${i}: health`).join(" ")
  } }`;
  assert((await gql(user("u1"), many)).body.errors[0].message.includes("operations"));

  let deep = "name";
  for (let i = 0; i < 20; i++) deep = `ofType { ${deep} }`;
  const d = await gql(user("u1"), `{ __type(name: "Query") { fields { type { ${deep} } } } }`);
  assert(d.body.errors[0].message.includes("deeper"));

  const big = `{ health ${" ".repeat(40 * 1024)} }`;
  assert((await gql(user("u1"), big)).body.errors[0].message.includes("longer"));
});

Deno.test("graphql: root fields are counted with fragments expanded (inline and named)", async () => {
  let calls = 0;
  const crud = {
    listClass: async () => {
      calls++;
      return { results: [] };
    },
  };
  const g = (GraphQLTrait as any).create({ traits: { crud } });
  const fields = Array.from(
    { length: MAX_ROOT_FIELDS + 1 },
    (_, i) => `f${i}: find(className: "Note") { results }`,
  ).join(" ");
  const inline = await g.graphql.execute(`query { ... on Query { ${fields} } }`, {}, user("u1"));
  assert(inline.errors[0].message.includes("operations"), JSON.stringify(inline.errors));
  const named = await g.graphql.execute(
    `query { ...Many } fragment Many on Query { ${fields} }`,
    {},
    user("u1"),
  );
  assert(named.errors[0].message.includes("operations"), JSON.stringify(named.errors));
  assertEquals(calls, 0);
});

Deno.test("graphql: a fragment bomb is measured in linear time and refused by its field count", async () => {
  const { gql } = setup();
  // Each fragment spreads the next one 10 times with different aliases: 10^6 fields once expanded.
  const levels = 6;
  const defs: string[] = [];
  for (let i = 0; i < levels; i++) {
    const body = i === levels - 1
      ? "name"
      : Array.from({ length: 10 }, (_, k) => `a${k}: ofType { ...F${i + 1} }`).join(" ");
    defs.push(`fragment F${i} on __Type { ${body} }`);
  }
  const t0 = performance.now();
  const r = await gql(user("u1"), `{ __type(name: "Query") { ...F0 } } ${defs.join(" ")}`);
  assert(r.body.errors[0].message.includes("fields"), JSON.stringify(r.body.errors));
  assert(performance.now() - t0 < 2_000);
  assert(MAX_FIELDS < 10 ** 6);
});
