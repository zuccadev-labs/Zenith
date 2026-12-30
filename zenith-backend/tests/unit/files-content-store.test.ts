/**
 * Where file contents go: the `files.s3` settings (which addresses they give and what they refuse), blocks for S3 parts,
 * and the directory, written and read as streams. The bucket itself is tests/integration/files-s3.test.ts.
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { partSize } from "../../src/traits/storage/object-store.ts";
import { s3FilesFromEnv, s3FilesSettings, s3Store } from "../../src/adapters/storage/s3-content.ts";
import {
  blocksOf,
  bytesOf,
  ContentStoreError,
  diskStore,
} from "../../src/traits/storage/content-store.ts";
import { ZenCloud } from "../../src/core/cloud.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { fakeDb } from "./_fake_db.ts";
import { FileStorageTrait } from "../../src/traits/storage/storage.trait.ts";

const SECRET = "s3cr3t-value-that-must-not-appear";
const KEYS: Record<string, string> = {
  ZENITH_FILES_S3_ACCESS_KEY_ID: "id",
  ZENITH_FILES_S3_SECRET_ACCESS_KEY: SECRET,
};
const env = (more: Record<string, string> = {}) => (name: string) => ({ ...KEYS, ...more })[name];

/** The URL the client would call for an object, without calling it. */
async function address(config: Parameters<typeof s3FilesSettings>[0]) {
  const { client, bucket, prefix } = s3FilesSettings(config, "my app", env());
  const url = new URL(
    await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: `${prefix}k` })),
  );
  client.destroy();
  return `${url.origin}${url.pathname}`;
}

Deno.test("files.s3 - path style with an endpoint, virtual host on AWS, and either when asked", async () => {
  assertEquals(
    await address({ bucket: "docs", endpoint: "http://127.0.0.1:9000" }),
    "http://127.0.0.1:9000/docs/my%2520app/k",
  );
  assertEquals(
    await address({ bucket: "docs", region: "eu-west-1", prefix: "" }),
    "https://docs.s3.eu-west-1.amazonaws.com/k",
  );
  assertEquals(
    await address({
      bucket: "docs",
      endpoint: "https://acc.r2.cloudflarestorage.com",
      region: "auto",
      prefix: "shop/files/",
      forcePathStyle: false,
    }),
    "https://docs.acc.r2.cloudflarestorage.com/shop/files/k",
  );
});

Deno.test("files.s3 - an invalid setting stops the boot, and no message repeats a credential", () => {
  const ok = { bucket: "docs", endpoint: "http://s3.internal:9000" };
  for (
    const [bad, why] of [
      [{ ...ok, bucket: "" }, "bucket"],
      [{ ...ok, bucket: "a/b" }, "bucket"],
      [{ ...ok, endpoint: `http://id:${SECRET}@s3.internal` }, "endpoint"],
      [{ ...ok, endpoint: "ftp://s3.internal" }, "endpoint"],
      [{ bucket: "docs" }, "region"],
      [{ ...ok, prefix: "../other/" }, "prefix"],
      [{ ...ok, prefix: "/abs" }, "prefix"],
      [{ ...ok, credentials: { env: "lower" } }, "credentials"],
      [{ ...ok, credentials: { env: "OTHER" } }, "OTHER_ACCESS_KEY_ID"],
    ] as const
  ) {
    const e = assertThrows(() => s3FilesSettings(bad, "app", env()), Error, why);
    assert(!e.message.includes(SECRET));
  }
  assertThrows(() => s3FilesSettings(ok, "app", () => undefined), Error, "SECRET_ACCESS_KEY");
  assertThrows(
    () =>
      (FileStorageTrait as any).create({ traits: {} }).storage.configure({ s3: { bucket: "" } }),
    Error,
    "files.s3.bucket",
  );
});

Deno.test("files.s3 - from the environment, only with a bucket", () => {
  assertEquals(s3FilesFromEnv(env()), undefined);
  assertEquals(
    s3FilesFromEnv(env({
      ZENITH_FILES_S3_BUCKET: "docs",
      ZENITH_FILES_S3_ENDPOINT: "http://minio:9000",
      ZENITH_FILES_S3_REGION: "auto",
      ZENITH_FILES_S3_PREFIX: "x/",
      ZENITH_FILES_S3_PATH_STYLE: "false",
    })),
    {
      bucket: "docs",
      endpoint: "http://minio:9000",
      region: "auto",
      prefix: "x/",
      forcePathStyle: false,
    },
  );
  assertThrows(() =>
    s3FilesFromEnv(env({ ZENITH_FILES_S3_BUCKET: "docs", ZENITH_FILES_S3_PATH_STYLE: "maybe" }))
  );
});

Deno.test("files.s3 - a server that refuses gives an error without its answer or the credentials", async () => {
  const server = Deno.serve(
    { port: 0, hostname: "127.0.0.1", onListen() {} },
    () =>
      new Response(`<Error><Code>AccessDenied</Code><Message>${SECRET}</Message></Error>`, {
        status: 403,
        headers: { "content-type": "application/xml" },
      }),
  );
  const settings = s3FilesSettings(
    { bucket: "docs", endpoint: `http://127.0.0.1:${server.addr.port}` },
    "app",
    env(),
  );
  try {
    const body = new Blob(["hola"]).stream();
    const e = await assertRejects(() => s3Store(settings).put("k", body, "text/plain", 100), Error);
    assertStringIncludes(e.message, "AccessDenied (HTTP 403)");
    assert(!Deno.inspect(e).includes(SECRET), "neither in the message nor in a cause");
  } finally {
    settings.client.destroy();
    await server.shutdown();
  }
});

Deno.test("files.s3 - blocks of one size whatever the chunks, and parts that fit S3's limit", async () => {
  const chunks = [3, 10, 1, 7].map((n, i) => new Uint8Array(n).fill(i + 1));
  const sizes: number[] = [];
  const all: number[] = [];
  for await (const b of blocksOf(ReadableStream.from(chunks), 7)) {
    sizes.push(b.byteLength);
    all.push(...b);
  }
  assertEquals(sizes, [7, 7, 7]);
  assertEquals(all, chunks.flatMap((c) => [...c]));
  assertEquals(partSize(10), 8 * 1024 * 1024);
  const tib = 1024 ** 4;
  assert(tib / partSize(tib) <= 10_000);
});

Deno.test("files - the triggers know who uploads, so a validator can ask for a user", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-content-" });
  Deno.env.set("ZENITH_FILES_DIR", dir);
  const traits: any = { db: fakeDb() };
  Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
  Object.assign(traits, (FileStorageTrait as any).create({ traits }));
  traits.storage.configure({ allowAnonymous: true });
  const route = traits["storage-routes"].find((r: any) => r.path === "/files/:filename");
  const send = (ctx: any) =>
    route.handler(
      new Request("http://localhost/files/a.txt", { method: "POST", body: "hola" }),
      { appId: "app", params: { filename: "a.txt" }, ...ctx },
    );
  const seen: unknown[] = [];
  ZenCloud.beforeSaveFile((r: any) => {
    seen.push([r.user.objectId, r.fileSize, new TextDecoder().decode(r.data)]);
  }, { requireUser: true });
  try {
    assertEquals((await send({ auth: { userId: "u1" } })).status, 201);
    assertEquals(seen, [["u1", 4, "hola"]]);
    await assertRejects(() => send({}));
    assertEquals([...Deno.readDirSync(dir)].length, 1, "the refused content is gone");
  } finally {
    ZenCloud.beforeSaveFile(() => {});
    Deno.env.delete("ZENITH_FILES_DIR");
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("files on disk - written as they arrive, read as they are asked for, and nothing left of a failure", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-content-" });
  const store = diskStore(() => dir);
  const CHUNK = 256 * 1024;
  try {
    let pulled = 0;
    let behind = 0;
    const body = (chunks: number, fail = false) =>
      new ReadableStream<Uint8Array>({
        async pull(c) {
          if (pulled === chunks) return fail ? c.error(new Error("cut")) : c.close();
          const written = (await Deno.stat(`${dir}/k`).catch(() => null))?.size ?? 0;
          behind = Math.max(behind, pulled * CHUNK - written);
          c.enqueue(new Uint8Array(CHUNK).fill(++pulled));
        },
      }, { highWaterMark: 0 });
    assertEquals(await store.put("k", body(40), "text/plain", 40 * CHUNK), 40 * CHUNK);
    assert(behind <= 4 * 1024 * 1024 + CHUNK, `held ${behind} bytes in memory`);

    const part = await bytesOf((await store.read("k", CHUNK - 1, 3))!);
    assertEquals([...part], [1, 2, 2]);
    const reader = (await store.read("k", 0, 40 * CHUNK))!.getReader();
    assert((await reader.read()).value!.byteLength <= 64 * 1024);
    await reader.cancel(); // closes the file: the test's resource check would see it open

    pulled = 0;
    await assertRejects(
      () => store.put("bad", body(3, true), "text/plain", 9 * CHUNK),
      Error,
      "cut",
    );
    assertEquals([...Deno.readDirSync(dir)].map((f) => f.name), ["k"]);
    await store.remove("k");
    await store.remove("k");
    assertEquals([await store.size("k"), await store.read("k", 0, 1)], [null, null]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("files - a key with a path reaches nothing outside the storage", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-files-key-" });
  try {
    await Deno.writeTextFile(`${dir}/secret`, "not a content");
    const disk = diskStore(() => `${dir}/files`);
    await disk.put("ok", new Blob(["x"]).stream(), "text/plain", 1);
    // No server listens there: a call that got as far as the network would be an error.
    const s3 = s3Store(s3FilesSettings(
      {
        bucket: "files",
        endpoint: "http://127.0.0.1:9",
        credentials: { env: "PLAIN" },
      },
      "app",
      (name: string) => name.startsWith("PLAIN_") ? "x" : undefined,
    ));
    for (const store of [disk, s3]) {
      for (const key of ["../secret", "..", ".", "", "a/b", "/etc/hostname", "ok\n", "%2e%2e"]) {
        assertEquals([await store.size(key), await store.read(key, 0, 3)], [null, null], key);
        await store.remove(key);
        await assertRejects(
          () => store.put(key, new Blob(["x"]).stream(), "text/plain", 1),
          ContentStoreError,
          "plain name",
        );
        await store.pieces.abort(key, {});
        for (
          const reach of [
            () => store.pieces.start(key, "text/plain", 1),
            () =>
              store.pieces.append(
                key,
                { offset: 0, state: {} },
                1,
                new Blob(["x"]).stream(),
                () => Promise.resolve(),
              ),
            () => store.pieces.finish(key, {}, 1),
          ]
        ) await assertRejects(reach, ContentStoreError, "plain name");
      }
    }
    assertEquals(await Deno.readTextFile(`${dir}/secret`), "not a content");
    assertEquals(await disk.size("ok"), 1);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
