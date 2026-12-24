/** /zen/plugins/*: who may call them, the installation record and its errors. Each app has its own. */
import { assertEquals } from "@std/assert";
import { PluginMarketplaceTrait } from "../../src/traits/marketplace/marketplace.trait.ts";
import { FEATURE_CATALOG } from "../../src/traits/catalog.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

function rig(db = memDb()) {
  const caps = (PluginMarketplaceTrait as any).create({ traits: { db } });
  const routes = Object.entries(caps).find(([k]) => k.includes("routes"))![1] as any[];
  return { db, routes, call: routerFor(routes) };
}
const ID = "@acme/reports";
const path = (rest = "") => `/zen/plugins/installed/${encodeURIComponent(ID)}${rest}`;

Deno.test("marketplace: every route is master-only", async () => {
  const { routes, call, db } = rig();
  assertEquals(routes.length >= 6, true);
  for (const r of routes) {
    const p = r.path.replace(/:\w+/g, "x");
    for (const [ctx, status] of [[anon, 401], [user("u1"), 403], [keyOnly, 403]] as const) {
      const res = await call(ctx, r.method, p, r.method === "GET" ? undefined : { pluginId: ID });
      assertEquals(res.status, status, `${r.method} ${r.path}`);
    }
  }
  assertEquals(db.rows._InstalledPlugin, undefined);
});

Deno.test("marketplace: install, configure, disable, enable and uninstall", async () => {
  const { call, db } = rig();
  const made = await call(master, "POST", "/zen/plugins/install", {
    pluginId: ID,
    config: { version: "1.2.0", color: "red" },
  });
  assertEquals(made.status, 201);
  assertEquals([made.body.pluginId, made.body.version, made.body.status], [ID, "1.2.0", "active"]);
  assertEquals(made.body.objectId, db.rows._InstalledPlugin[0].objectId, "the id it really has");
  assertEquals((await call(master, "POST", "/zen/plugins/install", { pluginId: ID })).status, 400);

  const conf = await call(master, "PUT", path("/config"), { size: 2 });
  assertEquals(conf.body.config, { version: "1.2.0", color: "red", size: 2 });
  assertEquals((await call(master, "POST", path("/disable"))).body.status, "disabled");
  assertEquals(db.rows._InstalledPlugin[0].status, "disabled");
  assertEquals((await call(master, "POST", path("/enable"))).body.status, "active");
  const list = await call(master, "GET", "/zen/plugins/installed");
  assertEquals(list.body.results.map((p: any) => p.pluginId), [ID]);

  assertEquals((await call(master, "DELETE", path())).status < 300, true);
  assertEquals(db.rows._InstalledPlugin, []);
  assertEquals((await call(master, "POST", path("/enable"))).status, 404);
});

Deno.test("marketplace: another replica sees the change, and another app does not", async () => {
  const a = rig();
  const replica = rig(a.db), other = rig();
  await a.call(master, "POST", "/zen/plugins/install", { pluginId: ID });
  await a.call(master, "POST", path("/disable"));
  const seen = async (r: typeof a) =>
    (await r.call(master, "GET", "/zen/plugins/installed")).body.results.map((p: any) => p.status);
  assertEquals(await seen(replica), ["disabled"]);
  assertEquals(await seen(other), []);
  assertEquals((await other.call(master, "DELETE", path())).status, 404);
  assertEquals(await seen(a), ["disabled"]);
});

Deno.test("marketplace: bad input is a 400 and stores nothing", async () => {
  const { call, db } = rig();
  const bad = [
    undefined,
    [],
    {},
    { pluginId: 7 },
    { pluginId: { $ne: null } },
    { pluginId: "" },
    {
      pluginId: "a b",
    },
    { pluginId: ID, config: "x" },
    { pluginId: ID, config: [] },
  ];
  for (const b of bad) {
    const r = await call(master, "POST", "/zen/plugins/install", b);
    assertEquals(r.status, 400, JSON.stringify(b));
  }
  assertEquals(db.rows._InstalledPlugin ?? [], []);
});

Deno.test("marketplace: the catalog only lists pieces the engine has", async () => {
  const { call } = rig();
  const { body } = await call(master, "GET", "/zen/plugins/catalog");
  const src = new URL("../../src/", import.meta.url);
  assertEquals(body.results.length > 0 && FEATURE_CATALOG.length > 0, true);
  for (const p of body.results) {
    if (p.entryPoint) await Deno.stat(new URL(p.entryPoint, src));
  }
});
