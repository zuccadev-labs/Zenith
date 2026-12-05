/**
 * POST /files/:filename through the real router and storage trait (in-memory db, files in a temp directory):
 * who may upload, the size limit counted while the body streams, the accepted types and the content sniff,
 * and DELETE staying master-only.
 */
import { assert, assertEquals, assertMatch, assertThrows } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import { FileStorageTrait, publicServerUrl } from "../../src/traits/storage/storage.trait.ts";
import {
  contentRefusal,
  readLimited,
  sniffType,
  storedFileName,
  TooLargeError,
  uploadPolicy,
} from "../../src/traits/storage/upload-policy.ts";
import { fakeDb } from "../unit/_fake_db.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 1, 2, 3]);
const USER = { appId: "app", auth: { userId: "u1" } } as any;
const ANON = { appId: "app" } as any;
const MASTER = { appId: "app", masterKey: true } as any;

async function rig(files: Record<string, unknown> = {}, opts: { publicServerURL?: string } = {}) {
  const dir = await Deno.makeTempDir({ prefix: "zenith-files-" });
  Deno.env.set("ZENITH_FILES_DIR", dir);
  const db = fakeDb();
  const caps = (FileStorageTrait as any).create({ traits: { db, acl: null, cloud: null } });
  caps.storage.configure(files, opts);
  const router = new ZenithRouter();
  for (const r of caps["storage-routes"]) {
    router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
  }
  const dispatch = router.dispatch();
  const call = (method: string, path: string, ctx: any, init: RequestInit = {}) =>
    dispatch(
      // The URLs Zenith hands out are absolute; a path is relative to this test server.
      new Request(path.startsWith("http") ? path : `http://localhost${path}`, { method, ...init }),
      ctx,
    );
  const cleanup = async () => {
    Deno.env.delete("ZENITH_FILES_DIR");
    await Deno.remove(dir, { recursive: true });
  };
  return { db, dir, call, cleanup };
}

/** A body that streams `chunks` chunks of `size` bytes and records how many were pulled. */
function streamed(chunks: number, size: number) {
  const state = { pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (state.pulled >= chunks) return c.close();
      state.pulled++;
      c.enqueue(new Uint8Array(size).fill(0x41));
    },
  });
  return { body, state };
}

Deno.test("files - a signed-in user uploads: 201 with the Parse answer, a random prefix and the owner", async () => {
  const { db, dir, call, cleanup } = await rig();
  try {
    const res = await call("POST", "/files/my%20photo.png", USER, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    assertEquals(res.status, 201);
    const body = await res.json();
    assertMatch(body.name, /^[0-9a-f]{32}_my_photo\.png$/);
    // A signed URL the client opens without headers; GET /files/:filename by name is master-only.
    assertMatch(
      body.url,
      /^http:\/\/localhost\/files\/[^/]+\/[^?]+\?expires=\d+&sig=[0-9a-f]+&appId=app$/,
    );
    assertEquals(res.headers.get("location"), body.url);
    const [rec] = db.rows["_File"];
    assertEquals(rec.name, body.name);
    assertEquals(rec.contentType, "image/png");
    assertEquals(rec.metadata.owner, "u1");
    assertEquals(rec.ACL, { u1: { r: true, w: true } });
    assertEquals(await Deno.readFile(`${dir}/${rec.storageKey}`), PNG);
  } finally {
    await cleanup();
  }
});

Deno.test("files - without a user the upload is refused (401) and nothing is stored", async () => {
  const { db, call, cleanup } = await rig();
  try {
    const res = await call("POST", "/files/a.png", ANON, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    assertEquals(res.status, 401);
    assertEquals((await res.json()).code, 209);
    assertEquals(db.rows["_File"], undefined);
  } finally {
    await cleanup();
  }
});

Deno.test("files - files.allowAnonymous opens the upload without a user, with no owner", async () => {
  const { db, call, cleanup } = await rig({ allowAnonymous: true });
  try {
    const res = await call("POST", "/files/a.png", ANON, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    assertEquals(res.status, 201);
    assertEquals(db.rows["_File"][0].metadata.owner, null);
  } finally {
    await cleanup();
  }
});

Deno.test("files - an API key needs files:write", async () => {
  const { call, cleanup } = await rig();
  try {
    const keyCtx = (scopes: string[]) => ({ appId: "app", apiKey: { id: "k1", scopes } }) as any;
    const init = () => ({ body: PNG, headers: { "content-type": "image/png" } });
    assertEquals((await call("POST", "/files/a.png", keyCtx(["data:read"]), init())).status, 403);
    assertEquals((await call("POST", "/files/a.png", keyCtx(["files:write"]), init())).status, 201);
  } finally {
    await cleanup();
  }
});

Deno.test("files - past maxBytes: 413 counted while streaming, without Content-Length and without reading it all", async () => {
  const { db, call, cleanup } = await rig({ maxBytes: 1024 });
  try {
    const { body, state } = streamed(1000, 512); // 500 KiB on offer
    const res = await call("POST", "/files/big.txt", USER, {
      body,
      headers: { "content-type": "text/plain" },
      duplex: "half",
    } as RequestInit);
    assertEquals(res.status, 413);
    assertEquals((await res.json()).code, 130);
    assert(state.pulled < 10, `read ${state.pulled} chunks of a body far past the limit`);
    assertEquals(db.rows["_File"], undefined);
  } finally {
    await cleanup();
  }
});

Deno.test("files - a Content-Length past maxBytes is refused before reading the body", async () => {
  const { call, cleanup } = await rig({ maxBytes: 10 });
  try {
    const res = await call("POST", "/files/a.txt", USER, {
      body: "x".repeat(11),
      headers: { "content-type": "text/plain", "content-length": "11" },
    });
    assertEquals(res.status, 413);
  } finally {
    await cleanup();
  }
});

Deno.test("files - a type outside allowedTypes, or content that lies about its type, is refused (415)", async () => {
  const { db, call, cleanup } = await rig();
  try {
    const html = new TextEncoder().encode("<!doctype html><script>alert(1)</script>");
    const cases: Array<[string, string, Uint8Array<ArrayBuffer>]> = [
      ["page.html", "text/html", html],
      ["logo.svg", "image/svg+xml", new TextEncoder().encode("<svg onload=alert(1)>")],
      ["app.js", "application/javascript", new TextEncoder().encode("alert(1)")],
      ["fake.png", "image/png", html], // markup behind an image type
      ["note.txt", "text/plain", html], // markup behind plain text
      ["fake.pdf", "application/pdf", PNG], // another format's signature
      ["blank.png", "image/png", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], // no PNG signature
    ];
    for (const [name, type, body] of cases) {
      const res = await call("POST", `/files/${name}`, USER, {
        body,
        headers: { "content-type": type },
      });
      assertEquals(res.status, 415, `${name} as ${type}`);
      assertEquals((await res.json()).code, 130);
    }
    assertEquals(db.rows["_File"], undefined);
  } finally {
    await cleanup();
  }
});

Deno.test("files - a type listed explicitly in allowedTypes is accepted", async () => {
  const { call, cleanup } = await rig({ allowedTypes: ["application/json"] });
  try {
    const res = await call("POST", "/files/data.json", USER, {
      body: '{"a":1}',
      headers: { "content-type": "application/json; charset=utf-8" },
    });
    assertEquals(res.status, 201);
    const png = await call("POST", "/files/a.png", USER, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    assertEquals(png.status, 415, "the explicit list replaces the defaults");
  } finally {
    await cleanup();
  }
});

Deno.test("files - a Blob without type falls back to the extension", async () => {
  const { db, call, cleanup } = await rig();
  try {
    const res = await call("POST", "/files/a.png", USER, {
      body: PNG,
      headers: { "content-type": "application/octet-stream" },
    });
    assertEquals(res.status, 201);
    assertEquals(db.rows["_File"][0].contentType, "image/png");
  } finally {
    await cleanup();
  }
});

Deno.test("files - DELETE stays master-only", async () => {
  const { db, call, cleanup } = await rig();
  try {
    const up = await call("POST", "/files/a.png", USER, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    const { name } = await up.json();
    const asUser = await call("DELETE", `/files/${name}`, USER);
    assertEquals(asUser.status, 403);
    assertEquals(db.rows["_File"].length, 1);
    const asMaster = await call("DELETE", `/files/${name}`, MASTER);
    assertEquals(asMaster.status, 204);
    assertEquals(db.rows["_File"].length, 0);
  } finally {
    await cleanup();
  }
});

Deno.test("files - an unusable name is refused (400, code 122)", async () => {
  const { call, cleanup } = await rig();
  try {
    const res = await call("POST", "/files/....", USER, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    assertEquals(res.status, 400);
    assertEquals((await res.json()).code, 122);
  } finally {
    await cleanup();
  }
});

Deno.test("upload-policy - names, sniffing, limits and configuration", async () => {
  assertEquals(storedFileName("../../etc/passwd", "r"), "r_passwd");
  assertEquals(storedFileName("a b<c>.png", "r"), "r_a_b_c_.png");
  assertEquals(storedFileName("...", "r"), null);
  assertEquals(storedFileName("x".repeat(300), "r")!.length, 2 + 128);
  assertEquals(sniffType(PNG), "image/png");
  assertEquals(sniffType(new TextEncoder().encode("  \n<SVG xmlns=…>")), "text/html");
  assertEquals(
    contentRefusal("text/plain", new TextEncoder().encode("hola"), uploadPolicy()),
    null,
  );
  assertThrows(() => uploadPolicy({ maxBytes: 0 }));
  assertThrows(() => uploadPolicy({ allowedTypes: ["png"] }));
  const { body } = streamed(3, 4);
  assertEquals((await readLimited(body, 12)).length, 12);
  let err: unknown;
  try {
    await readLimited(streamed(4, 4).body, 12);
  } catch (e) {
    err = e;
  }
  assert(err instanceof TooLargeError);
});

Deno.test("files - the owner renews a signed URL and opens it; another user and anonymous get nothing", async () => {
  const { call, cleanup } = await rig();
  try {
    const up = await call("POST", "/files/a.png", USER, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    const { name, url } = await up.json();
    const opened = await call("GET", url, ANON);
    assertEquals(opened.status, 200);
    assertEquals(new Uint8Array(await opened.arrayBuffer()), PNG);

    const renewed = await call("GET", `/zen/files/${encodeURIComponent(name)}/url`, USER);
    assertEquals(renewed.status, 200);
    assertMatch((await renewed.json()).url, /\?expires=\d+&sig=[0-9a-f]+&appId=app$/);

    const other = { appId: "app", auth: { userId: "u2" } } as any;
    const refused = await call("GET", `/zen/files/${encodeURIComponent(name)}/url`, other);
    assertEquals(refused.status, 404);
    await refused.body?.cancel();
    const anon = await call("GET", `/zen/files/${encodeURIComponent(name)}/url`, ANON);
    assertEquals(anon.status, 401);
    await anon.body?.cancel();
    const master = await call("GET", `/zen/files/${encodeURIComponent(name)}/url`, MASTER);
    assertEquals(master.status, 200);
    await master.body?.cancel();
  } finally {
    await cleanup();
  }
});

Deno.test("files - the owner shares a file through its ACL; the reader renews a URL but cannot reshare", async () => {
  const { db, call, cleanup } = await rig();
  try {
    const up = await call("POST", "/files/a.png", USER, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    const { name } = await up.json();
    const path = `/zen/files/${encodeURIComponent(name)}`;
    const U2 = { appId: "app", auth: { userId: "u2" } } as any;
    const U3 = { appId: "app", auth: { userId: "u3" } } as any;
    const put = (ctx: any, body: unknown) =>
      call("PUT", `${path}/acl`, ctx, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
      });

    // Before sharing, u2 cannot see it, not even to change it: same answer as a missing file.
    const early = await put(U2, { ACL: { u2: { read: true, write: true } } });
    assertEquals(early.status, 404);
    await early.body?.cancel();

    const shared = await put(USER, {
      ACL: { u1: { read: true, write: true }, u2: { read: true } },
    });
    assertEquals(shared.status, 200);
    assertEquals((await shared.json()).ACL, {
      u1: { read: true, write: true },
      u2: { read: true },
    });
    assertEquals(db.rows["_File"][0].ACL, { u1: { r: true, w: true }, u2: { r: true } });

    const renewed = await call("GET", `${path}/url`, U2);
    assertEquals(renewed.status, 200);
    const opened = await call("GET", (await renewed.json()).url, ANON);
    assertEquals(new Uint8Array(await opened.arrayBuffer()), PNG);
    const stranger = await call("GET", `${path}/url`, U3);
    assertEquals(stranger.status, 404);
    await stranger.body?.cancel();

    const reshare = await put(U2, { ACL: { u2: { read: true, write: true } } });
    assertEquals(reshare.status, 403);
    assertEquals((await reshare.json()).code, 119);
    const bad = await put(USER, { ACL: { "bad id!": { read: true } } });
    assertEquals(bad.status, 400);
    assertEquals((await bad.json()).code, 123);
    const anon = await put(ANON, { ACL: {} });
    assertEquals(anon.status, 401);
    await anon.body?.cancel();
    const keyOnlyRead = await put({ appId: "app", apiKey: { id: "k", scopes: ["files:read"] } }, {
      ACL: {},
    });
    assertEquals(keyOnlyRead.status, 403);
    await keyOnlyRead.body?.cancel();
  } finally {
    await cleanup();
  }
});

Deno.test("files - the upload URL is absolute (publicServerURL) and opens without headers", async () => {
  const base = "https://api.example.test/parse";
  const { call, cleanup } = await rig({}, { publicServerURL: `${base}/` });
  try {
    const res = await call("POST", "/files/a.png", USER, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    const { url } = await res.json();
    assertMatch(url, /^https:\/\/api\.example\.test\/parse\/files\/[^/]+\/[^?]+\?expires=\d+&/);
    // What follows the public base is the route that serves it, to anyone, without headers.
    const dl = await call("GET", url.slice(base.length), ANON);
    assertEquals(dl.status, 200);
    assertEquals(new Uint8Array(await dl.arrayBuffer()), PNG);
  } finally {
    await cleanup();
  }
});

Deno.test("files - without publicServerURL the URL starts with the request's origin and mount prefix", async () => {
  const { call, cleanup } = await rig();
  try {
    const res = await call("POST", "/files/b.png", USER, {
      body: PNG,
      headers: { "content-type": "image/png", "x-forwarded-prefix": "/parse" },
    });
    assertMatch((await res.json()).url, /^http:\/\/localhost\/parse\/files\//);
  } finally {
    await cleanup();
  }
});

Deno.test("files - files.publicRead makes new uploads readable by anyone, besides their owner", async () => {
  const { db, call, cleanup } = await rig({ publicRead: true });
  try {
    const res = await call("POST", "/files/a.png", USER, {
      body: PNG,
      headers: { "content-type": "image/png" },
    });
    assertEquals(res.status, 201);
    assertEquals(db.rows["_File"][0].ACL, { "*": { r: true }, u1: { r: true, w: true } });
  } finally {
    await cleanup();
  }
});

Deno.test("files - publicServerURL must be an http(s) URL without query or credentials", () => {
  assertEquals(publicServerUrl(undefined), undefined);
  assertEquals(publicServerUrl("https://x.test/parse/"), "https://x.test/parse");
  for (const bad of ["/parse", "ftp://x.test", "https://x.test/?a=1", "https://u:p@x.test"]) {
    let threw = false;
    try {
      publicServerUrl(bad);
    } catch {
      threw = true;
    }
    assert(threw, bad);
  }
});
