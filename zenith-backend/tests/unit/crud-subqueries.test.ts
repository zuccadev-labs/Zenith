/**
 * `$inQuery` / `$notInQuery` in /classes: the CRUD runs each subquery as the caller, with the CLP and
 * read ACL of its class, and the database only sees `field.objectId` `$in`/`$nin` a list of ids.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";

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
