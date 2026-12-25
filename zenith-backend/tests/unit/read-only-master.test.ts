/**
 * Read-only master access (src/security/read-only.ts): how it is granted (a `readonly` claim, `readOnlyMasterKey`
 * under the master key's own loopback rules), that it writes nothing on any route, and that it reads no secrets,
 * neither in an answer nor by asking about them in a query.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { generateKeyPairSync } from "node:crypto";
import { extractContext } from "../../src/core/pipeline.ts";
import { signInternalToken } from "../../src/security/internal-token.ts";
import {
  checkReadOnlyClass,
  checkReadOnlyFields,
  checkReadOnlyPipeline,
  maskUrl,
  READABLE_PIECE_CLASSES,
  readOnlyResponse,
  readOnlyServes,
  redactSecrets,
} from "../../src/security/read-only.ts";
import { selectTraits } from "../../src/mod.ts";
import { composeZenith } from "../../src/core/compose.ts";
import { buildDynamicRouter } from "../../src/core/router.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { ServerTrait } from "../../src/core/server.trait.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { GraphQLTrait } from "../../src/traits/graphql/graphql.trait.ts";
import { ParseConfigTrait } from "../../src/traits/parse-config/parse-config.trait.ts";
import { FEATURE_CATALOG } from "../../src/traits/catalog.ts";
import type { ZenithConfig } from "../../src/core/types.ts";
import { master, memDb, readOnly, routerFor, user } from "./_route_harness.ts";
import { CLOSED, cloudStub, queryDb, schemaOf } from "./_query_db.ts";

const MASTER = "m".repeat(64);
const READ = "r".repeat(64);
const keys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

function request(headers: Record<string, string>, socket = "127.0.0.1"): Request {
  const req = new Request("http://localhost/schemas", { headers });
  (req as unknown as { __socketAddr: unknown }).__socketAddr = { hostname: socket };
  return req;
}
const step = extractContext({
  configMasterKey: MASTER,
  readOnlyMasterKey: READ,
  publicKeyStr: keys.publicKey,
  appId: "app1",
  audit: false,
});
const grant = async (headers: Record<string, string>, socket?: string, s = step) => {
  const ctx = await s(request(headers, socket), { appId: "" });
  return ctx.masterKey ? (ctx.readOnly ? "read" : "full") : "none";
};

Deno.test("read-only: readOnlyMasterKey follows the master key's rules", async () => {
  assertEquals(await grant({ "X-Parse-Master-Key": READ }), "read");
  assertEquals(await grant({ "Zen-Master-Key": READ }), "read");
  assertEquals(await grant({ "X-Parse-Master-Key": MASTER }), "full");
  assertEquals(await grant({ "X-Parse-Master-Key": "x" }), "none");
  assertEquals(await grant({ "X-Parse-Master-Key": READ }, "203.0.113.9"), "none", "not loopback");
  assertEquals(
    await grant({ "X-Parse-Master-Key": READ, "X-Forwarded-For": "127.0.0.1" }),
    "none",
    "through a proxy on this machine",
  );
  const off = extractContext({
    configMasterKey: MASTER,
    readOnlyMasterKey: READ,
    staticMasterKey: false,
    audit: false,
  });
  assertEquals(await grant({ "X-Parse-Master-Key": READ }, undefined, off), "none", "HTTP off");
  const without = extractContext({ configMasterKey: MASTER, audit: false });
  assertEquals(await grant({ "X-Parse-Master-Key": READ }, undefined, without), "none");
  assertEquals(await grant({ "X-Parse-Master-Key": "" }, undefined, without), "none");
});

Deno.test("read-only: the token's claim, and the token wins over a master key sent along", async () => {
  const token = (readonly?: unknown) =>
    signInternalToken(keys.privateKey, {
      sub: "dashboard",
      appId: "app1",
      readonly: readonly as boolean,
    });
  assertEquals(await grant({ "Zen-Internal-Token": token() }, "203.0.113.9"), "full");
  assertEquals(await grant({ "Zen-Internal-Token": token(false) }), "full");
  assertEquals(await grant({ "Zen-Internal-Token": token(true) }, "203.0.113.9"), "read");
  assertEquals(
    await grant({ "Zen-Internal-Token": token(true), "X-Parse-Master-Key": MASTER }),
    "read",
  );
});

Deno.test("read-only: a readOnlyMasterKey equal to the master key, or empty, stops the boot", () => {
  const handler = (readOnlyMasterKey: string) => () =>
    // deno-lint-ignore no-explicit-any
    (ServerTrait as any).create({ traits: {} }).getHandler({
      appId: "a",
      masterKey: MASTER,
      readOnlyMasterKey,
    });
  assertThrows(handler(MASTER), Error, "must differ");
  assertThrows(handler(" "), Error, "readOnlyMasterKey");
});

Deno.test("read-only: every GET of every piece says whether it is served, and only the listed others are", () => {
  const config = {
    appId: "ro",
    masterKey: MASTER,
    databaseURI: "mongodb://127.0.0.1:1/ro",
    topology: ["http", "runner", "ai", "graphql", "grpc"],
    features: Object.fromEntries(
      FEATURE_CATALOG.filter((f) => !f.required).map((f) => [f.feature ?? f.id, true]),
    ),
  } as unknown as ZenithConfig;
  const engine = composeZenith(selectTraits(config)).traits;
  const router = buildDynamicRouter(engine);
  // A new GET fails here until someone decides: does it write, take a raw where, or answer a secret?
  assertEquals(
    router.list().filter((r) => r.method === "GET" && r.readOnly === undefined).map((r) => r.path),
    [],
  );
  const served = router.list().filter((r) => readOnlyServes(r.readOnly));
  assertEquals(
    served.filter((r) => r.method !== "GET" && r.method !== "HEAD").map((r) =>
      `${r.method} ${r.path}`
    ).sort(),
    [
      "POST /batch",
      "POST /graphql",
      "POST /timeseries/grafana",
      "POST /timeseries/query",
    ],
  );
  const paths = new Set(served.map((r) => r.path));
  for (
    const p of [
      "/cache/:key",
      "/events/replay",
      "/shell/history",
      "/gdpr/export/:userId",
      "/livequery",
      "/media/:roomId",
      "/zen/logs/stream",
      "/zen/notifications/stream",
      "/zen/files/:filename/url",
      "/files/:filename",
      "/files/:objectId/:filename",
      "/zen/logs",
      "/zen/blog/posts/:slug",
      "/zen/forum/threads/:objectId",
      "/zen/attachments/:targetClassName/:targetId",
      "/zen/cms/entries",
      "/zen/search",
      "/zen/timeline/:className/:objectId",
      "/admin/users",
      "/users/me",
      "/t/:tenantId/keys",
      "/vectordb/collections/:name/search",
    ]
  ) assert(!paths.has(p), p);
  // Closed or open, every class of a piece is decided: a new one stays closed until it is listed.
  const closed = (engine.schema as { listSchemas(): { className: string; definedBy?: string }[] })
    .listSchemas().filter((c) => c.definedBy?.startsWith("trait:")).map((c) => c.className)
    .filter((c) => !c.startsWith("_") && !READABLE_PIECE_CLASSES.has(c)).sort();
  assertEquals(closed, [
    "ERP_Audit",
    "ZenithWebhook",
    "ZenithWebhookAttempt",
    "ZenithWebhookMessage",
  ]);
  for (
    const c of [
      ...closed,
      "ZenithApiKey",
      "ZenithAnythingNew",
      "AutomationRule",
      "ERP_Audit",
      "_Hooks",
    ]
  ) {
    assertThrows(() => checkReadOnlyClass(c), ZenithError, "read-only");
  }
  for (const c of ["Contact", "ZenithView", "MyClass", "_User"]) checkReadOnlyClass(c);
  for (
    const p of [
      "/schemas",
      "/serverInfo",
      "/cloud_code/jobs",
      "/hooks/functions",
      "/functions",
      "/zen/crm/contacts",
      "/zen/erp/products",
    ]
  ) {
    assert(paths.has(p), p);
  }
});

Deno.test("read-only: a route that says nothing is closed, whatever its access", async () => {
  assertEquals(readOnlyServes(undefined), false);
  assertEquals(readOnlyServes(false), false);
  for (const yes of [true, "as-is", "mask-urls"] as const) assertEquals(readOnlyServes(yes), true);
  for (const access of ["public", "user", "master"] as const) {
    const call = routerFor([{
      method: "GET",
      path: "/quiet",
      access,
      handler: () => Promise.resolve(Response.json({ ok: 1 })),
    }]);
    assertEquals((await call(readOnly, "GET", "/quiet")).status, 403, access);
    assertEquals((await call(master, "GET", "/quiet")).status, 200, access);
  }
});

Deno.test("read-only: the names of credentials the logs know, and the engine's own", () => {
  const names = [
    ...[
      "password",
      "otp",
      "otpCode",
      "user_otp",
      "OTPCode",
      "X-Totp",
      "mfaSeed",
      "bearer",
      "pin",
      "iban",
      "dsn",
      "user_code",
    ],
    ...["accessKeyId", "signing_key", "encryptionKey", "authDataGithub", "_auth_data_github"],
    ...["installationId", "recovery_codes", "keyHash"],
  ];
  for (const n of names) {
    assertEquals(redactSecrets({ [n]: "v" }), { [n]: "[redacted]" }, n);
    assertThrows(() => checkReadOnlyFields("X", [n], {}), ZenithError, "cannot query", n);
  }
  for (const n of ["footprint", "potplant", "author"]) {
    assertEquals(redactSecrets({ [n]: "v" }), { [n]: "v" }, n);
    checkReadOnlyFields("X", [n], {});
  }
  assertEquals(redactSecrets({ code: "4821", inner: { code: 119, author: "ana" } }), {
    code: "[redacted]",
    inner: { code: 119, author: "ana" },
  });
  const failed = { code: "ECONNREFUSED", message: "no answer" };
  const own = { code: "PLAN_NOT_FOUND", error: "no such plan" };
  assertEquals(redactSecrets({ failed, own }), { failed, own }, "the code of an error");
  for (const code of ["4821", "ABCDEF", "WXYZ-ABCD", "PLAN_42", "eConnRefused"]) {
    assertEquals(redactSecrets({ code, message: "your code" }), {
      code: "[redacted]",
      message: "your code",
    }, code);
  }
  assertEquals(
    redactSecrets({ code: "ECONNREFUSED" }),
    { code: "[redacted]" },
    "nothing says it is an error",
  );
  assertEquals(redactSecrets({ token: failed }), {
    token: { code: "[redacted]", message: "[redacted]" },
  });
  const entry = { name: "apiKey", value: "v", type: "String" };
  const plain = { key: "color", value: "red" };
  const sealed = { name: "ssn", sensitive: true, defaultValue: "v" };
  assertEquals(redactSecrets([entry, plain, sealed]), [
    { ...entry, value: "[redacted]" },
    plain,
    { ...sealed, defaultValue: "[redacted]" },
  ]);
});

Deno.test("read-only: the credentials of a URL go, under any name and inside a text", () => {
  for (
    const [text, shown] of [
      ["postgres://app:pw@db.test/x", "postgres://[redacted]@db.test/x"],
      ["postgres://u:p/w@h.test/db", "postgres://[redacted]@h.test/db"],
      ["https://h.test/@ana", "https://h.test/@ana"],
      ["see https://u:p@h.test/a now", "see https://[redacted]@h.test/a now"],
      [
        "https://h.test/a?n=2&access_token=t&m=1",
        "https://h.test/a?n=2&access_token=[redacted]&m=1",
      ],
      ["https://h.test/a?X-Amz-Signature=s", "https://h.test/a?X-Amz-Signature=[redacted]"],
      ["/files/f1/a.png?expires=1&sig=s", "/files/f1/a.png?expires=1&sig=[redacted]"],
      ["https://h.test/a?page=2", "https://h.test/a?page=2"],
      ["write to ana@h.test?", "write to ana@h.test?"],
    ]
  ) assertEquals(redactSecrets({ site: text, list: [text] }), { site: shown, list: [shown] });
});

Deno.test("read-only: redaction keeps numbers and shapes, and masks URLs when asked", () => {
  assertEquals(
    redactSecrets({
      tokenCount: 3,
      sessionToken: "r:abc",
      authData: { github: { id: "1", n: 2 } },
      nested: [{ client_secret: "s", name: "n" }],
      empty: null,
    }),
    {
      tokenCount: 3,
      sessionToken: "[redacted]",
      authData: { github: { id: "[redacted]", n: 2 } },
      nested: [{ client_secret: "[redacted]", name: "n" }],
      empty: null,
    },
  );
  assertEquals(maskUrl("https://u:p@h.test/a?key=1#x"), "https://h.test/[redacted]");
  assertEquals(maskUrl("https://h.test/services/T0/B0/x"), "https://h.test/[redacted]");
  assertEquals(maskUrl("https://h.test/"), "https://h.test/");
  assertEquals(
    redactSecrets({ params: '{"to":"a","apiKey":"sk"}', body: "{not json", list: "[1]" }),
    { params: '{"to":"a","apiKey":"[redacted]"}', body: "{not json", list: "[1]" },
  );
  for (const odd of ["not a url", "data:text/plain,secret"]) {
    assertEquals(maskUrl(odd), "[redacted]");
  }
  assertEquals(
    redactSecrets({
      headers: { "X-Auth": "abc", n: 12, on: true },
      url: { href: "https://h.test/k" },
    }),
    {
      headers: { "X-Auth": "[redacted]", n: "[redacted]", on: "[redacted]" },
      url: { href: "https://h.test/k" },
    },
  );
  assertEquals(
    redactSecrets({ urls: ["https://h.test/k"], url: { href: "https://h.test/k" } }, {
      maskUrls: true,
    }),
    { urls: ["https://h.test/[redacted]"], url: { href: "https://h.test/[redacted]" } },
  );
  assertEquals(redactSecrets({ url: "https://h.test/?k=1" }, { maskUrls: true }), {
    url: "https://h.test/[redacted]",
  });
});

function crudSetup() {
  const db = Object.assign(
    queryDb({
      Note: [{ objectId: "n1", title: "a", apiKey: "sk", config: { secret: "x", n: 1 } }],
      Closed: [{ objectId: "c1", name: "closed" }],
      Loose: [{ objectId: "l1" }],
      _Session: [{ objectId: "s1", sessionToken: "r:secret", createdWith: { action: "login" } }],
      _Hooks: [{ objectId: "h1", url: "https://h.test/?k=1" }],
      ZenithWebhook: [{ objectId: "w1", url: "https://h.test/?k=1", headers: { "X-Auth": "abc" } }],
      _User: [{ objectId: "u1", username: "ana", authData: { github: { id: "9" } } }],
    }),
    {
      aggregate: async (c: string) => structuredClone(db.rows[c]),
      distinct: async (c: string, f: string) => db.rows[c].map((r) => r[f]),
      count: async (c: string) => db.rows[c].length,
    },
  );
  const schema = schemaOf({
    Note: { fields: { title: { type: "String" }, config: { type: "Object" } } },
    Closed: { clp: CLOSED },
    ZenithWebhook: { fields: { url: { type: "String" } } },
  });
  const cloud = cloudStub();
  // deno-lint-ignore no-explicit-any
  const caps = (RestCrudTrait as any).create({ traits: { db, schema, cloud } });
  // deno-lint-ignore no-explicit-any
  const g = (GraphQLTrait as any).create({ traits: { crud: caps.crud } });
  const route = routerFor([...caps["crud-routes"], ...g["graphql-routes"]]);
  // The server answers a ZenithError as its response (core/pipeline.ts).
  const call: typeof route = async (...args) => {
    try {
      return await route(...args);
    } catch (e) {
      if (!(e instanceof ZenithError)) throw e;
      return { status: e.httpStatus, body: e.toJSON() };
    }
  };
  return { db, call };
}
const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));

Deno.test("read-only: /classes reads everything but secrets, and refuses the engine's own classes", async () => {
  const { call } = crudSetup();
  const note = await call(readOnly, "GET", "/classes/Note/n1");
  assertEquals(note.body, {
    objectId: "n1",
    title: "a",
    apiKey: "[redacted]",
    config: { secret: "[redacted]", n: 1 },
  });
  assertEquals((await call(readOnly, "GET", "/classes/Closed")).body.results.length, 1);
  const sessions = await call(readOnly, "GET", "/classes/_Session");
  assertEquals(sessions.body.results[0].sessionToken, "[redacted]");
  assertEquals(sessions.body.results[0].createdWith, { action: "login" });
  assertEquals(
    (await call(readOnly, "GET", "/classes/_User")).body.results[0].authData.github.id,
    "[redacted]",
  );
  for (const c of ["_Hooks", "_GlobalConfig", "_TenantKey", "Loose", "ZenithWebhook"]) {
    const r = await call(readOnly, "GET", `/classes/${c}`);
    assertEquals(r.body.code, 119, c);
  }
  // The full master key is unchanged.
  assertEquals(
    (await call(master, "GET", "/classes/_Session")).body.results[0].sessionToken,
    "r:secret",
  );
  assertEquals((await call(master, "GET", "/classes/Loose")).status, 200);
});

Deno.test("read-only: a query cannot ask about a secret", async () => {
  const { call } = crudSetup();
  const refused = async (path: string) => {
    const r = await call(readOnly, "GET", path);
    assertEquals([r.status, r.body.code], [403, 119], path);
  };
  await refused(`/classes/_Session?where=${q({ sessionToken: "r:secret" })}`);
  await refused(`/classes/_Session?where=${q({ $or: [{ sessionToken: { $regex: "^r" } }] })}`);
  await refused(`/classes/_User?where=${q({ "authData.github.id": "9" })}`);
  await refused(`/classes/Note?where=${q({ config: { secret: "x", n: 1 } })}`);
  await refused(`/classes/_Session?order=-sessionToken`);
  await refused(
    `/classes/Note?where=${
      q({ title: { $select: { query: { className: "_Session" }, key: "sessionToken" } } })
    }`,
  );
  await refused(
    `/classes/Note?where=${
      q({ s: { $inQuery: { className: "_Session", where: { sessionToken: "r:secret" } } } })
    }`,
  );
  await refused(
    `/classes/Note?where=${q({ s: { $inQuery: { className: "_Hooks", where: {} } } })}`,
  );
  await refused("/aggregate/_Session?distinct=sessionToken");
  await refused("/aggregate/_Hooks?distinct=url");
  for (const c of ["_JobStatus", "_JobSchedule"]) {
    await refused(`/classes/${c}?where=${q({ params: { $regex: "x" } })}`);
    await refused(`/aggregate/${c}?distinct=params`);
  }
  // A class of a piece that keeps credentials, through every door of the CRUD.
  await refused("/classes/ZenithWebhook/w1");
  await refused("/aggregate/ZenithWebhook?distinct=url");
  await refused(`/aggregate/ZenithWebhook?pipeline=${q([{ $limit: 1 }])}`);
  await refused(
    `/classes/Note?where=${q({ s: { $inQuery: { className: "ZenithWebhook", where: {} } } })}`,
  );
  // An object is not sorted by, nor its distinct values listed.
  await refused("/classes/Note?order=config");
  await refused("/classes/Note?order=title,-config.inner");
  await refused("/aggregate/Note?distinct=config");
  assertEquals((await call(readOnly, "GET", "/classes/Note?order=-title")).status, 200);
  assertEquals((await call(readOnly, "GET", "/aggregate/Note?distinct=title")).status, 200);
  await refused(`/aggregate/Note?distinct=title&where=${q({ apiKey: "sk" })}`);
  for (
    const stage of [
      { $lookup: { from: "_Hooks", localField: "a", foreignField: "b", as: "c" } },
      { $unionWith: "_Hooks" },
      { $facet: { a: [{ $unionWith: "_Hooks" }] } },
      { $project: { x: "$sessionToken" } },
      { $project: { x: { $substr: ["$authData.github.id", 0, 1] } } },
      { $group: { objectId: "$$ROOT" } },
      { $project: { x: { $objectToArray: "$config" } } },
      { $project: { x: { $getField: { $concat: ["session", "Token"] } } } },
      { $project: { x: { $function: { body: "", args: [], lang: "js" } } } },
      { $match: { sessionToken: "r:secret" } },
    ]
  ) await refused(`/aggregate/_Session?pipeline=${q([stage])}`);
  // Operators a where does not take are refused too, though the full master key may send them.
  const expr = await call(
    readOnly,
    "GET",
    `/aggregate/Note?pipeline=${q([{ $match: { $expr: true } }])}`,
  );
  assertEquals(expr.body.code, 102);
  const js = await call(readOnly, "GET", `/classes/Note?where=${q({ $where: "1" })}`);
  assertEquals(js.body.code, 102);
  // What it may run, with its answer redacted.
  const ok = await call(
    readOnly,
    "GET",
    `/aggregate/_Session?pipeline=${q([{ $match: { objectId: "s1" } }, { $limit: 1 }])}`,
  );
  assertEquals(ok.body.results[0].sessionToken, "[redacted]");
});

Deno.test("read-only: an aggregation may pass an object on, and never turn, measure or compare it", () => {
  const fields = {
    title: { type: "String" },
    views: { type: "Number" },
    config: { type: "Object" },
    tags: { type: "Array" },
  };
  // deno-lint-ignore no-explicit-any
  const run = (...stages: any[]) => checkReadOnlyPipeline("Note", stages, fields);
  const c = "$config";
  // deno-lint-ignore no-explicit-any
  const refusedExpressions: any[] = [
    { $toString: c },
    { $convert: { input: c, to: "string" } },
    { $bsonSize: c },
    { $toHashedIndexKey: c },
    { $strLenCP: { $toString: c } },
    { $concat: ["x", c] },
    { $eq: [c, { a: 1 }] },
    { $cmp: [c, "$title"] },
    { $gt: ["$config.inner", "a"] },
    { $in: [c, "$tags"] },
    { $cond: [c, 1, 0] },
    { $cond: { if: { $eq: [c, 1] }, then: 1, else: 0 } },
    { $toString: { $ifNull: [c, ""] } },
    { $toString: { $cond: [true, c, ""] } },
    { $toString: { a: c } },
    { $toString: [c] },
    { $max: [c, "a"] },
    { $dateToString: { date: "$createdAt", format: c } },
    { $objectToArray: c },
    { $getField: { field: "a", input: c } },
    { $setField: { field: "a", input: c, value: 1 } },
    { $mergeObjects: [c, { a: 1 }] },
    { $concatArrays: ["$tags", [c]] },
    { $map: { input: "$tags", in: "$$this" } },
    { $reduce: { input: "$tags", initialValue: "", in: { $concat: ["$$value", "$$this"] } } },
    { $let: { vars: { x: c }, in: { $toString: "$$x" } } },
    { $toString: "$undeclared" },
    { $toString: "$config.inner" },
    { a: { b: { $toString: c } } },
    { $someNewOperator: "$title" },
    { $toString: "$title", $bsonSize: c },
    "$$CURRENT.config",
    "$headers",
    { $literal: { password: "x" } },
  ];
  for (const x of refusedExpressions) {
    for (
      const stage of [
        { $project: { x } },
        { $addFields: { x } },
        { $set: { x } },
        { $group: { _id: null, x: { $push: x } } },
        { $replaceWith: x },
        { $replaceRoot: { newRoot: x } },
        { $sortByCount: x },
        { $bucket: { groupBy: x, boundaries: [0, 1] } },
      ]
    ) assertThrows(() => run(stage), ZenithError, "ead-only", JSON.stringify(stage));
  }
  // The object under another name, however it got it, is still one that may hide a secret.
  const text = { $project: { y: { $toString: "$x" } } };
  // deno-lint-ignore no-explicit-any
  const renames: any[][] = [
    [{ $project: { x: c } }],
    [{ $addFields: { x: { inner: c } } }],
    [{ $addFields: { "title.x": 1 } }, { $project: { x: "$title" } }],
    [{ $project: { title: c } }, { $project: { x: "$title" } }],
    [{ $project: { title: { inner: 1 } } }, { $project: { x: "$title" } }],
    [{ $group: { _id: "$title", x: { $push: c } } }],
    [{ $group: { _id: "$title", x: { $first: c } } }],
    [{ $unwind: "$tags" }, { $project: { x: "$tags" } }],
    [{ $replaceRoot: { newRoot: c } }, { $project: { x: "$title" } }],
  ];
  for (const r of renames) {
    run(...r);
    assertThrows(() => run(...r, text), ZenithError, "compare or convert", JSON.stringify(r));
  }
  // deno-lint-ignore no-explicit-any
  const refusedStages: any[] = [
    { $group: { _id: c } },
    { $group: { _id: { k: c } } },
    { $group: { objectId: c } },
    { $group: { _id: null, x: { $addToSet: c } } },
    { $group: { _id: null, x: { $max: c } } },
    { $group: { _id: null, x: { $top: { output: "$title", sortBy: { config: 1 } } } } },
    { $group: { _id: null, x: "$title" } },
    { $sort: { config: 1 } },
    { $sort: { "config.inner": 1 } },
    { $sort: { apiKey: 1 } },
    { $sortByCount: c },
    { $match: { "config.password": "x" } },
    { $unwind: "$config.tokens" },
    { $facet: {} },
    { $setWindowFields: {} },
    { $densify: {} },
    { $newStage: {} },
  ];
  for (const s of refusedStages) {
    assertThrows(() => run(s), ZenithError, "ead-only", JSON.stringify(s));
  }
  // What a panel asks for.
  run(
    { $match: { title: "a" } },
    {
      $group: {
        _id: { y: { $year: "$createdAt" }, t: "$title" },
        n: { $sum: 1 },
        v: { $avg: "$views" },
      },
    },
    { $addFields: { r: { $round: [{ $divide: ["$v", "$n"] }, 2] } } },
    { $sort: { n: -1, _id: 1 } },
    { $project: { label: { $toString: "$_id.y" }, n: 1 } },
    { $limit: 5 },
  );
  run(
    { $unwind: { path: "$tags", includeArrayIndex: "i" } },
    { $group: { _id: "$i", sum: { $sum: "$config.count" }, all: { $push: c } } },
    { $project: { all: 1, size: { $size: "$all" }, s: { $toString: "$sum" } } },
    { $sortByCount: "$s" },
    { $sort: { count: 1 } },
  );
});

Deno.test("read-only: an answer nothing can be redacted in needs a route that says as-is", async () => {
  const text = (type: string) =>
    new Response("data: secret", { headers: { "content-type": type } });
  for (const type of ["text/event-stream", "text/csv", "application/x-ndjson", "text/html", ""]) {
    for (const declared of [undefined, true, "mask-urls" as const]) {
      const r = await readOnlyResponse(text(type), declared);
      assertEquals([r.status, (await r.json()).code], [403, 119], `${type} ${declared}`);
    }
    assertEquals(await (await readOnlyResponse(text(type), "as-is")).text(), "data: secret");
  }
  const away = new Response(null, { status: 302, headers: { location: "https://h.test/?sig=1" } });
  assertEquals((await readOnlyResponse(away, true)).status, 403);
  assertEquals(
    (await readOnlyResponse(new Response(null, { status: 204 }), undefined)).status,
    204,
  );
});

Deno.test("read-only: no write goes through, inside /batch and GraphQL either, nor with a session along", async () => {
  const { db, call } = crudSetup();
  const before = structuredClone(db.rows);
  for (
    const [method, path] of [
      ["POST", "/classes/Note"],
      ["PUT", "/classes/Note/n1"],
      ["DELETE", "/classes/Note/n1"],
      ["POST", "/classes/Note/n1/Increment"],
      ["DELETE", "/purge/Note"],
      ["POST", "/users"],
    ]
  ) {
    for (const ctx of [readOnly, { ...user("u1"), masterKey: true, readOnly: true as const }]) {
      const r = await call(ctx, method, path, { n: 1 });
      assert(r.status === 403 || path === "/users", `${method} ${path}: ${r.status}`);
    }
  }
  const batch = await call(readOnly, "POST", "/batch", {
    requests: [
      { method: "GET", path: "/classes/Note/n1" },
      { method: "POST", path: "/classes/Note", body: { title: "b" } },
      { method: "PUT", path: "/classes/Note/n1", body: { title: "b" } },
      { method: "DELETE", path: "/classes/Note/n1" },
      { method: "GET", path: "/classes/_Hooks" },
    ],
  });
  assertEquals(batch.body[0].success.apiKey, "[redacted]");
  assertEquals(batch.body.slice(1).map((r: any) => r.error.code), [119, 119, 119, 119]);
  const mutation = await call(readOnly, "POST", "/graphql", {
    query: `mutation { delete(className: "Note", objectId: "n1") }`,
  });
  assert(mutation.body.errors[0].message.includes("queries only"));
  const query = await call(readOnly, "POST", "/graphql", {
    query: `{ get(className: "Note", objectId: "n1") }`,
  });
  assertEquals(query.body.data.get.apiKey, "[redacted]");
  assertEquals(db.rows, before);
});

Deno.test("read-only: /config names the master-only parameters without their values", async () => {
  const db = memDb();
  await db.upsert("_GlobalConfig", { objectId: "parse_config" }, {});
  // deno-lint-ignore no-explicit-any
  const caps = (ParseConfigTrait as any).create({ traits: { db } });
  await caps["parse-config"].update({
    params: { open: 1, hidden: "v" },
    masterKeyOnly: { hidden: true },
  });
  const call = routerFor(caps["parse-config-routes"]);
  assertEquals((await call(readOnly, "GET", "/config")).body, {
    params: { open: 1 },
    masterKeyOnly: { hidden: true },
  });
  assertEquals((await call(master, "GET", "/config")).body.params.hidden, "v");
  assertEquals((await call(readOnly, "PUT", "/config", { params: { open: 2 } })).status, 403);
});

// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test("read-only: a sensitive field is neither read nor asked about, through include or a pipeline either", async () => {
  const db = Object.assign(
    queryDb({
      Patient: [{
        objectId: "p1",
        name: "Ana",
        weight: 61,
        visit: { __type: "Pointer", className: "Visit", objectId: "v1" },
      }],
      Visit: [{ objectId: "v1", when: "mon", notes: "private", at: new Date(0) }],
    }),
    { aggregate: async (c: string) => structuredClone(db.rows[c]), distinct: async () => ["x"] },
  );
  const schema = schemaOf({
    Patient: {
      fields: {
        name: { type: "String" },
        weight: { type: "Number", sensitive: true },
        visit: { type: "Pointer", targetClass: "Visit" },
      } as Any,
    },
    Visit: {
      fields: {
        when: { type: "String" },
        notes: { type: "String", sensitive: true },
        at: { type: "Date", sensitive: true },
      } as Any,
    },
  });
  const caps = (RestCrudTrait as Any).create({ traits: { db, schema, cloud: cloudStub() } });
  const route = routerFor(caps["crud-routes"]);
  const call = async (path: string): Promise<Any> => {
    try {
      return (await route(readOnly, "GET", path)).body;
    } catch (e) {
      return (e as ZenithError).toJSON();
    }
  };
  const list = (await call("/classes/Patient?include=visit")).results[0];
  assertEquals([list.name, list.weight], ["Ana", "[redacted]"]);
  assertEquals([list.visit.when, list.visit.notes, list.visit.at], [
    "mon",
    "[redacted]",
    "[redacted]",
  ]);
  assertEquals((await call("/classes/Visit/v1")).notes, "[redacted]");
  assertEquals(
    (await call(`/aggregate/Visit?pipeline=${q([{ $limit: 1 }])}`)).results[0].notes,
    "[redacted]",
  );
  const sub = { query: { className: "Visit", where: {} }, key: "notes" };
  for (
    const path of [
      `/classes/Patient?where=${q({ weight: { $gt: 60 } })}`,
      `/classes/Patient?where=${q({ $or: [{ name: "a" }, { weight: 61 }] })}`,
      `/classes/Patient?where=${q({ name: { $select: sub } })}`,
      `/classes/Patient?where=${
        q({ visit: { $inQuery: { className: "Visit", where: { notes: "private" } } } })
      }`,
      "/classes/Patient?order=-weight",
      "/aggregate/Patient?distinct=weight",
      `/aggregate/Patient?pipeline=${q([{ $group: { _id: "$weight" } }])}`,
      `/aggregate/Patient?pipeline=${q([{ $project: { w: "$weight" } }])}`,
      `/aggregate/Patient?pipeline=${q([{ $match: { weight: 61 } }])}`,
    ]
  ) assertEquals((await call(path)).code, 119, path);
  assertEquals((await route(master, "GET", "/classes/Patient/p1")).body.weight, 61);
});

Deno.test("read-only: files keep their name and get no signed link", async () => {
  const file = { __type: "File", name: "a.png", url: "/files/f1/a.png" };
  let signed = 0;
  const caps = (RestCrudTrait as Any).create({
    traits: {
      db: queryDb({ Doc: [{ objectId: "d1", file }] }),
      schema: schemaOf({ Doc: { fields: { file: { type: "File" } } } }),
      cloud: cloudStub(),
      storage: { signFileFields: () => Promise.resolve(void signed++) },
    },
  });
  const route = routerFor(caps["crud-routes"]);
  assertEquals((await route(readOnly, "GET", "/classes/Doc/d1")).body.file, file);
  await route(readOnly, "GET", "/classes/Doc");
  assertEquals(signed, 0);
  await route(master, "GET", "/classes/Doc");
  assertEquals(signed, 1);
});

Deno.test("read-only: text cannot be cut or joined in a pipeline", () => {
  const fields = { memo: { type: "String" } };
  for (
    const e of [
      { $substrCP: ["$memo", 1, 9] },
      { $split: ["$memo", ","] },
      { $trim: { input: "$memo", chars: "{" } },
      { $concat: ["x", "$memo"] },
      { $toLower: "$memo" },
      { $toUpper: "$memo" },
    ]
  ) {
    assertThrows(
      () => checkReadOnlyPipeline("X", [{ $project: { t: e } }], fields),
      ZenithError,
      "cannot use",
      JSON.stringify(e),
    );
  }
});
