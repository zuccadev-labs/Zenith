/**
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 deno test -A --unstable-kv tests/integration/several-apps-mongo.test.ts
 *
 * Several apps in one process and one port, as two `ParseServer` on one Express app: `serveZenith` with `/prod` and
 * `/dev`, each with its database, keys and Cloud Code, and what neither may see of the other.
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join, toFileUrl } from "@std/path";
import { MongoClient } from "mongodb";
import { mountZenith, serveZenith, Zen, type ZenithConfig } from "../../src/mod.ts";
import { wsClient } from "./_ws.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const run = crypto.randomUUID().slice(0, 8);

const appConfig = (name: string): ZenithConfig => ({
  appId: `${name}_${run}`,
  masterKey: crypto.randomUUID() + crypto.randomUUID(),
  databaseURI: `${MONGO}/several_${name}_${run}?directConnection=true`,
  serverURL: `http://localhost:1409/${name}`,
  port: 1409,
  allowClientClassCreation: true,
  rateLimit: { store: "mongo" },
  features: { queue: true, mcp: true, multiTenant: true },
});

/** Requests of one app, with its master key. */
function client(base: string, path: string, config: ZenithConfig) {
  const headers = {
    "X-Parse-Application-Id": config.appId,
    "X-Parse-Master-Key": config.masterKey,
    "Content-Type": "application/json",
  };
  const call = async (method: string, route: string, body?: unknown) => {
    const r = await fetch(`${base}${path}${route}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null, headers: r.headers };
  };
  return {
    headers,
    call,
    fn: async (name: string, params = {}) =>
      (await call("POST", `/functions/${name}`, params)).body,
    rows: async (cls: string) => (await call("GET", `/classes/${cls}`)).body.results,
  };
}

async function until<T>(what: string, check: () => Promise<T | undefined | false>): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const found = await check();
    if (found) return found;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`not in 10 s: ${what}`);
}

Deno.test({
  name: "serveZenith: two apps under two paths share a port and nothing else",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const dir = await Deno.makeTempDir();
    const core = toFileUrl(join(Deno.cwd(), "src/mod.ts")).href;
    // Dev's Cloud Code is a module, as `cloud: "./cloud/main.js"` in Parse Server; prod's, a function.
    await Deno.writeTextFile(
      join(dir, "dev.ts"),
      `import type { ZenithCloudFunction } from ${JSON.stringify(core)};
export default ((Zen) => {
  Zen.Cloud.define("hello", () => "dev", { requireUser: false, mcp: { description: "dev" } } as any);
  Zen.Cloud.define("only_dev", () => 1, { requireUser: false, mcp: { description: "x" } } as any);
  Zen.Cloud.beforeSave("Thing", (r) => { r.object.by = "dev"; });
  Zen.Cloud.job("work", async () => { await Zen.DB.insert("Done", { by: "dev" }); });
  Zen.Cloud.job("dev_job", () => {});
  Zen.Cloud.schedule("nightly", { at: "03:30", job: "dev_job" });
  Zen.API.defineRoute({ method: "GET", path: "/custom/who", access: "public", handler: async () => Response.json({ who: "dev" }) });
  Zen.API.defineRoute({ method: "GET", path: "/custom/dev", access: "public", handler: async () => Response.json({ who: "dev" }) });
  Zen.Apps.define({ id: "shop", name: "Dev shop", functions: "shop_" } as any);
}) satisfies ZenithCloudFunction;
`,
    );
    const shared = `shared_${run}`;
    Zen.Cloud.define(shared, async () => {
      await Zen.DB.insert("Shared", { n: 1 }, { useMasterKey: true });
      return "both";
    });
    Zen.Cloud.define("hello", () => "shared");

    const heard: string[] = [];
    const prod = appConfig("prod"), dev = appConfig("dev");
    const zenith = await serveZenith([
      {
        path: "/prod",
        config: prod,
        cloud: (Zen) => {
          Zen.Cloud.define(
            "hello",
            () => "prod",
            { requireUser: false, mcp: { description: "prod" } } as never,
          );
          Zen.Cloud.define("chain", () => Zen.Cloud.run("hello"));
          Zen.Cloud.define("later", () => {
            setTimeout(
              () => void Zen.DB.insert("Later", { by: "prod" }, { useMasterKey: true }),
              50,
            );
          });
          Zen.Cloud.define("in_dev", async () => {
            await Zen.DB.insert("Thing", { from: "prod" }, {
              targetAppId: dev.appId,
              useMasterKey: true,
            });
          });
          Zen.Cloud.define("emit", () => Zen.Events.emit("thing.was.seen", {}));
          Zen.Events.on("thing.was.seen", (e) => void heard.push(`prod:${e.appId}`));
          Zen.Queue.registerWorker("mail", async () => {
            await Zen.DB.insert("Mailed", { by: "prod" });
          });
          Zen.Cloud.define("mail", async () => {
            await Zen.Queue.enqueue("mail", {});
          });
          Zen.Cloud.beforeSave("Thing", (r) => {
            (r.object as Record<string, unknown>).by = "prod";
          });
          Zen.Cloud.afterSave("Thing", async () => {
            await Zen.DB.insert("Trail", { by: "prod" }, { useMasterKey: true });
          });
          Zen.Cloud.job("work", async () => {
            await Zen.DB.insert("Done", { by: "prod" });
          });
          Zen.Cloud.beforeSubscribe("Thing", (r) => {
            heard.push("prod:subscribe");
            (r as { query?: { where?: unknown } }).query!.where = { kind: "a" };
          });
          Zen.Cloud.beforeWatch(() => {
            heard.push("prod:watch");
          });
          Zen.API.defineRoute({
            method: "GET",
            path: "/custom/who",
            access: "public",
            handler: () => Promise.resolve(Response.json({ who: "prod" })),
          });
          // A timer of the app itself, outside every request.
          setTimeout(() => void Zen.DB.insert("Timer", { by: "prod" }), 50);
        },
      },
      { path: "/dev", config: dev, cloud: join(dir, "dev.ts") },
    ], { port: 0, hostname: "127.0.0.1" });
    const port = (zenith.servers[0].addr as Deno.NetAddr).port;
    const base = `http://127.0.0.1:${port}`;
    const p = client(base, "/prod", prod), d = client(base, "/dev", dev);
    try {
      // What limits the requests is counted in the app's database, the one its address names.
      const mongo = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
      await fetch(`${base}/prod/classes/Thing`, {
        headers: { "X-Parse-Application-Id": prod.appId },
      }).then((r) => r.body?.cancel());
      assert(await mongo.db(`several_prod_${run}`).collection("_RateLimit").countDocuments() > 0);
      const databases = (await mongo.db().admin().listDatabases()).databases.map((d) => d.name);
      assertEquals(
        databases.includes(prod.appId),
        false,
        "nothing in a database of the appId's name",
      );
      await mongo.close();

      // The counters of the security alerts are there at 0: an increase needs something before the first event.
      const metrics = await fetch(`${base}/dev/metrics`, { headers: d.headers }).then((r) =>
        r.text()
      );
      assertStringIncludes(metrics, 'zenith_internal_token_total{outcome="rejected"} 0');
      assertStringIncludes(metrics, "zenith_master_key_usage_total ");

      // Same names, each its own; the shared one works in the app that calls it.
      assertEquals((await p.fn("hello")).result, "prod");
      assertEquals((await d.fn("hello")).result, "dev");
      assertEquals((await p.fn("chain")).result, "prod");
      assertEquals((await p.fn(shared)).result, "both");
      assertEquals([(await p.rows("Shared")).length, (await d.rows("Shared")).length], [1, 0]);
      assertEquals((await d.fn(shared)).result, "both");
      assertEquals([(await p.rows("Shared")).length, (await d.rows("Shared")).length], [1, 1]);

      // Another app's function is neither run nor listed anywhere.
      assertEquals((await d.fn("only_dev")).result, 1);
      assertEquals((await p.fn("only_dev")).code, 141);
      const names = async (c: typeof p) => (await c.call("GET", "/functions")).body.functions;
      assert(!(await names(p)).includes("only_dev"));
      assert((await names(d)).includes("only_dev") && !(await names(d)).includes("chain"));
      const code = (await p.call("GET", "/zen/cloud-code")).body;
      assertEquals(code.jobs.map((j: { name: string }) => j.name), ["work"]);
      assertEquals(code.schedules, []);
      assertEquals((await d.call("GET", "/zen/cloud-code")).body.schedules.length, 1);
      const specs = await Promise.all([p, d].map((c) => c.call("GET", "/openapi.json")));
      assertEquals(specs.map((s) => "/functions/only_dev" in s.body.paths), [false, true]);
      assertEquals(specs.map((s) => "/custom/dev" in s.body.paths), [false, true]);
      assertEquals(specs.map((s) => s.body.servers[0].url), [prod.serverURL, dev.serverURL]);
      const tools = async (c: typeof p) => {
        const r = await c.call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
        return r.body.result.tools.map((t: { name: string; description: string }) =>
          `${t.name}:${t.description}`
        ).sort();
      };
      assertEquals([await tools(p), await tools(d)], [["hello:prod"], ["hello:dev", "only_dev:x"]]);

      // Routes: the same path in both, and one of dev alone.
      assertEquals((await p.call("GET", "/custom/who")).body.who, "prod");
      assertEquals((await d.call("GET", "/custom/who")).body.who, "dev");
      assertEquals((await d.call("GET", "/custom/dev")).status, 200);
      assertEquals((await p.call("GET", "/custom/dev")).status, 404);

      // Data and triggers.
      await p.call("POST", "/classes/Thing", { n: 1 });
      await d.call("POST", "/classes/Thing", { n: 1 });
      await d.call("POST", "/classes/Thing", { n: 2 });
      assertEquals((await p.rows("Thing")).map((t: { by: string }) => t.by), ["prod"]);
      assertEquals((await d.rows("Thing")).map((t: { by: string }) => t.by), ["dev", "dev"]);
      await until("prod's afterSave", async () => (await p.rows("Trail")).length === 1);
      assertEquals((await d.rows("Trail")).length, 0);

      // Work outside a request: jobs, timers, the queue, events.
      await p.call("POST", "/jobs/work", {});
      await d.call("POST", "/jobs/work", {});
      assertEquals((await p.call("POST", "/jobs/dev_job", {})).body.code, 141);
      await p.fn("later");
      await p.fn("mail");
      await p.fn("emit");
      for (const [c, cls, by] of [[p, "Done", "prod"], [d, "Done", "dev"]] as const) {
        const done = await until(`${by}'s job`, async () => (await c.rows(cls))[0]);
        assertEquals([done.by, (await c.rows(cls)).length], [by, 1]);
      }
      for (const cls of ["Later", "Timer", "Mailed"]) {
        await until(cls, async () => (await p.rows(cls)).length === 1);
        assertEquals((await d.rows(cls)).length, 0, cls);
      }
      assert(heard.includes(`prod:${prod.appId}`));

      // Reaching the other app on purpose runs that app's triggers.
      await p.fn("in_dev");
      const written = (await d.rows("Thing")).find((t: { from?: string }) => t.from === "prod");
      assertEquals(written?.by, "dev");

      // Outside every app there is no "first" one to guess.
      assertThrows(() => Zen.DB.getAdapter(), Error, "serves several apps");
      await assertRejects(() => Zen.DB.insert("Thing", {}), Error, "serves several apps");
      assertEquals(Zen.Apps.get("shop"), undefined);

      // Keys: the other app's, on either path.
      const crossed = await fetch(`${base}/prod/classes/Thing`, { headers: d.headers });
      assertEquals([crossed.status, (await crossed.json()).code], [401, 212]);
      const mixed = await fetch(`${base}/prod/classes/Thing`, {
        headers: { ...p.headers, "X-Parse-Master-Key": dev.masterKey },
      });
      await mixed.body?.cancel();
      assert(!mixed.ok);

      // Paths.
      for (const path of ["/production/classes/Thing", "/", "/pro"]) {
        const r = await fetch(`${base}${path}`, { headers: p.headers });
        assertEquals([r.status, (await r.json()).code], [404, 101], path);
      }
      assertEquals(await (await fetch(`${base}/health`)).json(), { status: "ok", apps: 2 });
      const ready = await (await fetch(`${base}/ready`)).json();
      assertEquals([ready.status, Object.keys(ready.apps)], ["ready", [prod.appId, dev.appId]]);
      const preflight = await fetch(`${base}/prod/classes/Thing`, { method: "OPTIONS" });
      assertEquals(preflight.status, 204);
      assertEquals(preflight.headers.get("access-control-allow-origin"), "*");

      // A signed file URL opens as it is, and starts where we mounted the app, whatever the client says.
      const file = await fetch(`${base}/prod/files/a.txt`, {
        method: "POST",
        headers: { ...p.headers, "Content-Type": "text/plain", "X-Forwarded-Prefix": "/evil" },
        body: "hola",
      });
      const saved = await file.json();
      assertStringIncludes(saved.url, `${base}/prod/files/`);
      const signed = (await p.call("GET", `/zen/files/${saved.name}/url`)).body.url;
      assertEquals(await (await fetch(signed)).text(), "hola");
      const inDev = await fetch(signed.replace("/prod/", "/dev/"));
      await inDev.body?.cancel();
      assert(!inDev.ok, "a URL signed by one app does not open in the other");

      // MCP's OAuth metadata names the app's own address.
      await p.call("POST", "/tenants", { name: "Acme", tenantId: "acme" });
      const mcp = await fetch(`${base}/prod/t/acme/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      await mcp.body?.cancel();
      assertStringIncludes(
        mcp.headers.get("www-authenticate") ?? "",
        `${base}/prod/.well-known/oauth-protected-resource/t/acme/mcp`,
      );

      // LiveQuery and calls: WebSockets under the path, with the app's own triggers.
      const ws = `ws://127.0.0.1:${port}`;
      const socket = async (path: string, c: typeof p, id: string) => {
        const s = await wsClient(`${ws}${path}/livequery`, c.headers);
        s.send({ op: "connect", applicationId: id });
        await s.nextOf("connected");
        s.send({ op: "subscribe", requestId: 1, query: { className: "Thing", where: {} } });
        await s.nextOf("subscribed");
        return s;
      };
      const inProd = await socket("/prod", p, prod.appId);
      const inDevToo = await socket("/dev", d, dev.appId);
      assertEquals(heard.filter((h) => h === "prod:subscribe").length, 1);
      await p.call("POST", "/classes/Thing", { kind: "b" });
      await p.call("POST", "/classes/Thing", { kind: "a" });
      assertEquals((await inProd.nextOf("create")).object.kind, "a");
      assert(await inDevToo.silent(), "dev does not hear prod's objects");
      await inProd.close();
      await inDevToo.close();

      const call = await wsClient(`${ws}/prod/media/lobby`, p.headers);
      call.send({ type: "join" });
      await until("prod's beforeWatch", () => Promise.resolve(heard.includes("prod:watch")));
      await call.close();
    } finally {
      await zenith.stop();
      await Deno.remove(dir, { recursive: true });
      await dropDatabases("prod", "dev");
    }
  },
});

Deno.test({
  name: "mountZenith: an app inside another server, and one that fails leaves none running",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const config = appConfig("inside");
    await assertRejects(
      () =>
        mountZenith([{ path: "/a", config }, {
          path: "/b",
          config: appConfig("broken"),
          cloud: () => {
            throw new Error("no cloud today");
          },
        }]),
      Error,
      "no cloud today",
    );
    assertThrows(() => Zen.DB.getAdapter(), Error, "not initialized");

    const zenith = await mountZenith([{ path: "/api", config }]);
    const server = Deno.serve(
      { port: 0, hostname: "127.0.0.1", onListen: () => {} },
      (req, info) =>
        new URL(req.url).pathname === "/" ? new Response("home") : zenith.handler(req, info),
    );
    try {
      const base = `http://127.0.0.1:${server.addr.port}`;
      const c = client(base, "/api", config);
      assertEquals(await (await fetch(base)).text(), "home");
      assertEquals((await c.call("POST", "/classes/Thing", { n: 1 })).status, 201);
      // With a single app, code outside every request still finds it.
      assertEquals((await Zen.DB.find("Thing", {})).length, 1);
    } finally {
      await server.shutdown();
      await zenith.stop();
      await dropDatabases("inside", "broken");
    }
  },
});

async function dropDatabases(...names: string[]): Promise<void> {
  const mongo = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
  for (const { name } of (await mongo.db().admin().listDatabases()).databases) {
    if (names.some((n) => name === `several_${n}_${run}` || name === `${n}_${run}`)) {
      await mongo.db(name).dropDatabase();
    }
  }
  await mongo.close();
}
