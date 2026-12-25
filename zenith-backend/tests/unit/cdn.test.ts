/**
 * The cdn piece on the real file storage, job queue, event bus, router and request handler (in-memory db, files in a
 * temp directory): what is cacheable and, above all, what never is; URLs of public files; durable purges against a
 * real local HTTP server for each provider. No request goes to a real CDN.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { fakeDb } from "./_fake_db.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import {
  applyRateLimit,
  createRequestHandler,
  DEFAULT_CACHE_CONTROL,
  setCredentialedOrigins,
} from "../../src/core/pipeline.ts";
import { ZenithErrors } from "../../src/core/errors.ts";
import { FileStorageTrait } from "../../src/traits/storage/storage.trait.ts";
import { parseRange } from "../../src/traits/storage/serve-file.ts";
import { createEventBus } from "../../src/traits/events/event-bus.trait.ts";
import { createJobQueueTrait } from "../../src/traits/queue/job.queue.trait.ts";
import { type CdnConfig, cdnSettings, CdnTrait } from "../../src/traits/cdn/cdn.trait.ts";
import { type CdnPurgeConfig, createCdnProvider } from "../../src/traits/cdn/providers.ts";
import { signAwsRequest } from "../../src/traits/cdn/sigv4.ts";
import { generateWebhookSecret, verifyWebhook } from "../../src/security/webhook-signature.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 1, 2, 3]);
const BASE = "https://cdn.example.com/shop";
const LOCAL = { allowHttp: true, allowPrivate: true };
const SPA = "https://spa.example.com";
type Call = { method: string; url: URL; headers: Headers; body: string };

/** A real HTTP server that records what it receives and answers with `answer`. */
function server(answer: (c: Call, n: number) => Response = () => Response.json({ success: true })) {
  const calls: Call[] = [];
  const http = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    const c = {
      method: req.method,
      url: new URL(req.url),
      headers: req.headers,
      body: await req.text(),
    };
    calls.push(c);
    return answer(c, calls.length);
  });
  return { calls, url: `http://127.0.0.1:${http.addr.port}`, stop: () => http.shutdown() };
}

/** The app: everything a request goes through but MongoDB and authentication, which `x-as` stands for. */
async function rig(config: CdnConfig | null = { publicBaseURL: BASE }, deps = {}) {
  const dir = await Deno.makeTempDir({ prefix: "zenith-cdn-" });
  Deno.env.set("ZENITH_FILES_DIR", dir);
  setCredentialedOrigins([SPA]);
  const db = fakeDb();
  const clock = { t: Date.now() };
  const events = createEventBus(() => {});
  const on = { cdn: true };
  const traits: Record<string, any> = {
    db,
    events,
    "runtime-features": { isEnabled: () => on.cdn },
  };
  Object.assign(
    traits,
    (createJobQueueTrait({ now: () => clock.t, random: () => 0.5 }) as any).create({ traits }),
    (FileStorageTrait as any).create({ traits }),
  );
  traits.storage.configure({ publicRead: true }, { publicServerURL: "https://api.example.com" });
  Object.assign(traits, (CdnTrait as any).create({ traits }));
  if (config) traits.cdn.configure(config, { env: () => undefined, ...deps });
  const router = new ZenithRouter();
  for (const r of [...traits["storage-routes"], ...traits.cdn_routes]) {
    router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
  }
  const handler = createRequestHandler(
    [(req: Request, ctx: any) => {
      const as = req.headers.get("x-as");
      if (as === "bad") throw ZenithErrors.unauthorized("Invalid session token");
      return Promise.resolve({
        ...ctx,
        appId: "app",
        ...(as === "master" ? { masterKey: true } : as ? { auth: { userId: as, roles: [] } } : {}),
      });
    }],
    router.dispatch(),
    "*",
  );
  const call = async (method: string, url: string, init: RequestInit = {}) => {
    const u = new URL(url, "https://api.example.com");
    // The CDN maps its own URL to the origin's: same path below the configured base.
    const path = u.href.startsWith(BASE) ? u.href.slice(BASE.length) : u.pathname + u.search;
    return await handler(new Request(`https://api.example.com${path}`, { method, ...init }));
  };
  /** Uploads as `u1` with files.publicRead, then gives the file `acl`. */
  const upload = async (acl?: unknown, name = "a b.png", body: Uint8Array = PNG) => {
    const res = await call("POST", `/files/${encodeURIComponent(name)}`, {
      headers: { "x-as": "u1", "content-type": "image/png" },
      body: body as BodyInit,
    });
    assertEquals(res.status, 201, await res.clone().text());
    const { name: stored, url } = await res.json();
    const file = db.rows._File.find((f) => f.name === stored)!;
    if (acl !== undefined) file.ACL = acl;
    return { file, url: url as string, name: stored as string };
  };
  /** The url a query gives `caller` for a File field holding this name. */
  const urlFor = async (name: string, caller: any = { master: false, user: null }) => {
    const obj = { photo: { __type: "File", name, url: "https://evil.example/stored" } };
    await traits.storage.signFileFields([obj], caller, {});
    return (obj.photo as { url?: string }).url;
  };
  const lasting = (file: any) =>
    `${BASE}/cdn/files/${file.objectId}/${file.storageKey}/${encodeURIComponent(file.name)}`;
  const jobs = () => (db.rows._Job ?? []).filter((j) => j.type === "cdn.purge");
  const run = async (ms = 0) => {
    clock.t += ms;
    return await traits.queue.processDue();
  };
  const done = async () => {
    Deno.env.delete("ZENITH_FILES_DIR");
    setCredentialedOrigins([]);
    await Deno.remove(dir, { recursive: true });
  };
  return { db, traits, call, upload, urlFor, lasting, jobs, run, on, done, events };
}

const custom = (log: any[], supportsTags = true, fail = () => false) => ({
  name: "custom",
  supportsTags,
  tagHeaders: (tags: readonly string[]) => ({ "cache-tag": tags.join(",") }),
  purge: (r: any) => {
    log.push(r);
    return fail() ? Promise.reject(new Error("HTTP 503")) : Promise.resolve();
  },
});

const neverShared = (r: Response, what: string) => {
  assertEquals(r.headers.get("cache-control"), "private, no-store", what);
};

Deno.test("cdn: a public file gets a lasting URL and a cacheable answer, the same for everyone", async () => {
  const r = await rig();
  try {
    const { file, url, name } = await r.upload();
    assertEquals(url, r.lasting(file), "the upload answers it");
    assertEquals(await r.urlFor(name), url, "a query too, whatever was stored");
    assertEquals(file.url === undefined || !String(file.url).includes("cdn"), true, "not stored");

    const anon = await r.call("GET", url);
    assertEquals(anon.status, 200);
    assertEquals(new Uint8Array(await anon.arrayBuffer()), PNG);
    assertEquals(anon.headers.get("cache-control"), "public, max-age=3600, immutable");
    assertEquals(anon.headers.get("content-type"), "image/png");
    assertEquals(anon.headers.get("content-disposition"), "inline");
    assertEquals(anon.headers.get("x-content-type-options"), "nosniff");
    assert(anon.headers.get("etag") && anon.headers.get("last-modified"));

    // From another caller and a credentialed origin, not one header changes.
    const other = await r.call("GET", url, { headers: { "x-as": "u2", origin: SPA } });
    await other.body?.cancel();
    assertEquals([...other.headers], [...anon.headers]);
    assertEquals(other.headers.get("access-control-allow-origin"), "*");
    assertEquals(other.headers.get("access-control-allow-credentials"), null);
    assertEquals(other.headers.get("vary"), null);

    const head = await r.call("HEAD", url);
    assertEquals([head.status, head.headers.get("content-length"), await head.text()], [
      200,
      "15",
      "",
    ]);
  } finally {
    await r.done();
  }
});

Deno.test("cdn: a file that is not public never has a shared-cacheable answer or a lasting URL", async () => {
  const r = await rig({ publicBaseURL: BASE, maxAgeSeconds: 31_536_000, purge: custom([]) });
  try {
    const closed: [string, unknown][] = [
      ["owner only", { u1: { r: true, w: true } }],
      ["role", { "role:staff": { r: true } }],
      ["empty ACL", {}],
      ["no ACL", null],
      ["write only", { "*": { w: true } }],
      ["r is not true", { "*": { r: "yes" } }],
      ["signed-in users", { u2: { r: true }, "*": { r: false } }],
    ];
    for (const [what, acl] of closed) {
      const { file, name } = await r.upload(acl);
      for (const as of ["", "u1", "u2", "master"]) {
        const res = await r.call("GET", r.lasting(file), { headers: as ? { "x-as": as } : {} });
        assertEquals([res.status, (await res.json()).code], [404, 101], `${what} as ${as}`);
        neverShared(res, `${what} as ${as}`);
        const head = await r.call("HEAD", r.lasting(file), { headers: { "x-as": as || "u2" } });
        assertEquals(head.status, 404);
        neverShared(head, what);
        // Validators must not tell that it exists either.
        const cond = await r.call("GET", r.lasting(file), { headers: { "if-none-match": "*" } });
        assertEquals([cond.status, cond.headers.get("etag")], [404, null], what);
        await cond.body?.cancel();
      }
      // Whoever may read it still gets a signed URL, which no cache may keep.
      const signed = await r.urlFor(name, { master: true, user: null });
      assert(signed!.startsWith("https://api.example.com/files/"), what);
      assert(signed!.includes("sig="), what);
      const res = await r.call("GET", signed!);
      assertEquals([res.status, (await res.arrayBuffer()).byteLength], [200, 15], what);
      neverShared(res, `signed: ${what}`);
    }
  } finally {
    await r.done();
  }
});

Deno.test("cdn: errors, signed URLs of public files and per-user answers are private, no-store", async () => {
  const r = await rig();
  try {
    const { file, name } = await r.upload();
    const signed = (await (await r.call("GET", `/zen/files/${encodeURIComponent(name)}/url`, {
      headers: { "x-as": "u1" },
    })).json()).url as string;
    assert(signed.includes("sig="), "the explicit signed URL stays signed");
    const cases: [string, string, RequestInit, number][] = [
      ["signed URL of a public file", signed, {}, 200],
      ["its 304", signed, { headers: { "if-none-match": `"${file.storageKey}"` } }, 304],
      ["its range", signed, { headers: { range: "bytes=0-1" } }, 206],
      ["its bad range", signed, { headers: { range: "bytes=99-" } }, 416],
      ["bad signature", signed.replace(/sig=.{4}/, "sig=0000"), {}, 403],
      [
        "by name, master",
        `/files/${encodeURIComponent(name)}`,
        { headers: { "x-as": "master" } },
        200,
      ],
      ["by name, anonymous", `/files/${encodeURIComponent(name)}`, {}, 401],
      ["bad session", r.lasting(file), { headers: { "x-as": "bad" } }, 401],
      ["other version", r.lasting({ ...file, storageKey: "x" }), {}, 404],
      ["other name", r.lasting({ ...file, name: "b.png" }), {}, 404],
      ["other id", r.lasting({ ...file, objectId: "nope" }), {}, 404],
      ["malformed", `${BASE}/cdn/files/%E0%A4%A/x/y`, {}, 404],
      ["bad range of a public file", r.lasting(file), { headers: { range: "bytes=99-" } }, 416],
      ["no route", "/nothing", {}, 404],
      ["preflight", r.lasting(file), { method: "OPTIONS", headers: { origin: SPA } }, 204],
    ];
    for (const [what, url, init, status] of cases) {
      const res = await r.call(init.method ?? "GET", url, init);
      await res.body?.cancel();
      assertEquals(res.status, status, what);
      neverShared(res, what);
    }
  } finally {
    await r.done();
  }
});

Deno.test("Cache-Control: a response without one is private, no-store; a cookie makes it so", async () => {
  const answer = async (route: () => Response, opts = {}) => {
    const h = createRequestHandler(
      [(_r, ctx) => Promise.resolve(ctx)],
      () => Promise.resolve(route()),
      "*",
      opts,
    );
    return await h(new Request("http://x/classes/Note", { headers: { origin: SPA } }));
  };
  neverShared(await answer(() => Response.json({ results: [] })), "a query");
  neverShared(
    await answer(() => {
      throw ZenithErrors.unauthorized();
    }),
    "a thrown error",
  );
  neverShared(
    await answer(() => {
      throw new Error("boom");
    }),
    "an unexpected error",
  );
  const cookie = { "cache-control": "public, max-age=60", "set-cookie": "s=1" };
  neverShared(await answer(() => new Response("", { headers: cookie })), "a cookie");
  const spaced = { "cache-control": "max-age=0,s-maxage=60", "set-cookie": "s=1" };
  neverShared(await answer(() => new Response("", { headers: spaced })), "s-maxage and a cookie");
  const own = await answer(() => new Response("", { headers: { "cache-control": "max-age=5" } }));
  assertEquals(own.headers.get("cache-control"), "max-age=5", "a route's own is kept");
  assertEquals(DEFAULT_CACHE_CONTROL, "private, no-store");
});

Deno.test("cdn: conditional and range requests", async () => {
  const r = await rig();
  try {
    const { url } = await r.upload();
    const first = await r.call("GET", url);
    await first.body?.cancel();
    const etag = first.headers.get("etag")!, modified = first.headers.get("last-modified")!;
    const get = async (headers: Record<string, string>) => {
      const res = await r.call("GET", url, { headers });
      return {
        status: res.status,
        range: res.headers.get("content-range"),
        body: [...new Uint8Array(await res.arrayBuffer())],
        cache: res.headers.get("cache-control"),
      };
    };
    for (const h of [etag, `W/${etag}`, `"x", ${etag}`, "*"]) {
      const res = await get({ "if-none-match": h });
      assertEquals([res.status, res.body, res.cache], [
        304,
        [],
        "public, max-age=3600, immutable",
      ], h);
    }
    assertEquals((await get({ "if-none-match": '"x"' })).status, 200);
    assertEquals((await get({ "if-modified-since": modified })).status, 304);
    assertEquals((await get({ "if-modified-since": new Date(0).toUTCString() })).status, 200);
    assertEquals(
      (await get({ "if-none-match": '"x"', "if-modified-since": modified })).status,
      200,
      "If-None-Match wins",
    );
    const part = await get({ range: "bytes=1-3" });
    assertEquals([part.status, part.range, part.body], [206, "bytes 1-3/15", [0x50, 0x4E, 0x47]]);
    assertEquals((await get({ range: "bytes=-2" })).body, [2, 3]);
    assertEquals((await get({ range: "bytes=13-" })).body, [2, 3]);
    assertEquals((await get({ range: "bytes=0-1", "if-range": etag })).status, 206);
    assertEquals((await get({ range: "bytes=0-1", "if-range": '"old"' })).status, 200);
    assertEquals((await get({ range: "bytes=15-" })).range, "bytes */15");
    for (const ignored of ["bytes=0-1,3-4", "bytes=5-2", "bytes=-", "items=0-1"]) {
      assertEquals((await get({ range: ignored })).status, 200, ignored);
    }
    assertEquals(parseRange("bytes=0-", 0), "bad");
    assertEquals(parseRange("bytes=-0", 9), "bad");
  } finally {
    await r.done();
  }
});

Deno.test("cdn: a file that is not an image is a download", async () => {
  const r = await rig();
  try {
    const { file } = await r.upload();
    for (const type of ["text/html", "image/svg+xml", undefined]) {
      file.contentType = type;
      const res = await r.call("GET", r.lasting(file));
      await res.body?.cancel();
      assertEquals(res.headers.get("content-disposition"), "attachment", String(type));
    }
  } finally {
    await r.done();
  }
});

Deno.test("cdn: off at runtime or not configured, public files go back to signed URLs", async () => {
  const r = await rig(null);
  try {
    const { url, file, name } = await r.upload();
    assert(url.includes("sig="));
    assertEquals((await r.call("GET", r.lasting(file))).status, 404);
    r.traits.cdn.configure({ publicBaseURL: BASE }, {});
    assertEquals(await r.urlFor(name), r.lasting(file));
    r.on.cdn = false;
    assert((await r.urlFor(name))!.includes("sig="));
  } finally {
    await r.done();
  }
});

Deno.test("cdn: deleting or closing a public file records its purge before the change", async () => {
  const log: any[] = [];
  const r = await rig({ publicBaseURL: BASE, purge: custom(log) });
  try {
    const { file, name } = await r.upload();
    const res = await r.call("GET", r.lasting(file));
    await res.body?.cancel();
    assertEquals(res.headers.get("cache-control"), "public, max-age=31536000, immutable");
    const tag = `zenith-file-${file.objectId}`.toLowerCase();
    assertEquals(res.headers.get("cache-tag"), tag);

    const aclPath = `/zen/files/${encodeURIComponent(name)}/acl`;
    const put = (acl: unknown) =>
      r.call("PUT", aclPath, { headers: { "x-as": "master" }, body: JSON.stringify({ ACL: acl }) });
    assertEquals((await put({ "*": { r: true }, u1: { r: true, w: true } })).status, 200);
    assertEquals(r.jobs().length, 0, "still public: nothing to purge");
    assertEquals((await put({ u1: { r: true, w: true } })).status, 200);
    assertEquals(r.jobs().length, 1);
    assertEquals((await r.call("GET", r.lasting(file))).status, 404);
    await r.run();
    assertEquals(log.length, 0, "not before the change is surely stored");
    await r.run(5_000);
    assertEquals(log.map(({ urls, tags }) => ({ urls, tags })), [{
      urls: [r.lasting(file)],
      tags: [tag],
    }]);

    // A private file was never in the CDN.
    await r.call("DELETE", `/files/${encodeURIComponent(name)}`, { headers: { "x-as": "master" } });
    assertEquals(r.jobs().length, 1);

    const second = await r.upload();
    const del = await r.call("DELETE", `/files/${encodeURIComponent(second.name)}`, {
      headers: { "x-as": "master" },
    });
    assertEquals(del.status, 204, await del.text());
    assertEquals(r.jobs().length, 2);
    await r.run(5_000);
    assertEquals(log[1].urls, [r.lasting(second.file)]);
  } finally {
    await r.done();
  }
});

Deno.test("cdn: a purge takes the variants of an image too (images piece)", async () => {
  const r = await rig({ publicBaseURL: BASE, purge: custom([]) });
  try {
    r.traits.storage.useImages({
      variant: (_q: unknown, file: unknown) => Promise.resolve({ file, canonical: true }),
      queries: () => Promise.resolve(["width=64", "width=64&format=webp"]),
      forget: () => Promise.resolve(),
    });
    const { file, name } = await r.upload();
    const url = r.lasting(file);
    await r.traits.storage.delete(name);
    assertEquals(r.jobs()[0].data.urls, [url, `${url}?width=64`, `${url}?width=64&format=webp`]);
  } finally {
    await r.done();
  }
});

Deno.test("cdn: if the purge cannot be recorded, the file is neither deleted nor closed", async () => {
  const r = await rig({ publicBaseURL: BASE, purge: custom([]) });
  try {
    const { name } = await r.upload();
    r.traits.queue.enqueue = () => Promise.reject(new Error("db down"));
    const path = encodeURIComponent(name);
    const as = { "x-as": "master" };
    const res = [
      await r.call("DELETE", `/files/${path}`, { headers: as }),
      await r.call("PUT", `/zen/files/${path}/acl`, { headers: as, body: '{"ACL":{}}' }),
    ];
    for (const x of res) {
      assert(x.status >= 500, String(x.status));
      await x.body?.cancel();
    }
    assertEquals(r.db.rows._File[0].ACL["*"].r, true);
  } finally {
    await r.done();
  }
});

Deno.test("cdn: a change through /classes/_File purges too, and a failed purge is retried", async () => {
  const log: any[] = [];
  let failing = true;
  const r = await rig({ publicBaseURL: BASE, purge: custom(log, false, () => failing) });
  try {
    const { file } = await r.upload();
    await r.events.emit("_File.updated", { ...file, ACL: {} });
    await r.run(5_000);
    assertEquals(log.length, 1);
    assertEquals(log[0].tags, [], "a provider without tags gets none");
    const [job] = r.jobs();
    assertEquals([job.status, job.attempts, job.lastError], ["pending", 1, "HTTP 503"]);
    failing = false;
    r.on.cdn = false; // what the CDN holds must go even with the piece off
    await r.run(60_000);
    assertEquals([r.jobs()[0].status, log.length], ["completed", 2]);
    assertEquals(log[0].id, log[1].id, "the same purge");
  } finally {
    await r.done();
  }
});

Deno.test("cdn: POST /zen/cdn/purge is master-only and checks what it is given", async () => {
  const log: any[] = [];
  const r = await rig({ publicBaseURL: BASE, hosts: ["www.example.com"], purge: custom(log) });
  const post = async (body: unknown, as = "master") => {
    const res = await r.call("POST", "/zen/cdn/purge", {
      headers: as ? { "x-as": as } : {},
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    assertEquals((await post({ tags: ["a"] }, "")).status, 401);
    assertEquals((await post({ tags: ["a"] }, "u1")).status, 403);
    const bad: unknown[] = [
      {},
      { urls: [], tags: [] },
      { urls: "https://www.example.com/" },
      { urls: ["/relative"] },
      { urls: ["https://other.example/x"] },
      { urls: ["https://www.example.com.evil.example/x"] },
      { urls: ["https://user:pw@www.example.com/x"] },
      { urls: ["https://www.example.com:8443/x"] },
      { urls: ["ftp://www.example.com/x"] },
      { urls: ["https://www.example.com/*"] },
      { urls: [`https://www.example.com/${"a".repeat(4000)}`] },
      { urls: [7] },
      { tags: ["a b"] },
      { tags: ["a,b"] },
      { tags: ["a*"] },
      { tags: ["é"] },
      { tags: [""] },
      { tags: ["a".repeat(257)] },
      { tags: Array.from({ length: 1001 }, (_, i) => `t${i}`) },
      { everything: true, tags: ["a"] },
      "{no json",
      "[]",
    ];
    for (const b of bad) assertEquals((await post(b)).status, 400, JSON.stringify(b).slice(0, 80));
    assertEquals(r.jobs().length, 0);

    const ok = await post({
      urls: ["https://www.example.com/blog/añó?x=1#top", "https://www.example.com/blog/añó?x=1"],
      tags: ["Blog", "blog"],
    });
    assertEquals([ok.status, ok.body.jobs.length], [202, 1]);
    const [done] = await r.run();
    assertEquals([done.jobId, done.status], [ok.body.jobs[0], "completed"], "without a wait");
    assertEquals([log[0].urls, log[0].tags], [
      ["https://www.example.com/blog/a%C3%B1%C3%B3?x=1"],
      ["blog"],
    ]);
    const many = await r.traits.cdn.purge({ tags: Array.from({ length: 250 }, (_, i) => `t${i}`) });
    assertEquals(many.jobs.length, 3, "at most 100 in each job");
    assertEquals(r.traits.cdn.capabilities(), { purge: true, tags: true });
    assertEquals(r.traits.cdn.tagHeaders(["Post-1", "blog"]), { "cache-tag": "post-1,blog" });
  } finally {
    await r.done();
  }

  const none = await rig();
  try {
    await assertRejects(() => none.traits.cdn.purge({ urls: [`${BASE}/x`] }), Error, "provider");
    assertEquals(none.traits.cdn.tagHeaders(["a"]), {});
    const { name } = await none.upload();
    await none.call("DELETE", `/files/${encodeURIComponent(name)}`, {
      headers: { "x-as": "master" },
    });
    assertEquals(none.jobs().length, 0);
  } finally {
    await none.done();
  }
  const noTags = await rig({ publicBaseURL: BASE, purge: custom([], false) });
  try {
    await assertRejects(() => noTags.traits.cdn.purge({ tags: ["a"] }), Error, "by tag");
  } finally {
    await noTags.done();
  }
});

Deno.test("cdn: with the CDN's secret, only public files skip the per-IP limit", async () => {
  Deno.env.set("ZENITH_CDN_ORIGIN_SECRET", "s".repeat(32));
  try {
    const seen: string[] = [];
    const step = applyRateLimit({
      limit: (key: string) => {
        seen.push(key);
        return Promise.resolve({ allowed: true });
      },
    } as any);
    const go = async (path: string, secret?: string) => {
      seen.length = 0;
      await step(
        new Request(`http://x${path}`, { headers: secret ? { "zen-cdn-secret": secret } : {} }),
        { appId: "a" } as any,
      );
      return seen.length;
    };
    assertEquals(await go("/cdn/files/a/b/c", "s".repeat(32)), 0);
    assertEquals(await go("/cdn/files/a/b/c", "wrong"), 1);
    assertEquals(await go("/cdn/files/a/b/c"), 1);
    assertEquals(await go("/classes/Note", "s".repeat(32)), 1);
    assertEquals(await go("/login", "s".repeat(32)), 1);
    Deno.env.delete("ZENITH_CDN_ORIGIN_SECRET");
    assertEquals(await go("/cdn/files/a/b/c", ""), 1);
  } finally {
    Deno.env.delete("ZENITH_CDN_ORIGIN_SECRET");
  }
});

// ─── Providers ───────────────────────────────────────────────────────────────

const env = (vars: Record<string, string>) => (n: string) => vars[n];
const PURGE = { id: "job-1", urls: [`${BASE}/a?x=1&y=2`], tags: ["post-1", "blog"] };

Deno.test("cdn webhook: a signed POST; anything but a 2xx fails, without the secret or the body", async () => {
  const secret = generateWebhookSecret();
  let status = 204;
  const s = server(() => new Response(status === 204 ? null : `leak ${secret}`, { status }));
  try {
    const p = createCdnProvider({ provider: "webhook", url: `${s.url}/purge` }, {
      env: env({ ZENITH_CDN_SECRET: secret }),
      webhookPolicy: LOCAL,
    });
    await p.purge(PURGE);
    const [c] = s.calls;
    assertEquals([c.method, c.url.pathname], ["POST", "/purge"]);
    await verifyWebhook(c.headers, c.body, [secret]);
    assertEquals(c.headers.get("webhook-id"), "job-1");
    const { type, data } = JSON.parse(c.body);
    assertEquals([type, data], ["cdn.purge", { urls: PURGE.urls, tags: PURGE.tags }]);
    status = 500;
    const e = await assertRejects(() => p.purge(PURGE), Error);
    assertEquals(e.message, "cdn webhook: HTTP 500");
    // The default policy does not reach a private address.
    const strict = createCdnProvider({ provider: "webhook", url: `${s.url}/purge` }, {
      env: env({ ZENITH_CDN_SECRET: secret }),
    });
    await assertRejects(() => strict.purge(PURGE));
    assertEquals(s.calls.length, 2);
  } finally {
    await s.stop();
  }
});

Deno.test("cdn cloudflare: purge_cache by files or tags, at most 100, and `success` is checked", async () => {
  let ok = true;
  const s = server(() => Response.json({ success: ok, errors: [{ message: "tok-1" }] }));
  try {
    const p = createCdnProvider({ provider: "cloudflare", zoneId: "z1" }, {
      env: env({ ZENITH_CDN_TOKEN: "tok-1" }),
      api: { url: s.url, policy: LOCAL },
    });
    await p.purge({ ...PURGE, urls: Array.from({ length: 101 }, (_, i) => `${BASE}/${i}`) });
    assertEquals(s.calls.map((c) => [c.method, c.url.pathname]), [
      ["POST", "/client/v4/zones/z1/purge_cache"],
      ["POST", "/client/v4/zones/z1/purge_cache"],
      ["POST", "/client/v4/zones/z1/purge_cache"],
    ]);
    assertEquals(s.calls[0].headers.get("authorization"), "Bearer tok-1");
    assertEquals(s.calls[0].headers.get("content-type"), "application/json");
    const bodies = s.calls.map((c) => JSON.parse(c.body));
    assertEquals(bodies.map((b) => Object.keys(b)), [["tags"], ["files"], ["files"]]);
    assertEquals([bodies[0].tags, bodies[1].files.length, bodies[2].files.length], [
      PURGE.tags,
      100,
      1,
    ]);
    ok = false;
    const e = await assertRejects(() => p.purge(PURGE), Error, "not accepted");
    assert(!e.message.includes("tok-1"));
    assertEquals(p.tagHeaders!(["a", "b"]), { "cache-tag": "a,b" });
  } finally {
    await s.stop();
  }
});

Deno.test("cdn fastly: PURGE on the URL and surrogate keys on the service", async () => {
  const s = server(() => Response.json({ status: "ok" }));
  try {
    const p = createCdnProvider({ provider: "fastly", serviceId: "SVC" }, {
      env: env({ ZENITH_CDN_TOKEN: "tok-2" }),
      api: { url: s.url, policy: LOCAL },
    });
    await p.purge({ id: "1", urls: [`${s.url}/shop/a.png?x=1`], tags: PURGE.tags });
    assertEquals(
      s.calls.map((c) => [c.method, c.url.pathname + c.url.search, c.headers.get("surrogate-key")]),
      [["POST", "/service/SVC/purge", "post-1 blog"], ["PURGE", "/shop/a.png?x=1", null]],
    );
    assert(s.calls.every((c) => c.headers.get("fastly-key") === "tok-2"));
    assertEquals(p.tagHeaders!(["a", "b"]), { "surrogate-key": "a b" });
    // Without the test's policy, the token does not leave over plain HTTP.
    const real = createCdnProvider({ provider: "fastly", serviceId: "SVC" }, {
      env: env({ ZENITH_CDN_TOKEN: "tok-2" }),
    });
    await assertRejects(() => real.purge({ id: "1", urls: [`${s.url}/a`], tags: [] }));
    assertEquals(s.calls.length, 2);
  } finally {
    await s.stop();
  }
});

Deno.test("cdn cloudfront: a signed CreateInvalidation with paths, query and tags", async () => {
  const s = server(() => new Response("<Invalidation/>", { status: 201 }));
  try {
    const vars = {
      SHOP_ACCESS_KEY_ID: "AKID",
      SHOP_SECRET_ACCESS_KEY: "sk-3",
      SHOP_SESSION_TOKEN: "st-3",
    };
    const p = createCdnProvider({
      provider: "cloudfront",
      distributionId: "EDFDVBD6EXAMPLE",
      tagHeader: "cache-tag",
      credentials: { env: "SHOP" },
    }, { env: env(vars), api: { url: s.url, policy: LOCAL } });
    await p.purge(PURGE);
    const [c] = s.calls;
    assertEquals([c.method, c.url.pathname], [
      "POST",
      "/2020-05-31/distribution/EDFDVBD6EXAMPLE/invalidation",
    ]);
    assertEquals(
      c.body,
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<InvalidationBatch xmlns="http://cloudfront.amazonaws.com/doc/2020-05-31/">' +
        "<CallerReference>job-1</CallerReference><Paths><Items>" +
        "<Path>/shop/a?x=1&amp;y=2</Path><Path>#post-1</Path><Path>#blog</Path>" +
        "</Items><Quantity>3</Quantity></Paths></InvalidationBatch>",
    );
    // What arrived is what was signed.
    const at = c.headers.get("x-amz-date")!;
    const again = await signAwsRequest({
      method: "POST",
      url: c.url,
      body: c.body,
      region: "us-east-1",
      service: "cloudfront",
      now: new Date(at.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, "$1-$2-$3T$4:$5:$6Z")),
    }, { accessKeyId: "AKID", secretAccessKey: "sk-3", sessionToken: "st-3" });
    assertEquals(c.headers.get("authorization"), again.authorization);
    assertEquals(c.headers.get("x-amz-security-token"), "st-3");
    const plain = createCdnProvider(
      { provider: "cloudfront", distributionId: "E1", credentials: { env: "SHOP" } },
      { env: env(vars) },
    );
    assertEquals([plain.supportsTags, plain.tagHeaders], [false, undefined]);
  } finally {
    await s.stop();
  }
});

Deno.test("cdn: AWS's published SigV4 vector (get-vanilla)", async () => {
  const h = await signAwsRequest({
    method: "GET",
    url: new URL("https://example.amazonaws.com/"),
    body: "",
    region: "us-east-1",
    service: "service",
    now: new Date("2015-08-30T12:36:00Z"),
  }, {
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
  });
  assertEquals(
    h.authorization,
    "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, " +
      "SignedHeaders=host;x-amz-date, " +
      "Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
  );
});

Deno.test("cdn: credentials from Vault are read at each purge, and a missing one says which", async () => {
  const s = server();
  let data: Record<string, unknown> | null = { token: "v-1" };
  try {
    const p = createCdnProvider(
      { provider: "cloudflare", zoneId: "z", credentials: { vault: "secret/data/cdn" } },
      { vault: () => Promise.resolve(data), api: { url: s.url, policy: LOCAL } },
    );
    await p.purge(PURGE);
    data = { token: "v-2" };
    await p.purge(PURGE);
    assertEquals(s.calls.map((c) => c.headers.get("authorization")), [
      "Bearer v-1",
      "Bearer v-1",
      "Bearer v-2",
      "Bearer v-2",
    ]);
    data = { other: "x" };
    await assertRejects(() => p.purge(PURGE), Error, "lacks token");
  } finally {
    await s.stop();
  }
});

Deno.test("cdn: an invalid configuration does not boot, and says why", () => {
  const purge = (p: unknown, vars = {}) =>
    cdnSettings({ publicBaseURL: BASE, purge: p as CdnPurgeConfig }, { env: env(vars) });
  const bad: [() => unknown, string][] = [
    [() => cdnSettings(undefined as never), "publicBaseURL"],
    [() => cdnSettings({ publicBaseURL: "cdn.example.com" }), "publicBaseURL"],
    [() => cdnSettings({ publicBaseURL: "https://u:p@cdn.example.com" }), "publicBaseURL"],
    [() => cdnSettings({ publicBaseURL: BASE, maxAgeSeconds: -1 }), "maxAgeSeconds"],
    [() => cdnSettings({ publicBaseURL: BASE, hosts: ["https://x.com"] }), "hosts"],
    [() => cdnSettings({ publicBaseURL: BASE, hosts: ["*.x.com/a"] }), "hosts"],
    [() => purge({ provider: "akamai" }), "provider"],
    [() => purge({ provider: "toString" }), "provider"],
    [() => purge({ provider: "cloudflare", zoneId: "z" }), "ZENITH_CDN_TOKEN"],
    [
      () => purge({ provider: "cloudflare", zoneId: "../x" }, { ZENITH_CDN_TOKEN: "t" }),
      "zoneId",
    ],
    [() => purge({ provider: "cloudfront", distributionId: "E" }), "ZENITH_CDN_SECRET_ACCESS_KEY"],
    [
      () => purge({ provider: "webhook", url: "https://x/y" }, { ZENITH_CDN_SECRET: "short" }),
      "",
    ],
    [
      () => purge({ provider: "fastly", serviceId: "s", credentials: { vault: "a" } }),
      "Vault is not configured",
    ],
    [() => purge({ provider: "fastly", serviceId: "s", credentials: { env: "a-b" } }), "prefix"],
  ];
  for (const [f, why] of bad) assertThrows(f, Error, why);
});
