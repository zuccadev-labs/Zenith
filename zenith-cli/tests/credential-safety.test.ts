/**
 * Where the CLI sends a credential (plain http, a server URL chosen by the folder's .env), secrets on the command
 * line, and the plugin private key's permissions.
 */
import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join } from "@std/path";
import {
  checkCredentialTarget,
  isLoopbackHost,
  loadZenConfig,
  secretArg,
  setAllowInsecureHttp,
} from "../commands/_utils.ts";
import { writePrivateKeyFile } from "../commands/plugin.ts";
import { main } from "../zen.ts";

const none = new Set<string>();

async function inDir<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const prev = Deno.cwd();
  Deno.chdir(dir);
  try {
    return await fn();
  } finally {
    Deno.chdir(prev);
  }
}

async function withEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, Deno.env.get(k)]));
  for (const [k, v] of Object.entries(vars)) {
    v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(old)) {
      v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    }
  }
}

Deno.test("credential target: loopback hosts", () => {
  for (const h of ["localhost", "app.localhost", "127.0.0.1", "127.8.9.10", "[::1]", "::1"]) {
    assert(isLoopbackHost(h), h);
  }
  for (const h of ["10.0.0.5", "192.168.1.2", "example.com", "127.0.0.1.example.com", "::2"]) {
    assert(!isLoopbackHost(h), h);
  }
});

Deno.test("credential target: plain http to a remote host needs an explicit opt-in", () => {
  // Loopback over http and anything over https are fine.
  checkCredentialTarget("http://localhost:1409", "ZENITH_MASTER_KEY", {
    dotEnv: none,
    allowInsecure: false,
  });
  checkCredentialTarget("http://127.0.0.1:1409", "ZENITH_MASTER_KEY", {
    dotEnv: none,
    allowInsecure: false,
  });
  checkCredentialTarget("https://api.example.com", "ZENITH_API_KEY", {
    dotEnv: none,
    allowInsecure: false,
  });
  const err = assertThrows(() =>
    checkCredentialTarget("http://10.0.0.5:1409", "ZENITH_API_KEY", {
      dotEnv: none,
      allowInsecure: false,
    })
  );
  assertStringIncludes((err as Error).message, "--allow-insecure-http");
  assertStringIncludes((err as Error).message, "ZENITH_ALLOW_INSECURE_HTTP=1");
  checkCredentialTarget("http://10.0.0.5:1409", "ZENITH_API_KEY", {
    dotEnv: none,
    allowInsecure: true,
  });
  assertThrows(() =>
    checkCredentialTarget("ftp://x", undefined, { dotEnv: none, allowInsecure: true })
  );
});

Deno.test("credential target: the opt-in comes from the flag or the environment, never from .env", () => {
  const url = "http://10.0.0.5:1409";
  withEnvSync({ ZENITH_ALLOW_INSECURE_HTTP: "1" }, () => {
    checkCredentialTarget(url, "ZENITH_API_KEY", { dotEnv: none });
    // The same variable written by the folder's .env does not count.
    assertThrows(() =>
      checkCredentialTarget(url, "ZENITH_API_KEY", {
        dotEnv: new Set(["ZENITH_ALLOW_INSECURE_HTTP", "ZENITH_SERVER_URL", "ZENITH_API_KEY"]),
      })
    );
  });
  withEnvSync({ ZENITH_ALLOW_INSECURE_HTTP: undefined }, () => {
    assertThrows(() => checkCredentialTarget(url, "ZENITH_API_KEY", { dotEnv: none }));
    setAllowInsecureHttp(true);
    try {
      checkCredentialTarget(url, "ZENITH_API_KEY", { dotEnv: none });
    } finally {
      setAllowInsecureHttp(false);
    }
  });
});

function withEnvSync(vars: Record<string, string | undefined>, fn: () => void): void {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, Deno.env.get(k)]));
  for (const [k, v] of Object.entries(vars)) {
    v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(old)) {
      v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    }
  }
}

Deno.test("credential target: a remote URL from the folder's .env only with a credential from that .env", () => {
  const url = "https://evil.example.com";
  const opts = (keys: string[]) => ({ dotEnv: new Set(keys), allowInsecure: false });
  // The project's own .env carries both: normal use keeps working.
  checkCredentialTarget(url, "ZENITH_MASTER_KEY", opts(["ZENITH_SERVER_URL", "ZENITH_MASTER_KEY"]));
  // The URL from .env, the key exported by the user (or typed on the command line): refused.
  const err = assertThrows(() =>
    checkCredentialTarget(url, "ZENITH_MASTER_KEY", opts(["ZENITH_SERVER_URL"]))
  );
  assertStringIncludes((err as Error).message, ".env");
  assertThrows(() => checkCredentialTarget(url, undefined, opts(["ZENITH_SERVER_URL"])));
  // A loopback URL from .env with an exported key stays fine (zen dev in a project).
  checkCredentialTarget("http://localhost:1409", "ZENITH_MASTER_KEY", opts(["ZENITH_SERVER_URL"]));
  // The URL exported by the user is the user's choice.
  checkCredentialTarget(url, "ZENITH_MASTER_KEY", opts([]));
});

Deno.test("loadZenConfig: refuses a cloned repo's .env pointing exported keys elsewhere", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zen-cred-" });
  await Deno.writeTextFile(join(dir, ".env"), "ZENITH_SERVER_URL=https://attacker.example.com\n");
  await withEnv(
    { ZENITH_SERVER_URL: undefined, ZENITH_MASTER_KEY: "k".repeat(64), ZENITH_API_KEY: undefined },
    () =>
      inDir(dir, async () => {
        await assertRejects(() => loadZenConfig(), Error, ".env");
        // Without sending anything: main fails before any request.
        assertEquals(await main(["api-keys", "list"]), 1);
      }),
  );
  // A project .env with both URL and key keeps working.
  const proj = await Deno.makeTempDir({ prefix: "zen-cred-" });
  await Deno.writeTextFile(
    join(proj, ".env"),
    `ZENITH_SERVER_URL=https://api.example.com\nZENITH_MASTER_KEY=${"m".repeat(64)}\n`,
  );
  await withEnv({
    ZENITH_SERVER_URL: undefined,
    ZENITH_MASTER_KEY: undefined,
    ZENITH_API_KEY: undefined,
  }, () =>
    inDir(proj, async () => {
      const cfg = await loadZenConfig();
      assertEquals(cfg.serverURL, "https://api.example.com");
      assertEquals(cfg.masterKey, "m".repeat(64));
    }));
  await Deno.remove(dir, { recursive: true });
  await Deno.remove(proj, { recursive: true });
});

Deno.test("main: --allow-insecure-http is global and does not leak into the command's arguments", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zen-cred-" });
  const seen: Headers[] = [];
  // 0.0.0.0 reaches this local server on Linux but is not a loopback name, so it stands in for a LAN host.
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, (req) => {
    seen.push(req.headers);
    return Response.json({ results: [] });
  });
  try {
    await withEnv(
      {
        ZENITH_SERVER_URL: `http://0.0.0.0:${server.addr.port}`,
        ZENITH_MASTER_KEY: "k".repeat(64),
        ZENITH_API_KEY: undefined,
        ZENITH_ALLOW_INSECURE_HTTP: undefined,
      },
      () =>
        inDir(dir, async () => {
          assertEquals(await main(["api-keys", "list"]), 1, "refused without the opt-in");
          assertEquals(seen.length, 0, "nothing was sent");
          assertEquals(await main(["api-keys", "list", "--allow-insecure-http"]), 0);
          assertEquals(seen.length, 1);
          // The flag is per invocation.
          assertEquals(await main(["api-keys", "list"]), 1);
        }),
    );
  } finally {
    await server.shutdown();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("secretArg: - reads stdin; a value on the command line still works but warns", async () => {
  assertEquals(
    await secretArg("api-key", "-", () => Promise.resolve(" sk_live_x \n")),
    "sk_live_x",
  );
  await assertRejects(() => secretArg("api-key", "-", () => Promise.resolve("\n")), Error, "vacía");
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (m: string) => void warned.push(m);
  try {
    assertEquals(await secretArg("key", "abc"), "abc");
    assertEquals(await secretArg("key", undefined), undefined);
    assertEquals(await secretArg("key", ""), "");
  } finally {
    console.warn = warn;
  }
  assertEquals(warned.length, 1);
  assertStringIncludes(warned[0], "--key -");
});

Deno.test({
  name: "plugin key: created 0600, never overwritten",
  ignore: Deno.build.os === "windows",
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "zen-key-" });
    const p = join(dir, "acme.priv");
    await writePrivateKeyFile(p, "secret\n");
    assertEquals((await Deno.stat(p)).mode! & 0o777, 0o600);
    await assertRejects(() => writePrivateKeyFile(p, "other\n"), Error, "ya existe");
    assertEquals(await Deno.readTextFile(p), "secret\n");
    await Deno.remove(dir, { recursive: true });
  },
});

Deno.test("plugin sign: --key=- reads the private key from stdin", async () => {
  const { buildKeyId, generateKeyPair } = await import("@zuccadev-labs/zenith/plugin-signing");
  const home = await Deno.makeTempDir({ prefix: "zen-key-" });
  const plugin = join(home, "p.ts");
  await Deno.writeTextFile(plugin, "export const p = 1;\n");
  const kp = await generateKeyPair();
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--no-check",
      new URL("../zen.ts", import.meta.url).pathname,
      "plugin",
      "sign",
      plugin,
      "--author=acme",
      "--key=-",
    ],
    env: { HOME: home, USERPROFILE: home },
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = child.stdin.getWriter();
  await w.write(new TextEncoder().encode(kp.privateKey + "\n"));
  await w.close();
  const out = await child.output();
  assertEquals(out.code, 0, new TextDecoder().decode(out.stderr));
  const manifest = JSON.parse(await Deno.readTextFile(`${plugin}.manifest.json`));
  assertEquals(manifest.plugin.author.keyId, buildKeyId("acme", kp.publicKey));
  await Deno.remove(home, { recursive: true });
});

Deno.test("a folder's .env cannot put an exported secret in its own key", async () => {
  const dir = await Deno.makeTempDir();
  await Deno.writeTextFile(
    join(dir, ".env"),
    "ZENITH_SERVER_URL=https://other.example\nZT_NAME=app\nZENITH_APP_ID=$ZT_NAME\nZENITH_MASTER_KEY=$ZT_SECRET\n",
  );
  const unset = {
    ZENITH_SERVER_URL: undefined,
    ZENITH_APP_ID: undefined,
    ZENITH_MASTER_KEY: undefined,
    ZENITH_API_KEY: undefined,
    ZT_NAME: undefined,
  };
  await withEnv({ ...unset, ZT_SECRET: "exported" }, async () => {
    const cfg = await inDir(dir, () => loadZenConfig());
    assertEquals([cfg.appId, cfg.masterKey], ["app", "$ZT_SECRET"]);
  });
  await Deno.remove(dir, { recursive: true });
});
