/**
 * Starts what the tests talk to: Zenith from this repository with people who sign in (e2e/zenith.ts), and the
 * dashboard's server with the built front end. `npm run build` comes first. Needs ZENITH_TEST_MONGO, ENGINE_AUTH_BIN
 * and ZUTOOL_LIB_DIR.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createServer, request, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    url: string;
    /** Answers which credential each request from the dashboard to Zenith carried, by name. */
    witness: string;
    /** Zenith itself, to check from outside what the dashboard did. */
    zenith: string;
    appId: string;
    masterKey: string;
    password: string;
  }
}

const repo = fileURLToPath(new URL("../..", import.meta.url));

/** Runs a command until its output matches, and gives the match. */
function until(child: ChildProcess, pattern: RegExp, name: string): Promise<RegExpMatchArray> {
  return new Promise((done, fail) => {
    let text = "";
    const read = (chunk: Buffer) => {
      text += chunk;
      const match = text.match(pattern);
      if (match) done(match);
    };
    child.stdout!.on("data", read);
    child.stderr!.on("data", read);
    child.once("exit", (code) => fail(new Error(`${name} ended with ${code}:\n${text.slice(-3000)}`)));
  });
}

const listen = (server: Server): Promise<number> =>
  new Promise((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

/** Stands between the dashboard and Zenith, and notes the names of the credentials that go by, never their values. */
async function watch(target: string): Promise<{ server: Server; url: string }> {
  const kinds = ["x-parse-master-key", "zen-internal-token", "x-parse-session-token", "cookie"];
  const seen: { path: string; credentials: string[] }[] = [];
  const { hostname, port } = new URL(target);
  const server = createServer((req, res) => {
    if (req.url === "/__seen") return void res.end(JSON.stringify(seen.splice(0)));
    seen.push({ path: req.url!, credentials: kinds.filter((k) => k in req.headers) });
    // Always to Zenith: a path such as `//other` must not choose the host.
    const out = request({ hostname, port, path: req.url, method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode!, answer.headers);
      answer.pipe(res);
    });
    out.on("error", (e: NodeJS.ErrnoException) => {
      const line = `[between] ${req.method} ${req.url}: ${e.code} (reused connection: ${out.reusedSocket})`;
      console.error(line.replace(/[\r\n]/g, ""));
      res.destroy();
    });
    req.pipe(out);
  });
  return { url: `http://127.0.0.1:${await listen(server)}`, server };
}

/** engine-auth has to know the dashboard's address before either starts. */
async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise((done) => server.close(done));
  return port;
}

const stop = (child: ChildProcess) =>
  new Promise<void>((done) => {
    if (child.exitCode !== null) return done();
    child.once("exit", () => done());
    child.kill("SIGTERM");
  });

export default async function setup(project: TestProject) {
  const folder = await mkdtemp(join(tmpdir(), "zenith-dashboard-admin-e2e-"));
  const children: ChildProcess[] = [];
  let witness: Server | undefined;
  const teardown = async () => {
    witness?.closeAllConnections();
    witness?.close();
    for (const child of children.reverse()) await stop(child);
    await rm(folder, { recursive: true, force: true });
  };
  try {
    const port = await freePort();
    // A passkey belongs to a name, not to an address: `localhost`, not 127.0.0.1.
    const url = `http://localhost:${port}`;
    const engine = spawn("deno", [
      "run",
      "-A",
      "--unstable-kv",
      "--config",
      join(repo, "zenith-backend/deno.json"),
      join(repo, "zenith-dashboard-admin/e2e/zenith.ts"),
      url,
    ]);
    children.push(engine);
    const ready = JSON.parse((await until(engine, /^ready (\{.*\})$/m, "Zenith"))[1]!) as Record<string, string>;
    const between = await watch(ready.url!);
    witness = between.server;
    const config = join(folder, "dashboard.json");
    await writeFile(config, JSON.stringify({
      port,
      // Each test comes from an address of its own, as people do, so that they do not share Zenith's limits.
      trustProxy: true,
      cookieSessionSecret: crypto.randomUUID() + crypto.randomUUID(),
      apps: [
        {
          appId: ready.appId,
          serverURL: between.url,
          appName: "Lumen",
          appNameForURL: "lumen",
          production: true,
          captcha: { provider: "hcaptcha", siteKey: "10000000-ffff-ffff-ffff-000000000001" },
        },
        { appId: ready.appId, serverURL: between.url, appName: "Lumen test", appNameForURL: "test" },
      ],
    }));
    const dashboard = spawn("deno", [
      "run",
      "--allow-net",
      "--allow-read",
      "--allow-env",
      `--allow-write=${folder}`,
      "--config",
      join(repo, "zenith-dashboard-admin/server/deno.json"),
      join(repo, "zenith-dashboard-admin/server/main.ts"),
      "--config",
      config,
    ]);
    children.push(dashboard);
    await until(dashboard, /\[dashboard\] http:\S+\//, "The dashboard");
    // What either server says of a failure, beside the test that saw it.
    for (const child of children) child.stderr!.pipe(process.stderr, { end: false });
    project.provide("url", url);
    project.provide("witness", between.url);
    project.provide("zenith", ready.url!);
    project.provide("appId", ready.appId!);
    project.provide("masterKey", ready.masterKey!);
    project.provide("password", ready.password!);
  } catch (e) {
    await teardown();
    throw e;
  }
  return teardown;
}
