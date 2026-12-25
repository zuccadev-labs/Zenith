/**
 * `GET /zen/cloud-code` and the source of cloud/: what is registered, who may call it, and only the files of the
 * project, whatever `path` asks for.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/cloud-code-listing-mongo.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";
import { cloudCodeListingRoutes } from "../../src/traits/cloud/cloud-code-listing.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
// deno-lint-ignore no-explicit-any
type Any = any;

const project = async () => {
  const dir = await Deno.makeTempDir({ prefix: "cloud-listing-" });
  await Deno.mkdir(`${dir}/cloud/lib`, { recursive: true });
  await Deno.mkdir(`${dir}/cloud/node_modules/x`, { recursive: true });
  await Deno.mkdir(`${dir}/other/cloud`, { recursive: true });
  const files: Record<string, string> = {
    "cloud/main.ts": "export {};\n",
    "cloud/lib/util.ts": "export const n = 1;\n",
    "cloud/.hidden.ts": "secret",
    "cloud/keys.json": "secret",
    "cloud/.env": "secret",
    "cloud/node_modules/x/index.js": "secret",
    "cloud/big.ts": "x".repeat(1024 * 1024 + 1),
    "secret.ts": "secret",
    "other/cloud/main.ts": "export const other = 1;\n",
  };
  for (const [name, text] of Object.entries(files)) {
    await Deno.writeTextFile(`${dir}/${name}`, text);
  }
  await Deno.symlink(`${dir}/secret.ts`, `${dir}/cloud/link.ts`);
  await Deno.symlink(dir, `${dir}/cloud/up`);
  return dir;
};

Deno.test("cloud code source: only the project's files, by the exact path of the list", async () => {
  const dir = await project();
  try {
    let options = {
      enabled: true,
      compiled: false,
      paths: [`${dir}/cloud/main.ts`, `${dir}/other/cloud`],
    };
    const routes = cloudCodeListingRoutes(() => options);
    const get = async (path: string) => {
      const route = routes.find((r) => r.path === path.split("?")[0])!;
      const r = await route.handler(new Request(`http://x${path}`));
      return { status: r.status, body: await r.json() as Any };
    };
    const read = (path: string) => get(`/zen/cloud-code/file?path=${encodeURIComponent(path)}`);
    assertEquals(
      (await get("/zen/cloud-code/files")).body.results.map((f: Any) => f.path),
      ["cloud-2/main.ts", "cloud/big.ts", "cloud/lib/util.ts", "cloud/main.ts"],
    );
    assertEquals((await read("cloud/lib/util.ts")).body, {
      path: "cloud/lib/util.ts",
      size: 20,
      content: "export const n = 1;\n",
    });
    assertEquals((await read("cloud-2/main.ts")).body.content, "export const other = 1;\n");
    assertEquals((await read("cloud/big.ts")).status, 400);
    for (
      const path of [
        "",
        "cloud",
        "main.ts",
        "cloud/../secret.ts",
        "../secret.ts",
        `${dir}/secret.ts`,
        "/etc/passwd",
        "cloud/link.ts",
        "cloud/up/secret.ts",
        "cloud/.hidden.ts",
        "cloud/.env",
        "cloud/keys.json",
        "cloud/node_modules/x/index.js",
        "cloud/./main.ts",
        "cloud//main.ts",
        "cloud/%2e%2e/secret.ts",
        "cloud\\..\\secret.ts",
        "cloud/main.ts\0",
      ]
    ) {
      const r = await read(path);
      assertEquals([r.status, r.body.content], [404, undefined], JSON.stringify(path));
    }

    const state = async (o: Partial<typeof options>) => {
      const before = options;
      options = { ...options, ...o };
      const files = await get("/zen/cloud-code/files");
      const { source } = (await get("/zen/cloud-code")).body;
      options = before;
      assertEquals([files.status, files.body.code], [403, 119]);
      assertEquals(source.available, false);
      return source.reason;
    };
    assertEquals(await state({ enabled: false }), "disabled");
    assertEquals(await state({ compiled: true }), "compiled");
    assertEquals(await state({ paths: [`${dir}/nowhere`] }), "not-found");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test({
  name:
    "GET /zen/cloud-code: functions with their access, triggers, jobs and schedules; master only",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const dir = await project();
    const appId = `ccl${Date.now()}`;
    const [masterKey, readOnlyMasterKey] = [crypto.randomUUID(), crypto.randomUUID()];
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    Zen.Cloud.define("ccl_open", () => 1, { public: true });
    Zen.Cloud.define("ccl_plain", () => 1);
    Zen.Cloud.define("ccl_staff", () => 1, {
      requireAnyUserRoles: ["staff"],
      fields: { id: { type: "String", required: true }, note: {} },
    });
    Zen.Cloud.beforeSave("CclThing", () => {});
    Zen.Cloud.job("ccl_job", () => {});
    Zen.Cloud.schedule("ccl_nightly", {
      job: "ccl_job",
      cron: "0 3 * * *",
      params: { token: "t" },
    });
    try {
      const { handler } = await createZenithApp({
        appId,
        masterKey,
        readOnlyMasterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        cloudCodePath: `${dir}/cloud/main.ts`,
        cloudCodeSource: true,
      } as Any);
      const get = async (path: string, key?: string) => {
        const req = new Request(`http://zenith.test${path}`, {
          headers: {
            "X-Parse-Application-Id": appId,
            ...(key ? { "X-Parse-Master-Key": key } : {}),
          },
        });
        (req as Any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json() as Any };
      };
      const { body } = await get("/zen/cloud-code", masterKey);
      const mine = (rows: Any[]) =>
        rows.filter((r) => JSON.stringify(r).toLowerCase().includes("ccl"));
      assertEquals(mine(body.functions), [
        { name: "ccl_open", access: "public", params: [] },
        { name: "ccl_plain", access: "master", params: [] },
        {
          name: "ccl_staff",
          access: "user",
          roles: ["staff"],
          params: [{ name: "id", type: "String", required: true }, {
            name: "note",
            required: false,
          }],
        },
      ]);
      assertEquals(mine(body.triggers), [{ type: "beforeSave", className: "CclThing" }]);
      assertEquals(mine(body.jobs), [{ name: "ccl_job" }]);
      assertEquals(mine(body.schedules), [
        { name: "ccl_nightly", job: "ccl_job", cron: "0 3 * * *" },
      ]);
      assertEquals(body.source, { available: true });
      const file = "/zen/cloud-code/file?path=cloud/main.ts";
      assertEquals((await get(file, masterKey)).body.content, "export {};\n");
      // Read-only access sees what there is, not the code.
      assertEquals((await get("/zen/cloud-code", readOnlyMasterKey)).status, 200);
      for (const p of ["/zen/cloud-code/files", file]) {
        assertEquals((await get(p, readOnlyMasterKey)).body.code, 119, p);
      }
      for (const p of ["/zen/cloud-code", "/zen/cloud-code/files", file]) {
        const r = await get(p);
        assert(r.status === 401 || r.status === 403, `${p} ${r.status}`);
      }
    } finally {
      await dropApp(client, appId);
      await client.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
