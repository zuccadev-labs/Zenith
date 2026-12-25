/** The `runner` piece: what POST /shell/exec may run, and the limits of both routes. */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { ZenShell } from "../../src/core/cloud.ts";
import { RunnerTrait } from "../../src/traits/runner/runner.trait.ts";
import { ShellApiTrait } from "../../src/traits/runner/shell.trait.ts";
import { anon, master, routerFor, user } from "./_route_harness.ts";

// deno-lint-ignore no-explicit-any
const shellTrait = () => (ShellApiTrait as any).create({ traits: {} });
// deno-lint-ignore no-explicit-any
const runnerTrait = () => (RunnerTrait as any).create({ traits: {} });

async function rig() {
  const root = await Deno.realPath(await Deno.makeTempDir());
  await Deno.writeTextFile(`${root}/a.log`, "one\ntwo\nthree\n");
  await Deno.symlink("/etc", `${root}/link`);
  const trait = shellTrait();
  await trait.shell.configure({ roots: [root] });
  const run = (command: string, timeout?: number) => trait.shell.execute(command, { timeout });
  return { root, trait, run };
}

Deno.test("shell: the commands of the list work, with the options each one takes", async () => {
  const { root, run } = await rig();
  assertEquals((await run(`cat ${root}/a.log`)).output, "one\ntwo\nthree\n");
  assertEquals((await run(`head -1 ${root}/a.log`)).output, "one\n");
  assertEquals((await run(`tail -n 1 ${root}/a.log`)).output, "three\n");
  assertEquals((await run(`grep -c t ${root}/a.log`)).output, "2\n");
  assertStringIncludes((await run(`grep -rn two ${root}`)).output, "2:two");
  assertStringIncludes((await run(`ls -la ${root}`)).output, "a.log");
  assertEquals((await run("echo hi there")).output, "hi there\n");
  assertEquals((await run("uname -s")).exitCode, 0);
  assertEquals((await run("date -u +%Y")).exitCode, 0);
});

Deno.test("shell: other programs and options outside the list are refused", async () => {
  const { root, trait, run } = await rig();
  for (
    const command of [
      "env",
      "env id",
      "/usr/bin/env id",
      "sh",
      "constructor",
      `tail -f ${root}/a.log`,
      `tail --follow ${root}/a.log`,
      `grep -f ${root}/a.log x ${root}/a.log`,
      `grep x --file=${root}/a.log ${root}/a.log`,
      `wc --files0-from=${root}/a.log`,
      `du --files0-from=${root}/a.log`,
      `date -f ${root}/a.log`,
      "date -s 2020-01-01",
      "date 010100002020",
      "hostname other",
      `file -C -m ${root}/a.log`,
      "free -s 1",
      "ps e",
      "ps auxe",
      "which --help",
    ]
  ) {
    const r = await run(command);
    assertEquals([r.allowed, r.exitCode], [false, 126], command);
    assertEquals(await trait.shell.isAllowed(command), false, command);
  }
});

Deno.test("shell: files are read only under shell.roots, links included", async () => {
  const { root, run } = await rig();
  for (
    const path of ["/etc/hostname", "/proc/self/environ", `${root}/../`, `${root}/link/hostname`]
  ) {
    assertEquals((await run(`cat ${path}`)).allowed, false, path);
  }
  const bare = shellTrait().shell;
  const refused = await bare.execute(`cat ${root}/a.log`);
  assertEquals(refused.allowed, false);
  assertStringIncludes(refused.output, "shell.roots");
  for (const bad of ["/", "/proc", "relative", `${root}/a.log`, `${root}/missing`]) {
    await assertRejects(() => bare.configure({ roots: [bad] }), Error, "shell.roots");
  }
});

Deno.test("shell: the deadline stops the command, and the output has a limit", async () => {
  const { root, run } = await rig();
  // A named pipe nobody writes to: reading it never ends.
  await new Deno.Command("mkfifo", { args: [`${root}/pipe`] }).output();
  const slow = await run(`cat ${root}/pipe`, 200);
  assertEquals([slow.exitCode, slow.timedOut], [124, true]);
  assert(slow.durationMs < 5000, `${slow.durationMs} ms`);

  await Deno.writeFile(`${root}/big`, new Uint8Array(3 * 1024 * 1024).fill(97));
  const big = await run(`cat ${root}/big`);
  assertEquals([big.output.length, big.truncated], [1024 * 1024, true]);
});

Deno.test("shell: the route is for the master key and answers 400 to a bad request", async () => {
  const { trait } = await rig();
  const call = routerFor(trait["shell-routes"]);
  assertEquals((await call(anon, "POST", "/shell/exec", { command: "id" })).status, 401);
  assertEquals((await call(user("u1"), "POST", "/shell/exec", { command: "id" })).status, 403);
  assertEquals((await call(master, "POST", "/shell/exec", { command: "id" })).status, 200);
  assertEquals((await call(master, "POST", "/shell/exec", { command: "env" })).status, 403);
  assertEquals((await call(master, "POST", "/shell/exec", { command: 7 })).status, 400);
  assertEquals(
    (await call(master, "POST", "/shell/exec", { command: "id", timeout: 1e9 })).status,
    400,
  );
});

Deno.test("Zen.Shell: runs only what allowedShellCommands lists; an empty list is none", async () => {
  const before = ZenShell._allowedCommands;
  try {
    ZenShell._allowedCommands = null;
    ZenShell.allowCommands(["true"]);
    ZenShell.allowCommands([]);
    assertEquals((await ZenShell.exec("true")).code, 0);
    await assertRejects(() => ZenShell.exec("id"), Error, "allowlist");
    ZenShell.setAllowedCommands([]);
    await assertRejects(() => ZenShell.exec("true"), Error, "allowlist");
  } finally {
    ZenShell._allowedCommands = before;
  }
});

Deno.test("runner: output, errors, permissions, deadline and memory limit", async () => {
  const { runner } = runnerTrait();
  const run = async (code: string, options?: Record<string, number>) => {
    const { output, error } = await runner.runScript(code, options);
    return [output, error ?? null];
  };
  Deno.env.set("RUNNER_SECRET", "s3cret");
  assertEquals(await run("const a: number = 2; self.postMessage(a + 1)"), ["3", null]);
  assertEquals(await run("console.log('noise'); 1"), ["", null]);
  assertEquals(await run("throw new Error('boom')"), ["", "boom"]);
  assertEquals(await run("setTimeout(() => { throw new Error('later') }, 5)"), [
    "",
    "Uncaught Error: later",
  ]);
  assertEquals((await run("const = 3"))[0], "");
  for (
    const forbidden of [
      "Deno.readTextFileSync('/etc/hostname')",
      "Deno.env.toObject()",
      "await fetch('http://127.0.0.1:9999')",
      "new Deno.Command('/usr/bin/id').outputSync()",
    ]
  ) {
    assertEquals(
      await run(`try { ${forbidden}; postMessage("ran") } catch (e) { postMessage(e.name) }`),
      ["NotCapable", null],
      forbidden,
    );
  }
  assertEquals(await run("while (true);", { timeout: 1000 }), ["", "timeout"]);
  const limited = ["", "memory limit exceeded (32 MB)"];
  assertEquals(
    await run("const a = []; while (true) a.push(new Array(1000).fill(0).map((_, i) => ({ i })))", {
      memoryMb: 32,
    }),
    limited,
  );
  if (Deno.build.os === "linux") {
    assertEquals(
      await run("const a = []; while (true) a.push(new Uint8Array(8 << 20).fill(1))", {
        memoryMb: 32,
      }),
      limited,
    );
  }
  assertEquals(runner.listActive(), []);
});

Deno.test("runner: a run can be cancelled; the route checks its limits and the caller", async () => {
  const trait = runnerTrait();
  const slow = trait.runner.runScript("while (true);");
  await new Promise((r) => setTimeout(r, 200));
  const [id] = trait.runner.listActive();
  assertEquals(trait.runner.cancelRun(id), { cancelled: true });
  assertEquals((await slow).error, "cancelled");
  assertEquals(trait.runner.cancelRun(id), { cancelled: false });

  const call = routerFor(trait["runner-routes"]);
  const post = (ctx: typeof anon, body: unknown) => call(ctx, "POST", "/runner/execute", body);
  assertEquals((await post(user("u1"), { code: "1" })).status, 403);
  assertEquals((await post(master, { code: "postMessage(1)", memoryMb: 64 })).body.output, "1");
  const failed = await post(master, { code: "throw new Error('x')" });
  assertEquals([failed.status, failed.body.code], [500, 141]);
  assertStringIncludes(failed.body.error, "x");
  for (const bad of [{}, { code: "1", memoryMb: 1e6 }, { code: "1", timeout: 0 }]) {
    assertEquals((await post(master, bad)).status, 400);
  }
  trait.runner.configure({ deno: "/nonexistent/deno" });
  assertEquals((await post(master, { code: "1" })).status, 501);
});
