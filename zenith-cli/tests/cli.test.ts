/**
 * The zen CLI: its command table (barrits), each command against a fake server, `zen init`, and
 * — with ZENITH_TEST_MONGO — a generated project served by `zen dev` end to end.
 */
import {
  assert,
  assertEquals,
  assertMatch,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import { join } from "@std/path";
import { exists } from "@std/fs";
import { COMMANDS, commandTable, helpText } from "../commands/registry.ts";
import {
  ENGINE_JSR,
  ENGINE_VERSION,
  main,
  readCloudCode,
  runDevCommand,
  VERSION,
  writeEntry,
} from "../zen.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const tmp = () => Deno.makeTempDir({ prefix: "zen-cli-" });

async function inDir<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const prev = Deno.cwd();
  Deno.chdir(dir);
  try {
    return await fn();
  } finally {
    Deno.chdir(prev);
  }
}

Deno.test("registry: one barrits trait per command, aliases, generated help", () => {
  const table = commandTable();
  const names = new Set([...table.values()].map((c) => c.name));
  assertEquals(names.size, COMMANDS.length, "every trait gives one command");
  for (
    const n of [
      "init",
      "dev",
      "compile",
      "plugins-lock",
      "api-keys",
      "tenants",
      "licenses",
      "fields",
      "agent",
      "generate",
      "parse",
      "plugin",
      "mtls-gen-dev",
    ]
  ) assert(table.has(n), n);
  assertEquals(table.get("plugins:lock")?.name, "plugins-lock");
  assertEquals(table.get("mtls:gen-dev")?.name, "mtls-gen-dev");
  const help = helpText("zen", "0");
  for (const n of names) assert(help.includes(`  ${n}`), `help lists ${n}`);
});

Deno.test("main: version, unknown command, and no command runs at import", async () => {
  const dir = await tmp();
  await inDir(dir, async () => {
    assertEquals(await main(["version"]), 0);
    assertEquals(await main(["no-such-command"]), 1);
  });
  // The old dispatcher imported plugins-lock, which wrote plugins.lock.json on any command.
  await assertRejects(() => Deno.stat(join(dir, "plugins.lock.json")), Deno.errors.NotFound);
});

Deno.test("plugins-lock: SHA-256 of each plugin, sorted, in the project root", async () => {
  const dir = await tmp();
  await Deno.mkdir(join(dir, "plugins"));
  await Deno.writeTextFile(join(dir, "plugins", "b.ts"), "export const b = 2;\n");
  await Deno.writeTextFile(join(dir, "plugins", "a.ts"), "export const a = 1;\n");
  await Deno.writeTextFile(join(dir, "plugins", "notes.md"), "ignored\n");
  await inDir(dir, async () => assertEquals(await main(["plugins:lock"]), 0));
  const lock = JSON.parse(await Deno.readTextFile(join(dir, "plugins.lock.json")));
  assertEquals(Object.keys(lock), ["a.ts", "b.ts"]);
  const expected = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode("export const a = 1;\n")),
    ),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
  assertEquals(lock["a.ts"], expected);
  await inDir(dir, async () => assertEquals(await main(["plugins-lock", "./missing"]), 1));
});

Deno.test("compile entry: plugins are checked and linked once, never imported from plugins/ on disk", async () => {
  const dir = await tmp();
  await Deno.mkdir(join(dir, "plugins"));
  await Deno.mkdir(join(dir, "cloud"));
  await Deno.writeTextFile(join(dir, "cloud", "main.ts"), "export {};\n");
  await Deno.writeTextFile(join(dir, "plugins", "a.ts"), "export const a = 1;\n");
  // Production rules: without plugins.lock.json nothing is linked.
  await inDir(
    dir,
    () => assertRejects(() => writeEntry(dir, true), Error, "plugins.lock.json is missing"),
  );
  await inDir(dir, async () => assertEquals(await main(["plugins-lock"]), 0));
  await writeEntry(dir, true);
  const manifest = await Deno.readTextFile(join(dir, ".zenith", "manifest.ts"));
  assertMatch(manifest, /^import "\.\/\.\.\/cloud\/main\.ts";$/m);
  assertMatch(
    manifest,
    /\{ name: "a\.ts", sha256: "[0-9a-f]{64}", load: \(\) => import\("\.\/\.\.\/plugins\/a\.ts"\) \}/,
  );
  assert(!/^import "[^"]*plugins/m.test(manifest), "plugins are not imported statically");
  assertMatch(await Deno.readTextFile(join(dir, ".zenith", "entry.ts")), /linkedPlugins: plugins/);
  // A plugin changed after the lock: the build stops.
  await Deno.writeTextFile(join(dir, "plugins", "a.ts"), "export const a = 'tampered';\n");
  await assertRejects(() => writeEntry(dir, true), Error, "integrity check FAILED for 'a.ts'");
  // zen dev links nothing: the engine reads plugins/ itself.
  await writeEntry(dir, false);
  assertMatch(
    await Deno.readTextFile(join(dir, ".zenith", "manifest.ts")),
    /export const plugins = undefined;/,
  );
  await Deno.remove(dir, { recursive: true });
});

Deno.test("plugin sign: the private key alone is enough (no ~/.zenith/keys/<author>.pub)", async () => {
  const { buildKeyId, generateKeyPair, verifyPluginSignature } = await import(
    "@zuccadev-labs/zenith/plugin-signing"
  );
  const home = await tmp();
  const plugin = join(home, "p.ts");
  await Deno.writeTextFile(plugin, "export const p = 1;\n");
  const kp = await generateKeyPair();
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--no-check",
      new URL("../zen.ts", import.meta.url).pathname,
      "plugin",
      "sign",
      plugin,
      "--author=acme",
    ],
    env: { HOME: home, USERPROFILE: home, ZENITH_PLUGIN_KEY: kp.privateKey },
    stdout: "piped",
    stderr: "piped",
  }).output();
  assertEquals(out.code, 0, new TextDecoder().decode(out.stderr));
  const manifest = JSON.parse(await Deno.readTextFile(`${plugin}.manifest.json`));
  assertEquals(manifest.plugin.author.keyId, buildKeyId("acme", kp.publicKey));
  assert(await verifyPluginSignature({ manifest, publicKeyB64: kp.publicKey }));
  await Deno.remove(home, { recursive: true });
});

Deno.test("init: the project structure, a random master key, never overwrites", async () => {
  const dir = await tmp();
  await inDir(dir, () => runDevCommand("init", ["miapp"]));
  const p = join(dir, "miapp");
  for (
    const f of [
      "zen.config.ts",
      ".env",
      "deno.json",
      "deno.lock",
      ".gitignore",
      ".dockerignore",
      "cloud/main.ts",
      "plugins/.gitkeep",
    ]
  ) {
    await Deno.stat(join(p, f));
  }
  const env = await Deno.readTextFile(join(p, ".env"));
  assertMatch(env, /^ZENITH_MASTER_KEY=[0-9a-f]{128}$/m);
  assertMatch(env, /^ZENITH_APP_ID=miapp$/m);
  if (Deno.build.os !== "windows") {
    assertEquals((await Deno.stat(join(p, ".env"))).mode! & 0o777, 0o600);
  }
  const denoJson = JSON.parse(await Deno.readTextFile(join(p, "deno.json")));
  const engine = denoJson.imports["@zuccadev-labs/zenith"];
  assertMatch(engine, /zenith-backend\/src\/mod\.ts$/);
  // Relative, so a binary zen compile builds from a checkout finds the engine it embeds on another machine.
  assertMatch(engine, /^\.\.?\//);
  assert(await exists(join(p, engine)), "the relative path reaches the engine");
  assert(
    await exists(join(p, denoJson.imports["@zenith/core"])),
    "the engine's own ./ imports are rebased",
  );
  assert(denoJson.imports["mongodb"], "the engine's import map comes along");
  const config = await Deno.readTextFile(join(p, "zen.config.ts"));
  for (const k of ['cloudCodePath: "./cloud/main.ts"', 'pluginsPath: "./plugins"']) {
    assert(config.includes(k), k);
  }
  const ignored = async (file: string) => (await Deno.readTextFile(join(p, file))).split("\n");
  // The project's trusted keys are versioned, or a CI build would skip the signatures of the plugins.
  const gitignore = await ignored(".gitignore");
  for (const line of [".env", ".zenith/*", "!.zenith/trusted-keys.json", ".zenith-tls"]) {
    assert(gitignore.includes(line), line);
  }
  const dockerignore = await ignored(".dockerignore");
  for (const line of ["**/.env", ".zenith/*", "!.zenith/trusted-keys.json", ".zenith-tls"]) {
    assert(dockerignore.includes(line), line);
  }

  const before = await Deno.readTextFile(join(p, ".env"));
  await assertRejects(() => inDir(p, () => runDevCommand("init", [])), Error, "ya existe");
  assertEquals(await Deno.readTextFile(join(p, ".env")), before, "nothing overwritten");
  await assertRejects(() => runDevCommand("init", ["../fuera"]), Error, "no válido");
});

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

Deno.test("init from JSR: the project depends on the published engine only", async () => {
  const dir = await tmp();
  await withEnv({ ZENITH_ENGINE: "jsr" }, () => inDir(dir, () => runDevCommand("init", ["pub"])));
  const denoJson = JSON.parse(await Deno.readTextFile(join(dir, "pub", "deno.json")));
  // On the day of a release Deno would refuse the engine; only Zenith's own packages skip the wait.
  assertEquals(denoJson.minimumDependencyAge, {
    age: "1440",
    exclude: [
      "jsr:@zuccadev-labs/zenith",
      "jsr:@zuccadev-labs/barrits",
      "jsr:@zuccadev-labs/syncbin-ffi",
    ],
  });
  assertEquals(denoJson.imports, { "@zuccadev-labs/zenith": ENGINE_JSR });
  assertEquals(denoJson.unstable, ["kv"]);
  // No lockfile copied from a monorepo the user does not have: the first `zen dev` writes it.
  await assertRejects(() => Deno.stat(join(dir, "pub", "deno.lock")), Deno.errors.NotFound);
  await assertRejects(
    () =>
      withEnv({ ZENITH_ENGINE: "npm" }, () => inDir(dir, () => runDevCommand("init", ["otro"]))),
    Error,
    "ZENITH_ENGINE",
  );
});

Deno.test("the engine version new projects get is the engine's own", async () => {
  const engine = JSON.parse(
    await Deno.readTextFile(new URL("../../zenith-backend/deno.json", import.meta.url)),
  );
  assertEquals(ENGINE_VERSION, engine.version);
  assertEquals(ENGINE_JSR, `jsr:@zuccadev-labs/zenith@^${engine.version}`);
});

Deno.test("zen --version answers the published version", async () => {
  const cli = JSON.parse(await Deno.readTextFile(new URL("../deno.json", import.meta.url)));
  assertEquals(VERSION, cli.version);
});

Deno.test("generate openapi: the routes the router mounts, never an empty spec", async () => {
  const dir = await tmp();
  const out = join(dir, "openapi.json");
  await inDir(dir, async () => assertEquals(await main(["generate", "openapi", "--out", out]), 0));
  const spec = JSON.parse(await Deno.readTextFile(out));
  const ops = Object.values(spec.paths as Record<string, object>).reduce(
    (n, p) => n + Object.keys(p).length,
    0,
  );
  assert(ops >= 200, `${ops} operations`);
  for (
    const p of ["/classes/{className}", "/login", "/files/{filename}", "/zen/api-keys", "/health"]
  ) assert(spec.paths[p], p);
});

Deno.test("generate docs: a zudocs area per tag, optional pieces marked, same bytes twice", async () => {
  const dir = await tmp();
  const args = ["generate", "docs", "--out", "static", "--md-out", "ref", "--all-features"];
  await inDir(dir, async () => assertEquals(await main(args), 0));
  const spec = JSON.parse(await Deno.readTextFile(join(dir, "static", "openapi.json")));
  assertEquals(spec.info.title, "Zenith API");
  assertEquals(spec.paths["/push"].post["x-zenith-feature"], "push");
  assertEquals(spec.paths["/login"].post["x-zenith-feature"], undefined);
  await Deno.stat(join(dir, "static", "zenith.postman.json"));
  const readme = await Deno.readTextFile(join(dir, "ref", "README.md"));
  assertMatch(readme, /\(\.\.\/static\/openapi\.json\)/);
  const pages = [...Deno.readDirSync(join(dir, "ref"))].map((e) => e.name).sort();
  const before = new Map(
    pages.map((p) => [p, Deno.readTextFileSync(join(dir, "ref", p))] as const),
  );
  const push = pages.find((p) => p.endsWith("-push.md"))!;
  assertMatch(before.get(push)!, /^---\ntitle: "Push \(API\)"\n[\s\S]*tipo: referencia\n/);
  assertMatch(before.get(push)!, /## Envía o programa una notificación push \{#post-push\}/);
  assertMatch(before.get(push)!, /features\.push: true/);
  // A stale page of an earlier run goes; a hand-written file stays.
  await Deno.writeTextFile(
    join(dir, "ref", "99-old.md"),
    "---\ngenerado: zen generate docs\n---\n",
  );
  await Deno.writeTextFile(join(dir, "ref", "notes.md"), "# Mine\n");
  await inDir(dir, async () => assertEquals(await main(args), 0));
  for (const [p, content] of before) {
    assertEquals(await Deno.readTextFile(join(dir, "ref", p)), content, p);
  }
  await assertRejects(() => Deno.stat(join(dir, "ref", "99-old.md")), Deno.errors.NotFound);
  await Deno.stat(join(dir, "ref", "notes.md"));
});

/** A fake Zenith server that records what the CLI sends. */
async function withFakeServer(
  reply: (req: Request) => unknown,
  fn: (seen: { method: string; path: string; headers: Headers; body: unknown }[]) => Promise<void>,
) {
  const seen: { method: string; path: string; headers: Headers; body: unknown }[] = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, async (req) => {
    const body = req.body ? await req.json().catch(() => null) : null;
    seen.push({ method: req.method, path: new URL(req.url).pathname, headers: req.headers, body });
    const answer = reply(req);
    return answer instanceof Response ? answer : Response.json(answer ?? {});
  });
  const env = {
    ZENITH_SERVER_URL: `http://127.0.0.1:${server.addr.port}`,
    ZENITH_APP_ID: "app1",
    ZENITH_MASTER_KEY: "k".repeat(64),
  };
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, Deno.env.get(k)]));
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  try {
    await inDir(await tmp(), () => fn(seen));
  } finally {
    for (const [k, v] of Object.entries(old)) {
      v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    }
    await server.shutdown();
  }
}

Deno.test("api-keys: talks to /zen/api-keys on the server", async () => {
  await withFakeServer((req) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET") return { results: [] };
    if (path.endsWith("/revoke")) return { revoked: true };
    return {
      key: "sk_test_x",
      record: { id: "abc", prefix: "sk", env: "test", appId: "app1", scopes: ["*"] },
      previous: "abc",
    };
  }, async (seen) => {
    assertEquals(
      await main([
        "api-keys",
        "create",
        "--name",
        "ci",
        "--env",
        "test",
        "--scopes",
        "data:read, data:write",
        "--allowed-ips",
        "203.0.113.10, 2001:db8::/32",
      ]),
      0,
    );
    assertEquals(await main(["api-keys", "list"]), 0);
    assertEquals(await main(["api-keys", "revoke", "--id", "abc", "--reason", "x"]), 0);
    assertEquals(await main(["api-keys", "rotate", "--id", "abc", "--grace", "2d"]), 0);
    assertEquals(seen.map((s) => `${s.method} ${s.path}`), [
      "POST /zen/api-keys",
      "GET /zen/api-keys",
      "POST /zen/api-keys/abc/revoke",
      "POST /zen/api-keys/abc/rotate",
    ]);
    assertEquals((seen[0].body as { scopes: string[] }).scopes, ["data:read", "data:write"]);
    assertEquals((seen[0].body as { allowedIps: string[] }).allowedIps, [
      "203.0.113.10",
      "2001:db8::/32",
    ]);
    assertEquals((seen[3].body as { graceHours: number }).graceHours, 48);
    assertEquals(seen[0].headers.get("x-parse-application-id"), "app1");
    assertEquals(seen[0].headers.get("x-parse-master-key"), "k".repeat(64));
    assertEquals(await main(["api-keys", "create"]), 1, "--name is required");
  });
});

Deno.test("api-keys: --api-key sends that key instead of the master key; never both (ADR-024)", async () => {
  await withFakeServer(() => ({ results: [] }), async (seen) => {
    const managed = "sk_live_ABCDEFGH_" + "x".repeat(32);
    // From ZENITH_API_KEY when --api-key has no value: the secret stays out of the shell history.
    await withEnv({ ZENITH_API_KEY: managed }, async () => {
      assertEquals(await main(["api-keys", "list", "--api-key"]), 0);
    });
    assertEquals(await main(["api-keys", "list", "--api-key", managed]), 0);
    // Without --api-key the master key stays the default, even with ZENITH_API_KEY set.
    await withEnv({ ZENITH_API_KEY: managed }, async () => {
      assertEquals(await main(["api-keys", "list"]), 0);
    });
    for (const s of seen.slice(0, 2)) {
      assertEquals(s.headers.get("zen-api-key"), managed);
      assertEquals(s.headers.get("x-parse-master-key"), null, "never both");
    }
    assertEquals(seen[2].headers.get("x-parse-master-key"), "k".repeat(64));
    assertEquals(seen[2].headers.get("zen-api-key"), null);
    // --api-key without a value and without ZENITH_API_KEY fails before sending anything.
    await withEnv({ ZENITH_API_KEY: undefined }, async () => {
      assertEquals(await main(["api-keys", "list", "--api-key"]), 1);
    });
    assertEquals(seen.length, 3);
    // No master key in the environment: ZENITH_API_KEY is used.
    await withEnv({ ZENITH_MASTER_KEY: undefined, ZENITH_API_KEY: managed }, async () => {
      assertEquals(await main(["api-keys", "list"]), 0);
    });
    assertEquals(seen[3].headers.get("zen-api-key"), managed);
  });
});

Deno.test("tenants and licenses: customers, licenses and usage through the server (ADR-022)", async () => {
  await withFakeServer((req) => {
    const path = new URL(req.url).pathname;
    if (path === "/tenants" && req.method === "POST") return { tenantId: "acme" };
    if (path === "/licenses" && req.method === "POST") {
      return { objectId: "L1", tenantId: "acme", app: "memory", plan: "starter" };
    }
    if (path === "/metering/usage") {
      return {
        month: "2026-12",
        totals: { ok: 2, error: 1, denied: 1, billable: 3 },
        byOperation: {},
      };
    }
    if (path === "/zen/api-keys") {
      return {
        key: "sk_live_x",
        record: { id: "k", prefix: "sk", env: "live", appId: "app1", scopes: [], tenantId: "acme" },
      };
    }
    return { results: [], plan: "pro", status: "active" };
  }, async (seen) => {
    assertEquals(await main(["tenants", "create", "--id", "acme", "--name", "Acme"]), 0);
    assertEquals(await main(["tenants", "suspend", "--id", "acme"]), 0);
    assertEquals(
      await main([
        "tenants",
        "oauth",
        "--id",
        "acme",
        "--issuer",
        "https://login.acme.test",
        "--scopes",
        "memory",
      ]),
      0,
    );
    assertEquals(await main(["tenants", "member", "--id", "acme", "--user", "u1"]), 0);
    assertEquals(
      await main([
        "api-keys",
        "create",
        "--name",
        "admin",
        "--tenant",
        "acme",
        "--scopes",
        "tenant:admin",
        "--metadata",
        '{"memory":{"admin":true}}',
      ]),
      0,
    );
    assertEquals(
      await main([
        "licenses",
        "grant",
        "--tenant",
        "acme",
        "--app",
        "memory",
        "--plan",
        "starter",
        "--limits",
        '{"maxRecords":5}',
      ]),
      0,
    );
    assertEquals(await main(["licenses", "set", "--id", "L1", "--plan", "pro"]), 0);
    assertEquals(await main(["licenses", "usage", "--month", "2026-12", "--tenant", "acme"]), 0);
    assertEquals(seen.map((s) => `${s.method} ${s.path}`), [
      "POST /tenants",
      "PUT /tenants/acme",
      "PUT /tenants/acme",
      "POST /tenants/acme/members",
      "POST /zen/api-keys",
      "POST /licenses",
      "PUT /licenses/L1",
      "GET /metering/usage",
    ]);
    assertEquals((seen[1].body as { status: string }).status, "suspended");
    assertEquals((seen[2].body as Record<string, unknown>).oauth, {
      issuer: "https://login.acme.test",
      scopes: ["memory"],
    });
    assertEquals((seen[4].body as Record<string, unknown>).tenantId, "acme");
    assertEquals((seen[4].body as Record<string, unknown>).metadata, { memory: { admin: true } });
    assertEquals((seen[5].body as Record<string, unknown>).limits, { maxRecords: 5 });
    assertEquals(
      await main(["licenses", "grant", "--tenant", "acme"]),
      1,
      "--app and --plan are required",
    );
  });
});

Deno.test("agent: list, run and errors through /zen/agents", async () => {
  await withFakeServer((req) => {
    const path = new URL(req.url).pathname;
    if (path === "/zen/agents") return { agents: [{ id: "ops", name: "Ops" }] };
    return { agentId: "ops", finalAnswer: "hecho", iterations: [] };
  }, async (seen) => {
    assertEquals(await main(["agent", "list"]), 0);
    assertEquals(await main(["agent", "run", "ops", "--input", "estado"]), 0);
    assertEquals(seen.map((s) => `${s.method} ${s.path}`), [
      "GET /zen/agents",
      "POST /zen/agents/ops/run",
    ]);
    assertEquals((seen[1].body as { input: string }).input, "estado");
    assertEquals(await main(["agent", "run", "ops"]), 1, "--input is required");
  });
});

Deno.test("the CLI refuses to run without a master key (no guessed default)", async () => {
  const old = Deno.env.get("ZENITH_MASTER_KEY");
  Deno.env.delete("ZENITH_MASTER_KEY");
  try {
    await inDir(await tmp(), async () => assertEquals(await main(["api-keys", "list"]), 1));
  } finally {
    if (old !== undefined) Deno.env.set("ZENITH_MASTER_KEY", old);
  }
});

Deno.test({
  name: "e2e: zen init + zen dev serve the project's cloud code",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const dir = await tmp();
    await inDir(dir, () => runDevCommand("init", ["e2e"]));
    const p = join(dir, "e2e");
    // A port the OS says is free (a random one could collide with a running service).
    const probe = Deno.listen({ hostname: "127.0.0.1", port: 0 });
    const port = (probe.addr as Deno.NetAddr).port;
    probe.close();
    const appId = `e2e${Date.now()}`;
    const env = (await Deno.readTextFile(join(p, ".env")))
      .replace(/^ZENITH_APP_ID=.*$/m, `ZENITH_APP_ID=${appId}`)
      .replace(
        /^ZENITH_DATABASE_URI=.*$/m,
        `ZENITH_DATABASE_URI=${MONGO}/${appId}?directConnection=true`,
      )
      .replace(/^ZENITH_PORT=.*$/m, `ZENITH_PORT=${port}`);
    await Deno.writeTextFile(join(p, ".env"), env);
    const master = env.match(/^ZENITH_MASTER_KEY=(.*)$/m)![1];
    await Deno.writeTextFile(
      join(p, "cloud", "main.ts"),
      `import { Zen } from "@zuccadev-labs/zenith";
Zen.Cloud.define("hello", (req: any) => ({ message: "hola " + (req?.params?.name ?? "mundo") }));
// Open to anyone, with its params validated (Parse validator).
Zen.Cloud.define("greet", (req: any) => "hi " + req.params.name, {
  public: true,
  fields: { name: { required: true, type: "string" } },
});
// A Zen.Cloud trigger: before, these never ran.
Zen.Cloud.beforeSave("Todo", (req: any) => {
  if (!req.object.title) throw new Error("title is required");
  req.object.slug = String(req.object.title).toLowerCase().replaceAll(" ", "-");
});
`,
    );

    const child = new Deno.Command(Deno.execPath(), {
      args: [
        "run",
        "-A",
        "--config",
        new URL("../deno.json", import.meta.url).pathname,
        new URL("../zen.ts", import.meta.url).pathname,
        "dev",
      ],
      cwd: p,
      // The project's .env must decide: an inherited ZENITH_* (e.g. ZENITH_MASTER_KEY exported for the engine's lab
      // tests) takes precedence over .env, as it should, and then the server's key is not the one read above.
      clearEnv: true,
      env: Object.fromEntries(
        Object.entries(Deno.env.toObject()).filter(([k]) => !k.startsWith("ZENITH_")),
      ),
      stdout: "piped",
      stderr: "piped",
    }).spawn();
    const out: string[] = [];
    const pump = async (s: ReadableStream<Uint8Array>) => {
      for await (const c of s.pipeThrough(new TextDecoderStream())) out.push(c);
    };
    const pumps = [pump(child.stdout), pump(child.stderr)];
    try {
      const deadline = Date.now() + 120_000;
      while (!out.join("").includes("Zenith en http")) {
        if (Date.now() > deadline) {
          throw new Error("zen dev did not start:\n" + out.join("").slice(-3000));
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      const call = (path: string, body: unknown, headers: Record<string, string> = {}) =>
        fetch(`http://127.0.0.1:${port}${path}`, {
          method: "POST",
          headers: {
            "X-Parse-Application-Id": appId,
            "content-type": "application/json",
            ...headers,
          },
          body: JSON.stringify(body),
        });
      // The probes zen deploy's manifest uses answer without the Application-Id.
      for (const probe of ["/healthz", "/readyz"]) {
        const res = await fetch(`http://127.0.0.1:${port}${probe}`);
        assertEquals(res.status, 200, `${probe}: ${await res.text()}`);
      }
      const r = await call("/functions/hello", { name: "zen" }, { "X-Parse-Master-Key": master });
      const text = await r.text();
      assertEquals(r.status, 200, text);
      assertMatch(text, /hola zen/);

      // Without a validator a function stays master-only (ADR-013).
      const closed = await call("/functions/hello", {});
      await closed.body?.cancel();
      assertEquals(closed.status, 401);
      // public + fields: no session needed, params validated (Parse's 142).
      const greet = await call("/functions/greet", { name: "ana" });
      assertEquals(await greet.json(), { result: "hi ana" });
      const bad = await call("/functions/greet", {});
      assertEquals(bad.status, 400);
      assertEquals((await bad.json()).code, 142);

      // The project's beforeSave runs on POST /classes: it refuses and it changes the object.
      const asMaster = { "X-Parse-Master-Key": master };
      const refused = await call("/classes/Todo", { done: false }, asMaster);
      const refusedText = await refused.text();
      assert(refused.status >= 400, refusedText);
      assertMatch(refusedText, /title is required/);
      const created = await call("/classes/Todo", { title: "Buy Milk" }, asMaster);
      const { objectId } = await created.json();
      assert(objectId, "created");
      const got = await fetch(`http://127.0.0.1:${port}/classes/Todo/${objectId}`, {
        headers: { "X-Parse-Application-Id": appId, ...asMaster },
      });
      assertEquals((await got.json()).slug, "buy-milk", "the trigger's change was saved");
    } finally {
      child.kill("SIGTERM");
      await child.status;
      await Promise.allSettled(pumps);
      // Best effort: a cleanup failure must not hide the test's own result.
      // In a clean process: inside the test runner the driver's handshake is rejected by MongoDB 9.
      const drop = await new Deno.Command(Deno.execPath(), {
        args: [
          "eval",
          `const m = await import("npm:mongodb@^7.9.0"); const c = await new m.MongoClient(${
            JSON.stringify(MONGO)
          }).connect(); await c.db(${JSON.stringify(appId)}).dropDatabase(); await c.close();`,
        ],
        stdout: "null",
        stderr: "piped",
      }).output();
      if (!drop.success) {
        console.warn(
          `[e2e] could not drop ${appId}: ${new TextDecoder().decode(drop.stderr).slice(0, 300)}`,
        );
      }
    }
  },
});

Deno.test("logs --tail: bounded by what the server's log buffer serves", async () => {
  const { MAX_TAIL, parseTail } = await import("../commands/logs.ts");
  const { LOG_BUFFER_CAPACITY } = await import(
    "../../zenith-backend/src/traits/observability/log-buffer.ts"
  );
  assertEquals(MAX_TAIL, LOG_BUFFER_CAPACITY);
  assertEquals(parseTail(undefined), 100);
  assertEquals(parseTail(String(MAX_TAIL)), MAX_TAIL);
  for (const bad of ["0", String(MAX_TAIL + 1), "10000", "1.5", "x"]) {
    let threw = false;
    try {
      parseTail(bad);
    } catch {
      threw = true;
    }
    assert(threw, `--tail ${bad} is refused before reaching the server`);
  }
});

Deno.test("zen compile with cloudCodePath as a list links each micro-app's entry, in order", async () => {
  const dir = await Deno.makeTempDir();
  for (const app of ["inv", "vault"]) {
    await Deno.mkdir(join(dir, "apps", app, "cloud", "e2e"), {
      recursive: true,
    });
    await Deno.writeTextFile(
      join(dir, "apps", app, "cloud", "main.ts"),
      "export {};\n",
    );
    // Only the entry is linked: the app's tests and helpers under cloud/ are not.
    await Deno.writeTextFile(
      join(dir, "apps", app, "cloud", "e2e", "all.test.ts"),
      "export {};\n",
    );
  }
  await Deno.writeTextFile(join(dir, "plugins.lock.json"), "{}\n");
  await writeEntry(dir, true, [
    "./apps/vault/cloud/main.ts",
    "./apps/inv/cloud",
  ]);
  const manifest = await Deno.readTextFile(join(dir, ".zenith", "manifest.ts"));
  const imports = manifest.split("\n").filter((l) => l.startsWith("import "));
  assertEquals(imports, [
    'import "./../apps/vault/cloud/main.ts";',
    'import "./../apps/inv/cloud/main.ts";',
  ]);
  await assertRejects(
    () => writeEntry(dir, true, ["./apps/missing/cloud/main.ts"]),
    Error,
    "cloudCodePath entry not found",
  );
  await Deno.remove(dir, { recursive: true });
});

Deno.test("entry: listens on ZENITH_HOSTNAME or zen.config.ts hostname, every interface by default", async () => {
  const dir = await tmp();
  const entry = await Deno.readTextFile(await writeEntry(dir, false));
  // The environment wins over the config; neither set keeps Deno's default (0.0.0.0).
  assertStringIncludes(
    entry,
    'const hostname: string | undefined = Deno.env.get("ZENITH_HOSTNAME") ||\n  (several ? several[0]?.config : config as any)?.hostname || undefined;',
  );
  assertStringIncludes(entry, "Deno.serve({ port, ...(hostname ? { hostname } : {}) },");
  assert(!/Deno\.serve\(\{ port \}/.test(entry), "the port alone no longer decides the interface");
  // The generated comment keeps its backticks escaped inside the template: the entry is valid TypeScript.
  assertStringIncludes(entry, "zen.config.ts `hostname`");
  await Deno.remove(dir, { recursive: true });
});

Deno.test("zen compile loads zen.config.ts only when cloudCodePath may be a list", async () => {
  const dir = await Deno.makeTempDir();
  await Deno.writeTextFile(join(dir, "deno.json"), "{}\n");
  // A production config that needs its secrets at load time, with a single path: never loaded.
  for (
    const cfg of [
      `const need = (n: string) => { throw new Error("Missing " + n); };\nexport default { cloudCodePath: "./cloud/main.ts", url: need("URL") };\n`,
      `throw new Error("never loaded");\nexport default {};\n`,
    ]
  ) {
    await Deno.writeTextFile(join(dir, "zen.config.ts"), cfg);
    assertEquals(await readCloudCode(dir), undefined);
  }
  // A list is read; a list whose config cannot load says so.
  await Deno.writeTextFile(
    join(dir, "zen.config.ts"),
    `export default { cloudCodePath: ["./a/cloud/main.ts", "./b"] };\n`,
  );
  assertEquals(await readCloudCode(dir), { paths: ["./a/cloud/main.ts", "./b"], clouds: [] });
  // A list of apps: the Cloud Code all of them share, once, and each one's own.
  await Deno.writeTextFile(
    join(dir, "zen.config.ts"),
    `const app = (path: string, cloud: unknown) => ({ path, cloud, config: { cloudCodePath: "./shared.ts" } });\n` +
      `export default [app("/prod", "./cloud/main.ts"), app("/dev", () => {})];\n`,
  );
  assertEquals(await readCloudCode(dir), { paths: ["./shared.ts"], clouds: ["./cloud/main.ts"] });
  await Deno.writeTextFile(
    join(dir, "zen.config.ts"),
    `if (!Deno.env.get("NOPE_X")) throw new Error("Missing NOPE_X");\nexport default { cloudCodePath: ["./a"] };\n`,
  );
  await assertRejects(() => readCloudCode(dir), Error, "set them for zen compile too");
  await Deno.remove(dir, { recursive: true });
});

Deno.test("zen deploy --help answers and exits (no import cycle through zen.ts's top-level await, Z34)", async () => {
  const zen = new URL("../zen.ts", import.meta.url).pathname;
  for (const args of [["deploy", "--help"], ["deploy", "-h"]]) {
    const out = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "--no-check", zen, ...args],
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(60_000),
    }).output();
    assertEquals(out.code, 0, new TextDecoder().decode(out.stderr));
    assertStringIncludes(new TextDecoder().decode(out.stdout), "--dockerfile");
  }
});

Deno.test("fields: drives the fieldEncryption routes page by page until done", async () => {
  let encryptCalls = 0;
  await withFakeServer((req) => {
    const path = new URL(req.url).pathname;
    if (path === "/field-encryption/encrypt") {
      return [
        { done: false, next: 200, written: 200 },
        { done: false, next: 0, waitMs: 1, written: 3 },
        { done: true, written: 0 },
      ][encryptCalls++];
    }
    if (path === "/field-encryption/status") {
      return { provider: "x", classes: [{ className: "Patient", fields: [] }], keys: [] };
    }
    if (path === "/field-encryption/keys/rotate") return { kid: "k.2", tenant: "app1/acme" };
    if (path === "/field-encryption/reencrypt") return { done: true, written: 4 };
    return { total: 1, rewrapped: 1 };
  }, async (seen) => {
    assertEquals(await main(["fields", "encrypt", "Patient", "ssn", "--searchable"]), 0);
    assertEquals(await main(["fields", "rotate", "--tenant", "acme"]), 0);
    assertEquals(await main(["fields", "rewrap"]), 0);
    assertEquals(await main(["fields", "encrypt", "Patient"]), 1, "needs the field");
    const encrypts = seen.filter((s) => s.path === "/field-encryption/encrypt");
    assertEquals(encrypts.map((s) => (s.body as Record<string, unknown>).skip), [0, 200, 0]);
    assertEquals((encrypts[0].body as Record<string, unknown>).searchable, true);
    assertEquals(
      seen.slice(3).map((s) => `${s.method} ${s.path}`),
      [
        "POST /field-encryption/keys/rotate",
        "GET /field-encryption/status",
        "POST /field-encryption/reencrypt",
        "POST /field-encryption/keys/rewrap",
      ],
    );
    assertEquals((seen[3].body as Record<string, unknown>).tenantId, "acme");
    assert(seen.every((s) => s.headers.get("x-parse-master-key")));
  });
});

Deno.test("fields shred: without --yes it only says what it would destroy and fails; with it, it shreds", async () => {
  await withFakeServer((req) => {
    const path = new URL(req.url).pathname;
    if (path === "/field-encryption/status") {
      return {
        provider: "x",
        keyring: "local",
        classes: [],
        keys: [
          { kid: "t.1", tenant: "app1/acme", generation: 1, createdAt: "2026-01-01" },
          { kid: "g.1", tenant: "app1/globex", generation: 1, createdAt: "2026-01-01" },
        ],
      };
    }
    if (path === "/field-encryption/keys/shred") {
      return { tenant: "app1/acme", deleted: 1, already: false, keyring: "destroyed" };
    }
    if (path === "/field-encryption/settings") {
      return req.method === "PUT"
        ? { liveQueryOnSensitive: "any", source: "stored" }
        : { liveQueryOnSensitive: "equality", source: "default" };
    }
    if (path === "/tenants/acme") return { deleted: true, keysRevoked: 1, members: 2, shred: null };
    return {};
  }, async (seen) => {
    assertEquals(await main(["fields", "shred", "--tenant", "acme"]), 1, "needs --yes");
    assert(!seen.some((s) => s.path === "/field-encryption/keys/shred"), "nothing destroyed");
    assertEquals(await main(["fields", "shred"]), 1, "needs --tenant");
    assertEquals(await main(["fields", "shred", "--tenant", "acme", "--yes"]), 0);
    const shred = seen.find((s) => s.path === "/field-encryption/keys/shred");
    assertEquals([shred?.method, shred?.body], ["POST", { tenantId: "acme" }]);

    assertEquals(await main(["fields", "config"]), 0);
    assertEquals(await main(["fields", "config", "live-query", "any"]), 0);
    assertEquals(await main(["fields", "config", "live-query", "regex"]), 1);
    const put = seen.filter((s) => s.method === "PUT");
    assertEquals(put.map((s) => [s.path, s.body]), [
      ["/field-encryption/settings", { liveQueryOnSensitive: "any" }],
    ]);

    assertEquals(await main(["tenants", "delete", "--id", "acme"]), 1, "needs --yes");
    assert(!seen.some((s) => s.method === "DELETE"));
    assertEquals(await main(["tenants", "delete", "--id", "acme", "--yes"]), 0);
    assert(seen.some((s) => s.method === "DELETE" && s.path === "/tenants/acme"));
    assertEquals(
      await main(["tenants", "delete", "--id", "acme", "--erase-data"]),
      1,
      "needs --yes",
    );
    assertEquals(seen.filter((s) => s.method === "DELETE").length, 1);
    assert(seen.every((s) => s.headers.get("x-parse-master-key")));
  });
});

/** What `fn` prints, by any of the console's methods. */
async function printed(fn: () => Promise<unknown>): Promise<string> {
  const out: string[] = [];
  const keep = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...args: unknown[]) =>
    void out.push(args.join(" "));
  try {
    await fn();
  } finally {
    Object.assign(console, keep);
  }
  return out.join("\n");
}

Deno.test("init in a folder with its own .gitignore adds to it", async () => {
  const dir = await tmp();
  await Deno.writeTextFile(join(dir, ".gitignore"), "mine");
  await inDir(dir, () => runDevCommand("init", []));
  const lines = (await Deno.readTextFile(join(dir, ".gitignore"))).split("\n");
  assert(lines.includes("mine") && lines.includes(".env"));
});

Deno.test("--help prints the help of every command and runs none", async () => {
  await withFakeServer(() => ({}), async (seen) => {
    await withEnv({ ZENITH_MASTER_KEY: undefined, ZENITH_API_KEY: undefined }, async () => {
      for (const name of new Set([...commandTable().values()].map((c) => c.name))) {
        for (const args of [[name, "--help"], [name, "run", "-h"]]) {
          let code: number | undefined;
          const out = await printed(async () => code = await main(args));
          assertEquals(code, 0, args.join(" "));
          assertStringIncludes(out, name);
        }
      }
      // Without a subcommand, the help too: no key needed.
      for (const name of ["webhook", "email", "calendar", "automation"]) {
        let code: number | undefined;
        const out = await printed(async () => code = await main([name]));
        assertEquals(code, 0, name);
        assertStringIncludes(out, "Uso:");
      }
    });
    assertEquals(seen, []);
    assertEquals([...Deno.readDirSync(".")], [], "nothing written");
  });
});

Deno.test("what fails exits with an error", async () => {
  const refused = () => Response.json({ code: 1, error: "no \x1b[2Jsuch column" }, { status: 500 });
  await withFakeServer(refused, async (seen) => {
    const commands = [
      ["migrate", "run"],
      ["migrate", "status"],
      ["migrate", "rollback"],
      ["logs"],
      ["logs", "--follow"],
    ];
    for (const args of commands) {
      let code: number | undefined;
      const out = await printed(async () => code = await main(args));
      assertEquals(code, 1, args.join(" "));
      assertStringIncludes(out, "such column");
      assert(!out.includes("\x1b"), "the server's text moves no cursor");
    }
    assertEquals(seen.length, commands.length);
    const wrong = [["migrate", "x"], ["webhook", "x"], ["email", "x"], ["email", "threads", "x"]];
    wrong.push(["calendar", "x"], ["calendar", "slots", "x"], ["calendar", "ics", "x"]);
    wrong.push(["automation", "x"], ["generate", "x"], ["deploy", "--target", "x"]);
    wrong.push(["deploy", "--target", "x", "--dry-run"], ["migrate", "create"]);
    for (const args of wrong) assertEquals(await main(args), 1, args.join(" "));
    assertEquals(seen.length, commands.length);
  });
});

Deno.test("a redirect is an error: the key reaches no other address", async () => {
  const reached: string[] = [];
  const other = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, (req) => {
    reached.push(req.url);
    return Response.json({ results: [] });
  });
  try {
    const to = `http://127.0.0.1:${other.addr.port}/`;
    await withFakeServer(() => Response.redirect(to, 307), async (seen) => {
      const commands = [
        ["tenants", "list"],
        ["licenses", "usage", "--csv"],
        ["logs"],
        ["logs", "--follow"],
        ["migrate", "run"],
        ["migrate", "status"],
        ["migrate", "rollback"],
      ];
      for (const args of commands) {
        let code: number | undefined;
        const out = await printed(async () => code = await main(args));
        assertEquals(code, 1, args.join(" "));
        assertStringIncludes(out, "ZENITH_SERVER_URL");
      }
      assertEquals(seen.length, commands.length);
    });
    assertEquals(reached, []);
  } finally {
    await other.shutdown();
  }
});

Deno.test("licenses usage --csv: of the customer that was asked for", async () => {
  const asked: string[] = [];
  await withFakeServer((req) => {
    asked.push(new URL(req.url).search);
    return new Response("month,tenantId\n");
  }, async () => {
    const args = ["licenses", "usage", "--csv", "--month", "2026-12", "--tenant", "acme"];
    assertEquals(await main(args), 0);
  });
  assertEquals(asked, ["?month=2026-12&tenantId=acme"]);
});

Deno.test("calendar and email: each nested subcommand sends its own argument, or none", async () => {
  await withFakeServer(() => ({ results: [] }), async (seen) => {
    const range = ["--start", "2027-01-01T10:00:00Z", "--end", "2027-01-01T11:00:00Z"];
    assertEquals(await main(["calendar", "slots", "list", "chan1"]), 0);
    assertEquals(await main(["calendar", "slots", "create", "chan1", ...range]), 0);
    assertEquals(await main(["calendar", "slots", "book", "slot1", "--email", "a@b.co"]), 0);
    assertEquals(await main(["calendar", "events", "delete", "ev1"]), 0);
    assertEquals(await main(["email", "channels", "delete", "chan1"]), 0);
    assertEquals(seen.map((s) => `${s.method} ${s.path}`), [
      "GET /zen/calendar/channels/chan1/slots",
      "POST /zen/calendar/channels/chan1/slots",
      "POST /zen/calendar/slots/slot1/book",
      "DELETE /zen/calendar/events/ev1",
      "DELETE /zen/email/channels/chan1",
    ]);
    // Without it nothing is sent: before, the name of the subcommand was.
    for (
      const args of [
        ["calendar", "slots", "list"],
        ["calendar", "slots", "create", ...range],
        ["calendar", "channels", "delete"],
        ["calendar", "events", "delete"],
        ["calendar", "ics", "channel"],
        ["email", "channels", "delete"],
        ["email", "threads", "get"],
        ["email", "threads", "close"],
      ]
    ) assertEquals(await main(args), 1, args.join(" "));
    assertEquals(seen.length, 5);
  });
});

Deno.test("email and calendar channels create: host and credentials, never the password as an argument", async () => {
  await withFakeServer(() => ({ objectId: "c1" }), async (seen) => {
    const mail = ["email", "channels", "create", "--email", "a@b.co", "--provider", "imap"];
    const dav = ["calendar", "channels", "create", "--email", "a@b.co", "--provider", "caldav"];
    await withEnv({ ZENITH_CHANNEL_PASSWORD: "s3cret" }, async () => {
      const hosts = ["--imap-host", "imap.b.co", "--smtp-host", "smtp.b.co", "--smtp-port", "587"];
      assertEquals(await main([...mail, ...hosts]), 0);
      assertEquals(await main([...dav, "--url", "https://dav.b.co/a/", "--user", "ana"]), 0);
      assertEquals(await main(mail), 1, "needs --imap-host");
      assertEquals(await main(dav), 1, "needs --url");
    });
    assertEquals(seen.map((s) => s.body), [
      {
        name: "a@b.co",
        email: "a@b.co",
        provider: "imap",
        imapHost: "imap.b.co",
        smtpHost: "smtp.b.co",
        smtpPort: 587,
        credentials: { password: "s3cret" },
      },
      {
        name: "a@b.co",
        email: "a@b.co",
        provider: "caldav",
        url: "https://dav.b.co/a/",
        credentials: { user: "ana", password: "s3cret" },
      },
    ]);
  });
});

Deno.test("tables and logs: no control characters of the server; an object is readable", async () => {
  const nasty = "a\x1b]0;title\x07\x1b[1Ab\u009b2Jc\nd";
  await withFakeServer((req) => {
    const path = new URL(req.url).pathname;
    if (path === "/zen/automation/rules") {
      const trigger = { event: "Lead.*", className: "Lead" };
      return {
        results: [{ objectId: "r1", name: nasty, trigger, lastRunAt: { iso: "2027-01-01" } }],
      };
    }
    return { results: [{ level: "error", service: nasty, message: nasty }] };
  }, async () => {
    const table = await printed(() => main(["automation", "list"]));
    assertStringIncludes(table, "Lead.* Lead");
    assertStringIncludes(table, "2027-01-01");
    assertEquals(table.split("\n").length, 6, "one line per row");
    const logs = await printed(() => main(["logs"]));
    const json = await printed(() => main(["logs", "--json"]));
    assertEquals(JSON.parse(json).message, nasty, "--json keeps the text, escaped");
    // The colour of the level is the CLI's own.
    // deno-lint-ignore no-control-regex
    for (const out of [table, logs.replaceAll(/\x1b\[\d+m/g, ""), json]) {
      // deno-lint-ignore no-control-regex
      assert(!/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(out), JSON.stringify(out));
    }
  });
});

Deno.test("generate: a fresh zen init project needs nothing more than its .env", async () => {
  const dir = await tmp();
  await inDir(dir, () => runDevCommand("init", ["fresh"]));
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--no-check",
      "--config",
      new URL("../deno.json", import.meta.url).pathname,
      new URL("../zen.ts", import.meta.url).pathname,
      "generate",
      "openapi",
    ],
    cwd: join(dir, "fresh"),
    clearEnv: true,
    env: Object.fromEntries(
      Object.entries(Deno.env.toObject()).filter(([k]) => !k.startsWith("ZENITH_")),
    ),
    stdout: "null",
    stderr: "piped",
  }).output();
  assertEquals(out.code, 0, new TextDecoder().decode(out.stderr));
  await Deno.stat(join(dir, "fresh", "docs", "openapi.json"));
  await Deno.remove(dir, { recursive: true });
});

Deno.test(".env is read as deno run --env-file reads it, which is how zen dev runs the server", async () => {
  const dir = await tmp();
  await Deno.writeTextFile(
    join(dir, ".env"),
    [
      "# comment",
      "ZT_PLAIN=plain",
      "ZT_TWICE=first",
      "ZT_TWICE=second",
      'ZT_DOUBLE="quoted value" # comment',
      "ZT_SINGLE='single $ZT_PLAIN'",
      "ZT_COMMENT=with # comment",
      "export ZT_EXPORT=exported",
      "ZT_EQUALS=mongodb://h/db?a=b&c=d",
      'ZT_LINES="two\nlines"',
      "ZT_EXPAND=$ZT_PLAIN/x",
      'ZT_BRACES="${ZT_PLAIN}/$ZT_MISSING"',
      "ZT_EMPTY=",
      " ZT_SPACES = spaced ",
      'ZT_ESCAPE="a\\nb\\"c\\$d"',
      "ZT_HASH=abc#def",
      "ZT_DOLLARS=pa$$w\\$x$",
      'ZT_QUOTES=a"b"c',
      'ZT_AFTER="a"b',
      'ZT_TAB="a\\tb\\\\c"',
      "not a variable",
      "ZT_SET=from the file",
      "ZT_CRLF=windows\r",
      "ZT_LAST=last",
    ].join("\n"),
  );
  const show = `console.log(JSON.stringify(Object.fromEntries(
    Object.entries(Deno.env.toObject()).filter(([k]) => k.startsWith("ZT_")).sort())))`;
  const utils = new URL("../commands/_utils.ts", import.meta.url).href;
  const config = new URL("../deno.json", import.meta.url).pathname;
  await Deno.writeTextFile(join(dir, "theirs.ts"), show);
  await Deno.writeTextFile(
    join(dir, "ours.ts"),
    `const { loadDotEnv } = await import(${JSON.stringify(utils)}); await loadDotEnv(); ${show}`,
  );
  const run = async (args: string[]) => {
    const out = await new Deno.Command(Deno.execPath(), {
      args: ["run", "-A", "--no-check", "--config", config, ...args],
      cwd: dir,
      env: { ZT_SET: "from the environment" },
      stderr: "inherit",
    }).output();
    return JSON.parse(new TextDecoder().decode(out.stdout));
  };
  const theirs = await run(["--env-file=.env", "theirs.ts"]);
  assertEquals(theirs.ZT_DOUBLE, "quoted value");
  assertEquals(await run(["ours.ts"]), theirs);
  await Deno.remove(dir, { recursive: true });
});

Deno.test("deploy --target k8s: one replica, inside the cluster, with time to start", async () => {
  const { manifestOf } = await import("../commands/deploy.ts");
  const manifest = manifestOf("prod", "registry.example.com/app:1");
  assertStringIncludes(manifest, "replicas: 1\n");
  assertStringIncludes(manifest, "type: ClusterIP");
  assertStringIncludes(manifest, "startupProbe:");
  assertStringIncludes(manifest, "namespace: prod");
});

Deno.test("mtls-gen-dev: the pin is the one the engine computes, and no leftovers", async () => {
  const { computeSpkiPin } = await import("../../zenith-backend/src/traits/cluster/mtls.ts");
  const dir = await tmp();
  await inDir(dir, async () => {
    const out = await printed(async () => assertEquals(await main(["mtls-gen-dev"]), 0));
    const pin = await computeSpkiPin(await Deno.readTextFile(".zenith-tls/server.pem"));
    assertStringIncludes(out, `ZENITH_PEER_SPKI_PINS="${pin}"`);
    const files = [...Deno.readDirSync(".zenith-tls")].map((e) => e.name).sort();
    assertEquals(files, [
      "ca.key",
      "ca.pem",
      "client.key",
      "client.pem",
      "server.key",
      "server.pem",
    ]);
  });
  await Deno.remove(dir, { recursive: true });
});
