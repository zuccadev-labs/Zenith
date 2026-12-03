/**
 * Request bodies are bounded before a route's handler runs (src/core/body-limit.ts, src/core/router.ts): a public
 * route such as `/login` no longer buffers a body of any size.
 */
import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  declaredBodyLimit,
  DEFAULT_MAX_BODY_BYTES,
  resolveMaxBodyBytes,
  withBodyLimit,
} from "../../src/core/body-limit.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import { createRequestHandler } from "../../src/core/pipeline.ts";
import { ZenithError } from "../../src/core/errors.ts";

/** A body that arrives in chunks, with no Content-Length (chunked transfer). */
function chunked(total: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream({
    pull(c) {
      if (sent >= total) return c.close();
      const n = Math.min(64 * 1024, total - sent);
      sent += n;
      c.enqueue(new Uint8Array(n).fill(0x20));
    },
  });
}

function server(limit?: number) {
  let reads = 0;
  const router = new ZenithRouter(undefined, limit);
  router.on("POST", "/login", async (req) => {
    reads++;
    const body = await req.json().catch(() => null);
    return Response.json({ ok: !!body });
  }, "public");
  router.on(
    "POST",
    "/import",
    async (req) => {
      return Response.json({ bytes: (await req.arrayBuffer()).byteLength });
    },
    "public",
    undefined,
    undefined,
    4 * 1024 * 1024,
  );
  const handler = createRequestHandler([async (_r, ctx) => ctx], router.dispatch());
  return { handler, reads: () => reads };
}

Deno.test("body limit: a public route answers 413 (code 116) past the default, before its handler", async () => {
  const { handler, reads } = server();
  const big = JSON.stringify({ username: "a", password: "x".repeat(DEFAULT_MAX_BODY_BYTES) });
  const r = await handler(new Request("http://x/login", { method: "POST", body: big }));
  assertEquals(r.status, 413);
  assertEquals((await r.json()).code, 116);
  assertEquals(reads(), 0);

  const ok = await handler(
    new Request("http://x/login", { method: "POST", body: JSON.stringify({ username: "a" }) }),
  );
  assertEquals([ok.status, await ok.json()], [200, { ok: true }]);
});

Deno.test("body limit: a chunked body without Content-Length is counted as it arrives", async () => {
  const { handler, reads } = server(1024);
  const r = await handler(
    new Request("http://x/login", { method: "POST", body: chunked(10 * 1024 * 1024) }),
  );
  assertEquals(r.status, 413);
  assertEquals(reads(), 0);
});

Deno.test("body limit: a route may declare a larger limit; the server's is configurable", async () => {
  const { handler } = server(1024);
  const r = await handler(
    new Request("http://x/import", { method: "POST", body: new Uint8Array(2 * 1024 * 1024) }),
  );
  assertEquals([r.status, (await r.json()).bytes], [200, 2 * 1024 * 1024]);
  assertEquals(resolveMaxBodyBytes(undefined, undefined), DEFAULT_MAX_BODY_BYTES);
  assertEquals(resolveMaxBodyBytes(2048, undefined), 2048);
  assertEquals(resolveMaxBodyBytes(2048, "4096"), 4096);
  assertThrows(() => resolveMaxBodyBytes(0, undefined));
  assertThrows(() => resolveMaxBodyBytes(undefined, "1mb"));
});

Deno.test("body limit: file uploads keep their own limit; the socket address carries over", async () => {
  assertEquals(declaredBodyLimit("POST", "/files/:filename", undefined), "own");
  assertEquals(declaredBodyLimit("POST", "/login", undefined), undefined);
  assertEquals(declaredBodyLimit("POST", "/x", 10), 10);
  const req = new Request("http://x/a", { method: "POST", body: "{}" });
  (req as unknown as { __socketAddr: unknown }).__socketAddr = { hostname: "198.51.100.1" };
  const bounded = await withBodyLimit(req, 100);
  assertEquals((bounded as unknown as { __socketAddr: unknown }).__socketAddr, {
    hostname: "198.51.100.1",
  });
  assertEquals(await bounded.json(), {});
  const e = await assertRejects(
    () => withBodyLimit(new Request("http://x/a", { method: "POST", body: "x".repeat(101) }), 100),
    ZenithError,
  );
  assertEquals(e.httpStatus, 413);
});
