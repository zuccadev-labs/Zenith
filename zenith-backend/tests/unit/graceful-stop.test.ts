/** The orderly end of a server: requests in progress are answered, then the background work stops. */
import { assert, assertEquals } from "@std/assert";
import { errRes } from "../../src/core/trait-utils.ts";
import { drainAndStop } from "../../src/core/lifecycle.ts";

const engineWith = (stop: () => void) => ({
  job: { startBackground() {}, stopBackground: stop },
});

Deno.test("graceful stop: a request in progress is answered before the background work stops", async () => {
  const order: string[] = [];
  const arrived = Promise.withResolvers<void>();
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, async () => {
    arrived.resolve();
    await new Promise((r) => setTimeout(r, 200));
    order.push("answered");
    return new Response("done");
  });
  const answer = fetch(`http://127.0.0.1:${server.addr.port}/`).then((r) => r.text());
  await arrived.promise;
  await drainAndStop(server, [engineWith(() => void order.push("background"))]);
  assertEquals(await answer, "done");
  assertEquals(order, ["answered", "background"]);
});

Deno.test("graceful stop: a connection that never ends does not hold the process", async () => {
  const warnings: string[] = [];
  let stopped = false;
  const started = performance.now();
  await drainAndStop({ shutdown: () => new Promise(() => {}) }, [
    engineWith(() => void (stopped = true)),
  ], { drainMs: 50, warn: (m) => warnings.push(m) });
  assert(stopped);
  assert(performance.now() - started < 2000);
  assertEquals(warnings.length, 1);
});

Deno.test({
  name: "a client that hangs up in the middle of its body is not an error of the server",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const answered = Promise.withResolvers<Response>();
    const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, async (req) => {
      const res = await req.json().then(() => new Response("read"), errRes);
      answered.resolve(res.clone());
      return res;
    });
    const logged: unknown[] = [];
    const error = console.error;
    console.error = (...a) => void logged.push(a);
    try {
      const conn = await Deno.connect({ port: server.addr.port });
      await conn.write(
        new TextEncoder().encode('POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 99\r\n\r\n{"a":'),
      );
      await new Promise((r) => setTimeout(r, 100));
      conn.close();
      assertEquals((await answered.promise).status, 499);
      assertEquals(logged, []);
    } finally {
      console.error = error;
      await server.shutdown();
    }
  },
});
