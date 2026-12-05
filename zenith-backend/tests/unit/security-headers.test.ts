/**
 * Security headers on every API response (src/core/pipeline.ts, createRequestHandler): nosniff, no referrer, no
 * framing, a sandboxing CSP, HSTS over HTTPS, and downloads for files a browser would render.
 */
import { assertEquals } from "@std/assert";
import { API_CSP, createRequestHandler, hstsEnabled } from "../../src/core/pipeline.ts";
import { ZenithErrors } from "../../src/core/errors.ts";

const handler = (route: (req: Request) => Response | Promise<Response>, hsts?: boolean) =>
  createRequestHandler([async (_r, ctx) => ctx], async (req) => await route(req), "*", { hsts });

Deno.test("security headers: every response carries them, errors and preflights too", async () => {
  const ok = handler(() => Response.json({ ok: true }));
  for (
    const r of [
      await ok(new Request("http://x/classes/Note")),
      await ok(new Request("http://x/classes/Note", { method: "OPTIONS" })),
      await handler(() => {
        throw ZenithErrors.unauthorized();
      })(new Request("http://x/schemas")),
      await handler(() => {
        throw new Error("boom");
      })(new Request("http://x/schemas")).catch(() => new Response()),
    ]
  ) {
    assertEquals(r.headers.get("x-content-type-options"), "nosniff");
    assertEquals(r.headers.get("referrer-policy"), "no-referrer");
    assertEquals(r.headers.get("x-frame-options"), "DENY");
    assertEquals(r.headers.get("content-security-policy"), API_CSP);
    assertEquals(r.headers.get("strict-transport-security"), null, "plain HTTP: no HSTS");
  }
});

Deno.test("security headers: HSTS over HTTPS unless turned off; a route's own CSP is kept", async () => {
  const r = await handler(() => Response.json({}))(new Request("https://api.example.test/health"));
  assertEquals(r.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
  const off = await handler(() => Response.json({}), false)(new Request("https://x/health"));
  assertEquals(off.headers.get("strict-transport-security"), null);
  const own = await handler(() =>
    new Response("<html></html>", {
      headers: { "content-type": "text/html", "content-security-policy": "frame-ancestors 'none'" },
    })
  )(new Request("http://x/swagger"));
  assertEquals(own.headers.get("content-security-policy"), "frame-ancestors 'none'");
  assertEquals(hstsEnabled(undefined, undefined), true);
  assertEquals(hstsEnabled(true, "off"), false);
});

Deno.test("security headers: GET /files/:filename serves only images inline", async () => {
  const serve = (type: string) =>
    handler(() => new Response("x", { headers: { "content-type": type } }))(
      new Request("http://x/files/abc_name"),
    );
  for (const type of ["text/html", "image/svg+xml", "application/xml", "application/pdf"]) {
    assertEquals((await serve(type)).headers.get("content-disposition"), "attachment", type);
  }
  for (const type of ["image/png", "image/jpeg; charset=binary"]) {
    assertEquals((await serve(type)).headers.get("content-disposition"), null, type);
  }
});

Deno.test("security headers: HSTS behind a TLS proxy only when a trusted proxy says https", async () => {
  const h = createRequestHandler(
    [async (_r, ctx) => ctx],
    () => Promise.resolve(Response.json({})),
    "*",
    {
      trustedProxies: ["127.0.0.1"],
    },
  );
  const from = (ip: string, proto?: string) => {
    const req = new Request("http://127.0.0.1:1337/health", {
      headers: proto ? { "X-Forwarded-Proto": proto } : {},
    });
    (req as unknown as { __socketAddr: { hostname: string } }).__socketAddr = { hostname: ip };
    return req;
  };
  const hsts = async (req: Request) => (await h(req)).headers.get("strict-transport-security");
  assertEquals(await hsts(from("127.0.0.1", "https")), "max-age=31536000; includeSubDomains");
  assertEquals(await hsts(from("127.0.0.1", "https, http")), "max-age=31536000; includeSubDomains");
  assertEquals(await hsts(from("127.0.0.1", "http")), null);
  assertEquals(await hsts(from("127.0.0.1")), null);
  // A client that is not a trusted proxy cannot claim https.
  assertEquals(await hsts(from("203.0.113.9", "https")), null);
});
