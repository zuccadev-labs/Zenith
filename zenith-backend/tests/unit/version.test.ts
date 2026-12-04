import { assertEquals } from "@std/assert";
import { ZENITH_VERSION } from "../../src/version.ts";

Deno.test("ZENITH_VERSION matches the version in deno.json (what /version reports)", async () => {
  const manifest = JSON.parse(await Deno.readTextFile(new URL("../../deno.json", import.meta.url)));
  assertEquals(ZENITH_VERSION, manifest.version);
});
