/** The calls Cloud Code makes to its own app (core/in-process.ts): nothing from the network passes for one. */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { callApp, forgetAppHandler, inProcess, setAppHandler } from "../../src/core/in-process.ts";

const request = () => new Request("http://z.test/");

Deno.test("in-process: only callApp marks a request, and as master only when asked", async () => {
  for (const forged of [{}, true, "master", { master: true }]) {
    const req = Object.assign(request(), { __zenithInProcess: forged });
    assert(!inProcess(req));
  }
  assert(!inProcess(new Request("http://z.test/", { headers: { __zenithInProcess: "true" } })));
  const seen: unknown[] = [];
  setAppHandler("one", (req) => {
    seen.push(inProcess(req)?.master);
    return new Response();
  });
  await callApp("one", request(), false);
  await callApp("one", request(), true);
  assertEquals(seen, [false, true]);
  forgetAppHandler("one");
  await assertRejects(() => callApp("one", request(), true), Error, "still starting");
});

Deno.test("in-process: a call that calls itself ends", async () => {
  let calls = 0;
  setAppHandler("loop", () => (calls++, callApp("loop", request(), false)));
  await assertRejects(() => callApp("loop", request(), false), Error, "nested calls");
  assertEquals(calls, 32);
  forgetAppHandler("loop");
});
