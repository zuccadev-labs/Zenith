/**
 * `/files` over a real S3 server (`ZENITH_TEST_S3_URL`, with ZENITH_TEST_S3_ACCESS_KEY_ID and _SECRET_ACCESS_KEY):
 * uploads in parts, downloads by range, triggers over the stream, and nothing left in the bucket after a refusal.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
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
import { fakeDb } from "../unit/_fake_db.ts";

const URL_ = Deno.env.get("ZENITH_TEST_S3_URL");
const ID = Deno.env.get("ZENITH_TEST_S3_ACCESS_KEY_ID") ?? "";
const SECRET = Deno.env.get("ZENITH_TEST_S3_SECRET_ACCESS_KEY") ?? "";
const MIB = 1024 * 1024;
const USER = { appId: "app", auth: { userId: "u1" } } as any;
const MASTER = { appId: "app", masterKey: true } as any;

/** `mib` MiB of bytes that depend on their position, made as they are asked for. */
const pattern = (mib: number) => {
  let n = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (n === mib) return c.close();
      c.enqueue(new Uint8Array(MIB).map((_, i) => 32 + (n * 7 + i) % 90));
      n++;
    },
  }, { highWaterMark: 0 });
};
const at = (i: number) => 32 + (Math.floor(i / MIB) * 7 + i % MIB) % 90;

async function rig(files: Record<string, unknown> = {}) {
  const bucket = `zenith-test-${crypto.randomUUID().slice(0, 8)}`;
  const s3 = new S3Client({
    endpoint: URL_,
    region: "us-east-1",
    forcePathStyle: true,
    credentials: { accessKeyId: ID, secretAccessKey: SECRET },
  });
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  Deno.env.set("FILES_TEST_ACCESS_KEY_ID", ID);
  Deno.env.set("FILES_TEST_SECRET_ACCESS_KEY", SECRET);
  const config = {
    maxBytes: 64 * MIB,
    s3: { bucket, endpoint: URL_, credentials: { env: "FILES_TEST" } },
    ...files,
  };
  const db = fakeDb();
  /** An engine of the app: every one shares the database and the bucket. */
  const engine = (cfg: Record<string, unknown> = config) => {
    const traits: any = { db, acl: null };
    Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
    Object.assign(traits, (FileStorageTrait as any).create({ traits }));
    traits.storage.configure(cfg, { appId: "app" });
    const router = new ZenithRouter();
    for (const r of traits["storage-routes"]) {
      router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
    }
    const dispatch = router.dispatch();
    return (method: string, path: string, ctx: any, init: RequestInit = {}) =>
      createRequestHandler([() => Promise.resolve(ctx)], dispatch)(
        new Request(path.startsWith("http") ? path : `http://localhost${path}`, {
          method,
          ...init,
        }),
      );
  };
  const left = async () => ({
    objects: ((await s3.send(new ListObjectsV2Command({ Bucket: bucket }))).Contents ?? [])
      .map((o) => ({ key: o.Key!, size: o.Size! })),
    uploads: ((await s3.send(new ListMultipartUploadsCommand({ Bucket: bucket }))).Uploads ?? [])
      .length,
  });
  const cleanup = async () => {
    await s3.send(new DeleteBucketCommand({ Bucket: bucket }));
    s3.destroy();
  };
  return { db, engine, config, left, cleanup };
}

const s3Test = (name: string, fn: () => Promise<void>) =>
  // The SDK keeps its connections open between tests.
  Deno.test({ name, ignore: !URL_, sanitizeOps: false, sanitizeResources: false, fn });

const text = { headers: { "content-type": "text/plain" } };

s3Test(
  "files in S3 - uploaded in parts, read whole and by range from another engine, deleted",
  async () => {
    const r = await rig();
    try {
      const [a, b] = [r.engine(), r.engine()];
      const up = await a("POST", "/files/big.txt", USER, { ...text, body: pattern(20) });
      assertEquals(up.status, 201, await up.clone().text());
      const { name, url } = await up.json();
      const [record] = r.db.rows["_File"];
      assertEquals([record.store, record.size], ["s3", 20 * MIB]);
      assertEquals(await r.left(), {
        objects: [{ key: `app/${record.storageKey}`, size: 20 * MIB }],
        uploads: 0,
      });

      const whole = new Uint8Array(await (await b("GET", url, {})).arrayBuffer());
      assertEquals(whole.byteLength, 20 * MIB);
      assert(whole.every((v, i) => v === at(i)), "the same bytes in the same order");

      const from = 8 * MIB - 2; // across the border of two parts
      const part = await b("GET", url, {}, { headers: { range: `bytes=${from}-${from + 4}` } });
      assertEquals(part.status, 206);
      assertEquals(part.headers.get("content-range"), `bytes ${from}-${from + 4}/${20 * MIB}`);
      assertEquals(
        [...new Uint8Array(await part.arrayBuffer())],
        [0, 1, 2, 3, 4].map((i) => at(from + i)),
      );
      const past = await b("GET", url, {}, { headers: { range: `bytes=${20 * MIB}-` } });
      assertEquals(past.status, 416);
      const same = await b("GET", url, {}, {
        headers: { "if-none-match": `"${record.storageKey}"` },
      });
      assertEquals(same.status, 304);
      // A reader that leaves halfway does not break the next one.
      await (await b("GET", url, {})).body!.cancel();

      assertEquals((await b("DELETE", `/files/${name}`, MASTER)).status, 204);
      assertEquals(await r.left(), { objects: [], uploads: 0 });
      assertEquals((await a("GET", url, {})).status, 403);
    } finally {
      await r.cleanup();
    }
  },
);

s3Test(
  "files in S3 - what is refused leaves neither an object nor an unfinished upload",
  async () => {
    const r = await rig({ maxBytes: 12 * MIB });
    try {
      const call = r.engine();
      const big = await call("POST", "/files/big.txt", USER, { ...text, body: pattern(20) });
      assertEquals([big.status, (await big.json()).code], [413, 130]);
      const html = await call("POST", "/files/a.txt", USER, {
        ...text,
        body: "<!doctype html><p>",
      });
      assertEquals(html.status, 415);

      const seen: unknown[] = [];
      ZenCloud.beforeSaveFile(async (req: any) => {
        let n = 0;
        for await (const chunk of await req.stream()) n += chunk.byteLength;
        seen.push([req.user?.objectId, req.fileSize, n, req.data.byteLength]);
        throw new Error("infected");
      });
      try {
        const no = await call("POST", "/files/v.txt", USER, { ...text, body: pattern(9) });
        assertEquals([no.status, (await no.json()).code], [400, 142]);
        assertEquals(seen, [["u1", 9 * MIB, 9 * MIB, 9 * MIB]]);
      } finally {
        ZenCloud.beforeSaveFile(() => {});
      }
      assertEquals(r.db.rows["_File"] ?? [], []);
      assertEquals(await r.left(), { objects: [], uploads: 0 });
    } finally {
      await r.cleanup();
    }
  },
);

s3Test("files in S3 - a scan that reads `data` refuses a file too large for it", async () => {
  const r = await rig();
  try {
    ZenCloud.beforeSaveFile((req: any) => {
      if (req.data.byteLength === 0) throw new Error("empty");
    });
    try {
      const no = await r.engine()("POST", "/files/v.txt", USER, { ...text, body: pattern(33) });
      assertEquals(no.status, 400);
      assertStringIncludes((await no.json()).error, "request.stream()");
    } finally {
      ZenCloud.beforeSaveFile(() => {});
    }
    assertEquals(await r.left(), { objects: [], uploads: 0 });
  } finally {
    await r.cleanup();
  }
});

s3Test(
  "files in S3 - moving to a bucket keeps the files of the directory; without the bucket, 503",
  async () => {
    const r = await rig();
    const dir = await Deno.makeTempDir({ prefix: "zenith-files-move-" });
    Deno.env.set("ZENITH_FILES_DIR", dir);
    try {
      const before = r.engine({});
      const after = r.engine();
      const send = async (call: typeof before) =>
        (await (await call("POST", "/files/a.txt", USER, { ...text, body: "hola" })).json()).url;
      const [old, fresh] = [await send(before), await send(after)];
      assertEquals([...Deno.readDirSync(dir)].length, 1);
      assertEquals(await (await after("GET", old, {})).text(), "hola");
      assertEquals(await (await after("GET", fresh, {})).text(), "hola");
      const lost = await before("GET", fresh, {});
      assertEquals([lost.status, (await lost.json()).code], [503, 130]);

      // The bucket does not answer: a clear refusal, and no record of a file without content.
      const down = r.engine({
        s3: {
          bucket: "nobody",
          endpoint: "http://127.0.0.1:9",
          credentials: { env: "FILES_TEST" },
        },
      });
      const no = await down("POST", "/files/b.txt", USER, { ...text, body: "x" });
      assertEquals([no.status, (await no.json()).code], [503, 130]);
      assertEquals(r.db.rows["_File"].length, 2);
      const name = r.db.rows["_File"][1].name;
      assertEquals((await after("DELETE", `/files/${name}`, MASTER)).status, 204);
    } finally {
      Deno.env.delete("ZENITH_FILES_DIR");
      await Deno.remove(dir, { recursive: true });
      await r.cleanup();
    }
  },
);
