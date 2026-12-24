/**
 * The cdn piece in an app as it really starts (createZenithApp on MongoDB): configuration at boot, the File fields of
 * the REST API, the public route without an app header, and a purge that reaches a local HTTP server.
 *
 * Needs ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { generateWebhookSecret, verifyWebhook } from "../../src/security/webhook-signature.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PNG = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 1, 2, 3]);

Deno.test({
  name: "cdn: boot, upload, read through /classes, serve, delete and purge",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "zenith-cdn-boot-" });
    const secret = generateWebhookSecret();
    const got: { headers: Headers; body: string }[] = [];
    const hook = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
      got.push({ headers: req.headers, body: await req.text() });
      return new Response(null, { status: 204 });
    });
    const origin = `http://127.0.0.1:${hook.addr.port}`;
    Deno.env.set("ZENITH_FILES_DIR", dir);
    Deno.env.set("ZENITH_WEBHOOKS_ALLOW_HOSTS", origin);
    const appId = `cdn${Date.now()}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const boot = (cdn: unknown) =>
      createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/?directConnection=true`,
        features: { cdn: true },
        files: { publicRead: true },
        cdn,
      } as any);
    const purge = { provider: "webhook", url: `${origin}/purge` };
    const publicBaseURL = "https://cdn.example.com";
    try {
      await assertRejects(() => boot(undefined), Error, "publicBaseURL");
      await assertRejects(() => boot({ publicBaseURL, purge }), Error, "ZENITH_CDN_SECRET");
      Deno.env.set("ZENITH_CDN_SECRET", secret);
      const { handler } = await boot({ publicBaseURL, purge });
      /** As the server does: the socket's address travels with the request. */
      const send = (req: Request) => {
        (req as any).__socketAddr = { transport: "tcp", hostname: "127.0.0.1", port: 9 };
        return handler!(req) as Promise<Response>;
      };
      const call = (method: string, path: string, body?: BodyInit, headers = {}) =>
        send(
          new Request(`http://127.0.0.1${path}`, {
            method,
            body,
            headers: {
              "X-Parse-Application-Id": appId,
              "X-Parse-Master-Key": masterKey,
              ...headers,
            },
          }),
        );

      const up = await call("POST", "/files/a.png", PNG, { "content-type": "image/png" });
      const file = await up.json();
      assertEquals(up.status, 201, JSON.stringify(file));
      assert(file.url.startsWith(`${publicBaseURL}/cdn/files/`), file.url);
      const photo = { __type: "File", ...file };
      const made = await (await call("POST", "/classes/Pic", JSON.stringify({ photo }))).json();
      const read = await call("GET", `/classes/Pic/${made.objectId}`);
      assertEquals((await read.json()).photo, photo, "the Parse wire format, with the same URL");
      assertEquals(read.headers.get("cache-control"), "private, no-store");

      // As the CDN asks: no app, no key.
      const path = file.url.slice(publicBaseURL.length);
      for (const method of ["GET", "HEAD"]) {
        const res = await send(new Request(`http://127.0.0.1${path}`, { method }));
        await res.arrayBuffer();
        assertEquals(res.status, 200, method);
        assertEquals(res.headers.get("cache-control"), "public, max-age=31536000, immutable");
      }
      assertEquals((await call("DELETE", `/files/${file.name}`)).status, 204);
      const gone = await send(new Request(`http://127.0.0.1${path}`));
      assertEquals([gone.status, gone.headers.get("cache-control")], [404, "private, no-store"]);
      await gone.body?.cancel();

      for (let i = 0; i < 150 && !got.length; i++) await new Promise((r) => setTimeout(r, 100));
      assertEquals(got.length, 1, "the background worker delivered the purge");
      await verifyWebhook(got[0].headers, got[0].body, [secret]);
      assertEquals(JSON.parse(got[0].body).data.urls, [file.url]);
    } finally {
      for (const v of ["ZENITH_FILES_DIR", "ZENITH_WEBHOOKS_ALLOW_HOSTS", "ZENITH_CDN_SECRET"]) {
        Deno.env.delete(v);
      }
      await hook.shutdown();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
