/**
 * Where `Zen.Cloud` keeps the LiveQuery and media triggers, and which ones still warn that they do not run.
 */
import { assert, assertEquals } from "@std/assert";
import { _cloudCodeRegistry, Zen } from "../../src/core/cloud.ts";

Deno.test("Zen.Cloud.onLiveQueryEvent has its own key; it no longer replaces afterLiveQueryEvent", () => {
  const after = () => {};
  const on = () => {};
  Zen.Cloud.afterLiveQueryEvent(after);
  Zen.Cloud.onLiveQueryEvent(on);
  assertEquals(_cloudCodeRegistry.getTrigger("afterLiveQueryEvent", "LiveQuery")?.handler, after);
  assertEquals(_cloudCodeRegistry.getTrigger("onLiveQueryEvent", "LiveQuery")?.handler, on);
});

Deno.test("Zen.Cloud: no trigger warns that it does not run (beforePasswordResetRequest runs now)", () => {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...a: unknown[]) => void warnings.push(a.map(String).join(" "));
  try {
    Zen.Cloud.beforePublish(() => {});
    Zen.Cloud.onStreamEvent(() => {});
    Zen.Cloud.onLiveQueryEvent(() => {});
    assertEquals(warnings, []);
    Zen.Cloud.beforePasswordResetRequest(() => {});
    assertEquals(warnings, []);
    assert(_cloudCodeRegistry.getTrigger("beforePasswordResetRequest", "_User"));
    assert(_cloudCodeRegistry.getTrigger("beforePublish", "MediaStream"));
    assert(_cloudCodeRegistry.getTrigger("onStreamEvent", "MediaStream"));
  } finally {
    console.warn = original;
  }
});
