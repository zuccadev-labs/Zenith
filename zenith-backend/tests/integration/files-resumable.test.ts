/**
 * Resumable uploads (tus 1.0.0) through the real router, on a directory and on a real S3 server when
 * `ZENITH_TEST_S3_URL` names one: cuts, two engines on one database, who may go on with an upload, limits and cleaning.
 * With MongoDB and over real connections: files-resumable-boot.test.ts.
 */
import { assert, assertEquals, assertMatch } from "@std/assert";
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { ZenCloud } from "../../src/core/cloud.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import { createRequestHandler } from "../../src/core/pipeline.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { FileStorageTrait } from "../../src/traits/storage/storage.trait.ts";
import { parseUploadMetadata } from "../../src/traits/storage/resumable.ts";
import { fakeDb } from "../unit/_fake_db.ts";

const S3_URL = Deno.env.get("ZENITH_TEST_S3_URL");
const MIB = 1024 * 1024;
const USER = { appId: "app", auth: { userId: "u1" } } as any;
const TUS = { "tus-resumable": "1.0.0" };
const meta = (name: string, type: string) => `filename ${btoa(name)},filetype ${btoa(type)}`;
/** `size` printable bytes that depend on their position from the start of the file. */
const bytes = (from: number, size: number) =>
  new Uint8Array(size).map((_, i) => 32 + ((from + i) * 7 + Math.floor((from + i) / 997)) % 90);

async function rig(kind: "disk" | "s3", files: Record<string, unknown> = {}) {
  const dir = await Deno.makeTempDir({ prefix: "zenith-tus-" });
  Deno.env.set("ZENITH_FILES_DIR", dir);
  const bucket = `zenith-tus-${crypto.randomUUID().slice(0, 8)}`;
  const id = Deno.env.get("ZENITH_TEST_S3_ACCESS_KEY_ID") ?? "";
  const secret = Deno.env.get("ZENITH_TEST_S3_SECRET_ACCESS_KEY") ?? "";
  const s3 = kind === "s3"
    ? new S3Client({
      endpoint: S3_URL,
      region: "us-east-1",
      forcePathStyle: true,
      credentials: { accessKeyId: id, secretAccessKey: secret },
    })
    : null;
  await s3?.send(new CreateBucketCommand({ Bucket: bucket }));
  Deno.env.set("FILES_TEST_ACCESS_KEY_ID", id);
  Deno.env.set("FILES_TEST_SECRET_ACCESS_KEY", secret);
  const db = fakeDb();
  const engine = () => {
    const traits: any = { db, acl: null };
    Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
    Object.assign(traits, (FileStorageTrait as any).create({ traits }));
    traits.storage.configure({
      maxBytes: 64 * MIB,
      ...(s3 ? { s3: { bucket, endpoint: S3_URL, credentials: { env: "FILES_TEST" } } } : {}),
      ...files,
    }, { appId: "app" });
    const router = new ZenithRouter();
    for (const r of traits["storage-routes"]) {
      router.on(r.method, r.path, r.handler, r.access, r.scope, undefined, r.maxBodyBytes);
    }
    const dispatch = router.dispatch();
    const call = (method: string, path: string, ctx: any = USER, init: RequestInit = {}) =>
      createRequestHandler(
        [() => Promise.resolve(ctx)],
        dispatch,
        "*",
        {},
        traits.storage.optionsHeaders,
      )(
        new Request(path.startsWith("http") ? path : `http://localhost${path}`, {
          method,
          ...init,
          headers: { ...TUS, ...init.headers },
        }),
      );
    const create = (length: number, ctx: any = USER, metadata = meta("a.txt", "text/plain")) =>
      call("POST", "/zen/uploads", ctx, {
        headers: { "upload-length": String(length), "upload-metadata": metadata },
      });
    const patch = (url: string, offset: number, body: BodyInit, ctx: any = USER) =>
      call("PATCH", url, ctx, {
        body,
        headers: {
          "content-type": "application/offset+octet-stream",
          "upload-offset": String(offset),
        },
      });
    return { call, create, patch, storage: traits.storage };
  };
  /** Everything the storage holds, unfinished uploads included. */
  const left = async () => {
    if (!s3) return [...Deno.readDirSync(dir)].length;
    const objects = (await s3.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents ?? [];
    const parts = (await s3.send(new ListMultipartUploadsCommand({ Bucket: bucket }))).Uploads ??
      [];
    return objects.length + parts.length;
  };
  const cleanup = async () => {
    Deno.env.delete("ZENITH_FILES_DIR");
    await Deno.remove(dir, { recursive: true });
    await s3?.send(new DeleteBucketCommand({ Bucket: bucket }));
    s3?.destroy();
  };
  return { db, engine, left, cleanup };
}
const offsetOf = (res: Response) => Number(res.headers.get("upload-offset"));
/** What arrived, and then the connection breaks. */
const cutAfter = (data: Uint8Array) => {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent) return c.error(new Error("connection reset"));
      sent = true;
      c.enqueue(data);
    },
  }, { highWaterMark: 0 });
};

for (const kind of ["disk", "s3"] as const) {
  const on = (name: string, fn: () => Promise<void>) =>
    Deno.test({
      name: `resumable uploads, ${kind} - ${name}`,
      ignore: kind === "s3" && !S3_URL,
      sanitizeOps: kind === "disk",
      sanitizeResources: kind === "disk",
      fn,
    });

  on("cut at any byte, it goes on in another engine and ends as the same file", async () => {
    const r = await rig(kind);
    try {
      const [a, b] = [r.engine(), r.engine()];
      const size = 19 * MIB + 123;
      const all = bytes(0, size);
      const made = await a.create(size);
      assertEquals(made.status, 201, await made.clone().text());
      const url = made.headers.get("location")!;
      assertMatch(url, /^http:\/\/localhost\/zen\/uploads\/[0-9a-f-]{36}$/);
      assert(Date.parse(made.headers.get("upload-expires")!) > Date.now());

      // Cuts inside the first part, across parts, and right after a small piece.
      let at = 0;
      for (const [i, upTo] of [700, 3 * MIB, 13 * MIB + 5, 13 * MIB + 6].entries()) {
        const engine = i % 2 ? b : a;
        await engine.patch(url, at, cutAfter(all.slice(at, upTo)));
        const head = await (i % 2 ? a : b).call("HEAD", url);
        assertEquals([head.status, offsetOf(head)], [200, upTo], "every byte that arrived counts");
        assertEquals(head.headers.get("upload-length"), String(size));
        assertEquals(head.headers.get("upload-metadata"), meta("a.txt", "text/plain"));
        assertEquals(head.headers.get("cache-control"), "no-store");
        at = upTo;
      }
      assertEquals(r.db.rows["_File"] ?? [], [], "nothing to read until it ends");
      const wrong = await a.patch(url, at - 1, all.slice(at - 1));
      assertEquals(wrong.status, 409);
      const end = await b.patch(url, at, all.slice(at));
      assertEquals([end.status, offsetOf(end)], [204, size]);

      const [file] = r.db.rows["_File"];
      assertEquals(file.name, made.headers.get("zen-file-name"));
      assertEquals(file.name, end.headers.get("zen-file-name"));
      assertEquals([file.size, file.contentType, file.ACL], [size, "text/plain", {
        u1: { r: true, w: true },
      }]);
      const got = new Uint8Array(
        await (await a.call("GET", end.headers.get("zen-file-url")!, {})).arrayBuffer(),
      );
      assertEquals(got.byteLength, size);
      assert(got.every((v, i) => v === all[i]), "the same bytes in the same order");
      assertEquals(await r.left(), 1, "no parts left");

      // A client that never saw the last answer asks again and gets the file, not a second one.
      const again = await a.call("HEAD", url);
      assertEquals([offsetOf(again), again.headers.get("zen-file-name")], [size, file.name]);
      assertEquals(r.db.rows["_File"].length, 1);
      assertEquals((await a.call("DELETE", url)).status, 204);
      assertEquals([await r.left(), r.db.rows["_File"].length], [0, 0]);
      assertEquals((await a.call("HEAD", url)).status, 404);
    } finally {
      await r.cleanup();
    }
  });

  on("a replica that stops after the last byte leaves the rest to the next request", async () => {
    const r = await rig(kind);
    try {
      const engine = r.engine();
      const url = (await engine.create(9)).headers.get("location")!;
      // The database refuses the file at the last step, as if the process had stopped there.
      const create = r.db.create;
      r.db.create = (c: string, d: any) =>
        c === "_File" ? Promise.reject(new Error("stopped")) : create(c, d);
      assertEquals((await engine.patch(url, 0, "123456789")).status, 500);
      r.db.create = create;
      const head = await r.engine().call("HEAD", url);
      assertEquals([head.status, offsetOf(head)], [200, 9]);
      const file = await engine.call("GET", head.headers.get("zen-file-url")!, {});
      assertEquals(await file.text(), "123456789");
      await engine.call("DELETE", url);
    } finally {
      await r.cleanup();
    }
  });

  on("cancelled, refused by a trigger, of another type or expired: nothing stays", async () => {
    const r = await rig(kind);
    const seen: any[] = [];
    ZenCloud.beforeSaveFile(async (req: any) => {
      seen.push([req.user.objectId, req.fileSize, await new Response(await req.stream()).text()]);
      if (seen.length === 1) throw new Error("infected");
    });
    try {
      const { call, create, patch, storage } = r.engine();
      const start = async (n: number, type = "text/plain") =>
        (await create(n, USER, meta("a.x", type))).headers.get("location")!;

      const cancelled = await start(100);
      await patch(cancelled, 0, "half");
      assertEquals((await call("DELETE", cancelled)).status, 204);

      const infected = await patch(await start(5), 0, "virus");
      assertEquals([infected.status, (await infected.json()).code], [400, 142]);
      assertEquals(infected.headers.get("tus-resumable"), "1.0.0");
      assertEquals(seen, [["u1", 5, "virus"]]);

      // Seen with the first bytes, or at the end when they come one by one.
      const page = "<!doctype html><script>1</script>";
      assertEquals((await patch(await start(33), 0, page)).status, 415);
      const slow = await start(33);
      assertEquals((await patch(slow, 0, "<!do")).status, 204);
      assertEquals((await patch(slow, 4, page.slice(4))).status, 415);
      assertEquals(seen.length, 1, "the trigger does not see what the policy refuses");

      const old = await start(100);
      await patch(old, 0, "half");
      r.db.rows["_FileUpload"].at(-1)!.expiresAt = Date.now() - 1;
      assertEquals((await patch(old, 4, "more")).status, 410);
      assertEquals((await call("HEAD", old)).status, 410);
      await storage.sweepUploads();
      assertEquals((await call("HEAD", old)).status, 404);

      assertEquals([await r.left(), r.db.rows["_FileUpload"], r.db.rows["_File"] ?? []], [
        0,
        [],
        [],
      ]);
    } finally {
      ZenCloud.beforeSaveFile(() => {});
      await r.cleanup();
    }
  });
}

Deno.test("resumable uploads - only who started one goes on with it", async () => {
  const r = await rig("disk", { allowAnonymous: true });
  try {
    const { call, create, patch } = r.engine();
    const u = (userId: string, tenantId?: string) => ({
      appId: "app",
      auth: { userId },
      ...(tenantId ? { tenantId } : {}),
    });
    const url = (await create(4, u("ana", "acme"))).headers.get("location")!;
    for (
      const other of [
        u("bob", "acme"),
        u("ana", "zeta"),
        u("ana"),
        { appId: "app" },
        { appId: "app", apiKey: { id: "k1", scopes: ["files:write"] } },
      ]
    ) {
      assertEquals((await call("HEAD", url, other)).status, 404);
      assertEquals((await patch(url, 0, "1234", other)).status, 404);
      assertEquals((await call("DELETE", url, other)).status, 404);
    }
    assertEquals((await patch(url, 0, "1234", u("ana", "acme"))).status, 204);
    assertEquals([r.db.rows["_File"][0].tenantId, r.db.rows["_File"][0].metadata.owner], [
      "acme",
      "ana",
    ]);
    // The master key reaches every upload.
    assertEquals((await call("HEAD", url, { appId: "app", masterKey: true })).status, 200);
    const reader = { appId: "app", apiKey: { id: "k2", scopes: ["files:read"] } };
    assertEquals((await create(4, reader)).status, 403);
    // An anonymous one, where the app allows them, belongs to whoever knows its address.
    const anon = (await create(4, { appId: "app", clientIp: "203.0.113.7" })).headers
      .get("location")!;
    assertEquals((await call("HEAD", anon, { appId: "app", clientIp: "203.0.113.9" })).status, 200);
    assert(!JSON.stringify(r.db.rows["_FileUpload"]).includes("203.0.113.7"));
  } finally {
    await r.cleanup();
  }
  const closed = await rig("disk");
  try {
    assertEquals((await closed.engine().create(4, { appId: "app" })).status, 401);
  } finally {
    await closed.cleanup();
  }
});

Deno.test("resumable uploads - limits, and requests that do not follow the protocol", async () => {
  const r = await rig("disk", {
    maxBytes: 50,
    resumable: { maxBytes: 1000, maxUnfinished: 2, expiresHours: 1 },
  });
  try {
    const { call, create, patch, storage } = r.engine();
    const about = await call("OPTIONS", "/zen/uploads");
    assertEquals(about.headers.get("tus-version"), "1.0.0");
    assertEquals(about.headers.get("tus-extension"), "creation,expiration,termination");
    assertEquals(about.headers.get("tus-max-size"), "1000");
    assertEquals((await call("OPTIONS", "/files/a")).headers.get("tus-version"), null);

    assertEquals((await create(1001)).status, 413);
    assertEquals((await create(5, USER, meta("a.html", "text/html"))).status, 415);
    assertEquals((await create(5, USER, meta("..", "text/plain"))).status, 400);
    assertEquals((await create(5, USER, "filename *not-base64*")).status, 400);
    assertEquals((await call("POST", "/zen/uploads")).status, 400);
    const old = await call("POST", "/zen/uploads", USER, {
      headers: { "tus-resumable": "0.2.2", "upload-length": "5" },
    });
    assertEquals([old.status, old.headers.get("tus-version")], [412, "1.0.0"]);

    const made = await Promise.all(Array.from({ length: 6 }, () => create(60)));
    const open = made.filter((m) => m.status === 201);
    assert(open.length <= 2, `${open.length} unfinished uploads`);
    assertEquals(made.filter((m) => m.status === 429).length, 6 - open.length);
    await storage.eraseTenant("nobody");
    for (const m of open) await call("DELETE", m.headers.get("location")!);
    assertEquals(await r.left(), 0, "those over the limit left nothing");

    const url = (await create(60)).headers.get("location")!;
    assertEquals((await call("PATCH", url, USER, { body: "x" })).status, 415);
    assertEquals((await patch(url, 0, "x".repeat(61))).status, 413);
    const chunked = new Blob(["x".repeat(61)]).stream();
    assertEquals((await patch(url, 0, chunked)).status, 413);
    const at = offsetOf(await call("HEAD", url));
    const byPost = await call("POST", url, USER, {
      body: "x".repeat(60 - at),
      headers: {
        "x-http-method-override": "PATCH",
        "content-type": "application/offset+octet-stream",
        "upload-offset": String(at),
      },
    });
    assertEquals([byPost.status, offsetOf(byPost)], [204, 60]);
    // Finished, it no longer counts; an empty file is finished as it is created.
    const empty = await create(0);
    assertEquals([empty.status, offsetOf(empty)], [201, 0]);
    assertEquals(r.db.rows["_File"].map((f: any) => f.size), [60, 0]);
  } finally {
    await r.cleanup();
  }
  const off = await rig("disk", { resumable: false });
  try {
    assertEquals((await off.engine().create(4)).status, 404);
  } finally {
    await off.cleanup();
  }
});

Deno.test("resumable uploads - a new connection takes over from a dead one, which keeps what it had", async () => {
  const r = await rig("disk");
  try {
    const [a, b] = [r.engine(), r.engine()];
    const url = (await a.create(10)).headers.get("location")!;
    // 4 bytes arrive and the line goes silent without closing.
    let given = false;
    const silent = new ReadableStream<Uint8Array>({
      pull(c) {
        if (given) return new Promise(() => {});
        given = true;
        c.enqueue(new TextEncoder().encode("0123"));
      },
    }, { highWaterMark: 0 });
    const dead = a.patch(url, 0, silent);
    await new Promise((r) => setTimeout(r, 300));
    const head = await b.call("HEAD", url);
    assertEquals(offsetOf(head), 4);
    assertEquals((await dead).status, 423);
    assertEquals((await b.patch(url, 4, "456789")).status, 204);
    const res = await b.call("GET", (await b.call("HEAD", url)).headers.get("zen-file-url")!, {});
    assertEquals(await res.text(), "0123456789");
  } finally {
    await r.cleanup();
  }
});

Deno.test("resumable uploads - erasing a customer erases its unfinished ones", async () => {
  const r = await rig("disk");
  try {
    const { create, patch, storage } = r.engine();
    const ana = { ...USER, tenantId: "acme" };
    await patch((await create(10, ana)).headers.get("location")!, 0, "half", ana);
    await create(10);
    await storage.eraseTenant("acme");
    assertEquals([r.db.rows["_FileUpload"].length, await r.left()], [1, 1]);
  } finally {
    await r.cleanup();
  }
});

Deno.test("resumable uploads - the sweep leaves an upload that went on after it was found", async () => {
  const r = await rig("disk");
  try {
    const { call, create, patch, storage } = r.engine();
    const url = (await create(10)).headers.get("location")!;
    await patch(url, 0, "half");
    const row = r.db.rows["_FileUpload"][0];
    row.expiresAt = Date.now() - 1;
    const find = r.db.find;
    r.db.find = async (c: string, where: any, opts: any) => {
      const rows = await find(c, where, opts);
      // A block arrives between the search and the lease.
      if (where.expiresAt) row.expiresAt = Date.now() + 60_000;
      return rows;
    };
    await storage.sweepUploads();
    r.db.find = find;
    assertEquals(offsetOf(await call("HEAD", url)), 4);
    assertEquals((await patch(url, 4, "123456")).status, 204);
  } finally {
    await r.cleanup();
  }
});

Deno.test("resumable uploads - read-only master access reaches none, not even with HEAD", async () => {
  const r = await rig("disk", { allowAnonymous: true });
  try {
    const { call, create, patch } = r.engine();
    const readOnly = { appId: "app", masterKey: true, readOnly: true };
    const url = (await create(4)).headers.get("location")!;
    assertEquals((await create(4, readOnly)).status, 403);
    assertEquals((await patch(url, 0, "1234", readOnly)).status, 403);
    for (const method of ["HEAD", "DELETE", "POST"]) {
      assertEquals((await call(method, url, readOnly)).status, 403, method);
    }
    assertEquals(r.db.rows["_FileUpload"].map((u: any) => [u.offset, u.lease]), [[0, null]]);
  } finally {
    await r.cleanup();
  }
});

Deno.test("resumable uploads - Upload-Metadata", () => {
  const parse = (raw: string | null) => {
    const m = parseUploadMetadata(raw);
    return m && { ...m };
  };
  assertEquals(parse(null), {});
  assertEquals(parse(`filename ${btoa("a b")},confidential, empty `), {
    filename: "a b",
    confidential: "",
    empty: "",
  });
  assertEquals(parse("filename w7E="), { filename: "ñ" });
  for (const bad of ["a YQ==,a YQ==", "a YQ== YQ==", "a %%", "a YQ==,,", "x".repeat(5000)]) {
    assertEquals(parse(bad), null, bad);
  }
});
