/**
 * The router opens the Cloud Code context for each request: handlers (and Zen.DB, triggers and functions they reach)
 * see the request's app and user across awaits, never the master key.
 */
import { assertEquals } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import { cellDeadline, zenithContext } from "../../src/core/context.ts";
import { createRequestHandler } from "../../src/core/pipeline.ts";

Deno.test("router: each request runs in its own context (app and user, never master)", async () => {
  const router = new ZenithRouter();
  router.on("GET", "/ctx", async () => {
    await new Promise((r) => setTimeout(r, 5));
    return Response.json(zenithContext.getStore() ?? null);
  }, "public");
  const dispatch = router.dispatch();
  const call = (ctx: any) => dispatch(new Request("http://x/ctx"), ctx).then((r) => r.json());
  const [ana, master] = await Promise.all([
    call({ appId: "a1", clientIp: "203.0.113.9", auth: { userId: "ana", roles: [] } }),
    call({ appId: "a2", masterKey: true }),
  ]);
  // The principal rides along (Zen.Cloud.run keeps it); never a master one.
  assertEquals(ana, {
    appId: "a1",
    auth: { userId: "ana", roles: [] },
    client: { ip: "203.0.113.9" },
    principal: { kind: "user", userId: "ana", roles: [] },
  });
  assertEquals(master, { appId: "a2", client: {} });
  assertEquals(zenithContext.getStore(), undefined, "nothing leaks outside the request");
});

Deno.test("a request starts with nobody's context, whatever the runtime left behind", async () => {
  const seen: unknown[] = [];
  const handler = createRequestHandler([], () => {
    seen.push(cellDeadline.getStore(), zenithContext.getStore());
    return Promise.resolve(new Response());
  });
  await zenithContext.run(
    { appId: "someone" },
    () => cellDeadline.run({ until: 0 }, () => handler(new Request("http://x/"))),
  );
  assertEquals(seen, [undefined, undefined]);
});
