/**
 * /schemas as Parse Server: `classLevelPermissions` in and out, declared `indexes` created (and a 2dsphere index on
 * GeoPoint fields), DELETE only of an empty class and out of _SCHEMA too. And POST /jobs runs a Zen.Cloud.job.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { ZenithError } from "../../src/core/errors.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { ZenCloud } from "../../src/core/cloud.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";
import { fakeDb } from "./_fake_db.ts";

function setup() {
  const db: any = fakeDb();
  const indexes: Array<[string, unknown, unknown]> = [];
  const dropped: string[] = [];
  db.count = async (c: string) => (db.rows[c] ?? []).length;
  db.createIndex = async (c: string, spec: unknown, opts: unknown) => {
    indexes.push([c, spec, opts]);
    return "ok";
  };
  db.dropIndex = async () => {};
  db.dropClass = async (c: string) => void dropped.push(c);
  db.listClasses = async () => Object.keys(db.rows);
  const t = (SchemaManagementTrait as any).create({ traits: { db } });
  const route = (method: string, path: string) =>
    t["schema-routes"].find((r: any) => r.method === method && r.path === path);
  const call = async (method: string, path: string, className: string, body?: unknown) => {
    const res: Response = await route(method, path).handler(
      new Request(`http://x/schemas/${className}`, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { params: { className } },
    );
    return { status: res.status, body: await res.json() };
  };
  return { t, db, indexes, dropped, call };
}

Deno.test("schemas: classLevelPermissions in and out; indexes and GeoPoint fields indexed", async () => {
  const { call, indexes, db } = setup();
  const clp = { find: { "*": true }, get: { requiresAuthentication: true } };
  const r = await call("POST", "/schemas/:className", "Place", {
    fields: { where: { type: "GeoPoint" }, name: { type: "String" } },
    classLevelPermissions: clp,
    indexes: { by_name: { name: 1 } },
  });
  assertEquals(r.status, 200);
  assertEquals(r.body.classLevelPermissions, clp);
  assertEquals(r.body.indexes, { by_name: { name: 1 } });
  assertEquals(db.rows._SCHEMA[0].clp, clp);
  assertEquals(indexes, [
    ["Place", { name: 1 }, { name: "by_name" }],
    ["Place", { where: "2dsphere" }, undefined],
  ]);
  const got = await call("GET", "/schemas/:className", "Place");
  assertEquals(got.body.classLevelPermissions, clp);

  // PUT: Parse's field deletion and a new index.
  const put = await call("PUT", "/schemas/:className", "Place", {
    fields: { name: { __op: "Delete" } },
    indexes: { by_where: { where: "2dsphere" } },
  });
  assertEquals(put.status, 200);
  assert(!("name" in put.body.fields));
  assertEquals(Object.keys(put.body.indexes).sort(), ["by_name", "by_where"]);

  const bad = await call("POST", "/schemas/:className", "Bad", {
    fields: {},
    indexes: { x: { name: "hashed" } },
  }).catch((e) => ({ status: e.httpStatus, body: e.toJSON() }));
  assertEquals(bad.body.code, 102);
});

Deno.test("schemas: DELETE refuses a class with objects (255) and removes an empty one from _SCHEMA", async () => {
  const { call, db, dropped } = setup();
  await call("POST", "/schemas/:className", "Note", { fields: {} });
  await db.create("Note", { title: "a" });
  const full = await call("DELETE", "/schemas/:className", "Note").catch((e) => ({
    status: e.httpStatus,
    body: e.toJSON(),
  }));
  assertEquals(full.body.code, 255);
  assertEquals(db.rows._SCHEMA.length, 1);

  db.rows.Note = [];
  db.rows["_Join:likes:Note"] = [];
  const ok = await call("DELETE", "/schemas/:className", "Note");
  assertEquals(ok, { status: 200, body: {} });
  assertEquals(db.rows._SCHEMA.length, 0, "gone from _SCHEMA, not only from this instance");
  assertEquals(dropped.sort(), ["Note", "_Join:likes:Note"]);
  assertEquals((await call("GET", "/schemas/:className", "Note")).status, 404);

  const sys = await call("DELETE", "/schemas/:className", "_User").catch((e) => ({
    status: e.httpStatus,
    body: e.toJSON(),
  }));
  assertEquals(sys.status, 403);
});

Deno.test("jobs: POST /jobs/:name runs the Zen.Cloud.job, not a function, and records _JobStatus", async () => {
  const db: any = fakeDb();
  const seen: unknown[] = [];
  const name = `parityJob${crypto.randomUUID().slice(0, 8)}`;
  ZenCloud.job(name, async (req) => {
    seen.push(req.params);
    req.message("half way");
  });
  ZenCloud.define(`${name}Fn`, () => "a function");
  const t = (CloudCodeTrait as any).create({ traits: { db } });
  const route = t["cloudcode-routes"].find((r: any) => r.path === "/jobs/:jobName");
  // The master key, or an API key with jobs:invoke[:<job>] (the router checks the scope; jobs-scope.test.ts).
  assertEquals([route.access, route.scope], ["user", "jobs:invoke:{jobName}"]);
  const post = (job: string) =>
    route.handler(
      new Request(`http://x/jobs/${job}`, { method: "POST", body: JSON.stringify({ n: 1 }) }),
      { params: { jobName: job }, masterKey: true },
    );

  const res: Response = await post(name);
  assertEquals(res.status, 200);
  const id = res.headers.get("X-Parse-Job-Status-Id")!;
  assertEquals(res.headers.get("Zen-Job-Status-Id"), id);
  assert(id);
  const started = await t.cloud.startJob(name, { n: 2 });
  await started.done;
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(seen, [{ n: 1 }, { n: 2 }]);
  const status = db.rows._JobStatus.find((s: any) => s.objectId === id);
  assertEquals(status.status, "succeeded");
  assertEquals(status.message, "half way");
  assertEquals(status.jobName, name);

  const fn: Response = await post(`${name}Fn`);
  assertEquals(fn.status, 400, "a function is not a job");
  assertEquals((await fn.json()).code, 141);
});

Deno.test("jobs: a message that is slow to be stored does not hide why the job failed", async () => {
  const db: any = fakeDb();
  const update = db.update;
  db.update = async (cls: string, where: unknown, data: any) => {
    if (data.message === "half way") await new Promise((r) => setTimeout(r, 30));
    return await update.call(db, cls, where, data);
  };
  const name = `slowJob${crypto.randomUUID().slice(0, 8)}`;
  ZenCloud.job(name, (req) => {
    req.message("half way");
    throw new Error("the disk is full");
  });
  const t = (CloudCodeTrait as any).create({ traits: { db } });
  const { done, jobStatusId } = await t.cloud.startJob(name);
  await done;
  await new Promise((r) => setTimeout(r, 60));
  const row = db.rows._JobStatus.find((s: any) => s.objectId === jobStatusId);
  assertEquals([row.status, row.message], ["failed", "the disk is full"]);
});

Deno.test("schemas: POST does not replace a class defined in code (103)", async () => {
  defineSchema("CodeClosed", { name: { type: "String" } }, {
    clp: { find: { "role:staff": true } },
  });
  const { call, db } = setup();
  const e = await assertRejects(
    () => call("POST", "/schemas/:className", "CodeClosed", { fields: {} }),
    ZenithError,
  );
  assertEquals(e.code, 103);
  assertEquals(db.rows._SCHEMA ?? [], []);
});
