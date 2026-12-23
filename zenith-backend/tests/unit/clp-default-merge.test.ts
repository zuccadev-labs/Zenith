/**
 * The implicit default CLP (every operation `{"*": true}`) means "any signed-in user": it never opens writes to
 * anonymous callers. Restricting one operation of it with `PUT /schemas` must not turn its other rules into explicit
 * public grants (before, tightening `get` opened anonymous creates and new fields).
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { fakeDb } from "./_fake_db.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { clpAllows, isImplicitDefaultClp } from "../../src/traits/rest/crud.guard.ts";
import { ZenithError } from "../../src/core/errors.ts";

function setup() {
  const base = fakeDb();
  const db = {
    ...base,
    findOne: async (c: string, where: Record<string, unknown>) =>
      (await base.find(c, where))[0] ?? null,
    listClasses: async () => Object.keys(base.rows),
  };
  const { schema, "schema-routes": routes } = (SchemaManagementTrait as any).create({
    traits: { db },
  });
  const cloud = {
    runBeforeSave: async () => {},
    runAfterSave: async () => {},
    runBeforeFind: async () => {},
    runAfterFind: async () => {},
  };
  const { crud } = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  const route = (m: string, p: string) => routes.find((r: any) => r.method === m && r.path === p);
  return { schema, crud, route };
}

const ANON = { master: false, user: null, anonymous: true };
const ANA = { master: false, user: { objectId: "ana", roles: [] } };

async function call(route: any, method: string, path: string, body: unknown) {
  return await route.handler(
    new Request(`http://x${path}`, { method, body: JSON.stringify(body) }),
    { params: { className: path.split("/").pop() } },
  );
}

Deno.test("CLP: restricting one operation of the implicit default does not open anonymous writes", async () => {
  const { schema, crud, route } = setup();
  await call(route("POST", "/schemas/:className"), "POST", "/schemas/ClpNote", {
    fields: { text: { type: "String" } },
  });
  assert(isImplicitDefaultClp((await schema.resolve("ClpNote")).clp));

  const res = await call(route("PUT", "/schemas/:className"), "PUT", "/schemas/ClpNote", {
    classLevelPermissions: { get: { requiresAuthentication: true } },
  });
  assertEquals(res.status, 200);
  const clp = (await schema.resolve("ClpNote")).clp;
  assertEquals(clp.get, { requiresAuthentication: true });

  for (const op of ["create", "update", "delete", "addField"] as const) {
    assertEquals(clpAllows(clp, op, ANON as any), false, `anonymous ${op}`);
    assertEquals(clpAllows(clp, op, ANA as any), true, `signed-in ${op}`);
  }
  // Reads keep their meaning: public find and count, `get` now needs a session.
  assertEquals(clpAllows(clp, "find", ANON as any), true);
  assertEquals(clpAllows(clp, "get", ANON as any), false);

  const err = await assertRejects(
    () => crud.createObject("ClpNote", { text: "x", ACL: { "*": { r: true, w: true } } }, ANON),
    ZenithError,
  );
  assertEquals(err.code, 119);
  const made = await crud.createObject("ClpNote", { text: "hi" }, ANA);
  assert(made.objectId);
});

Deno.test("CLP: an explicit public write, or a change to a non-default CLP, still merges", async () => {
  const { schema, route } = setup();
  await call(route("POST", "/schemas/:className"), "POST", "/schemas/ClpWall", {
    fields: { text: { type: "String" } },
    classLevelPermissions: { find: { "*": true }, create: { "*": true } },
  });
  await call(route("PUT", "/schemas/:className"), "PUT", "/schemas/ClpWall", {
    classLevelPermissions: { get: { requiresAuthentication: true } },
  });
  const clp = (await schema.resolve("ClpWall")).clp;
  // The operator chose a public create on purpose: it stays.
  assertEquals(clp.create, { "*": true });
  assertEquals(clpAllows(clp, "create", ANON as any), true);
  assertEquals(clp.get, { requiresAuthentication: true });
});
