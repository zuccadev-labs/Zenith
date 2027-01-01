/**
 * @module @zenith/cli/zen
 *
 * The `zen` command. A Zenith project is
 *
 *   zen.config.ts   the app's configuration (reads .env)
 *   cloud/          cloud code: Zen.Cloud.define(...), triggers
 *   plugins/        the project's own plugins (verified against plugins.lock.json)
 *   .env            secrets, never committed
 *   deno.json       import map: @zuccadev-labs/zenith → the engine
 *
 * and the engine stays a dependency: `zen dev` runs the project with hot reload, `zen compile`
 * links it statically into one binary. Every other command comes from `commands/registry.ts`.
 *
 * Zenith's server SDK is the engine (`@zuccadev-labs/zenith`) plus this CLI. The client SDKs
 * (`sdk/`) only talk to a running server; they never create a project.
 *
 *   deno install -g -A --unstable-kv -n zen jsr:@zuccadev-labs/zenith-cli/zen
 *   zen init miapp
 */
import { parseArgs } from "@std/cli/parse-args";
import { ensureDir } from "@std/fs/ensure-dir";
import { expandGlob } from "@std/fs/expand-glob";
import { basename, fromFileUrl, join, relative, resolve, toFileUrl } from "@std/path";
import { commandTable, helpText } from "./commands/registry.ts";
import { setDevRunner } from "./commands/deploy.ts";
import { printable, setAllowInsecureHttp } from "./commands/_utils.ts";

/** Version of this CLI. Keep in step with zenith-cli/deno.json (a test checks it). */
export const VERSION = "0.21.0";

/** The engine release new projects depend on. Keep in step with zenith-backend/deno.json (a test checks it). */
export const ENGINE_VERSION = "0.21.0";
/** JSR specifier of the engine written into new projects' import map. */
export const ENGINE_JSR = `jsr:@zuccadev-labs/zenith@^${ENGINE_VERSION}`;

/** In the monorepo, the engine next to this CLI. */
const CORE_ENTRY = new URL("../zenith-backend/src/mod.ts", import.meta.url);
const CORE_DENO_JSON = new URL("../zenith-backend/deno.json", import.meta.url);
const CORE_DENO_LOCK = new URL("../zenith-backend/deno.lock", import.meta.url);

const exists = async (p: string): Promise<boolean> => {
  try {
    await Deno.lstat(p);
    return true;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return false;
    throw e;
  }
};

const randomHex = (bytes: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0"))
    .join("");

/**
 * Where a new project takes the engine from:
 * - "jsr": the published package. The default when zen was installed from JSR.
 * - "local": the monorepo's zenith-backend, to try engine changes before publishing. The default
 *   when zen runs from a checkout that has it.
 * ZENITH_ENGINE=jsr|local overrides the choice.
 */
export async function engineSource(): Promise<"jsr" | "local"> {
  const forced = Deno.env.get("ZENITH_ENGINE");
  if (forced === "jsr" || forced === "local") return forced;
  if (forced) throw new Error(`ZENITH_ENGINE=${forced}: usa "jsr" o "local".`);
  return CORE_ENTRY.protocol === "file:" && (await exists(fromFileUrl(CORE_ENTRY)))
    ? "local"
    : "jsr";
}

/** deno.json of a new project. From JSR the engine brings its own dependencies; locally, its import map comes along. */
/**
 * A string as a JavaScript literal for the generated .zenith/ files. JSON.stringify alone leaves U+2028/U+2029 (line
 * terminators in older parsers) and `<`/`>` as they are; file paths and plugin names come from the project tree.
 */
function codeString(value: string): string {
  return JSON.stringify(value).replace(
    /[<>\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * `target` as a path relative to the project `dir`, with `/` and a leading `./` or `../`. `deno compile` embeds the
 * engine either way, but the binary only finds a module named by a relative path: with the absolute `file://` URL
 * zen init used to write, a binary built from a checkout looked for the engine on disk, so it ran on the machine
 * that built it and nowhere else.
 */
export function projectRelative(dir: string, target: string): string {
  const rel = relative(dir, target).replaceAll("\\", "/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

async function projectDenoJson(source: "jsr" | "local", dir: string): Promise<string> {
  const base = {
    nodeModulesDir: "auto",
    unstable: ["kv"],
    tasks: { dev: "zen dev", compile: "zen compile" },
  };
  if (source === "jsr") {
    // Deno skips versions under a day old. That protects the project from third parties, and would also hide the
    // engine this very zen asks for on the day both are published: Zenith's own packages are exempt.
    const minimumDependencyAge = {
      age: "1440",
      exclude: ["zenith", "barrits", "syncbin-ffi"].map((n) => `jsr:@zuccadev-labs/${n}`),
    };
    return JSON.stringify(
      { imports: { "@zuccadev-labs/zenith": ENGINE_JSR }, ...base, minimumDependencyAge },
      null,
      2,
    ) + "\n";
  }
  const core = JSON.parse(await Deno.readTextFile(CORE_DENO_JSON));
  // The engine's own relative imports (`./src/…`) are relative to its deno.json, not to the project.
  const coreDir = fromFileUrl(new URL(".", CORE_DENO_JSON));
  const imports: Record<string, string> = {};
  for (const [k, v] of Object.entries<string>(core.imports ?? {})) {
    imports[k] = v.startsWith("./") || v.startsWith("../")
      ? projectRelative(dir, join(coreDir, v))
      : v;
  }
  return JSON.stringify(
    {
      imports: {
        ...imports,
        "@zuccadev-labs/zenith": projectRelative(dir, fromFileUrl(CORE_ENTRY)),
      },
      ...base,
      ...(core.minimumDependencyAge ? { minimumDependencyAge: core.minimumDependencyAge } : {}),
    },
    null,
    2,
  ) + "\n";
}

async function runInit(args: string[]): Promise<void> {
  const name = args[0];
  const source = await engineSource();
  if (name !== undefined && !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(name)) {
    throw new Error(
      `Nombre de proyecto no válido: ${JSON.stringify(name)} (letras, números, _ y -).`,
    );
  }
  const dir = name ? resolve(Deno.cwd(), name) : Deno.cwd();
  const appId = (name ?? (dir.split(/[\\/]/).pop() || "zenith_app")).replace(/[^A-Za-z0-9_]/g, "_");
  for (const f of ["zen.config.ts", "deno.json", ".env", "cloud/main.ts"]) {
    if (await exists(join(dir, f))) {
      throw new Error(`${join(dir, f)} ya existe: zen init no sobrescribe un proyecto.`);
    }
  }
  console.log(`🚀 Nuevo proyecto Zenith en ${dir}`);
  await ensureDir(join(dir, "cloud"));
  await ensureDir(join(dir, "plugins"));

  await Deno.writeTextFile(
    join(dir, ".env"),
    [
      `ZENITH_APP_ID=${appId}`,
      `# 64 bytes aleatorios. En producción, desde un gestor de secretos.`,
      `ZENITH_MASTER_KEY=${randomHex(64)}`,
      `ZENITH_DATABASE_URI=mongodb://127.0.0.1:27017/${appId}?directConnection=true`,
      `ZENITH_PORT=1409`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );

  await Deno.writeTextFile(
    join(dir, "zen.config.ts"),
    `// Configuración de la app. Los secretos vienen de .env (zen dev lo carga).
const env = (name: string): string => {
  const v = Deno.env.get(name);
  if (!v) throw new Error(\`Falta \${name}: defínelo en .env o en el entorno.\`);
  return v;
};
const port = Number(Deno.env.get("ZENITH_PORT") ?? "1409");

export default {
  appId: env("ZENITH_APP_ID"),
  masterKey: env("ZENITH_MASTER_KEY"),
  databaseURI: env("ZENITH_DATABASE_URI"),
  serverURL: \`http://localhost:\${port}\`,
  port,
  cloudCodePath: "./cloud/main.ts",
  pluginsPath: "./plugins",
  features: {},
  // Subidas a POST /files desde las apps: tamaño máximo, sin sesión no (allowedTypes cambia los tipos).
  files: { maxBytes: 10 * 1024 * 1024, allowAnonymous: false },
};
`,
  );

  await Deno.writeTextFile(
    join(dir, "cloud", "main.ts"),
    `import { Zen } from "@zuccadev-labs/zenith";

Zen.Cloud.define("hello", () => ({ message: "Hola desde Zenith Cloud Code" }));
`,
  );
  await Deno.writeTextFile(join(dir, "plugins", ".gitkeep"), "");
  await Deno.writeTextFile(join(dir, "deno.json"), await projectDenoJson(source, dir));
  // Locally, start from the engine's lockfile: the exact versions and hashes it was tested with.
  // From JSR, the first `zen dev` writes the project's own deno.lock (commit it).
  const lock = source === "local" && (await exists(fromFileUrl(CORE_DENO_LOCK)));
  if (lock) await Deno.copyFile(CORE_DENO_LOCK, join(dir, "deno.lock"));
  // trusted-keys.json (`zen plugin trust`) is versioned: without it a CI build skips the signatures. Added to the end of
  // a file the folder already has.
  const ignore = async (file: string, lines: string[]) => {
    const path = join(dir, file);
    await Deno.writeTextFile(path, `${await exists(path) ? "\n" : ""}${lines.join("\n")}\n`, {
      append: true,
    });
  };
  const local = [".zenith/*", "!.zenith/trusted-keys.json", ".zenith-tls"];
  await ignore(".gitignore", [
    ".env",
    ...local,
    "node_modules/",
    "/zenith-app",
    "/zenith-app.exe",
  ]);
  // No secret enters the context of `docker build` (zen deploy --target docker).
  await ignore(".dockerignore", ["**/.env", "**/.env.*", ...local, ".git", "node_modules"]);

  console.log(
    `✅ Creado: cloud/, plugins/, zen.config.ts, .env, deno.json, ${
      lock ? "deno.lock, " : ""
    }.gitignore, .dockerignore`,
  );
  console.log(
    `   Motor: ${source === "jsr" ? ENGINE_JSR : `${fromFileUrl(CORE_ENTRY)} (monorepo)`}`,
  );
  console.log(`\n   ${name ? `cd ${name} && ` : ""}zen dev`);
}

/**
 * .zenith/entry.ts: the program `zen dev` runs and `zen compile` links. With `staticLink`, cloud/ is imported
 * statically and plugins/ is linked as `linkedPlugins` (a compiled binary cannot import project files later):
 * the plugins are checked here, with the production rules, and the engine loads them from the binary instead
 * of reading plugins/ from disk, so each runs once and only the checked copy runs. Exported for the tests.
 */
export async function writeEntry(
  cwd: string,
  staticLink: boolean,
  cloudCodePaths?: readonly string[],
  /** `cloud` of each app, when zen.config.ts is a list of apps. */
  appClouds: readonly string[] = [],
): Promise<string> {
  const zenithDir = join(cwd, ".zenith");
  await ensureDir(zenithDir);
  const rel = (p: string) => `./${relative(zenithDir, p).replace(/\\/g, "/")}`;
  const imports: string[] = [];
  const linkedPlugins: string[] = [];
  const clouds: string[] = [];
  if (staticLink) {
    for (const p of new Set(appClouds)) {
      const path = p.startsWith("file:") ? fromFileUrl(p) : resolve(cwd, p);
      if (!(await exists(path))) throw new Error(`cloud not found: ${p}`);
      imports.push(`import cloud${clouds.length} from ${codeString(rel(path))};`);
      clouds.push(`  [${codeString(p)}, cloud${clouds.length}],`);
    }
    if (cloudCodePaths) {
      // Several micro-apps (cloudCodePath is a list): each entry module, in the order the engine loads them in dev.
      for (const p of cloudCodePaths) {
        const base = resolve(cwd, p.startsWith("file:") ? fromFileUrl(p) : p);
        const path = base.endsWith(".ts") || base.endsWith(".tsx") ? base : join(base, "main.ts");
        if (!(await exists(path))) throw new Error(`cloudCodePath entry not found: ${p}`);
        imports.push(`import ${codeString(rel(path))};`);
      }
    } else {
      for await (const e of expandGlob(join(cwd, "cloud/**/*.{ts,tsx}"))) {
        if (e.isFile) imports.push(`import ${codeString(rel(e.path))};`);
      }
    }
    for (const p of await checkLinkedPlugins(join(cwd, "plugins"), cwd)) {
      linkedPlugins.push(
        `  { name: ${codeString(p.name)}, sha256: ${codeString(p.sha256)}, load: () => import(${
          codeString(rel(p.path))
        }) },`,
      );
    }
  }
  // migrations/*.ts (`zen migrate create`), always static: `zen migrate run` applies them through the
  // server, which only knows the ones registered here. Name order is apply order.
  const migrationFiles: string[] = [];
  for await (const e of expandGlob(join(cwd, "migrations/*.ts"))) {
    if (e.isFile) migrationFiles.push(e.path);
  }
  migrationFiles.sort();
  const migrationImports = migrationFiles.map((p, i) =>
    `import * as migration${i} from ${codeString(rel(p))};`
  );
  const migrationList = migrationFiles.map((p, i) =>
    `  { name: ${
      codeString(basename(p).replace(/\.ts$/, ""))
    }, up: migration${i}.up, down: migration${i}.down },`
  );
  await Deno.writeTextFile(
    join(zenithDir, "manifest.ts"),
    `// Generado por zen. No editar.\n${
      [...imports, ...migrationImports].join("\n")
    }\nexport const linked = ${imports.length + linkedPlugins.length};\n` +
      `// Linked plugins: checked by zen compile, loaded by the engine instead of plugins/ on disk.\n` +
      `export const plugins = ${
        staticLink ? `[\n${linkedPlugins.join("\n")}\n]` : "undefined"
      };\n` +
      `// Cloud Code of each app, by its \`cloud\` in zen.config.ts: a binary cannot import it later.\n` +
      `export const clouds = ${
        staticLink ? `new Map<string, unknown>([\n${clouds.join("\n")}\n])` : "undefined"
      };\n` +
      `export const migrations = [\n${migrationList.join("\n")}\n];\n`,
  );
  const entry = join(zenithDir, "entry.ts");
  await Deno.writeTextFile(
    entry,
    `// Generado por zen. No editar.
import * as zenith from "@zuccadev-labs/zenith";
import config from "../zen.config.ts";
import { clouds, migrations, plugins } from "./manifest.ts";

const several = Array.isArray(config) ? config as any[] : undefined;
// The interface: ZENITH_HOSTNAME, else zen.config.ts \`hostname\`, else every interface (0.0.0.0).
const hostname: string | undefined = Deno.env.get("ZENITH_HOSTNAME") ||
  (several ? several[0]?.config : config as any)?.hostname || undefined;
if (several) await serveSeveral(several);
else await serveOne();

// zen.config.ts is a list of apps: each with its path, its database and its own Cloud Code.
async function serveSeveral(apps: any[]) {
  if (!apps.length) throw new Error("zen.config.ts: the list of apps is empty.");
  if (!(zenith as any).serveZenith) throw new Error("A list of apps in zen.config.ts needs a newer @zuccadev-labs/zenith.");
  const { engines } = await (zenith as any).serveZenith(
    apps.map((app) => {
      const linked = clouds && typeof app.cloud !== "function" && app.cloud ? clouds.get(String(app.cloud)) : app.cloud;
      if (app.cloud && !linked) throw new Error(\`cloud \${app.cloud} is not in this binary: write it in zen.config.ts as a fixed path.\`);
      return { ...app, cloud: linked, config: plugins ? { ...app.config, linkedPlugins: plugins } : app.config };
    }),
    { hostname, signals: ${staticLink} },
  );
  for (const engine of engines) for (const m of migrations) (engine as any).migrations?.register(m);
}

async function serveOne() {
const { engine, handler } = await zenith.createZenithApp(
  (plugins ? { ...config, linkedPlugins: plugins } : config) as any,
);
if (!handler) throw new Error("Zenith started without HTTP routes.");
// migrations/ of the project: zen migrate status|run|rollback works on these.
for (const m of migrations) (engine as any).migrations?.register(m);
const port = (config as any).port ?? 1409;
const ready = (engine as any).observability?.ready as (() => Promise<{ status?: string }>) | undefined;
const server = Deno.serve({ port, ...(hostname ? { hostname } : {}) }, async (req, info) => {
  // Probes for Kubernetes and load balancers, without the Application-Id every other route needs (zen deploy's
  // manifest cannot know it: it lives in a Secret). They say only whether the process and its database answer.
  const path = new URL(req.url).pathname;
  if (req.method === "GET" && (path === "/healthz" || path === "/readyz")) {
    if (path === "/healthz" || !ready) return Response.json({ status: "ok" });
    const report = await ready();
    return Response.json(report, { status: report.status === "ready" ? 200 : 503 });
  }
  // The pipeline needs the client address: master key only from localhost, limits per client.
  (req as unknown as { __socketAddr: Deno.NetAddr }).__socketAddr = info.remoteAddr as Deno.NetAddr;
  return handler(req);
});
${
      // Not in development: under `deno --watch` a handled signal leaves the watcher waiting, and Ctrl+C would not stop it.
      staticLink
        ? `// SIGTERM or SIGINT: finish the requests in progress and stop the background work (engine 0.5.1 or later).
(zenith as any).shutdownOnSignal?.(() => server, [engine]);
`
        : ""}console.log(\`🌐 Zenith en http://\${hostname ?? "localhost"}:\${port}\`);
}
`,
  );
  return entry;
}

/**
 * The plugins `zen compile` links: every `.ts`/`.js` at the top of plugins/, checked as production boots
 * them (hash in plugins.lock.json, signature when there is a trust store). One that fails stops the build.
 */
async function checkLinkedPlugins(
  dir: string,
  cwd: string,
): Promise<{ name: string; path: string; sha256: string }[]> {
  const { checkPlugins } = await import("@zuccadev-labs/zenith/plugin-signing");
  const checked = await checkPlugins(dir, {
    production: true,
    lockfilePath: join(cwd, "plugins.lock.json"),
    log: () => {},
  });
  if (!checked) return [];
  const failed = checked.filter((p) => p.error);
  if (failed.length > 0) {
    throw new Error(
      `No se enlaza ningún plugin que no pase las comprobaciones de producción:\n${
        failed.map((p) => `  - ${p.error!.message}`).join("\n")
      }`,
    );
  }
  for (const p of checked) {
    console.log(
      `  🔌 ${p.name} [SHA-256 ${p.sha256.slice(0, 16)}…]${
        p.signedBy ? ` firmado por ${p.signedBy.author}` : ""
      }`,
    );
  }
  return checked;
}

async function requireProject(cwd: string): Promise<void> {
  for (const f of ["zen.config.ts", "deno.json"]) {
    if (!(await exists(join(cwd, f)))) {
      throw new Error(`No hay ${f} en ${cwd}: ¿es un proyecto Zenith? (zen init)`);
    }
  }
}

async function runDev(): Promise<void> {
  const cwd = Deno.cwd();
  await requireProject(cwd);
  const entry = await writeEntry(cwd, false);
  console.log("🛠️  Zenith en desarrollo (recarga en caliente)…");
  const envFile = (await exists(join(cwd, ".env"))) ? ["--env-file=.env"] : [];
  const child = new Deno.Command(Deno.execPath(), {
    args: [
      "run",
      "-A",
      "--unstable-kv",
      "--no-check",
      "--watch",
      ...envFile,
      "--config",
      join(cwd, "deno.json"),
      entry,
      "--mode=development",
    ],
    cwd,
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  // Stopping `zen dev` stops the server too (otherwise it is left running, orphaned).
  const signals: Deno.Signal[] = Deno.build.os === "windows" ? ["SIGINT"] : ["SIGINT", "SIGTERM"];
  const stop = () => {
    try {
      child.kill("SIGTERM");
    } catch (_e) { /* already gone */ }
  };
  for (const s of signals) Deno.addSignalListener(s, stop);
  const status = await child.status;
  for (const s of signals) Deno.removeSignalListener(s, stop);
  if (!status.success && status.signal === null) Deno.exit(status.code);
}

/** What `zen compile` links by name instead of every file under cloud/. */
export interface LinkedCloudCode {
  /** The modules every app shares (`cloudCodePath`), in order. */
  paths: string[];
  /** The `cloud` of each app, when zen.config.ts is a list of apps. */
  clouds: string[];
}

/**
 * The Cloud Code zen.config.ts names one by one: a `cloudCodePath` that is a list (several micro-apps), or a list of
 * apps. Read with the project's own import map; undefined for a single path, which keeps linking all of cloud/.
 */
export async function readCloudCode(cwd: string): Promise<LinkedCloudCode | undefined> {
  // Loading zen.config.ts runs it, and a production config often needs its secrets at load time: only load it when
  // it may be a list of apps, or cloudCodePath a list. Absent, or a quoted path, keeps linking every file under cloud/.
  const source = await Deno.readTextFile(join(cwd, "zen.config.ts")).catch(() => "");
  const mayBeApps = !/export\s+default\s*\{/.test(source) &&
    (/export\s+default\s*\[/.test(source) || /\bpath\s*:/.test(source));
  if (
    !mayBeApps &&
    (!/cloudCodePath\s*:/.test(source) || /cloudCodePath\s*:\s*["'`]/.test(source))
  ) {
    return undefined;
  }
  const out = await new Deno.Command(Deno.execPath(), {
    args: [
      "eval",
      "--no-check",
      "--config",
      join(cwd, "deno.json"),
      `const { default: c } = await import(${
        JSON.stringify(toFileUrl(join(cwd, "zen.config.ts")).href)
      });` +
      `const apps = Array.isArray(c) ? c : null;` +
      `const paths = apps ? [...new Set(apps.flatMap((a) => a?.config?.cloudCodePath ?? []))] : c?.cloudCodePath;` +
      `const clouds = (apps ?? []).flatMap((a) => a?.cloud && typeof a.cloud !== "function" ? [String(a.cloud)] : []);` +
      `console.log(JSON.stringify(Array.isArray(paths) ? { paths, clouds } : null));`,
    ],
    cwd,
    env: { ...Deno.env.toObject(), NO_COLOR: "1" },
    stdout: "piped",
    stderr: "inherit",
  }).output();
  if (!out.success) {
    throw new Error(
      "zen.config.ts could not be loaded to read which Cloud Code it names (see the error above). If it needs " +
        "environment variables at load time, set them for zen compile too.",
    );
  }
  const lines = new TextDecoder().decode(out.stdout).trim().split("\n");
  const named = JSON.parse(lines[lines.length - 1]) as LinkedCloudCode | null;
  if (named === null) return undefined;
  if (!named.paths.every((p) => typeof p === "string")) {
    throw new Error("cloudCodePath must be a path or a list of paths.");
  }
  return named;
}

async function runCompile(args: string[]): Promise<void> {
  const cwd = Deno.cwd();
  await requireProject(cwd);
  const flags = parseArgs(args, { string: ["output", "include"], collect: ["include"] });
  const output = resolve(cwd, flags.output ?? "zenith-app");
  const code = await readCloudCode(cwd);
  const entry = await writeEntry(cwd, true, code?.paths, code?.clouds);
  console.log("📦 Compilando el proyecto en un binario…");
  const status = await new Deno.Command(Deno.execPath(), {
    args: [
      "compile",
      "--unstable-kv",
      "--no-check",
      "--allow-net",
      "--allow-read",
      "--allow-env",
      "--allow-write",
      "--allow-sys",
      "--allow-ffi",
      "--config",
      join(cwd, "deno.json"),
      "--output",
      output,
      ...flags.include.flatMap((path) => ["--include", resolve(cwd, path)]),
      entry,
      "--mode=production",
    ],
    cwd,
    stdout: "inherit",
    stderr: "inherit",
  }).spawn().status;
  if (!status.success) throw new Error("La compilación falló.");
  console.log(`✅ ${output}`);
}

/** `init`, `dev`, `compile`: used by the registry. */
export async function runDevCommand(
  name: "init" | "dev" | "compile",
  args: string[],
): Promise<void> {
  if (name === "init") return await runInit(args);
  if (name === "dev") return await runDev();
  return await runCompile(args);
}

/** Runs `argv` (command first). `binary` is the name shown in help. Returns the exit code. */
export async function main(argv: string[], binary = "zen"): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(helpText(binary, VERSION));
    return 0;
  }
  if (cmd === "version" || cmd === "--version") {
    console.log(`${binary} v${VERSION}`);
    return 0;
  }
  const command = commandTable().get(cmd);
  if (!command) {
    console.error(`❌ Comando desconocido: ${cmd}. Usa: ${binary} --help`);
    return 1;
  }
  // Here and not in each command: asking for help never runs one.
  if (rest.includes("--help") || rest.includes("-h")) {
    console.log((await command.help()).trim());
    return 0;
  }
  // Global opt-in, valid for every command that talks to a server (commands/_utils.ts, checkCredentialTarget).
  setAllowInsecureHttp(rest.includes("--allow-insecure-http"));
  try {
    await command.run(rest.filter((a) => a !== "--allow-insecure-http"));
    return 0;
  } catch (e) {
    console.error(`❌ ${printable((e as Error).message ?? e)}`);
    return 1;
  }
}

setDevRunner(runDevCommand);

if (import.meta.main) Deno.exit(await main(Deno.args, "zen"));
