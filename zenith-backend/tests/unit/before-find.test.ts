/** What a `beforeFind` leaves in `request.query` is what the class is read with, and `maxLimit`. */
import { assertEquals, assertRejects } from "@std/assert";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { queryDb } from "./_query_db.ts";

type Doc = Record<string, any>;

const user = { appId: "a", auth: { userId: "u1", roles: [] } };
const master = { appId: "a", masterKey: true };

function setup(beforeFind: (r: Doc) => void = () => {}, rows = 3) {
  const open = { "*": true };
  const def = {
    className: "Note",
    fields: { n: { type: "Number" }, owner: { type: "String" } },
    clp: { find: open, get: open, count: open },
  };
  const db = queryDb({
    Note: Array.from({ length: rows }, (_, i) => ({
      objectId: `n${i}`,
      n: i,
      owner: i ? "ana" : "bob",
      ACL: { "*": { read: true, r: true } },
    })),
  });
  const seen: Doc[] = [];
  const noop = async () => {};
  const cloud = {
    runBeforeFind: async (_c: string, r: Doc) => {
      seen.push({ isGet: r.isGet });
      beforeFind(r);
    },
    runAfterFind: noop,
  };
  const schema = { resolve: async () => def, validate: () => ({ valid: true, errors: [] }) };
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  const list = async (q: Doc = {}, ctx: Doc = user) =>
    (await crud.listClass("Note", q, ctx)).results.map((r: Doc) => r.objectId);
  return { crud, list, seen };
}

Deno.test("beforeFind: a query it changes or replaces is the one that runs", async () => {
  assertEquals(await setup().list(), ["n0", "n1", "n2"]);
  assertEquals(await setup((r) => r.query.where.owner = "ana").list(), ["n1", "n2"]);
  assertEquals(await setup((r) => r.query.where = { owner: "ana" }).list(), ["n1", "n2"]);
  assertEquals(await setup((r) => r.query = { where: { owner: "ana" }, limit: 1 }).list(), ["n1"]);
  assertEquals(await setup((r) => r.query.limit = 1).list(), ["n0"]);
  const counted = await setup((r) => r.query.where = { owner: "ana" }).crud
    .listClass("Note", { count: "1" }, user);
  assertEquals(counted.count, 2);
  await assertRejects(() => setup((r) => r.query.where = "ana").list());
  await assertRejects(() => setup((r) => r.query = undefined).list());
});

Deno.test("beforeFind: narrows a read by id too, and knows it is one", async () => {
  const { crud, list, seen } = setup((r) => r.query.where = { ...r.query.where, owner: "ana" });
  assertEquals((await crud.getObject("Note", "n1", {}, user)).objectId, "n1");
  await assertRejects(() => crud.getObject("Note", "n0", {}, user), Error, "not found");
  await list();
  assertEquals(seen, [{ isGet: true }, { isGet: true }, { isGet: false }]);
});

Deno.test("maxLimit: cuts a client's page, never the master key's", async () => {
  const { crud, list } = setup(undefined, 1500);
  assertEquals((await list({ limit: 1200 })).length, 1000);
  assertEquals((await list({ limit: 1200 }, master)).length, 1200);
  crud.configure({ maxLimit: 1100 });
  assertEquals((await list({ limit: 1200 })).length, 1100);
  for (const maxLimit of [0, 1.5, "10"]) {
    await assertRejects(async () => crud.configure({ maxLimit }));
  }
});
