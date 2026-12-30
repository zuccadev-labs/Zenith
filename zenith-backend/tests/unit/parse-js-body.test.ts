/**
 * The Parse JS SDK's requests (credentials and method in a text/plain JSON body) become the header-based requests the
 * other SDKs send; anything else goes on unchanged.
 */
import { assertEquals, assertRejects } from "@std/assert";
import { fromParseJsBody } from "../../src/core/parse-js-body.ts";
import { ZenithError } from "../../src/core/errors.ts";

const sdk = (path: string, body: unknown, init: RequestInit = {}) => {
  const req = new Request(`http://zenith.test${path}`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...init,
  });
  // deno-lint-ignore no-explicit-any
  (req as any).__socketAddr = { hostname: "198.51.100.7" };
  return req;
};

Deno.test("parse-js-body: credentials become headers; a GET carries the rest as its query", async () => {
  const out = await fromParseJsBody(
    sdk("/classes/Note", {
      where: { owner: "u1" },
      limit: 10,
      order: "-createdAt",
      _method: "GET",
      _ApplicationId: "app",
      _JavaScriptKey: "js",
      _ClientVersion: "js8.7.0",
      _InstallationId: "iid",
      _SessionToken: "r:tok",
      _context: { a: "ñ" },
    }),
    1024,
  );
  assertEquals(out.method, "GET");
  assertEquals(out.body, null);
  const url = new URL(out.url);
  assertEquals(url.pathname, "/classes/Note");
  assertEquals(JSON.parse(url.searchParams.get("where")!), { owner: "u1" });
  assertEquals(url.searchParams.get("limit"), "10");
  assertEquals(url.searchParams.get("order"), "-createdAt");
  assertEquals([...url.searchParams.keys()].sort(), ["limit", "order", "where"]);
  assertEquals(out.headers.get("X-Parse-Application-Id"), "app");
  assertEquals(out.headers.get("X-Parse-Session-Token"), "r:tok");
  assertEquals(out.headers.get("X-Parse-Installation-Id"), "iid");
  assertEquals(out.headers.get("X-Parse-Client-Version"), "js8.7.0");
  assertEquals(JSON.parse(out.headers.get("X-Parse-Cloud-Context")!), { a: "ñ" });
  // deno-lint-ignore no-explicit-any
  assertEquals((out as any).__socketAddr, { hostname: "198.51.100.7" });
});

Deno.test("parse-js-body: PUT and POST keep their fields as a JSON body; the master key is only a header", async () => {
  const put = await fromParseJsBody(
    sdk("/classes/Note/n1", {
      text: "hola",
      ACL: { "*": { read: true } },
      _method: "PUT",
      _ApplicationId: "app",
      _MasterKey: "mk",
    }),
    1024,
  );
  assertEquals(put.method, "PUT");
  assertEquals(put.headers.get("content-type"), "application/json");
  assertEquals(put.headers.get("X-Parse-Master-Key"), "mk");
  assertEquals(await put.json(), { text: "hola", ACL: { "*": { read: true } } });
  // deno-lint-ignore no-explicit-any
  assertEquals((put as any).__socketAddr, { hostname: "198.51.100.7" });

  const post = await fromParseJsBody(
    sdk("/login", { username: "a", password: "b", _ApplicationId: "app" }),
    1024,
  );
  assertEquals(post.method, "POST");
  assertEquals(await post.json(), { username: "a", password: "b" });

  const odd = await fromParseJsBody(sdk("/x", { _method: "PATCH", _ApplicationId: "app" }), 1024);
  assertEquals(odd.method, "POST");
});

Deno.test("parse-js-body: header requests, other methods and bodies that are not the SDK's go on unchanged", async () => {
  const withHeader = sdk("/classes/Note", { _ApplicationId: "other", _method: "GET" }, {
    headers: { "content-type": "application/json", "X-Parse-Application-Id": "app" },
  });
  assertEquals(await fromParseJsBody(withHeader, 1024), withHeader);

  const get = new Request("http://zenith.test/health");
  assertEquals(await fromParseJsBody(get, 1024), get);

  const binary = sdk("/files/a.png", "\x89PNG", { headers: { "content-type": "image/png" } });
  assertEquals(await fromParseJsBody(binary, 1024), binary);

  for (
    const text of [
      "not json",
      "[1,2]",
      JSON.stringify({ _ApplicationId: 5 }),
      JSON.stringify({ a: 1 }),
    ]
  ) {
    const out = await fromParseJsBody(sdk("/classes/Note", text), 1024);
    assertEquals(out.method, "POST");
    assertEquals(out.headers.get("X-Parse-Application-Id"), null);
    assertEquals(await out.text(), text);
    // deno-lint-ignore no-explicit-any
    assertEquals((out as any).__socketAddr, { hostname: "198.51.100.7" });
  }
});

Deno.test("parse-js-body: the GET and DELETE that Parse's Android and Apple SDKs send as a POST", async () => {
  const native = (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return sdk(path, text, {
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-length": String(text.length),
        "X-Parse-Application-Id": "app",
        "X-Parse-Session-Token": "r:tok",
        ...headers,
      },
    });
  };
  const find = await fromParseJsBody(
    native("/classes/Note", { where: { n: 1 }, limit: "5", _method: "GET" }),
    1024,
  );
  assertEquals([find.method, find.body, find.headers.get("X-Parse-Session-Token")], [
    "GET",
    null,
    "r:tok",
  ]);
  const query = new URL(find.url).searchParams;
  assertEquals([...query.keys()].sort(), ["limit", "where"]);
  assertEquals(JSON.parse(query.get("where")!), { n: 1 });
  // deno-lint-ignore no-explicit-any
  assertEquals((find as any).__socketAddr, { hostname: "198.51.100.7" });
  assertEquals(
    (await fromParseJsBody(native("/classes/Note/n1", { _method: "DELETE" }), 1024)).method,
    "DELETE",
  );

  // A password never goes into an address, whichever SDK sends it.
  const secret = { username: "ana", password: "secret" };
  for (const path of ["/login", "/verifyPassword"]) {
    for (
      const sent of [
        native(path, { ...secret, _method: "GET" }),
        sdk(path, { ...secret, _method: "GET", _ApplicationId: "app" }),
      ]
    ) {
      const got = await fromParseJsBody(sent, 1024);
      assertEquals([got.method, new URL(got.url).search], ["POST", ""], path);
      assertEquals(await got.json(), secret);
    }
  }

  // A write goes on as it came, and so does a body too large to be a query, or without its size.
  const text = `{ "title": "a \\"_method\\" b" }`;
  const save = await fromParseJsBody(native("/classes/Note", text), 1024);
  assertEquals([save.method, await save.text()], ["POST", text]);
  const big = native("/classes/Note", { _method: "GET" }, { "content-length": "4096" });
  assertEquals(await fromParseJsBody(big, 1024), big);
});

Deno.test("parse-js-body: a body past the limit is a 413 before it is parsed", async () => {
  const big = sdk("/classes/Note", { _ApplicationId: "app", text: "x".repeat(2048) });
  const e = await assertRejects(() => fromParseJsBody(big, 1024), ZenithError);
  assertEquals([e.httpStatus, e.code], [413, 116]);
});

Deno.test("parse-js-body: a base64 Parse.File becomes the binary upload, read up to the files limit", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3]);
  const base64 = btoa(String.fromCharCode(...png));
  const out = await fromParseJsBody(
    sdk("/files/logo.png", {
      base64,
      _ContentType: "image/png",
      fileData: { metadata: {}, tags: {} },
      _ApplicationId: "app",
      _SessionToken: "r:tok",
    }),
    1024,
  );
  assertEquals(out.method, "POST");
  assertEquals(out.headers.get("content-type"), "image/png");
  assertEquals(out.headers.get("X-Parse-Session-Token"), "r:tok");
  assertEquals(new Uint8Array(await out.arrayBuffer()), png);
  // deno-lint-ignore no-explicit-any
  assertEquals((out as any).__socketAddr, { hostname: "198.51.100.7" });

  // Without _ContentType the route takes the type from the name.
  const untyped = await fromParseJsBody(
    sdk("/files/a.txt", { base64: btoa("hola"), _ApplicationId: "app" }),
    1024,
  );
  assertEquals(untyped.headers.get("content-type"), null);
  assertEquals(await untyped.text(), "hola");

  // A file larger than maxBodyBytes passes when the files limit allows it, and only then.
  const big = { base64: btoa("x".repeat(3000)), _ApplicationId: "app" };
  assertEquals(
    (await (await fromParseJsBody(sdk("/files/big.txt", big), 1024, 4000)).arrayBuffer())
      .byteLength,
    3000,
  );
  const e = await assertRejects(
    () => fromParseJsBody(sdk("/files/big.txt", big), 1024),
    ZenithError,
  );
  assertEquals([e.httpStatus, e.code], [413, 116]);
  // Elsewhere the files limit does not apply.
  const e2 = await assertRejects(
    () => fromParseJsBody(sdk("/classes/Note", big), 1024, 4000),
    ZenithError,
  );
  assertEquals(e2.httpStatus, 413);

  const bad = await assertRejects(
    () => fromParseJsBody(sdk("/files/x.txt", { base64: "%%%", _ApplicationId: "app" }), 1024),
    ZenithError,
  );
  assertEquals([bad.httpStatus, bad.code], [400, 130]);
});
