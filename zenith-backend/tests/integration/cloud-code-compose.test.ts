/**
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 (the first test only)
 *
 * Several micro-apps in one Zenith: `cloudCodePath` as a list loads each module in order, and two copies of the
 * engine in one process stop the boot instead of leaving Cloud Code registered on a copy that never runs.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { join, toFileUrl } from "@std/path";
import { createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const CORE = toFileUrl(join(Deno.cwd(), "src/mod.ts")).href;

async function microApp(dir: string, name: string, body: string): Promise<string> {
  const path = join(dir, name, "cloud", "main.ts");
  await Deno.mkdir(join(dir, name, "cloud"), { recursive: true });
  await Deno.writeTextFile(path, `import { Zen } from ${JSON.stringify(CORE)};\n${body}\n`);
  return path;
}

Deno.test({
  name: "compose: cloudCodePath as a list loads every micro-app, in order",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const dir = await Deno.makeTempDir();
    try {
      (globalThis as Record<string, unknown>).__composeOrder = [];
      const a = await microApp(
        dir,
        "alpha",
        `(globalThis as any).__composeOrder.push("alpha");
Zen.Cloud.define("alpha_ping", () => "alpha");`,
      );
      const b = await microApp(
        dir,
        "beta",
        `(globalThis as any).__composeOrder.push("beta");
Zen.Cloud.define("beta_ping", () => "beta");`,
      );
      const master = crypto.randomUUID() + crypto.randomUUID();
      const appId = `compose${Date.now()}`;
      const { handler } = await createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        cloudCodePath: [a, toFileUrl(b).href],
        features: {},
      } as any);
      assert(handler);
      assertEquals((globalThis as Record<string, unknown>).__composeOrder, ["alpha", "beta"]);
      for (const [fn, want] of [["alpha_ping", "alpha"], ["beta_ping", "beta"]]) {
        const req = new Request(`http://zenith.test/functions/${fn}`, {
          method: "POST",
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Master-Key": master,
            "content-type": "application/json",
          },
          body: "{}",
        });
        (req as any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler(req);
        const body = await r.json();
        assertEquals(body.result, want, JSON.stringify(body));
      }
    } finally {
      delete (globalThis as Record<string, unknown>).__composeOrder;
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "compose: defineSchema options (tenantScoped) are in force before the app's handler exists",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const dir = await Deno.makeTempDir();
    try {
      const cls = `Ledger${Date.now()}`;
      const a = await microApp(
        dir,
        "ledger",
        `Zen.Cloud.defineSchema(${
          JSON.stringify(cls)
        }, { amount: "Number" }, { tenantScoped: true });`,
      );
      const { isTenantScoped } = await import("../../src/core/cloud-schema.ts");
      assertEquals(isTenantScoped(cls), false);
      const appId = `scoped${Date.now()}`;
      const { handler } = await createZenithApp({
        appId,
        masterKey: crypto.randomUUID() + crypto.randomUUID(),
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        cloudCodePath: [a],
        features: {},
      } as any);
      assert(handler);
      // The handler is what a listener serves: by the time it exists, the class is isolated per customer.
      assert(isTenantScoped(cls));
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test("compose: a second engine copy in the process stops the boot", async () => {
  const copies =
    (globalThis as Record<symbol, string[]>)[Symbol.for("@zuccadev-labs/zenith/engine-copies")];
  copies.push("https://jsr.io/@zuccadev-labs/zenith/0.0.1/src/core/cloud.ts");
  try {
    await assertRejects(
      () =>
        createZenithApp({
          appId: "two-copies",
          masterKey: crypto.randomUUID(),
          serverURL: "http://localhost:1/parse",
          port: 1,
          features: {},
        } as any),
      Error,
      "2 copies of the Zenith engine",
    );
  } finally {
    copies.pop();
  }
});
