/**
 * Starts what the tests talk to: Zenith from this repository with sample data, and the dashboard's server with the
 * built front end. `npm run build` comes first; ZENITH_TEST_MONGO says which MongoDB to use.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    url: string;
    masterKey: string;
    withUsers: boolean;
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

const stop = (child: ChildProcess) =>
  new Promise<void>((done) => {
    if (child.exitCode !== null) return done();
    child.once("exit", () => done());
    child.kill("SIGTERM");
  });

export default async function setup(project: TestProject) {
  const folder = await mkdtemp(join(tmpdir(), "zenith-dashboard-e2e-"));
  const children: ChildProcess[] = [];
  const teardown = async () => {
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
    const { url, appId, masterKey, readOnlyMasterKey, users } = JSON.parse(ready[1]!) as Record<string, string> & { users: boolean };

    const app = { appId, serverURL: url, masterKey, readOnlyMasterKey };
    const config = join(folder, "dashboard.json");
    await writeFile(config, JSON.stringify({
      port: 0,
      cookieSessionSecret: crypto.randomUUID() + crypto.randomUUID(),
      apps: [
        { ...app, appName: "Shop", production: true },
        { ...app, appName: "Shop test", appNameForURL: "test" },
      ],
      users: [
        { user: "dev", pass: "dev-password" },
        { user: "viewer", pass: "viewer-password", readOnly: true },
      ],
    }));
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
    project.provide("masterKey", masterKey!);
    project.provide("withUsers", users);
  } catch (e) {
    await teardown();
    throw e;
  }
  return teardown;
}
