/**
 * The second argument of a Cloud Function: Parse's legacy `response` object, still callable as `fail(code, msg)`,
 * through POST /functions/:name and Zen.Cloud.run().
 */
import { assertEquals, assertRejects } from "@std/assert";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { composeZenith } from "../../src/core/compose.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { type CloudFunctionHandler, invokeCloudFunction, Zen } from "../../src/core/cloud.ts";
import { ZenithError, ZenithErrorCode } from "../../src/mod.ts";

const stub = (name: string, cap: string) =>
  createTraitDescriptor({
    name,
    provides: [cap],
    consumes: [],
    state: [],
    runtimes: ["deno"],
    create: () => ({ [cap]: {} }),
  });

function boot() {
  const caps = composeZenith([
    stub("Db", "db"),
    stub("Acl", "acl"),
    stub("Schema", "schema"),
    CloudCodeTrait,
  ])
    .traits as any;
  const route = (caps["cloudcode-routes"] as any[]).find((r) =>
    r.path === "/functions/:functionName"
  );
  const call = async (name: string, params: unknown = {}) => {
    const res: Response = await route.handler(
      new Request(`http://x/functions/${name}`, { method: "POST", body: JSON.stringify(params) }),
      { masterKey: true, master: true },
    );
    return { status: res.status, body: await res.json() };
  };
  return { cloud: caps.cloud, call };
}

Deno.test("cloud response: response.error(code, message) answers 400 with that Parse code", async () => {
  const { cloud, call } = boot();
  cloud.define("errCode", (_req: unknown, response: any) => response.error(137, "Duplicated"));
  cloud.define("errMsg", (_req: unknown, response: any) => response.error("Only a message"));
  cloud.define(
    "errObj",
    (_req: unknown, response: any) => response.error({ code: 101, message: "Gone" }),
  );
  cloud.define("callable", (_req: unknown, fail: any) => fail(209, "Old style"));
  assertEquals(await call("errCode"), { status: 400, body: { code: 137, error: "Duplicated" } });
  assertEquals(await call("errMsg"), { status: 400, body: { code: 141, error: "Only a message" } });
  assertEquals(await call("errObj"), { status: 400, body: { code: 101, error: "Gone" } });
  assertEquals(await call("callable"), { status: 400, body: { code: 209, error: "Old style" } });
});

Deno.test("cloud response: response.success(value) is the result; otherwise the return value", async () => {
  const { cloud, call } = boot();
  cloud.define("legacy", async (req: any, response: any) => {
    await Promise.resolve();
    response.success({ hello: req.params.name });
  });
  cloud.define("modern", (req: any) => ({ hello: req.params.name }));
  cloud.define("both", (_req: unknown, response: any) => {
    response.success("from success");
    return "from return";
  });
  assertEquals(await call("legacy", { name: "Ana" }), {
    status: 200,
    body: { result: { hello: "Ana" } },
  });
  assertEquals(await call("modern", { name: "Bob" }), {
    status: 200,
    body: { result: { hello: "Bob" } },
  });
  assertEquals((await call("both")).body, { result: "from success" });
});

Deno.test("cloud response: a ZenithError thrown from typed code keeps its code", async () => {
  const { cloud, call } = boot();
  // A typed handler with two parameters passes `deno check` (CloudFunctionHandler declares the second one).
  const handler: CloudFunctionHandler = (req, response) => {
    if (!req.params.ok) throw new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, "Nope");
    response.success(1);
  };
  cloud.define("typed", handler);
  assertEquals(await call("typed"), { status: 400, body: { code: 101, error: "Nope" } });
  assertEquals((await call("typed", { ok: true })).body, { result: 1 });
});

Deno.test("cloud response: Zen.Cloud.run passes the same response object", async () => {
  Zen.Cloud.define("zenRunLegacy", (_req, response) => response.success(42));
  Zen.Cloud.define("zenRunError", (_req, response) => response.error(142, "bad"));
  assertEquals(await Zen.Cloud.run("zenRunLegacy"), 42);
  const err = await assertRejects(() => Zen.Cloud.run("zenRunError"), ZenithError);
  assertEquals([err.code, err.message], [142, "bad"]);
});

Deno.test("cloud response: success/error after the function returned are ignored, not thrown", async () => {
  let late: any;
  const out = await invokeCloudFunction((_req, response) => {
    late = response;
    return "done";
  }, { params: {}, master: true, headers: {}, log: { info: () => {}, error: () => {} } });
  assertEquals(out, "done");
  const original = console.error;
  console.error = () => {};
  try {
    late.success("ignored");
    late.error(141, "ignored");
  } finally {
    console.error = original;
  }
});

Deno.test("cloud response: an unexpected error is logged, and the client gets a generic message", async () => {
  const { cloud, call } = boot();
  cloud.define("crash", () => {
    throw new TypeError("connect ECONNREFUSED 10.0.0.12:27017 (secret detail)");
  });
  cloud.define("meant", () => {
    throw new ZenithError(ZenithErrorCode.VALIDATION_ERROR, "Title is required", 400);
  });
  const logged: unknown[] = [];
  const error = console.error;
  console.error = (...a: unknown[]) => logged.push(a.map(String).join(" "));
  try {
    assertEquals(await call("crash"), {
      status: 400,
      body: { code: 141, error: "Cloud function failed." },
    });
  } finally {
    console.error = error;
  }
  assertEquals(JSON.stringify(logged).includes("ECONNREFUSED"), true);
  assertEquals((await call("meant")).body, { code: 142, error: "Title is required" });
});

Deno.test("the fields a ZenithError adds reach the caller of a function, never over code and error", async () => {
  const { cloud, call } = boot();
  cloud.define("extra_fields", () => {
    throw new ZenithError(ZenithErrorCode.VALIDATION_ERROR, "no", 502, {
      reason: "why",
      code: 1,
      error: "x",
    });
  });
  assertEquals(await call("extra_fields"), {
    status: 400,
    body: { reason: "why", code: 142, error: "no" },
  });
});
