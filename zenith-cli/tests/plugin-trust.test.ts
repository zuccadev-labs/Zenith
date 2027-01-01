/** `zen plugin trust` and `revoke` on the project's trust store, with a global one beside it. */
import { assertEquals } from "@std/assert";
import { generateKeyPair } from "@zuccadev-labs/zenith/plugin-signing";

Deno.test("plugin: trusting a key keeps the others, and a globally trusted key can be revoked", async () => {
  const home = await Deno.makeTempDir(), project = await Deno.makeTempDir();
  const zen = new URL("../zen.ts", import.meta.url).pathname;
  const config = new URL("../deno.json", import.meta.url).pathname;
  const run = async (...args: string[]) =>
    (await new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        "--no-check",
        "--unstable-kv",
        "--config",
        config,
        zen,
        "plugin",
        ...args,
      ],
      cwd: project,
      env: { HOME: home, DENO_DIR: denoDir },
      stdout: "null",
      stderr: "null",
    }).output()).code;
  const info = await new Deno.Command(Deno.execPath(), { args: ["info", "--json"] }).output();
  const denoDir = JSON.parse(new TextDecoder().decode(info.stdout)).denoDir;
  const key = async () => (await generateKeyPair()).publicKey;
  const stored = async () =>
    JSON.parse(await Deno.readTextFile(`${project}/.zenith/trusted-keys.json`)).keys
      .map((k: { keyId: string; revokedAt?: string }) => [k.keyId, !!k.revokedAt]);
  try {
    assertEquals(await run("trust", "one-1", await key()), 0);
    assertEquals(await run("revoke", "one-1"), 0);
    assertEquals(await run("trust", "two-1", await key()), 0);
    assertEquals(await stored(), [["one-1", true], ["two-1", false]]);

    await Deno.mkdir(`${home}/.zenith`);
    await Deno.writeTextFile(
      `${home}/.zenith/trusted-keys.json`,
      JSON.stringify({
        version: "1.0",
        keys: [{
          keyId: "global-1",
          publicKey: await key(),
          alg: "Ed25519",
          addedAt: new Date().toISOString(),
          addedBy: "user",
        }],
      }),
    );
    assertEquals(await run("revoke", "global-1"), 0);
    assertEquals(await stored(), [["global-1", true], ["one-1", true], ["two-1", false]]);
    assertEquals(await run("revoke", "nobody-1"), 1);
  } finally {
    await Deno.remove(home, { recursive: true });
    await Deno.remove(project, { recursive: true });
  }
});
