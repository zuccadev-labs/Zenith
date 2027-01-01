/**
 * `/zen/search` reads through the CRUD as the caller: classes defined in the schema and open by CLP `find`, the
 * read ACL in the query, server classes and closed (trait) classes skipped for users; the master key sees all.
 * Also the OpenSearch adapter's read-ACL filter (`_readers`).
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { RateLimitTrait } from "../../src/traits/security/ratelimit.trait.ts";
import { SearchTrait } from "../../src/traits/search/search.trait.ts";
import {
  createOpenSearchAdapter,
  readPrincipals,
} from "../../src/adapters/database/opensearch.adapter.ts";
import { anon, keyOnly, master, routerFor, user } from "./_route_harness.ts";
import { CLOSED, cloudStub, queryDb, schemaOf } from "./_query_db.ts";

function setup() {
  const db = queryDb({
    Note: [
      { objectId: "n1", title: "alpha public" },
      { objectId: "n2", title: "alpha secret", ACL: { u1: { r: true, w: true } } },
      { objectId: "n3", title: "alpha team", ACL: { "role:team": { r: true } } },
      { objectId: "n4", title: "beta", ACL: { "*": { r: true } } },
    ],
    Contact: [{ objectId: "c1", name: "alpha contact" }],
    Vault: [{ objectId: "v1", label: "alpha vault" }],
    _User: [{ objectId: "u1", username: "alpha" }],
  });
  const schema = schemaOf({
    Note: { fields: { title: { type: "String" } } },
    Contact: { clp: CLOSED, fields: {} },
    Vault: {
      clp: { find: { requiresAuthentication: true } },
      fields: { label: { type: "String" } },
    },
  });
  const cloud = cloudStub();
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  const s = (SearchTrait as any).create({ traits: { db, schema, crud } });
  return { db, cloud, call: routerFor(s.search_routes), search: s.search };
}

const ids = (b: any) => b.results.map((r: any) => r.objectId).sort();

Deno.test("search: a user finds only records its read ACL allows, in classes it may find", async () => {
  const { call } = setup();
  const r = await call(user("u2"), "GET", "/zen/search?q=alpha&types=Note,Contact,Vault,_User");
  assertEquals(r.status, 400, "a server class name is not a valid type");

  const u2 = await call(user("u2"), "GET", "/zen/search?q=alpha&types=Note,Contact,Vault");
  assertEquals(u2.status, 200);
  assertEquals(ids(u2.body), ["n1", "v1"], "no n2 (ACL), no n3 (role), no Contact (closed)");

  const u1 = await call(user("u1"), "GET", "/zen/search?q=alpha&types=Note");
  assertEquals(ids(u1.body), ["n1", "n2"]);

  const team = await call(user("u3", ["team"]), "GET", "/zen/search?q=alpha&types=Note");
  assertEquals(ids(team.body), ["n1", "n3"]);

  const all = await call(master, "GET", "/zen/search?q=alpha&types=Note,Contact,Vault");
  assertEquals(ids(all.body), ["c1", "n1", "n2", "n3", "v1"]);
});

Deno.test("search: the ACL is in the database query, and triggers run as in /classes", async () => {
  const { call, db, cloud } = setup();
  await call(user("u2"), "GET", "/zen/search?q=alpha&types=Note");
  const q = db.seen.find((s) => s.className === "Note")!;
  assert(JSON.stringify(q.where).includes("ACL.u2.r"), JSON.stringify(q.where));
  assert(JSON.stringify(q.where).includes("$regex"), "the term is matched by the database");
  assert(cloud.log.includes("beforeFind:Note") && cloud.log.includes("afterFind:Note"));
});

Deno.test("search: the term is a literal, not a pattern; long terms are refused", async () => {
  const { call } = setup();
  assertEquals((await call(master, "GET", "/zen/search?q=.*&types=Note")).body.results, []);
  const long = "a".repeat(200);
  assertEquals((await call(user("u1"), "GET", `/zen/search?q=${long}`)).status, 400);
});

Deno.test("search: suggestions follow the same rules", async () => {
  const { call } = setup();
  const u = await call(user("u2"), "GET", "/zen/search/suggest?q=al");
  assertEquals(u.body.suggestions, [], "Contact is closed to users");
  const m = await call(master, "GET", "/zen/search/suggest?q=al");
  assertEquals(m.body.suggestions.map((s: any) => s.objectId), ["c1"]);
});

Deno.test("search: anonymous is a 401; an API key reads public records with data:read", async () => {
  const { call } = setup();
  assertEquals((await call(anon, "GET", "/zen/search?q=alpha")).status, 401);
  const k = await call(keyOnly, "GET", "/zen/search?q=alpha&types=Note");
  assertEquals(k.status, 200);
  assertEquals(ids(k.body), ["n1"]);
});

Deno.test("search: by meaning, a user gets only what it may read, whatever the index proposes", async () => {
  const db = queryDb({
    Note: [
      { objectId: "n1", title: "alpha" },
      { objectId: "n2", title: "secret", ACL: { u1: { r: true } } },
    ],
  });
  const schema = schemaOf({ Note: { fields: { title: { type: "String" } } } });
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud: cloudStub() } });
  const asked: any[] = [];
  const vectordb = {
    embed: async () => [1, 0],
    listCollections: async () => [{ name: "search-Note" }],
    // A stale index: it proposes an object that changed its ACL, and one that no longer exists.
    search: async (...a: any[]) => {
      asked.push(a);
      return ["n2", "gone", "n1"].map((id, i) => ({ id, score: 1 - i / 10, metadata: {} }));
    },
  };
  const s = (SearchTrait as any).create({ traits: { db, schema, crud, vectordb } });
  const call = routerFor(s.search_routes);
  const off = await call(master, "GET", "/zen/search?q=alpha&mode=semantic");
  assertEquals(
    [off.status, off.body.code],
    [501, 502],
    "not configured: an error, not a text search",
  );
  s.search.configure({ semantic: { classes: ["Note"] } }, { appId: "a" });
  const u2 = await call(user("u2", ["team"]), "GET", "/zen/search?q=first letter&mode=semantic");
  assertEquals(ids(u2.body), ["n1"]);
  assertEquals(asked[0][2].filter, { readers: ["*", "u2", "role:team"] });
  const m = await call(master, "GET", "/zen/search?q=first letter&mode=semantic");
  assertEquals(m.body.results.map((r: any) => r.objectId), ["n2", "n1"]);
  const other = await call(master, "GET", "/zen/search?q=x&mode=semantic&types=Contact");
  assertEquals(other.status, 400);
});

Deno.test("search: by meaning, each caller has a limit; the master key and text searches do not", async () => {
  const db = queryDb({ Note: [{ objectId: "n1", title: "alpha" }] });
  const schema = schemaOf({ Note: { fields: { title: { type: "String" } } } });
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud: cloudStub() } });
  const { ratelimit } = (RateLimitTrait as any).create({ traits: {} });
  let paid = 0;
  const vectordb = {
    embed: async () => (paid++, [1, 0]),
    listCollections: async () => [],
    search: async () => [],
  };
  const s = (SearchTrait as any).create({ traits: { db, schema, crud, vectordb, ratelimit } });
  const call = routerFor(s.search_routes);
  const search = (who: any, mode = "&mode=semantic") =>
    call(who, "GET", `/zen/search?q=alpha${mode}`);
  const statuses = async (who: any, n: number) => {
    const all = [];
    for (let i = 0; i < n; i++) all.push((await search(who)).status);
    return all;
  };
  // One window: the clock may pass to the next minute halfway.
  const left = 60_000 - (Date.now() % 60_000);
  if (left < 5_000) await new Promise((r) => setTimeout(r, left));
  s.search.configure({ semantic: { classes: ["Note"], perUserPerMinute: 2 } }, { appId: "a" });
  assertEquals(await statuses(user("u1"), 3), [200, 200, 429]);
  assertEquals((await search(user("u1"))).body.code, 155);
  assertEquals(await statuses(keyOnly, 3), [200, 200, 429]);
  assertEquals(await statuses(user("u2"), 1), [200]);
  assertEquals(paid, 5, "a refused search pays for nothing");
  assertEquals(await statuses(master, 4), [200, 200, 200, 200]);
  await s.search.semanticSearch("alpha");
  assertEquals((await search(user("u1"), "")).status, 200);

  s.search.configure({ semantic: { classes: ["Note"] } }, { appId: "a" });
  assertEquals((await statuses(user("u3"), 21)).indexOf(429), 20);
  assertThrows(
    () =>
      s.search.configure({ semantic: { classes: ["Note"], perUserPerMinute: 0 } }, { appId: "a" }),
    Error,
    "perUserPerMinute",
  );
});

Deno.test("opensearch: documents carry their read principals; a caller's search is filtered by them", async () => {
  assertEquals(readPrincipals(undefined), ["*"]);
  assertEquals(
    readPrincipals({ u1: { r: true, w: true }, u2: { w: true }, "role:a": { r: true } }),
    [
      "u1",
      "role:a",
    ],
  );
  const calls: any[] = [];
  const client = {
    index: async (x: any) => void calls.push(x),
    search: async (x: any) => {
      calls.push(x);
      return { body: { hits: { hits: [{ _source: { a: 1, _readers: ["u1"] }, _score: 2 }] } } };
    },
    indices: { putMapping: async (x: any) => void calls.push(x) },
  };
  const os = createOpenSearchAdapter(client);
  await os.indexDocument("Note", "n1", { title: "t", ACL: { u1: { r: true } } });
  assertEquals(calls[0].body._readers, ["u1"]);

  const hits = await os.search("Note", { match: { title: "t" } }, {
    caller: { master: false, user: { objectId: "u2", roles: ["team"] } },
  });
  assertEquals(hits, [{ a: 1, _score: 2 }], "_readers is not returned");
  assertEquals(calls[1].body.query.bool.filter, [{
    terms: { _readers: ["*", "u2", "role:team"] },
  }]);

  await os.search("Note", { match_all: {} }, { caller: { master: true, user: null } });
  assertEquals(calls[2].body.query, { match_all: {} }, "the master key is not filtered");

  await os.vectorSearch("Note", "v", [1, 2], 5, { master: false, user: null });
  assertEquals(calls[3].body.post_filter, { terms: { _readers: ["*"] } });

  await os.ensureAclMapping!("Note");
  assertEquals(calls[4].body.properties._readers.type, "keyword");
});

Deno.test("search: encrypted and protected fields are neither searched nor sent to an index", async () => {
  const db = queryDb({ Note: [{ objectId: "n1", title: "alpha", ssn: "x", pay: "alpha" }] });
  const schema = schemaOf({
    Note: {
      clp: { find: { "*": true }, get: { "*": true }, protectedFields: { "*": ["pay"] } },
      fields: {
        title: { type: "String" },
        ssn: { type: "String", sensitive: true },
        pay: { type: "String" },
      },
    },
  });
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud: cloudStub() } });
  const asked: string[] = [];
  const s = (SearchTrait as any).create({
    traits: {
      db: {
        ...db,
        find: (c: string, where: unknown, o: unknown) => {
          asked.push(JSON.stringify(where));
          return (db as any).find(c, where, o);
        },
      },
      schema,
      crud: {
        ...crud,
        listClass: (c: string, q: any, ctx: unknown) => {
          asked.push(JSON.stringify(q.where));
          return crud.listClass(c, q, ctx);
        },
      },
    },
  });
  const call = routerFor(s.search_routes);
  const r = await call(user("u2"), "GET", "/zen/search?q=alpha&types=Note");
  assertEquals([r.status, ids(r.body)], [200, ["n1"]], "a protected field does not hide the class");
  assert(asked.length > 0 && !asked.some((w) => w.includes("ssn") || w.includes("pay")));
});
