/**
 * The `images` piece through two engines on one MongoDB: who may read a variant, one job per variant between
 * replicas, what is kept and what goes with the file, and the addresses a CDN has to purge.
 *
 * Needs ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999.
 */
import { assert, assertEquals } from "@std/assert";
import { ImageMagick, initializeImageMagick, MagickFormat } from "@imagemagick/magick-wasm";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import wasm from "../../src/traits/images/magick-module.js";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "images: variants on read, once across replicas, over HTTP and MongoDB",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    await initializeImageMagick(wasm);
    const dir = await Deno.makeTempDir({ prefix: "zenith-images-" });
    Deno.env.set("ZENITH_FILES_DIR", dir);
    const appId = `img${Date.now()}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const boot = (images: Record<string, unknown> = {}) =>
      createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/?directConnection=true`,
        files: { publicRead: true, allowedTypes: ["image/png", "image/svg+xml", "text/plain"] },
        features: { images: true, cdn: true },
        cdn: { publicBaseURL: "https://cdn.example.com" },
        images: { sizes: [16, 32], maxVariants: 3, maxPixels: 10_000, ...images },
      } as any);
    const apps = [await boot(), await boot()];
    const db = (await new MongoClient(`${MONGO}/?directConnection=true`).connect()).db(appId);
    const info = { remoteAddr: { transport: "tcp", hostname: "127.0.0.1", port: 1 } } as any;
    const call = (app: number, url: string, init: RequestInit = {}, master = false) =>
      Promise.resolve((apps[app].handler as any)(
        new Request(new URL(url, "http://localhost"), {
          ...init,
          headers: {
            "X-Parse-Application-Id": appId,
            ...(master ? { "X-Parse-Master-Key": masterKey } : {}),
            ...init.headers,
          },
        }),
        info,
      )) as Promise<Response>;
    const upload = async (name: string, type: string, body: BodyInit) => {
      const res = await call(0, `/files/${name}`, {
        method: "POST",
        body,
        headers: { "content-type": type },
      }, true);
      assertEquals(res.status, 201, await res.clone().text());
      return await res.json();
    };
    try {
      const png = (w: number, h: number) =>
        ImageMagick.read(
          new Uint8Array([
            ...new TextEncoder().encode(`P6 ${w} ${h} 255\n`),
            ...Array.from({ length: w * h * 3 }, (_, i) => (i * 7919) & 255),
          ]),
          MagickFormat.Ppm,
          (im) => im.write(MagickFormat.Png, (d) => new Uint8Array(d)),
        );
      const file = await upload("a.png", "image/png", png(64, 32));
      // Public: on the CDN's address, which this test asks the origin for.
      const path = new URL(file.url).pathname;
      const [plain] = [await call(0, path)];
      assertEquals([plain.status, plain.headers.get("content-type")], [200, "image/png"]);
      await plain.body?.cancel();

      // Ten at once on two replicas: the same variant, made once.
      const many = await Promise.all(
        Array.from({ length: 10 }, (_, i) => call(i % 2, `${path}?width=32&format=webp`)),
      );
      const bodies = await Promise.all(many.map((r) => r.arrayBuffer()));
      assertEquals(many.map((r) => r.status), Array(10).fill(200));
      assertEquals(many[0].headers.get("content-type"), "image/webp");
      assert(many[0].headers.get("cache-control")!.startsWith("public"));
      assertEquals(new Set(many.map((r) => r.headers.get("etag"))).size, 1);
      assertEquals(new Set(bodies.map((b) => b.byteLength)).size, 1);
      assertEquals([...Deno.readDirSync(dir)].length, 2, "the original and one variant");
      const variants = db.collection("_FileVariant");
      assertEquals(await variants.countDocuments(), 1);

      // Another order of the same thing is the same variant, but no cache keeps an address nobody would purge.
      const other = await call(1, `${path}?format=webp&width=32`);
      assertEquals(other.headers.get("cache-control"), "private, no-store");
      await other.body?.cancel();
      const again = await call(1, `${path}?width=32&format=webp`, {
        headers: { "if-none-match": many[0].headers.get("etag")! },
      });
      assertEquals(again.status, 304);

      const refused = async (url: string) => {
        const res = await call(0, url);
        return [res.status, (await res.json()).code];
      };
      assertEquals(await refused(`${path}?width=33`), [400, 102]);
      for (const q of ["width=16", "format=jpeg"]) {
        const res = await call(0, `${path}?${q}`);
        assertEquals(res.status, 200, q);
        await res.body?.cancel();
      }
      assertEquals(await refused(`${path}?width=16&format=avif`), [400, 102], "maxVariants");

      // Never an SVG, whatever it says it is; and only images.
      const svg = await upload(
        "a.svg",
        "image/svg+xml",
        `<svg xmlns="http://www.w3.org/2000/svg"/>`,
      );
      assertEquals(await refused(`${new URL(svg.url).pathname}?width=16`), [400, 102]);
      const big = await upload("b.png", "image/png", png(101, 100));
      assertEquals(await refused(`${new URL(big.url).pathname}?width=16`), [422, 130]);
      const failed = await variants.findOne({ status: "failed" });
      assertEquals(await refused(`${new URL(big.url).pathname}?width=16`), [422, 130]);
      assertEquals(
        (await variants.findOne({ status: "failed" }))?.lease,
        failed?.lease,
        "not tried twice",
      );

      // A private file: its variants too, with the same signed address or not at all.
      const acl = await call(0, `/zen/files/${file.name}/acl`, {
        method: "PUT",
        body: JSON.stringify({ ACL: { someone: { read: true } } }),
      }, true);
      assertEquals(acl.status, 200, await acl.text());
      assertEquals((await refused(`${path}?width=32&format=webp`))[0], 404);
      const signed = await (await call(0, `/zen/files/${file.name}/url`, {}, true)).json();
      const mine = await call(1, `${signed.url}&width=32&format=webp`);
      assertEquals([mine.status, mine.headers.get("content-type")], [200, "image/webp"]);
      assertEquals(mine.headers.get("cache-control"), "private, no-store");
      await mine.body?.cancel();
      assertEquals(await refused(`${signed.url.replace(/sig=./, "sig=g")}&width=32`), [403, 119]);

      // A replica that died while it worked: the next one takes over when its time is up.
      const signedBig = `${signed.url}&width=32&format=webp`;
      await variants.updateOne({ query: "width=32&format=webp" }, {
        $set: { status: "pending", lease: "dead", leaseUntil: Date.now() + 1500 },
      });
      const taken = await call(0, signedBig);
      assertEquals(taken.status, 200);
      await taken.body?.cancel();

      const gone = await call(0, `/files/${file.name}`, { method: "DELETE" }, true);
      assertEquals(gone.status, 204);
      await gone.body?.cancel();
      assertEquals(await variants.countDocuments({ status: "ready" }), 0);
    } finally {
      await db.dropDatabase();
      await db.client.close();
      Deno.env.delete("ZENITH_FILES_DIR");
      await Deno.remove(dir, { recursive: true });
    }
  },
});
