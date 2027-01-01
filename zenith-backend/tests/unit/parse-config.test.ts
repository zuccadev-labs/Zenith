/**
 * Parse parity: `/config` (public read without master-only parameters, master write with `__op: Delete`),
 * `/serverInfo` (master, features from the pieces that are on) and `DELETE /purge/:className` (master, keeps the
 * class, refuses server classes). ACLs leave the server as `read`/`write`.
 */
import { assertEquals, assertRejects } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import { ZenithError } from "../../src/core/errors.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";
import { ParseConfigTrait } from "../../src/traits/parse-config/parse-config.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { Zen, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { anon, keyOnly, master, memDb, user } from "./_route_harness.ts";
import { serverSettings } from "../../src/traits/parse-config/server-info.ts";
import { FEATURE_CATALOG } from "../../src/traits/catalog.ts";
import { RuntimeFeatures } from "../../src/core/runtime-features.ts";
import { ZENITH_VERSION } from "../../src/version.ts";
import type { ZenithConfig } from "../../src/core/types.ts";
import { cloudStub, queryDb, schemaOf } from "./_query_db.ts";

// deno-lint-ignore no-explicit-any
function callerOf(routes: any[]) {
  const router = new ZenithRouter();
  for (const r of routes) router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
  const dispatch = router.dispatch();
  return async (ctx: ZenithRequestContext, method: string, path: string, body?: unknown) => {
    const res = await dispatch(
      new Request(`http://x${path}`, {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      ctx,
    ).catch((e) => {
      if (!(e instanceof ZenithError)) throw e;
      return Response.json(e.toJSON(), { status: e.httpStatus });
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}

// deno-lint-ignore no-explicit-any
function configSetup(extra: Record<string, any> = {}) {
  const db = memDb();
  // deno-lint-ignore no-explicit-any
  const caps = (ParseConfigTrait as any).create({ traits: { db, ...extra } });
  return { db, api: caps["parse-config"], call: callerOf(caps["parse-config-routes"]) };
}

Deno.test("config: anyone reads the params; master-only ones need the master key", async () => {
  const { call, db } = configSetup();
  assertEquals((await call(anon, "GET", "/config")).body, { params: {} });

  const put = await call(master, "PUT", "/config", {
    params: {
      welcome: "hola",
      maxItems: 20,
      apiSecret: "s3",
      when: { __type: "Date", iso: "2026-12-01T00:00:00.000Z" },
    },
    masterKeyOnly: { apiSecret: true },
  });
  assertEquals(put, { status: 200, body: { result: true } });
  assertEquals(db.rows._GlobalConfig.length, 1);
  assertEquals(db.rows._GlobalConfig[0].objectId, "params");

  const pub = await call(user("u1"), "GET", "/config");
  assertEquals(pub.body, {
    params: {
      welcome: "hola",
      maxItems: 20,
      when: { __type: "Date", iso: "2026-12-01T00:00:00.000Z" },
    },
  });
  assertEquals((await call(anon, "GET", "/config")).body.params.apiSecret, undefined);
  const all = await call(master, "GET", "/config");
  assertEquals(all.body.params.apiSecret, "s3");
  assertEquals(all.body.masterKeyOnly, { apiSecret: true });
});

Deno.test("config: only the master key writes; a delete removes the param and its master-only mark", async () => {
  const { call } = configSetup();
  for (const ctx of [anon, user("u1"), keyOnly]) {
    const r = await call(ctx, "PUT", "/config", { params: { x: 1 } });
    assertEquals(
      r.status === 401 || r.status === 403,
      true,
      `PUT /config as ${JSON.stringify(ctx)}`,
    );
  }
  await call(master, "PUT", "/config", { params: { a: 1, b: 2 }, masterKeyOnly: { b: true } });
  await call(master, "PUT", "/config", {
    params: { a: { __op: "Delete" }, b: { __op: "Delete" }, c: 3 },
  });
  assertEquals((await call(master, "GET", "/config")).body, {
    params: { c: 3 },
    masterKeyOnly: {},
  });
});

Deno.test("config: malformed bodies, names and values are 107; a huge config is 116", async () => {
  const { call } = configSetup();
  for (
    const body of [
      { nope: 1 },
      { params: [] },
      { params: { "bad name": 1 } },
      { params: { a: { $where: "1" } } },
      { params: { a: { "x.y": 1 } } },
      { params: { a: 1 }, masterKeyOnly: { a: "yes" } },
    ]
  ) {
    const r = await call(master, "PUT", "/config", body);
    assertEquals([r.status, r.body.code], [400, 107], JSON.stringify(body));
  }
  const big = await call(master, "PUT", "/config", { params: { blob: "x".repeat(130 * 1024) } });
  assertEquals([big.status, big.body.code], [413, 116]);
});

Deno.test("serverInfo: master only; Parse's features follow the pieces that are on, at every request", async () => {
  const config = { features: { push: true, crm: false } } as unknown as ZenithConfig;
  const loaded = FEATURE_CATALOG.filter((f) =>
    f.required || f.id === "push" || f.id === "cloudHooks"
  );
  const features = new RuntimeFeatures(loaded, config, FEATURE_CATALOG);
  const { api, call } = configSetup({ "runtime-features": features });
  assertEquals([401, 403].includes((await call(anon, "GET", "/serverInfo")).status), true);
  assertEquals([401, 403].includes((await call(user("u1"), "GET", "/serverInfo")).status), true);

  const info = (await call(master, "GET", "/serverInfo")).body;
  assertEquals(info.parseServerVersion, ZENITH_VERSION);
  assertEquals(info.features.globalConfig.update, true);
  assertEquals([info.features.hooks.create, info.features.push.scheduledPush], [true, true]);
  // deno-lint-ignore no-explicit-any
  const piece = (body: any, id: string) => body.zenith.pieces.find((p: any) => p.id === id);
  assertEquals(info.zenith.pieces.length, FEATURE_CATALOG.length);
  assertEquals(
    [piece(info, "push").loaded, piece(info, "push").enabled],
    [true, true],
  );
  assertEquals([piece(info, "crm").loaded, piece(info, "crm").enabled], [false, false]);
  assertEquals(info.zenith.readOnly, false);

  await features.set("push", false);
  const after = (await call(master, "GET", "/serverInfo")).body;
  assertEquals([...new Set(Object.values(after.features.push))], [false]);
  assertEquals([piece(after, "push").loaded, piece(after, "push").enabled], [true, false]);

  // The values in force, not the defaults; and nothing secret.
  api.configure(serverSettings(
    {
      appId: "a",
      masterKey: "the-master-key",
      databaseURI: "mongodb://u:pw@db/x",
      maxBodyBytes: 5000,
      files: { maxBytes: 77 },
      rateLimit: { requestsPerMinute: 9 },
      liveQuery: { classNames: ["Post"] },
    } as unknown as ZenithConfig,
    true,
  ));
  const set = (await call(master, "GET", "/serverInfo")).body;
  assertEquals(
    [
      set.zenith.limits.maxBodyBytes,
      set.zenith.limits.maxUploadBytes,
      set.zenith.limits.requestsPerMinute,
      set.zenith.limits.maxLimit,
      set.zenith.liveQueryClasses,
      set.zenith.production,
      set.zenith.masterKeyOverHttp,
    ],
    [5000, 77, 9, 1000, ["Post"], true, false],
  );
  assertEquals(/the-master-key|mongodb|pw/.test(JSON.stringify(set)), false);
});

Deno.test("config: Zen.Config reads and saves through the piece, master-only params included", async () => {
  const { api, call } = configSetup();
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = { "parse-config": api };
  try {
    await call(master, "PUT", "/config", { params: { k: "v" }, masterKeyOnly: { k: true } });
    assertEquals(await Zen.Config.get("k"), "v");
    await Zen.Config.save({ plans: { pro: 10 } });
    assertEquals(await Zen.Config.get(), { k: "v", plans: { pro: 10 } });
    assertEquals((await call(anon, "GET", "/config")).body, { params: { plans: { pro: 10 } } });
    ZENITH_ENGINE.current = {};
    await assertRejects(() => Zen.Config.get(), Error, "parseConfig piece is off");
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

// deno-lint-ignore no-explicit-any
function crudSetup(seed: Record<string, any[]>) {
  const db = queryDb(seed);
  // deno-lint-ignore no-explicit-any
  const caps = (RestCrudTrait as any).create({
    traits: { db, schema: schemaOf({ Post: {} }), cloud: cloudStub(), storage: undefined },
  });
  return { db, call: callerOf(caps["crud-routes"]) };
}

Deno.test("purge: master empties a class page by page; others and server classes are refused", async () => {
  const posts = Array.from({ length: 1203 }, (_, i) => ({ objectId: `p${i}`, n: i }));
  const { db, call } = crudSetup({ Post: posts, _User: [{ objectId: "u1" }] });

  for (const ctx of [anon, user("u1")]) {
    const r = await call(ctx, "DELETE", "/purge/Post");
    assertEquals(r.status === 401 || r.status === 403, true);
  }
  assertEquals(db.rows.Post.length, 1203);

  assertEquals(await call(master, "DELETE", "/purge/Post"), { status: 200, body: {} });
  assertEquals(db.rows.Post.length, 0);

  const sys = await call(master, "DELETE", "/purge/_User");
  assertEquals([sys.status, sys.body.code], [403, 119]);
  assertEquals(db.rows._User.length, 1);

  const bad = await call(master, "DELETE", "/purge/no-such$class");
  assertEquals([bad.status, bad.body.code], [400, 103]);
});

Deno.test("wire: /classes answers ACLs as read/write and accepts both shapes", async () => {
  const { db, call } = crudSetup({ Post: [] });
  const created = await call(master, "POST", "/classes/Post", {
    title: "a",
    ACL: { "*": { read: true }, u1: { r: true, w: true } },
  });
  assertEquals(created.status, 201);
  assertEquals(db.rows.Post[0].ACL, { "*": { r: true }, u1: { r: true, w: true } });
  const read = await call(master, "GET", `/classes/Post/${created.body.objectId}`);
  assertEquals(read.body.ACL, { "*": { read: true }, u1: { read: true, write: true } });
});

Deno.test("config: PUT runs the triggers of _Config: beforeSave can refuse, afterSave cannot", async () => {
  const { call, db, api } = configSetup();
  // deno-lint-ignore no-explicit-any
  const seen: any[] = [];
  Zen.Cloud.beforeSave("_Config", (r) => {
    seen.push(["before", { ...r.object }, r.original, r.master]);
    if (r.object.limit === 0) throw new Error("limit is above 0");
    (r.object as Record<string, unknown>).limit = 99;
    r.context.step = 1;
  });
  Zen.Cloud.afterSave("_Config", (r) => {
    seen.push(["after", { ...r.object }, r.original, r.context.step]);
    throw new Error("nobody hears this");
  });
  try {
    assertEquals((await call(master, "PUT", "/config", { params: { limit: 5 } })).status, 200);
    assertEquals(seen.splice(0), [["before", { limit: 5 }, undefined, true], [
      "after",
      { limit: 5 },
      undefined,
      1,
    ]]);
    assertEquals((await call(master, "PUT", "/config", { params: { name: "x" } })).status, 200);
    assertEquals(seen.splice(0), [["before", { name: "x" }, { limit: 5 }, true], [
      "after",
      { limit: 5, name: "x" },
      { limit: 5 },
      1,
    ]]);
    assertEquals(await call(master, "PUT", "/config", { params: { limit: 0 } }), {
      status: 400,
      body: { code: 142, error: "limit is above 0" },
    });
    assertEquals(db.rows._GlobalConfig[0].params, { limit: 5, name: "x" });
    seen.length = 0;
    // What cannot be stored, and who cannot store it, reach no trigger; nor does the app's own code.
    assertEquals((await call(master, "PUT", "/config", { params: { "a.b": 1 } })).status, 400);
    assertEquals((await call(user("u1"), "PUT", "/config", { params: { limit: 1 } })).status, 403);
    await api.update({ params: { limit: 6 } });
    assertEquals(seen, []);
  } finally {
    Zen.Cloud.beforeSave("_Config", () => {});
    Zen.Cloud.afterSave("_Config", () => {});
  }
});
