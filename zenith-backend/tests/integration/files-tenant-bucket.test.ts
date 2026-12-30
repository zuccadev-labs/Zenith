/**
 * A customer's own bucket in a real app, against MongoDB, a real S3 server and the real engine-storage: set over HTTP and
 * tried first, stored encrypted, used by that customer's files only (whole, by range and resumable), out of reach as a
 * class, and gone with the customer.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_STORAGE_LIB_DIR=…/engine-storage/features
 *   ZENITH_TEST_S3_URL=http://127.0.0.1:29001 ZENITH_TEST_S3_ACCESS_KEY_ID=… ZENITH_TEST_S3_SECRET_ACCESS_KEY=…
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { createZenithApp } from "../../src/mod.ts";
import { Zen } from "../../src/core/cloud.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const LIB_DIR = Deno.env.get("ENGINE_STORAGE_LIB_DIR");
const S3 = Deno.env.get("ZENITH_TEST_S3_URL");
const ID = Deno.env.get("ZENITH_TEST_S3_ACCESS_KEY_ID") ?? "";
const SECRET = Deno.env.get("ZENITH_TEST_S3_SECRET_ACCESS_KEY") ?? "";
const MIB = 1024 * 1024;
const LARGE = 19 * MIB;
const at = (i: number) => 32 + (Math.floor(i / MIB) * 7 + i) % 90;
// 1×1, black.
const PNG = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC",
);

Deno.test({
  name: "a customer's own bucket, from trying it out to deleting the customer",
  ignore: !MONGO || !LIB_DIR || !S3,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(MONGO!).connect();
    const s3 = new S3Client({
      endpoint: S3,
      region: "us-east-1",
      forcePathStyle: true,
      credentials: { accessKeyId: ID, secretAccessKey: SECRET },
    });
    const Bucket = `zenith-own-${crypto.randomUUID().slice(0, 8)}`;
    const appId = `fbt${Date.now()}`;
    const dir = await Deno.makeTempDir({ prefix: "zenith-own-" });
    Deno.env.set("ZENITH_FILES_DIR", dir);
    Deno.env.set("ZENITH_CHANNEL_SECRETS_KEY", "k".repeat(40));
    const keys = async () =>
      ((await s3.send(new ListObjectsV2Command({ Bucket }))).Contents ?? []).map((o) => o.Key!);
    const onDisk = () => [...Deno.readDirSync(dir)].length;
    try {
      await s3.send(new CreateBucketCommand({ Bucket }));
      const master = crypto.randomUUID() + crypto.randomUUID();
      Zen.Cloud.define("own_bucket", async () => await Zen.Files.tenants.get("acme"));
      const { handler } = await createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { multiTenant: true, images: true },
        files: {
          maxBytes: 32 * MIB,
          tenantStorage: { libDir: LIB_DIR, allowHosts: [S3!] },
        },
        // deno-lint-ignore no-explicit-any
      } as any);
      const send = async (
        method: string,
        path: string,
        init: RequestInit = {},
        tenant?: string,
      ) => {
        const req = new Request(path.startsWith("http") ? path : `http://zenith.test${path}`, {
          method,
          ...init,
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Master-Key": master,
            ...(tenant ? { "Zen-Tenant-Id": tenant } : {}),
            ...init.headers,
          },
        });
        // deno-lint-ignore no-explicit-any
        (req as any).__socketAddr = { hostname: "127.0.0.1" };
        return await handler!(req);
      };
      const call = async (method: string, path: string, body?: unknown, tenant?: string) => {
        const r = await send(method, path, {
          headers: { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        }, tenant);
        return { status: r.status, body: await r.json().catch(() => null) };
      };
      const upload = async (name: string, type: string, body: BodyInit, tenant?: string) => {
        const r = await send(
          "POST",
          `/files/${name}`,
          { headers: { "content-type": type }, body },
          tenant,
        );
        const out = await r.json();
        assertEquals(r.status, 201, JSON.stringify(out));
        return out as { name: string; url: string };
      };
      for (const tenantId of ["acme", "other"]) {
        assertEquals((await call("POST", "/tenants", { tenantId, name: tenantId })).status, 201);
      }

      // ── Setting it ──
      const path = "/zen/files/tenants/acme/bucket";
      const own = { bucket: Bucket, endpoint: S3 };
      const key = { accessKeyId: ID, secretAccessKey: SECRET };
      assertEquals((await call("GET", path)).status, 404);
      const refused = async (body: unknown) => {
        const r = await call("PUT", path, body);
        assertEquals(r.status, 400, JSON.stringify(r.body));
        return r.body.reason;
      };
      assertEquals(
        await refused({ ...own, ...key, secretAccessKey: "not-the-secret" }),
        "bucket_bad_key",
      );
      assertEquals(
        await refused({ ...own, ...key, bucket: "nobody-has-it" }),
        "bucket_request_refused",
      );
      assertEquals(
        await refused({ ...own, ...key, endpoint: "https://10.0.0.1" }),
        "bucket_blocked_address",
      );
      await refused({ ...own, ...key, endpoint: "http://10.0.0.1" });
      await refused(own);
      assertEquals((await call("GET", path)).status, 404);

      const before = await upload("before.txt", "text/plain", "before", "acme");
      assertEquals(onDisk(), 1);
      const saved = await call("PUT", path, { ...own, ...key });
      assertEquals([saved.status, saved.body.hasKey], [200, true], JSON.stringify(saved.body));
      assertEquals(await keys(), [], "the trial leaves nothing");
      // The same place again keeps the key.
      assertEquals((await call("PUT", path, { ...own, pathStyle: true })).status, 200);
      const rows = await client.db(appId).collection("_FileConnection").find().toArray();
      assertEquals(rows.length, 1);
      const shown = [saved.body, (await call("GET", path)).body, rows];
      const cloud = await call("POST", "/functions/own_bucket", {});
      assertEquals(cloud.body.result.bucket, Bucket);
      assertEquals(JSON.stringify([shown, cloud.body]).includes(SECRET + '"'), false);
      assertEquals((await call("GET", "/classes/_FileConnection")).status, 403);

      // ── Using it ──
      const large = new Uint8Array(LARGE).map((_, i) => at(i));
      const mine = await upload("large.txt", "text/plain", large, "acme");
      const theirs = await upload("theirs.txt", "text/plain", "theirs", "other");
      assertEquals(onDisk(), 2, "the other customer's stays in the project's place");
      const [only, ...rest] = await keys();
      assertEquals(rest, []);
      assertStringIncludes(only, `${appId}/acme/`);

      const whole = new Uint8Array(await (await send("GET", mine.url)).arrayBuffer());
      assertEquals(whole.byteLength, LARGE);
      assert(whole.every((v, i) => v === at(i)), "the same bytes in the same order");
      const from = 8 * MIB - 2;
      const part = await send("GET", mine.url, {
        headers: { range: `bytes=${from}-${from + 4}` },
      });
      assertEquals(part.status, 206);
      assertEquals(
        [...new Uint8Array(await part.arrayBuffer())],
        [0, 1, 2, 3, 4].map((i) => at(from + i)),
      );
      for (const [file, text] of [[before, "before"], [theirs, "theirs"]] as const) {
        assertEquals(await (await send("GET", file.url)).text(), text);
      }

      // An image, and its variant beside it.
      const image = await upload("dot.png", "image/png", PNG, "acme");
      const small = await send("GET", `${image.url}&w=1&format=webp`);
      assertEquals(small.headers.get("content-type"), "image/webp", await small.text());
      assertEquals([(await keys()).length, onDisk()], [3, 2]);

      // Resumable, in two requests that do not fill a part.
      const started = await send("POST", "/zen/uploads", {
        headers: {
          "tus-resumable": "1.0.0",
          "upload-length": "10",
          "upload-metadata": `filename ${btoa("later.txt")},filetype ${btoa("text/plain")}`,
        },
      }, "acme");
      assertEquals(started.status, 201, await started.text());
      const location = started.headers.get("location")!;
      const patch = (offset: number, body: string) =>
        send("PATCH", location, {
          headers: {
            "tus-resumable": "1.0.0",
            "upload-offset": String(offset),
            "content-type": "application/offset+octet-stream",
          },
          body,
        }, "acme");
      assertEquals((await patch(0, "01234")).status, 204);
      const busy = await call("DELETE", path);
      assertEquals([busy.status, busy.body.reason], [409, "bucket_in_use"]);
      const done = await patch(5, "56789");
      assertEquals(done.status, 204);
      assertEquals(
        await (await send("GET", done.headers.get("zen-file-url")!)).text(),
        "0123456789",
      );
      assertEquals([(await keys()).length, onDisk()], [4, 2]);
      const uploads = await s3.send(new ListMultipartUploadsCommand({ Bucket }));
      assertEquals(uploads.Uploads ?? [], []);

      // ── Leaving it ──
      const moved = await call("PUT", path, { ...own, ...key, bucket: "another-one" });
      assertEquals([moved.status, moved.body.reason], [409, "bucket_in_use"]);
      assertEquals((await send("DELETE", `/files/${mine.name}`)).status, 204);
      assertEquals((await keys()).length, 3);
      const gone = await call("DELETE", "/tenants/acme?eraseData=true");
      assertEquals(gone.status, 200, JSON.stringify(gone.body));
      assertEquals([await keys(), onDisk()], [[], 1]);
      for (const cls of ["_FileConnection", "_FileVariant"]) {
        assertEquals(await client.db(appId).collection(cls).countDocuments(), 0, cls);
      }

      // A customer that took back its key leaves all the same.
      const other = "/zen/files/tenants/other/bucket";
      assertEquals((await call("PUT", other, { ...own, ...key })).status, 200);
      await upload("last.txt", "text/plain", "last", "other");
      await client.db(appId).collection("_FileConnection").updateOne({}, {
        $set: { bucket: "nobody-has-it" },
      });
      assertEquals((await call("DELETE", "/tenants/other?eraseData=true")).status, 200);
      assertEquals(await client.db(appId).collection("_File").countDocuments(), 0);
      assertEquals([(await keys()).length, onDisk()], [1, 0]);
    } finally {
      Deno.env.delete("ZENITH_CHANNEL_SECRETS_KEY");
      Deno.env.delete("ZENITH_FILES_DIR");
      for (const Key of await keys()) await s3.send(new DeleteObjectCommand({ Bucket, Key }));
      await s3.send(new DeleteBucketCommand({ Bucket }));
      s3.destroy();
      await client.db(appId).dropDatabase();
      await client.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
