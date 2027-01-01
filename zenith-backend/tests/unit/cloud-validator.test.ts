// deno-lint-ignore-file no-explicit-any
import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { ZenCloud } from "../../src/core/cloud.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { clientContext, requestInfo } from "../../src/traits/cloud/request-info.ts";
import {
  asValidator,
  checkValidator,
  CloudValidationError,
  functionAccess,
} from "../../src/traits/cloud/validator.ts";

const cloudTrait = () => (CloudCodeTrait as any).create({ traits: {} });

Deno.test("cloud validator: who may call a function (master-only unless the validator opens it)", () => {
  assertEquals(functionAccess(undefined), "master");
  assertEquals(functionAccess({}), "master");
  assertEquals(
    functionAccess({ fields: { a: { required: true } } }),
    "master",
    "fields alone do not open it",
  );
  assertEquals(functionAccess({ requireUser: true }), "user");
  assertEquals(functionAccess({ requireAnyUserRoles: ["staff"] }), "user");
  assertEquals(functionAccess({ public: true }), "public");
  assertEquals(functionAccess({ public: true, requireMaster: true }), "master");
});

Deno.test("cloud validator: Parse semantics for users, roles, master key and fields", async () => {
  const user = { objectId: "u1", roles: ["staff"] };
  const fail = (p: Promise<unknown>, msg: string) =>
    assertRejects(() => p, CloudValidationError, msg);
  await fail(
    checkValidator({ requireUser: true }, { master: false }, {}),
    "Please login to continue.",
  );
  await checkValidator({ requireUser: true }, { master: false, user }, {});
  await checkValidator({ requireUser: true }, { master: false, apiKey: true }, {}); // a service key passes
  await fail(
    checkValidator({ requireAnyUserRoles: ["staff"] }, { master: false, apiKey: true }, {}),
    "Please login",
  );
  await fail(
    checkValidator({ requireAllUserRoles: ["staff", "admins"] }, { master: false, user }, {}),
    "all the required roles",
  );
  await fail(
    checkValidator({ requireMaster: true }, { master: false, user }, {}),
    "Master key is required",
  );
  // The master key skips the validator unless validateMasterKey.
  await checkValidator({ requireUser: true }, { master: true }, {});
  await fail(
    checkValidator({ requireUser: true, validateMasterKey: true }, { master: true }, {}),
    "Please login",
  );

  const v = {
    fields: {
      name: { required: true, type: "String" },
      size: { type: "number", default: 10, options: (n: number) => n > 0 },
      kind: { options: ["a", "b"], error: "kind must be a or b" },
      owner: { constant: true },
    },
  };
  const caller = { master: false, user };
  await fail(checkValidator(v, caller, {}), "Please specify data for name.");
  await fail(checkValidator(v, caller, { name: 1 }), "Invalid type for name. Expected: string");
  await fail(checkValidator(v, caller, { name: "x", size: -1 }), "Invalid option for size.");
  await fail(checkValidator(v, caller, { name: "x", kind: "c" }), "kind must be a or b");
  const data: Record<string, unknown> = { name: "x", owner: "mallory" };
  await checkValidator(v, caller, data, { name: "x", owner: "alice" });
  assertEquals(data, { name: "x", size: 10, owner: "alice" }, "default set, constant kept");
  const err = await assertRejects(() => checkValidator(v, caller, {}), CloudValidationError);
  assertEquals(err.code, 142);
});

/** The trait's /functions route behind the real router, so `denied()` and callerFields() run. */
function functionsRouter(cloud: ReturnType<typeof cloudTrait>) {
  const router = new ZenithRouter();
  for (const r of cloud["cloudcode-routes"]) {
    router.on(r.method, r.path, r.handler, r.access, r.scope);
  }
  const dispatch = router.dispatch();
  return async (name: string, ctx: Record<string, unknown>, body: unknown = {}) => {
    const res = await dispatch(
      new Request(`http://h/functions/${name}`, { method: "POST", body: JSON.stringify(body) }),
      { appId: "a", ...ctx } as never,
    );
    return { status: res.status, body: await res.json() };
  };
}

Deno.test("cloud functions: access per function, Parse error codes, validators on params", async () => {
  const cloud = cloudTrait();
  const api = cloud.cloud;
  api.define("internal", () => "secret");
  api.define("hello", (r: { params: { name: string } }) => `hi ${r.params.name}`, {
    requireUser: true,
    fields: { name: { required: true, type: "string" } },
  });
  api.define("status", () => "up", { public: true });
  api.define("adminsOnly", () => "ok", { requireAnyUserRoles: ["admins"] });
  api.define("fails", (_r: unknown, error: (c: number, m: string) => never) => error(141, "nope"));
  api.define("throws", () => {
    throw new Error("boom");
  }, { public: true });
  const call = functionsRouter(cloud);
  const user = { auth: { userId: "u1", roles: [] } };
  const master = { masterKey: true };

  // No validator: master-only, as before (ADR-013).
  assertEquals((await call("internal", {})).status, 401);
  assertEquals((await call("internal", user)).status, 403);
  assertEquals((await call("internal", master)).body, { result: "secret" });
  // requireUser opens it to sessions; the validator checks the params.
  assertEquals((await call("hello", {})).status, 401);
  assertEquals((await call("hello", user, { name: "ana" })).body, { result: "hi ana" });
  assertEquals((await call("hello", user, {})).body, {
    code: 142,
    error: "Validation failed. Please specify data for name.",
  });
  assertEquals((await call("status", {})).body, { result: "up" }, "public: no session needed");
  assertEquals(
    (await call("adminsOnly", user)).status,
    400,
    "the route opens, the role check refuses",
  );
  assertEquals(
    (await call("adminsOnly", { auth: { userId: "u2", roles: ["admins"] } })).body,
    { result: "ok" },
  );
  // An API key needs functions:invoke for a function open to users.
  assertEquals(
    (await call("hello", { apiKey: { scopes: ["data:read"] } }, { name: "x" })).status,
    403,
  );
  assertEquals(
    (await call("hello", { apiKey: { scopes: ["functions:invoke"] } }, { name: "x" })).body,
    { result: "hi x" },
  );
  // Unknown functions look master-only to others; the master key gets Parse's 141.
  assertEquals((await call("missing", user)).status, 403);
  assertEquals((await call("missing", master)).body, {
    code: 141,
    error: 'Invalid function: "missing"',
  });
  // response.error(141, …) and a thrown error: HTTP 400 with the Parse code (141 used to crash new Response).
  assertEquals(await call("fails", master), { status: 400, body: { code: 141, error: "nope" } });
  // A plain Error is not meant for the client: logged, generic message (its text could be a driver detail).
  const quiet = console.error;
  console.error = () => {};
  assertEquals(await call("throws", {}), {
    status: 400,
    body: { code: 141, error: "Cloud function failed." },
  });
  console.error = quiet;
});

Deno.test("cloud triggers: Zen.Cloud triggers run (with their validators); afterFind may replace results", async () => {
  const cls = `VT_${crypto.randomUUID().slice(0, 8)}`;
  const seen: string[] = [];
  ZenCloud.beforeSave(cls, (r) => {
    seen.push(`before:${r.object.title}`);
    (r.object as Record<string, unknown>).slug = String(r.object.title).toLowerCase();
  }, { requireUser: true, fields: { title: { required: true, type: "string" } } });
  ZenCloud.afterFind(cls, (r) => r.objects.filter((o) => !o.hidden));
  ZenCloud.beforeDelete(cls, () => {
    seen.push("beforeDelete");
  }, { requireAnyUserRoles: ["admins"] });
  const cloud = cloudTrait().cloud;
  const user = { objectId: "u1", roles: [] as string[] };

  const obj: Record<string, unknown> = { title: "Hello" };
  await cloud.runBeforeSave(cls, { object: obj, user, master: false });
  assertEquals(obj.slug, "hello", "the global trigger ran and changed the object");
  await assertRejects(
    () => cloud.runBeforeSave(cls, { object: { title: "x" }, master: false }),
    CloudValidationError,
    "Please login",
  );
  await assertRejects(
    () => cloud.runBeforeSave(cls, { object: {}, user, master: false }),
    CloudValidationError,
    "Please specify data for title.",
  );
  await cloud.runBeforeSave(cls, { object: {}, master: true }); // the master key skips the validator

  const results = [{ id: 1 }, { id: 2, hidden: true }];
  await cloud.runAfterFind(cls, { results, user, master: false });
  assertEquals(results, [{ id: 1 }]);

  await assertRejects(
    () => cloud.runBeforeDelete(cls, { object: { id: 1 }, user, master: false }),
    CloudValidationError,
    "required roles",
  );
  await cloud.runBeforeDelete(cls, {
    object: { id: 1 },
    user: { objectId: "a", roles: ["admins"] },
    master: false,
  });
  assertEquals(seen, ["before:Hello", "before:undefined", "beforeDelete"]);
});

Deno.test("cloud triggers: validators on triggers registered on the trait", async () => {
  const cloud = cloudTrait().cloud;
  let ran = 0;
  cloud.beforeSave("Doc", () => {
    ran++;
  }, { requireUser: true });
  await assertRejects(
    () => cloud.runBeforeSave("Doc", { object: {}, master: false }),
    CloudValidationError,
  );
  await cloud.runBeforeSave("Doc", { object: {}, user: { objectId: "u" }, master: false });
  assertEquals(ran, 1);
});

Deno.test("cloud triggers: a thrown error reaches the client as Parse's 142; afterSave errors are only logged", async () => {
  const { ZenithError } = await import("../../src/core/errors.ts");
  const cloud = cloudTrait().cloud;
  cloud.beforeSave("E1", () => {
    throw new Error("title is required");
  });
  cloud.beforeDelete("E1", () => {
    throw "no deletes"; // Parse also accepts a string
  });
  cloud.beforeFind("E1", () => {
    throw new ZenithError(119 as never, "keep my code", 403);
  });
  cloud.afterSave("E1", () => {
    throw new Error("after");
  });
  const e1 = await assertRejects(
    () => cloud.runBeforeSave("E1", { object: {}, master: true }),
    ZenithError,
  );
  assertEquals([e1.code, e1.httpStatus, e1.message], [142, 400, "title is required"]);
  const e2 = await assertRejects(
    () => cloud.runBeforeDelete("E1", { object: {}, master: true }),
    ZenithError,
  );
  assertEquals(e2.message, "no deletes");
  const e3 = await assertRejects(
    () => cloud.runBeforeFind("E1", { query: {}, master: true }),
    ZenithError,
  );
  assertEquals([e3.code, e3.httpStatus], [119, 403]);
  await cloud.runAfterSave("E1", { object: {}, master: true }); // logged, does not throw
});

Deno.test("cloud triggers: Zen.Cloud file triggers run on storage writes and can refuse them", async () => {
  const seen: string[] = [];
  ZenCloud.beforeSaveFile((r) => {
    const f = r.object as unknown as { name?: string } | undefined;
    seen.push(`before:${(r as unknown as { file: { name: string } }).file.name}`);
    if ((r as unknown as { file: { name: string } }).file.name.endsWith(".exe")) {
      throw new Error("no executables");
    }
    return f as never;
  });
  ZenCloud.afterSaveFile(() => {
    seen.push("after");
    throw new Error("logged only");
  });
  try {
    const cloud = cloudTrait().cloud;
    await cloud.runFileTrigger("beforeWrite", { file: { name: "a.png" }, master: false });
    await cloud.runFileTrigger("afterWrite", { file: { name: "a.png" }, master: false });
    const e = await assertRejects(
      () => cloud.runFileTrigger("beforeWrite", { file: { name: "x.exe" }, master: false }),
      Error,
      "no executables",
    );
    assertEquals((e as { code?: number }).code, 142);
    assertEquals(seen, ["before:a.png", "after", "before:x.exe"]);
  } finally {
    ZenCloud.beforeSaveFile(() => {});
    ZenCloud.afterSaveFile(() => {});
  }
});

Deno.test("cloud validator: the shapes Parse takes for fields, types and options", async () => {
  const user = { master: false, user: { objectId: "u1", roles: [] } };
  const run = (v: any, data: Record<string, unknown>, original?: Record<string, unknown> | null) =>
    checkValidator(v, user, data, original).then(() => data);
  const fail = (v: any, data: Record<string, unknown>, msg: string) =>
    assertRejects(() => run(v, data), CloudValidationError, msg);

  await fail({ fields: ["a", "b"] }, { a: 1 }, "Please specify data for b.");
  await run({ fields: ["a", "b"] }, { a: 1, b: false });

  const at = { __type: "Date", iso: "2026-01-01T00:00:00.000Z" };
  const good: [unknown, unknown][] = [
    [String, "x"],
    [Number, 1],
    [Boolean, false],
    [Array, []],
    [Object, {}],
    [Date, at],
    [Date, at.iso],
    [Date, new Date()],
  ];
  for (const [type, value] of good) await run({ fields: { f: { type } } }, { f: value });
  await fail({ fields: { f: { type: String } } }, { f: 1 }, "Expected: string");
  await fail({ fields: { f: { type: Object } } }, { f: [] }, "Expected: object");
  await fail({ fields: { f: { type: Date } } }, { f: "tomorrow" }, "Expected: date");

  await run({ fields: { f: { options: "x" } } }, { f: "x" });
  await fail({ fields: { f: { options: "x" } } }, { f: "y" }, "Invalid option for f.");
  await run({ fields: { f: { options: () => {} } } }, { f: 1 });

  // constant: what is stored stays, and a new object takes the default.
  const constant = { fields: { owner: { constant: true, default: "me" } } };
  assertEquals(await run(constant, { owner: "x" }, { owner: "ana" }), { owner: "ana" });
  assertEquals(await run(constant, { owner: "x" }, null), { owner: "me" });
});

Deno.test("cloud validator: requireUserKeys reads the caller's own _User", async () => {
  const caller = (profile: Record<string, unknown> | null) => ({
    master: false,
    user: { objectId: "u1", roles: [] },
    profile: () => Promise.resolve(profile),
  });
  const refused = (v: any, c: any, msg: string) =>
    assertRejects(() => checkValidator(v, c, {}), CloudValidationError, msg);
  const list = { requireUserKeys: ["plan"] };
  const rules = { requireUserKeys: { plan: { options: ["pro"], error: "Only for pro." } } };
  await checkValidator(list, caller({ plan: "free" }), {});
  await checkValidator(rules, caller({ plan: "pro" }), {});
  await checkValidator(rules, { master: true }, {});
  await refused(list, caller({}), "Please set data for plan on your account.");
  await refused(rules, caller({ plan: "free" }), "Only for pro.");
  await refused(rules, caller({}), "Only for pro.");
  await refused(list, caller(null), "Please login");
  await refused(list, { master: false }, "Please login");
  await refused(list, { master: false, apiKey: true }, "Please login");
  await refused({ ...list, requireUser: true }, { master: false, apiKey: true }, "Please login");
});

Deno.test("cloud validator: new shapes open no function, and an unknown key is said once", () => {
  assertEquals(functionAccess({ requireUserKeys: ["plan"] }), "master");
  assertEquals(functionAccess({ requireAnyUserRoles: () => ["staff"] }), "master");
  assertEquals(functionAccess({ requireAnyUserRoles: [] }), "master");
  assertEquals(functionAccess(asValidator("f", () => {})), "master");
  const said: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => void said.push(m);
  try {
    const v = { requireUser: true, rateLimit: {}, fields: { a: { requird: true } } } as any;
    asValidator("typo", v);
    asValidator("typo", v);
    asValidator("fine", { requireUser: true, fields: { a: { type: String } } });
  } finally {
    console.warn = warn;
  }
  assertEquals(said.length, 2);
  assertEquals(said[0].includes("rateLimit") && said[1].includes("fields.a.requird"), true);
});

Deno.test("cloud validator: a function refuses by throwing, on functions and triggers, with the master key too", async () => {
  const { cloud } = cloudTrait();
  const cls = `VF_${crypto.randomUUID().slice(0, 8)}`;
  let ran = 0;
  ZenCloud.beforeSave(cls, () => void ran++, (r) => {
    if (!r.object.title) throw "no title";
  });
  const e = await assertRejects(
    () => cloud.runBeforeSave(cls, { object: {}, master: true }),
    Error,
    "no title",
  );
  assertEquals((e as { code?: number }).code, 142);
  await cloud.runBeforeSave(cls, { object: { title: "x" }, master: true });
  assertEquals(ran, 1);
  // A list of roles nobody can meet refuses, instead of protecting nothing.
  await assertRejects(
    () =>
      checkValidator({ requireAnyUserRoles: [] }, { master: false, user: { objectId: "u" } }, {}),
    CloudValidationError,
    "required roles",
  );
});

Deno.test("cloud triggers: context set in one reaches the next; headers go without credentials", async () => {
  const { cloud } = cloudTrait();
  const cls = `VC_${crypto.randomUUID().slice(0, 8)}`;
  const seen: unknown[] = [];
  ZenCloud.beforeSave(cls, (r) => {
    r.context.step = 1;
  });
  ZenCloud.afterSave(cls, (r) => void seen.push({ ...r.context }));
  const context = {};
  await cloud.runBeforeSave(cls, { object: {}, master: true, context });
  await cloud.runAfterSave(cls, { object: {}, master: true, context });
  // Replaced instead of changed, as Parse code often does.
  ZenCloud.beforeSave(cls, (r) => {
    (r as { context: unknown }).context = { step: 2 };
  });
  await cloud.runBeforeSave(cls, { object: {}, master: true, context });
  await cloud.runAfterSave(cls, { object: {}, master: true, context });
  assertEquals(seen, [{ step: 1 }, { step: 2 }]);

  const info = requestInfo(
    new Request("http://x", {
      headers: {
        "X-Parse-Session-Token": "r:1",
        "X-Parse-Master-Key": "m",
        "X-Parse-REST-API-Key": "k",
        "Zen-Internal-Token": "t",
        "X-API-Key": "k",
        Authorization: "Bearer x",
        Cookie: "a=b",
        "Accept-Language": "es",
        "X-Parse-Installation-Id": "i1",
        "X-Parse-Cloud-Context": '{"from":"app","__proto__":{"admin":true}}',
      },
    }),
    { clientIp: "198.51.100.7", installationId: "i1" },
  );
  assertEquals(Object.keys(info.headers).sort(), [
    "accept-language",
    "x-parse-cloud-context",
    "x-parse-installation-id",
  ]);
  assertEquals([info.ip, info.installationId, info.context?.from], ["198.51.100.7", "i1", "app"]);
  assertEquals(clientContext(info.context).admin, undefined);
  for (const bad of ["{", "[]", "3", "null"]) {
    assertThrows(
      () => requestInfo(new Request("http://x", { headers: { "X-Parse-Cloud-Context": bad } })),
      Error,
      "Invalid object for context.",
    );
  }
});

Deno.test("cloud validator: rateLimit counts per caller, after the access and before the params", async () => {
  const counts = new Map<string, number>();
  const cloud = (CloudCodeTrait as any).create({
    traits: {
      ratelimit: {
        limit: (key: string, max: number, windowMs: number) => {
          assertEquals(windowMs, 1000);
          counts.set(key, (counts.get(key) ?? 0) + 1);
          return Promise.resolve({ allowed: counts.get(key)! <= max });
        },
      },
    },
  });
  const api = cloud.cloud ?? cloud["cloud"];
  const limit = { requestCount: 1, requestTimeWindow: 1000 };
  const run = (name: string, context: any, params = {}) =>
    api.run(name, params, context).then((r: unknown) => r, (e: any) => e.code);
  const ana = { user: { objectId: "ana" }, sessionToken: "r:one" };

  api.define("byIp", () => "ok", { public: true, rateLimit: limit, fields: ["code"] });
  assertEquals(await run("byIp", { ip: "198.51.100.1" }), 142, "a wrong call counts too");
  assertEquals(await run("byIp", { ip: "198.51.100.1" }, { code: 1 }), 155);
  assertEquals(await run("byIp", { ip: "198.51.100.2" }, { code: 1 }), "ok");
  assertEquals(await run("byIp", { ip: "198.51.100.1", master: true }, { code: 1 }), "ok");

  api.define("byUser", () => "ok", { requireUser: true, rateLimit: { ...limit, zone: "user" } });
  assertEquals(await run("byUser", { ip: "198.51.100.1" }), 142);
  assertEquals([...counts.keys()].some((k) => k.startsWith("fn:byUser")), false, "refused first");
  assertEquals(await run("byUser", { ...ana, ip: "198.51.100.1" }), "ok");
  assertEquals(await run("byUser", { ...ana, ip: "198.51.100.9" }), 155);
  assertEquals(await run("byUser", { user: { objectId: "bob" }, ip: "198.51.100.1" }), "ok");

  api.define("bySession", () => "ok", {
    requireUser: true,
    rateLimit: { ...limit, zone: "session", errorResponseMessage: "slowly" },
  });
  assertEquals(await run("bySession", ana), "ok");
  await assertRejects(() => api.run("bySession", {}, ana), Error, "slowly");
  assertEquals(await run("bySession", { ...ana, sessionToken: "r:two" }), "ok");
  assertEquals([...counts.keys()].some((k) => k.includes("r:one")), false, "no token is stored");

  api.define("forAll", () => "ok", {
    public: true,
    rateLimit: { ...limit, zone: "global", includeMasterKey: true },
  });
  assertEquals(await run("forAll", { ip: "198.51.100.1" }), "ok");
  assertEquals(await run("forAll", { master: true }), 155);

  for (const bad of [{ requestCount: 0 }, { requestTimeWindow: "1m" }, { zone: "country" }]) {
    assertThrows(
      () => api.define("bad", () => 1, { public: true, rateLimit: { ...limit, ...bad } } as any),
      TypeError,
      "rateLimit of bad",
    );
  }
});

Deno.test("cloud validator: timeoutMs answers 124 (504) in time, tells the function, and drops what comes later", async () => {
  const { cloud: api } = cloudTrait();
  for (const timeoutMs of [0, -1, 1.5, 3_600_001, "9" as unknown as number]) {
    assertThrows(() => api.define("bad", () => 1, { public: true, timeoutMs }), TypeError);
  }
  let told: unknown, ended = false;
  const slow = Promise.withResolvers<void>();
  api.define("slow", async (req: any) => {
    req.signal.addEventListener("abort", () => told = req.signal.reason.code);
    await slow.promise;
    ended = true;
    throw new Error("nobody hears this");
  }, { public: true, timeoutMs: 30 });
  api.define("quick", (req: any) => [typeof req.params.a, req.signal.aborted], {
    public: true,
    timeoutMs: 5_000,
  });
  api.define("free", (req: any) => req.signal === undefined, { public: true });

  const e = await assertRejects(() => api.run("slow", {}, {})) as any;
  assertEquals([e.code, e.httpStatus, told, ended], [124, 504, 124, false]);
  slow.resolve();
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(ended, true);
  // No timer is left behind: the test runner would say so.
  assertEquals(await api.run("quick", { a: 1 }, {}), ["number", false]);
  assertEquals(await api.run("free", {}, {}), true);
});

Deno.test("cloud validator: rateLimit on the triggers of a class counts what clients ask, not what Cloud Code does", async () => {
  const counts = new Map<string, number>();
  const { cloud } = (CloudCodeTrait as any).create({
    traits: {
      ratelimit: {
        limit: (key: string, max: number) => {
          counts.set(key, (counts.get(key) ?? 0) + 1);
          return Promise.resolve({ allowed: counts.get(key)! <= max });
        },
      },
    },
  });
  const cls = `VL_${crypto.randomUUID().slice(0, 8)}`;
  const limit = { requestCount: 1, requestTimeWindow: 1000 };
  const code = (p: Promise<unknown>) => p.then(() => "ok", (e: any) => e.code);
  const ip = "198.51.100.1", ana = { objectId: "ana" };
  const save = (r: any) => code(cloud.runBeforeSave(cls, { object: {}, master: false, ...r }));

  ZenCloud.beforeSave(cls, () => {}, { rateLimit: limit });
  ZenCloud.beforeFind(cls, () => {}, { rateLimit: { ...limit, zone: "session" } });
  ZenCloud.beforeDelete(cls, () => {}, { rateLimit: { ...limit, includeMasterKey: true } });
  assertEquals([await save({ ip }), await save({ ip })], ["ok", 155]);
  assertEquals(await save({ ip: "198.51.100.2" }), "ok");
  assertEquals(await save({ ip, master: true }), "ok");
  assertEquals([await save({}), await save({})], ["ok", "ok"], "Cloud Code has no address");

  const find = (r: any) => code(cloud.runBeforeFind(cls, { query: {}, master: false, ...r }));
  assertEquals(await find({ ip, user: ana }), "ok");
  assertEquals(await find({ ip: "198.51.100.9", user: ana }), 155, "session counts by user");
  assertEquals(await find({ ip, user: { objectId: "bob" } }), "ok");

  const drop = (objectId: string) =>
    code(cloud.runBeforeDelete(cls, { object: { objectId }, master: true, ip }));
  assertEquals([await drop("a"), await drop("b")], ["ok", 155]);

  // Two handlers of the trait on one class do not share a count.
  const own = `${cls}_own`;
  cloud.beforeSave(own, () => {}, { rateLimit: limit });
  cloud.beforeSave(own, () => {}, { rateLimit: limit });
  const both = () => code(cloud.runBeforeSave(own, { object: {}, master: false, ip }));
  assertEquals([await both(), await both()], ["ok", 155]);

  assertThrows(
    () => ZenCloud.beforeSave(cls, () => {}, { rateLimit: { ...limit, requestCount: 0 } }),
    TypeError,
    `rateLimit of beforeSave ${cls}`,
  );
});

Deno.test("cloud triggers: with skipWithMasterKey the master key does not run the trigger, and the others do", async () => {
  const cls = `SK_${crypto.randomUUID().slice(0, 8)}`;
  const { cloud } = cloudTrait();
  const ran: string[] = [];
  ZenCloud.beforeSave(cls, () => void ran.push("global"), { skipWithMasterKey: true });
  cloud.beforeSave(cls, () => void ran.push("trait"), { skipWithMasterKey: true });
  await cloud.runBeforeSave(cls, { object: {}, master: true });
  assertEquals(ran, []);
  await cloud.runBeforeSave(cls, { object: {}, master: false });
  assertEquals(ran, ["global", "trait"]);

  // With validateMasterKey, the validator still has its say (Parse Server).
  ZenCloud.beforeSave(cls, () => void ran.push("never"), {
    fields: ["foo"],
    validateMasterKey: true,
    skipWithMasterKey: true,
  });
  await assertRejects(
    () => cloud.runBeforeSave(cls, { object: {}, master: true }),
    CloudValidationError,
    "Please specify data for foo.",
  );
  await cloud.runBeforeSave(cls, { object: { foo: 1 }, master: true });
  assertEquals(ran, ["global", "trait"]);
});
