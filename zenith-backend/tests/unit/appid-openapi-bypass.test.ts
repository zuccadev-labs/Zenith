/**
 * The app header check: only routes that declare `appIdOptional` (the exact `/openapi.json` and `/swagger` meta
 * routes, MCP) may omit it. Before, any path ending in `/openapi.json` or `/swagger` skipped the check, even with a
 * wrong Application-Id.
 */
import { assertEquals, assertRejects } from "@std/assert";
import { validateAppId } from "../../src/core/pipeline.ts";
import { ZenithError } from "../../src/core/errors.ts";

const APP = "app";
const exact = new Set(["GET /openapi.json", "GET /swagger"]);
const step = validateAppId(APP, (req) => exact.has(`${req.method} ${new URL(req.url).pathname}`));
const run = (path: string, appId?: string) =>
  step(new Request(`http://localhost${path}`), { appId } as any) as Promise<{ appId?: string }>;

Deno.test("app id: the exact meta routes need no header; any other path ending like them does", async () => {
  assertEquals((await run("/openapi.json")).appId, APP);
  assertEquals((await run("/swagger")).appId, APP);
  for (const path of ["/classes/Post/openapi.json", "/functions/swagger", "/x/openapi.json"]) {
    await assertRejects(() => run(path), ZenithError);
  }
  // A wrong app id is refused on the meta routes too: they only fill in a missing one.
  await assertRejects(() => run("/openapi.json", "other"), ZenithError);
  assertEquals((await run("/classes/Post", APP)).appId, APP);
});
