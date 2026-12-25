/**
 * What Cloud Code registers, in a project made with `zen init` and compiled with `zen compile`: there it runs before the
 * engine. The binary runs in production mode from a folder with nothing else in it. Needs ZENITH_TEST_MONGO.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "@std/assert";
import { fromFileUrl } from "@std/path";
import { MongoClient } from "mongodb";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const CLI = new URL("../../../zenith-cli/", import.meta.url);

const CLOUD = `
import { Zen } from "@zuccadev-labs/zenith";

Zen.Queue.registerWorker("report", async ({ n }: { n: number }) => {
  await Zen.DB.insert("Done", { by: "worker", n });
});
Zen.Automation.registerAction("mark", async (params: { n: number }, run) => {
  await Zen.DB.insert("Done", { by: "action", n: params.n, on: run.event });
});
await Zen.Workflows.define("nightly", {
  trigger: { type: "schedule", schedule: "0 3 * * *" },
  actions: [{ type: "cloud-function", config: { function: "night" } }],
});
Zen.Agents.registerAgent({
  id: "linked", name: "Linked", description: "", systemPrompt: "", isBuiltin: false, tools: [],
});
Zen.Cloud.define("night", async () => {
  const n = await Zen.Cache.wrap("n", () => Promise.resolve(3));
  await Zen.DB.insert("Done", { by: "workflow", n });
  return n;
}, { requireMaster: true });
Zen.Cloud.define("start", async () => {
  await Zen.Queue.enqueue("report", { n: 1 });
}, { requireMaster: true });
`;

async function run(args: string[], cwd: string, env: Record<string, string> = {}) {
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--unstable-kv",
      "--config",
      fromFileUrl(new URL("deno.json", CLI)),
      fromFileUrl(new URL("zen.ts", CLI)),
      ...args,
    ],
    cwd,
    env,
    stdout: "piped",
    stderr: "piped",
  }).output();
  const text = new TextDecoder();
  assert(
    out.success,
    `zen ${args[0]}: ${text.decode(out.stdout)}${text.decode(out.stderr)}`.slice(-3000),
  );
}

Deno.test({
  name: "zen compile: workers, actions, workflows and agents of Cloud Code work in the binary",
  ignore: !MONGO || Deno.build.os === "windows",
  fn: async () => {
    const dir = await Deno.makeTempDir();
    const appId = `compiled${Date.now()}`;
    const master = crypto.randomUUID() + crypto.randomUUID();
    const listener = Deno.listen({ hostname: "127.0.0.1", port: 0 });
    const { port } = listener.addr as Deno.NetAddr;
    listener.close();
    let app: Deno.ChildProcess | undefined;
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      await run(["init", "project"], dir, { ZENITH_ENGINE: "local" });
      const config = `${dir}/project/zen.config.ts`;
      const text = await Deno.readTextFile(config);
      assert(text.includes("features: {}"));
      await Deno.writeTextFile(
        config,
        text.replace("features: {}", "features: { workflow: true }"),
      );
      await Deno.writeTextFile(`${dir}/project/cloud/main.ts`, CLOUD);
      await run(["compile", "--output", `${dir}/app`], `${dir}/project`);
      await Deno.mkdir(`${dir}/elsewhere`);
      app = new Deno.Command(`${dir}/app`, {
        args: ["--mode=production"],
        cwd: `${dir}/elsewhere`,
        env: {
          ZENITH_APP_ID: appId,
          ZENITH_MASTER_KEY: master,
          ZENITH_MASTER_KEY_HTTP: "on",
          ZENITH_DATABASE_URI: `${MONGO}/?directConnection=true`,
          ZENITH_PORT: String(port),
          ZENITH_HOSTNAME: "127.0.0.1",
        },
        stdout: "null",
        stderr: "null",
      }).spawn();
      const call = async (method: string, path: string, body?: unknown): Promise<any> => {
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Master-Key": master,
            "Content-Type": "application/json",
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const json = await res.json();
        assert(res.ok, `${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
        return json;
      };
      const until = async <T>(what: string, ask: () => Promise<T | undefined | null | false>) => {
        for (let i = 0; i < 150; i++) {
          const v = await ask();
          if (v) return v;
          await new Promise((r) => setTimeout(r, 200));
        }
        throw new Error(`not seen in 30 s: ${what}`);
      };
      await until(
        "the server",
        () => fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.json(), () => null),
      );

      const { results } = await call("GET", "/workflows");
      assertEquals(results.map((w: any) => [w.name, w.enabled]), [["nightly", true]]);
      assert(JSON.stringify(await call("GET", "/zen/agents")).includes('"linked"'));

      await call("POST", "/zen/automation/rules", {
        name: "mark",
        isActive: true,
        trigger: { event: "Order.created" },
        actions: [{ type: "mark", params: { n: 2 } }],
      });
      await call("POST", "/functions/start", {});
      await call("POST", "/classes/Order", { total: 5 });
      await call("POST", "/workflows/nightly/execute", {});
      const done = await until("the three", async () => {
        const rows = await client.db(appId).collection("Done").find().toArray();
        return rows.length >= 3 && rows;
      });
      assertEquals(done.map((d) => [d.by, d.n, d.on ?? null]).sort(), [
        ["action", 2, "Order.created"],
        ["worker", 1, null],
        ["workflow", 3, null],
      ]);
    } finally {
      if (app) {
        app.kill("SIGKILL");
        await app.status;
      }
      await client.db(appId).dropDatabase().catch(() => {});
      await client.close();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
