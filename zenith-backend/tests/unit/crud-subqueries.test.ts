/**
 * `$inQuery` / `$notInQuery` and `$select` / `$dontSelect` in /classes: the CRUD runs each subquery as
 * the caller, with the CLP and read ACL of its class, and the database only sees `field.objectId`
 * `$in`/`$nin` a list of ids, or `field` `$in`/`$nin` a list of values.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { listQuery } from "../../src/traits/rest/owned-records.ts";

type Doc = Record<string, any>;

const get = (o: Doc, path: string): unknown =>
  path.split(".").reduce<any>((x, k) => (x == null ? undefined : x[k]), o);

/** Evaluates the subset of MongoDB filters the CRUD produces. */
function matches(o: Doc, where: Doc): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (k === "$or") return (cond as Doc[]).some((w) => matches(o, w));
    if (k === "$and") return (cond as Doc[]).every((w) => matches(o, w));
    if (k === "$nor") return !(cond as Doc[]).some((w) => matches(o, w));
    if (k.includes("$")) throw new Error(`fake db: unexpected operator ${k}`);
    const v = get(o, k);
    if (cond && typeof cond === "object" && !Array.isArray(cond)) {
      return Object.entries(cond).every(([op, x]) => {
        if (op === "$in") return (x as unknown[]).includes(v);
        if (op === "$nin") return !(x as unknown[]).includes(v);
        if (op === "$ne") return v !== x;
        if (op === "$exists") return (v !== undefined) === x;
        throw new Error(`fake db: unexpected operator ${op}`);
      });
    }
    return v === cond;
  });
}

function setup(clp: Record<string, Doc> = {}) {
  const rows: Record<string, Doc[]> = {
    Post: [
      { objectId: "p1", title: "public" },
      { objectId: "p2", title: "ana only", ACL: { u1: { r: true, w: true } } },
      { objectId: "p3", title: "public too" },
    ],
    Comment: [
      { objectId: "c1", post: { __type: "Pointer", className: "Post", objectId: "p1" } },
      { objectId: "c2", post: { __type: "Pointer", className: "Post", objectId: "p2" } },
      { objectId: "c3", post: { __type: "Pointer", className: "Post", objectId: "p3" } },
    ],
    Team: [
      { objectId: "t1", city: "Bogota", info: { country: "CO" } },
      { objectId: "t2", city: "Lima", info: { country: "PE" }, ACL: { u1: { r: true, w: true } } },
      { objectId: "t3", city: "Quito", info: { country: "EC" } },
      { objectId: "t4", info: { country: "CO" } },
    ],
    Fan: [
      { objectId: "f1", hometown: "Bogota", country: "CO" },
      { objectId: "f2", hometown: "Lima", country: "PE" },
      { objectId: "f3", hometown: "Cali", country: "CO" },
    ],
    _Session: [{ objectId: "s1", user: "u1" }],
  };
  const seen: Array<{ className: string; where: Doc }> = [];
  const db = {
    find: async (className: string, where: Doc, opts: { limit?: number } = {}) => {
      seen.push({ className, where });
      const out = (rows[className] ?? []).filter((r) => matches(r, where));
      return structuredClone(out.slice(0, opts.limit ?? out.length));
    },
  };
  const schema = {
    resolve: async (c: string) => (rows[c] ? { className: c, clp: clp[c] } : null),
  };
  const cloud = { runBeforeFind: async () => {}, runAfterFind: async () => {} };
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  return { crud, seen, rows };
}

const ana = { user: { objectId: "u1", roles: [] } };
const ben = { user: { objectId: "u2", roles: [] } };
const ids = (r: { results: Doc[] }) => r.results.map((x) => x.objectId).sort();
const inPosts = (where: Doc) => ({
  where: { post: { $inQuery: { className: "Post", where } } },
});

Deno.test("$inQuery: a user only matches through objects of the subclass they may read", async () => {
  const { crud } = setup();
  assertEquals(ids(await crud.listClass("Comment", inPosts({}), ana)), ["c1", "c2", "c3"]);
  assertEquals(ids(await crud.listClass("Comment", inPosts({}), ben)), ["c1", "c3"], "p2 hidden");
  assertEquals(
    ids(await crud.listClass("Comment", inPosts({ title: "ana only" }), ben)),
    [],
    "a subquery cannot probe a hidden object",
  );
});

Deno.test("$notInQuery: excludes only the objects the caller may read", async () => {
  const { crud } = setup();
  const q = {
    where: { post: { $notInQuery: { className: "Post", where: { title: "ana only" } } } },
  };
  assertEquals(ids(await crud.listClass("Comment", q, ana)), ["c1", "c3"]);
  // Ben cannot read p2, so the subquery is empty for him and excludes nothing: the result does not
  // reveal that p2 exists.
  assertEquals(ids(await crud.listClass("Comment", q, ben)), ["c1", "c2", "c3"]);
});

Deno.test("$inQuery: the database never sees the subquery, only ids", async () => {
  const { crud, seen } = setup();
  await crud.listClass("Comment", inPosts({ title: "public" }), ben);
  const main = seen.find((s) => s.className === "Comment")!;
  assert(!JSON.stringify(main.where).includes("$inQuery"), JSON.stringify(main.where));
  assert(JSON.stringify(main.where).includes('"post.objectId":{"$in":["p1"]}'));
  const sub = seen.find((s) => s.className === "Post")!;
  assert(JSON.stringify(sub.where).includes("ACL"), "the subquery carries the read ACL");
});

Deno.test("$inQuery: the CLP find of the subclass and server classes are enforced", async () => {
  const { crud } = setup({ Post: { find: { "role:admin": true } } });
  const err = await assertRejects(() => crud.listClass("Comment", inPosts({}), ben), ZenithError);
  assertEquals(err.httpStatus, 403);
  const server = { where: { s: { $inQuery: { className: "_Session", where: {} } } } };
  const err2 = await assertRejects(() => crud.listClass("Comment", server, ben), ZenithError);
  assertEquals(err2.httpStatus, 403);
  const master = await crud.listClass("Comment", inPosts({}), { master: true });
  assertEquals(ids(master), ["c1", "c2", "c3"], "the master key bypasses CLP and ACL");
});

Deno.test("$inQuery: nested and inside $or; bounded count", async () => {
  const { crud } = setup();
  const nested = {
    where: {
      $or: [
        { post: { $inQuery: { className: "Post", where: { title: "public" } } } },
        { post: { $inQuery: { className: "Post", where: { title: "public too" } } } },
      ],
    },
  };
  assertEquals(ids(await crud.listClass("Comment", nested, ben)), ["c1", "c3"]);
  const many = {
    where: Object.fromEntries(
      Array.from(
        { length: 6 },
        (_, i) => [`f${i}`, { $inQuery: { className: "Post", where: {} } }],
      ),
    ),
  };
  const err = await assertRejects(() => crud.listClass("Comment", many, ben), ZenithError);
  assertEquals(err.httpStatus, 400);
});

const selectTeams = (where: Doc, key = "city", op = "$select") => ({
  where: { hometown: { [op]: { query: { className: "Team", where }, key } } },
});

Deno.test("$select: keeps the objects whose field equals the key of a matched object", async () => {
  const { crud } = setup();
  assertEquals(ids(await crud.listClass("Fan", selectTeams({}), ana)), ["f1", "f2"]);
  assertEquals(ids(await crud.listClass("Fan", selectTeams({ city: "Quito" }), ana)), []);
  assertEquals(ids(await crud.listClass("Fan", selectTeams({ city: "Nowhere" }), ana)), []);
  // A dotted key reads into nested objects; t4 has no city and adds nothing.
  const byCountry = {
    where: {
      country: {
        $select: { query: { className: "Team", where: { city: "Bogota" } }, key: "info.country" },
      },
    },
  };
  assertEquals(ids(await crud.listClass("Fan", byCountry, ana)), ["f1", "f3"]);
  // Next to other conditions on the same field.
  const both = { where: { hometown: { $ne: "Bogota", ...selectTeams({}).where.hometown } } };
  assertEquals(ids(await crud.listClass("Fan", both, ana)), ["f2"]);
});

Deno.test("$select / $dontSelect: objects the caller may not read in the subquery do not leak", async () => {
  const { crud } = setup();
  assertEquals(ids(await crud.listClass("Fan", selectTeams({}), ben)), ["f1"], "t2 hidden");
  assertEquals(
    ids(await crud.listClass("Fan", selectTeams({ city: "Lima" }), ben)),
    [],
    "a subquery cannot probe a hidden object",
  );
  const dont = (where: Doc) => selectTeams(where, "city", "$dontSelect");
  assertEquals(ids(await crud.listClass("Fan", dont({}), ana)), ["f3"]);
  // Ben cannot read t2, so Lima is not excluded for him: the result does not reveal that t2 exists.
  assertEquals(ids(await crud.listClass("Fan", dont({}), ben)), ["f2", "f3"]);
  assertEquals(ids(await crud.listClass("Fan", dont({ city: "Lima" }), ben)), ["f1", "f2", "f3"]);
});

Deno.test("$select: the database never sees the subquery, only values", async () => {
  const { crud, seen } = setup();
  await crud.listClass("Fan", selectTeams({ city: "Bogota" }), ben);
  const main = seen.find((s) => s.className === "Fan")!;
  assert(!JSON.stringify(main.where).includes("$select"), JSON.stringify(main.where));
  assert(JSON.stringify(main.where).includes('"hometown":{"$in":["Bogota"]}'));
  const sub = seen.find((s) => s.className === "Team")!;
  assert(JSON.stringify(sub.where).includes("ACL"), "the subquery carries the read ACL");
});

Deno.test("$select / $dontSelect: the CLP find of the subclass and server classes are enforced", async () => {
  const { crud } = setup({ Team: { find: { "role:admin": true } } });
  for (const op of ["$select", "$dontSelect"]) {
    const err = await assertRejects(
      () => crud.listClass("Fan", selectTeams({}, "city", op), ben),
      ZenithError,
    );
    assertEquals(err.httpStatus, 403, op);
  }
  const server = {
    where: { hometown: { $select: { query: { className: "_Session", where: {} }, key: "user" } } },
  };
  const err = await assertRejects(() => crud.listClass("Fan", server, ben), ZenithError);
  assertEquals(err.httpStatus, 403);
  const master = await crud.listClass("Fan", selectTeams({}), { master: true });
  assertEquals(ids(master), ["f1", "f2"], "the master key bypasses CLP and ACL");
});

Deno.test("$select / $dontSelect: wrong shapes are 102, for users and for the master key", async () => {
  const { crud } = setup();
  const bad: unknown[] = [
    "Team",
    [],
    { query: { className: "Team", where: {} } },
    { key: "city" },
    { query: "Team", key: "city" },
    { query: { className: "Team", where: {} }, key: 5 },
    { query: { className: "Team", where: {} }, key: "city", extra: true },
    { query: { className: "Team", where: {}, pipeline: [] }, key: "city" },
    { query: { className: "Team", where: { $where: "1" } }, key: "city" },
  ];
  for (const op of ["$select", "$dontSelect"]) {
    for (const sel of bad) {
      const q = { where: { hometown: { [op]: sel } } };
      const err = await assertRejects(() => crud.listClass("Fan", q, ben), ZenithError);
      assertEquals([err.code, err.httpStatus], [102, 400], `${op} ${JSON.stringify(sel)}`);
    }
    for (const sel of ["Team", { query: { className: "Team", where: {} } }, { key: "city" }]) {
      const q = { where: { hometown: { [op]: sel } } };
      const err = await assertRejects(
        () => crud.listClass("Fan", q, { master: true }),
        ZenithError,
      );
      assertEquals(err.code, 102, `master ${op} ${JSON.stringify(sel)}`);
    }
  }
  const acl = selectTeams({}, "ACL");
  const err = await assertRejects(() => crud.listClass("Fan", acl, ben), ZenithError);
  assertEquals(err.code, 105, "the ACL is not a key a client may select");
});

Deno.test("$select: counts against the subquery budget", async () => {
  const { crud } = setup();
  const many = {
    where: Object.fromEntries(
      Array.from(
        { length: 6 },
        (_, i) => [`f${i}`, { $select: { query: { className: "Team", where: {} }, key: "city" } }],
      ),
    ),
  };
  const err = await assertRejects(() => crud.listClass("Fan", many, ben), ZenithError);
  assertEquals([err.code, err.httpStatus], [102, 400]);
});

Deno.test("the business pieces' lists refuse every subquery: only the /classes CRUD resolves them", () => {
  for (const op of ["$inQuery", "$notInQuery"]) {
    const where = { owner: { [op]: { className: "Team", where: {} } } };
    const err = assertThrows(() => listQuery({ where }), ZenithError);
    assertEquals(err.code, 102, op);
  }
  for (const op of ["$select", "$dontSelect"]) {
    const where = { city: { [op]: { query: { className: "Team", where: {} }, key: "city" } } };
    const err = assertThrows(() => listQuery({ where }), ZenithError);
    assertEquals(err.code, 102, op);
  }
  // What it matches on is checked by /classes only.
  const text = { $and: [{ name: { $text: { $search: { $term: "x" } } } }] };
  assertEquals(assertThrows(() => listQuery({ where: text }), ZenithError).code, 102);
});
