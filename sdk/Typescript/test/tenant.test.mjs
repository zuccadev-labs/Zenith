// The customer (tenant) travels as Zen-Tenant-Id: from initialize, from Zenith.setTenant() or per call.
// Runs on the build: `npm test` (tsc, then node --test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { RESTController, Zenith, ZenithCloud, ZenithQuery } from "../dist/index.js";

async function capture(fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), tenant: init?.headers?.["Zen-Tenant-Id"] });
    return new Response('{"result":null,"results":[]}', { headers: { "content-type": "application/json" } });
  };
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
  return calls.map((c) => c.tenant);
}

test("no tenant: no Zen-Tenant-Id header", async () => {
  Zenith.initialize({ appId: "t", serverURL: "http://zenith.invalid" });
  Zenith.setTenant(undefined);
  assert.deepEqual(await capture(() => ZenithCloud.run("f", {})), [undefined]);
});

test("initialize({ tenantId }) sends it on functions and classes", async () => {
  Zenith.initialize({ appId: "t", serverURL: "http://zenith.invalid", tenantId: "acme" });
  Zenith.setTenant(undefined);
  assert.equal(Zenith.tenantId, "acme");
  assert.deepEqual(await capture(async () => {
    await ZenithCloud.run("f", {});
    await new ZenithQuery("Item").find();
  }), ["acme", "acme"]);
});

test("setTenant switches it, null removes it, and a call can override it", async () => {
  Zenith.initialize({ appId: "t", serverURL: "http://zenith.invalid", tenantId: "acme" });
  Zenith.setTenant("globex");
  assert.deepEqual(await capture(() => ZenithCloud.run("f", {})), ["globex"]);
  assert.deepEqual(await capture(() => ZenithCloud.run("f", {}, { tenantId: "initech" })), ["initech"]);
  assert.deepEqual(await capture(() => RESTController.request("GET", "/classes/Item", undefined, { tenantId: "x" })), ["x"]);
  Zenith.setTenant(null);
  assert.equal(Zenith.tenantId, undefined);
  assert.deepEqual(await capture(() => ZenithCloud.run("f", {})), [undefined]);
  Zenith.setTenant(undefined);
});
