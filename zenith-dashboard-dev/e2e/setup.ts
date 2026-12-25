/**
 * Starts what the tests talk to: Zenith from this repository with sample data, and the dashboard's server with the
 * built front end. `npm run build` comes first; ZENITH_TEST_MONGO says which MongoDB to use.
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
    /** Answers which kind of credential each request from the dashboard to Zenith carried. */
    witness: string;
    masterKey: string;
    withUsers: boolean;
    withSessions: boolean;
    withAssistant: boolean;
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

/** Stands between the dashboard and Zenith, and notes the names of the credentials that go by, never their values. */
async function watch(target: string): Promise<{ server: Server; url: string }> {
  const kinds = ["x-parse-master-key", "zen-internal-token", "x-parse-session-token"];
  const picture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGNgYPiPB41KY0MADjtjnVd5oCgAAAAASUVORK5CYII=", "base64");
  const seen: { path: string; credentials: string[] }[] = [];
  const { hostname, port } = new URL(target);
  const server = createServer((req, res) => {
    // An image on another server, for `mediaHosts`.
    if (req.url!.startsWith("/__media.png")) return void res.setHeader("content-type", "image/png").end(picture);
    // Another server's API, for a panel's button.
    if (req.url === "/__echo") {
      res.setHeader("access-control-allow-origin", "*").setHeader("access-control-allow-headers", "*");
      return void res.end(JSON.stringify({ called: req.method, cookie: !!req.headers.cookie }));
    }
    if (req.url === "/__seen") return void res.end(JSON.stringify(seen.splice(0)));
    seen.push({ path: req.url!, credentials: kinds.filter((k) => k in req.headers) });
    // Always to Zenith: a path such as `//other` must not choose the host.
    const out = request({ hostname, port, path: req.url, method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode!, answer.headers);
      answer.pipe(res);
    });
    out.on("error", () => res.destroy());
    req.pipe(out);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const stop = (child: ChildProcess) =>
  new Promise<void>((done) => {
    if (child.exitCode !== null) return done();
    child.once("exit", () => done());
    child.kill("SIGTERM");
  });

export default async function setup(project: TestProject) {
  const folder = await mkdtemp(join(tmpdir(), "zenith-dashboard-e2e-"));
  const children: ChildProcess[] = [];
  let witness: Server | undefined;
  const teardown = async () => {
    witness?.closeAllConnections();
    witness?.close();
    for (const child of children.reverse()) await stop(child);
    await rm(folder, { recursive: true, force: true });
  };
  try {
    const engine = spawn("deno", [
      "run",
      "-A",
      "--unstable-kv",
      "--config",
      join(repo, "zenith-backend/deno.json"),
      join(repo, "zenith-dashboard-dev/e2e/zenith.ts"),
    ]);
    children.push(engine);
    const ready = await until(engine, /^ready (\{.*\})$/m, "Zenith");
    const { url, appId, masterKey, readOnlyMasterKey, signingKey, users, sessions, assistant } = JSON.parse(ready[1]!) as Record<string, string> & { users: boolean; sessions: boolean; assistant: boolean };

    const between = await watch(url!);
    witness = between.server;
    const app = { appId, serverURL: url, masterKey, readOnlyMasterKey };
    // A module, so that a key can be a function.
    const config = join(folder, "dashboard.mjs");
    const written = JSON.stringify({
      port: 0,
      cookieSessionSecret: crypto.randomUUID() + crypto.randomUUID(),
      apps: [
        {
          ...app,
          serverURL: between.url,
          appName: "Shop",
          production: true,
          mediaHosts: [new URL(between.url).host],
          scripts: [
            { title: "Restock", classes: ["Product"], cloudCodeFunction: "restock", showConfirmationDialog: true },
            { title: "Set price", classes: ["Product"], cloudCodeFunction: "priceForm", executionBatchSize: 2 },
            {
              title: "Slow rule",
              classes: [{ name: "Product", fields: [{ name: "releasedAt", validator: "() => { const end = Date.now() + 4000; while (Date.now() < end); return true; }" }] }],
              cloudCodeFunction: "whichField",
            },
            {
              title: "Old release",
              classes: [{ name: "Product", fields: [{ name: "releasedAt", validator: "value => value < new Date('2026-06-01')" }] }],
              cloudCodeFunction: "whichField",
            },
          ],
          infoPanel: [{ title: "Product card", classes: ["Product"], cloudCodeFunction: "productCard", prefetchObjects: 2 }],
          captcha: { provider: "hcaptcha", siteKey: "10000000-ffff-ffff-ffff-000000000001" },
          // Another name than the one in `serverURL`: another server, for the browser and for the dashboard.
          actionHosts: [`localhost:${new URL(between.url).port}`],
        },
        // As when Zenith is on another machine: the dashboard signs a token per request.
        { appId, serverURL: url, internalTokenKey: signingKey, appName: "Shop test", appNameForURL: "test", agent: true, config: { className: "DashboardConfig", editors: ["dev"] }, primaryBackgroundColor: "#0a7d4b", secondaryBackgroundColor: "rgb(255, 165, 0)", columnPreference: { Product: [{ name: "price", filterSortToTop: true }] } },
      ],
      users: [
        { user: "dev", pass: "dev-password" },
        { user: "mate", pass: "mate-password" },
        { user: "viewer", pass: "viewer-password", readOnly: true },
      ],
    });
    await writeFile(
      config,
      `const config = ${written};
const key = config.apps[0].masterKey;
config.apps[0].masterKey = async () => key;
config.apps[0].masterKeyTtl = 60;
export default config;`,
    );
    const dashboard = spawn("deno", [
      "run",
      "--allow-net",
      "--allow-read",
      "--allow-env",
      `--allow-write=${folder}`,
      "--config",
      join(repo, "zenith-dashboard-dev/server/deno.json"),
      join(repo, "zenith-dashboard-dev/server/main.ts"),
      "--config",
      config,
    ]);
    children.push(dashboard);
    const listening = await until(dashboard, /\[dashboard\] (http:\S+)\//, "The dashboard");
    project.provide("url", listening[1]!);
    project.provide("witness", between.url);
    project.provide("masterKey", masterKey!);
    project.provide("withUsers", users);
    project.provide("withSessions", sessions);
    project.provide("withAssistant", assistant);
  } catch (e) {
    await teardown();
    throw e;
  }
  return teardown;
}
