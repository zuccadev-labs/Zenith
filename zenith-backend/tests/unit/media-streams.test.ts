/**
 * The HLS stream routes of the media piece: a channel without an active stream answers 350
 * (`STREAM_NOT_FOUND`, 404) on stop and on its manifest, instead of a made-up manifest or a silent success.
 */
import { assertEquals, assertStringIncludes } from "@std/assert";
import { MediaStreamTrait } from "../../src/traits/media/mediastream.trait.ts";
import { ZenithErrorCode } from "../../src/core/errors.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import { master, memDb, routerFor } from "./_route_harness.ts";

function setup() {
  const db = memDb();
  const m = (MediaStreamTrait as any).create({ traits: { db, storage: {} } });
  const routes = m["mediastream-routes"];
  const router = new ZenithRouter();
  for (const r of routes) router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
  const raw = router.dispatch();
  return {
    call: routerFor(routes),
    manifest: (channel: string) =>
      raw(new Request(`http://x/streams/${channel}/manifest.m3u8`), master),
  };
}

Deno.test("streams: stop and manifest of an inactive channel answer 350 with 404", async () => {
  const { call, manifest } = setup();
  const stop = await call(master, "POST", "/streams/nope/stop");
  assertEquals(stop.status, 404);
  assertEquals(stop.body.code, ZenithErrorCode.STREAM_NOT_FOUND);
  const res = await manifest("nope");
  assertEquals(res.status, 404);
  assertEquals((await res.json()).code, ZenithErrorCode.STREAM_NOT_FOUND);
});

Deno.test("streams: start, manifest, stop, and then the channel is gone", async () => {
  const { call, manifest } = setup();
  assertEquals((await call(master, "POST", "/streams/ch1/start", {})).status, 201);
  const res = await manifest("ch1");
  assertEquals(res.status, 200);
  assertStringIncludes(await res.text(), "#EXTM3U");
  assertEquals((await call(master, "POST", "/streams/ch1/stop")).status, 200);
  assertEquals((await call(master, "POST", "/streams/ch1/stop")).status, 404);
});
