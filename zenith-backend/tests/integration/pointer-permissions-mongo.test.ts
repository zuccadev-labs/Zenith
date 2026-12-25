/**
 * Pointer permissions of a CLP on MongoDB: the queries the CRUD builds for them, with the class made through
 * `POST /schemas` in Parse's own shape.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/pointer-permissions-mongo.test.ts
 */
import { assertEquals, assertRejects } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";
import { ZenithError } from "../../src/core/errors.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name:
    "pointer permissions: find, count, get, update and delete by pointer and by array on MongoDB",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `ptrclp${Date.now()}`;
    const masterKey = crypto.randomUUID();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      const { engine, handler } = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: {},
        // deno-lint-ignore no-explicit-any
      } as any);
      const send = async (method: string, path: string, body?: unknown) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: { "X-Parse-Application-Id": appId, "X-Parse-Master-Key": masterKey },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        // deno-lint-ignore no-explicit-any
        (req as any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler!(req);
        // deno-lint-ignore no-explicit-any
        return { status: r.status, body: await r.json() as any };
      };
      const fields = {
        title: { type: "String" },
        owner: { type: "Pointer", targetClass: "_User" },
        team: { type: "Array" },
      };
      const refused = await send("POST", "/schemas/Bad", {
        fields,
        classLevelPermissions: { find: { pointerFields: ["title"] } },
      });
      assertEquals([refused.status, refused.body.code], [400, 107]);
      const none = Object.fromEntries(
        ["find", "get", "count", "create", "update", "delete", "addField"].map((op) => [op, {}]),
      );
      const made = await send("POST", "/schemas/Case", {
        fields,
        classLevelPermissions: {
          ...none,
          find: { pointerFields: ["team"] },
          count: { pointerFields: ["team"] },
          readUserFields: ["owner"],
          writeUserFields: ["owner"],
        },
      });
      assertEquals(made.status, 200, JSON.stringify(made.body));
      assertEquals(made.body.classLevelPermissions.readUserFields, ["owner"]);

      const u = (objectId: string) => ({ __type: "Pointer", className: "_User", objectId });
      const ACL = { "*": { read: true, write: true } };
      const id: Record<string, string> = {};
      for (
        const [title, extra] of [
          ["owned", { owner: u("ana") }],
          // Another key order of the same pointer, as some SDKs write it.
          ["reordered", { owner: { objectId: "ana", className: "_User", __type: "Pointer" } }],
          ["team", { owner: u("ben"), team: [u("zoe"), u("ana")] }],
          ["other", { owner: u("ben") }],
          ["private", { owner: u("ana"), ACL: { ben: { read: true } } }],
        ] as Array<[string, Record<string, unknown>]>
      ) {
        id[title] = (await send("POST", "/classes/Case", { title, ACL, ...extra })).body.objectId;
      }
      // deno-lint-ignore no-explicit-any
      const crud = (engine as any).crud;
      const ana = { user: { objectId: "ana", roles: [] } };
      // deno-lint-ignore no-explicit-any
      const titles = async (ctx: any, q: Record<string, unknown> = {}) => {
        const r = await crud.listClass("Case", { count: "1", ...q }, ctx);
        // deno-lint-ignore no-explicit-any
        assertEquals(r.count, r.results.length, "the count does not tell what is hidden");
        // deno-lint-ignore no-explicit-any
        return r.results.map((x: any) => x.title).sort();
      };
      assertEquals(await titles(ana), ["owned", "reordered", "team"]);
      assertEquals(await titles(ana, { where: { title: { $in: ["other", "team"] } } }), ["team"]);
      assertEquals(await titles({ user: { objectId: "nadie", roles: [] } }), []);
      const code = async (p: Promise<unknown>) =>
        (await assertRejects(() => p, ZenithError) as ZenithError).code;
      assertEquals((await crud.getObject("Case", id.owned, {}, ana)).title, "owned");
      assertEquals(await code(crud.getObject("Case", id.team, {}, ana)), 101);
      assertEquals(await code(crud.updateObject("Case", id.team, { title: "x" }, ana)), 101);
      assertEquals(await code(crud.deleteObject("Case", id.other, ana)), 101);
      await crud.updateObject("Case", id.reordered, { title: "renamed" }, ana);
      await crud.deleteObject("Case", id.owned, ana);
      assertEquals(await titles(ana), ["renamed", "team"]);
    } finally {
      await dropApp(client, appId);
      await client.close();
    }
  },
});
