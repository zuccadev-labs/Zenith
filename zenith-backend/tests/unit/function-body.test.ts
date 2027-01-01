/** `POST /functions/:name` with `multipart/form-data`, as Parse Server's CloudCodeMultipart.spec.js. */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { composeZenith } from "../../src/core/compose.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { sanitizePayload } from "../../src/security/sanitize.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";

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
  ]).traits as any;
  const route = (caps["cloudcode-routes"] as any[]).find((r) =>
    r.path === "/functions/:functionName"
  );
  const send = (
    name: string,
    init: RequestInit,
    ctx: unknown = { master: true, masterKey: true },
  ) => route.handler(new Request(`http://x/functions/${name}`, { method: "POST", ...init }), ctx);
  return { cloud: caps.cloud, send };
}

const form = (...parts: [string, string | File][]) => {
  const f = new FormData();
  for (const [k, v] of parts) f.append(k, v);
  return f;
};

Deno.test("function multipart: texts are strings and files have filename, contentType and a Buffer", async () => {
  const { cloud, send } = boot();
  cloud.define("up", ({ params }: any) => ({
    user: params.user,
    same: params.same,
    name: params.doc.filename,
    type: params.doc.contentType,
    text: params.doc.data.toString("utf8"),
    empty: [params.empty.data.length, params.empty.contentType],
  }));
  const res = await send("up", {
    body: form(
      ["user", "42"],
      ["same", "first"],
      ["same", "last"],
      ["doc", new File(["hola ñ"], "a.txt", { type: "text/plain" })],
      ["empty", new File([], "e.bin")],
    ),
  });
  assertEquals([res.status, (await res.json()).result], [200, {
    user: "42",
    same: "last",
    name: "a.txt",
    type: "text/plain",
    text: "hola ñ",
    empty: [0, "application/octet-stream"],
  }]);
});

Deno.test("function multipart: a field grants nothing and cannot touch the prototype", async () => {
  const { cloud, send } = boot();
  cloud.define(
    "who",
    (req: any) => [req.master, ({} as any).polluted ?? null, req.params.polluted ?? null],
    { public: true },
  );
  const body = form(["_MasterKey", "x"], ["master", "true"], ["__proto__", '{"polluted":1}']);
  assertEquals((await (await send("who", { body }, {})).json()).result, [false, null, null]);
});

Deno.test("function multipart: a broken body answers 107 and one past the limit 413 (116)", async () => {
  const { cloud, send } = boot();
  cloud.define("up", () => 1);
  cloud.configure({ bodyLimits: { json: 100, upload: 2000 } });
  const broken = await assertRejects(
    () => send("up", { body: "nothing", headers: { "content-type": "multipart/form-data" } }),
    ZenithError,
  );
  assertEquals([broken.code, broken.httpStatus], [107, 400]);
  assert(broken.message.startsWith("Invalid multipart request: "));
  const file = (n: number) => form(["f", new File([new Uint8Array(n)], "f")]);
  assertEquals((await send("up", { body: file(1000) })).status, 200);
  for (const init of [{ body: file(2000) }, { body: JSON.stringify({ a: "x".repeat(200) }) }]) {
    const big = await assertRejects(() => send("up", init), ZenithError);
    assertEquals([big.code, big.httpStatus], [116, 413]);
  }
});

Deno.test("function multipart: at most 1000 parts", async () => {
  const { cloud, send } = boot();
  cloud.define("count", ({ params }: any) => Object.keys(params).length);
  const fields = (n: number) =>
    form(...Array.from({ length: n }, (_, i): [string, string] => [`f${i}`, ""]));
  assertEquals((await (await send("count", { body: fields(1000) })).json()).result, 1000);
  const many = await assertRejects(() => send("count", { body: fields(1001) }), ZenithError);
  assertEquals([many.code, many.httpStatus], [107, 400]);
});

Deno.test("function multipart: the body of a caller who may not run the function is not read", async () => {
  const { cloud, send } = boot();
  cloud.define("closed", () => 1, { requireUser: true });
  let read = 0;
  const body = new ReadableStream({
    pull(c) {
      read++;
      c.enqueue(new Uint8Array(10));
    },
  }, { highWaterMark: 0 });
  const res = await send("closed", {
    body,
    headers: { "content-type": "multipart/form-data; boundary=x" },
  }, {});
  assert(res.status === 401 || res.status === 403);
  assertEquals(read, 0);
});

Deno.test("sanitizePayload: bytes go out as Parse's Bytes", () => {
  assertEquals(sanitizePayload({ f: { data: new Uint8Array([104, 105]) } }), {
    f: { data: { __type: "Bytes", base64: "aGk=" } },
  });
});
