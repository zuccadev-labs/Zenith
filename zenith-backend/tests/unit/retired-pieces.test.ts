/**
 * The pieces taken out in 0.4.1 (federation, ZeroMQ, HLS streams) and 0.7.0 (marketplace, edge, web3): a project that still asks for them boots and is
 * told so, and their routes are gone.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { selectFeatures } from "../../src/core/feature-catalog.ts";
import { FEATURE_CATALOG } from "../../src/traits/catalog.ts";
import { MediaStreamTrait } from "../../src/traits/media/mediastream.trait.ts";

function select(config: Record<string, unknown>) {
  const warnings: string[] = [];
  const ids = selectFeatures(FEATURE_CATALOG, config as any, (m) => warnings.push(m)).map((e) =>
    e.id
  );
  return { ids, warnings };
}

Deno.test("retired pieces: asking for one warns with its reason and boots without it", () => {
  const { ids, warnings } = select({
    features: { federation: true, zeromq: true },
    topology: ["http", "zeromq"],
  });
  assert(!ids.includes("federation") && !ids.includes("zeromq"));
  assertEquals(warnings.length, 3);
  for (const w of warnings) assertStringIncludes(w, "was removed in 0.4.1");
});

Deno.test("retired pieces: those of 0.7.0 say the version they left in and what to use instead", () => {
  const use = { marketplace: "pluginsPath", edge: "cells", web3: "viem" };
  for (const [key, instead] of Object.entries(use)) {
    const { ids, warnings } = select({ features: { [key]: true } });
    assert(!ids.includes(key));
    assertEquals(warnings.length, 1);
    assertStringIncludes(warnings[0], "was removed in 0.7.0");
    assertStringIncludes(warnings[0], instead);
  }
});

Deno.test("retired pieces: a project that had them off, or never named them, hears nothing", () => {
  assertEquals(select({ features: { federation: false } }).warnings, []);
  assertEquals(select({}).warnings, []);
});

Deno.test("media: the piece keeps the room and no longer has stream routes", () => {
  const m = (MediaStreamTrait as any).create({ traits: {} });
  assertEquals(m["mediastream-routes"].map((r: any) => r.path), ["/media/:roomId"]);
});
