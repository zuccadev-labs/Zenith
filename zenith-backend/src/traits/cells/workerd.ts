/**
 * @module @zenith/traits/cells/workerd
 *
 * The `workerd` provider (ADR-025), **experimental**: Zenith's cell classes run in workerd
 * (https://github.com/cloudflare/workerd, Apache-2.0) instead of this process. Three pieces:
 *
 * 1. **Project generator** (`generateWorkerdProject`): writes a Wrangler project (`wrangler.json` with
 *    the Durable Object bindings and the `new_sqlite_classes` migration, plus an entry module). The entry
 *    exports the cell classes (wrapped as `DurableObject` subclasses, which RPC needs) and a small Worker
 *    that exposes them to Zenith under
 *    `/__zenith/cells/<BINDING>/<name:…|id:…>/{rpc/<method>|fetch/<path>|id}` and
 *    `/__zenith/cells/<BINDING>/new-id`, behind a bearer token (`ZENITH_CELLS_TOKEN`, fail closed). The
 *    token is a required secret of the project: workerd reads it from its environment and refuses to
 *    start without it, so it is never written to the project.
 * 2. **Runner** (`startWorkerd`): runs one local node, for development and tests. In production the
 *    operator runs `workerd serve` under their own supervisor. Zenith never installs or downloads
 *    workerd: `bin` or `WORKERD_BIN` names the executable of `WORKERD_VERSION`.
 * 3. **Client** (`WorkerdCellsClient`): a `DurableObjectNamespace` whose stubs reach the cells over HTTP.
 *
 * What a cell gets from Zenith (`grants`: `db`, `ai`, functions, agents, queues) goes back over HTTP with the grant of
 * the call it serves (grant.ts). workerd only lets a Worker reach public addresses, so such a project also has a
 * `workerd.capnp`, whose one opening is Zenith's own address, and it is that file that is served.
 *
 * Limits: a cell module must be self-contained (one JavaScript file; TypeScript or imports need esbuild, which only a
 * project without calls to Zenith can use) and `newUniqueId()` is asynchronous (`newUniqueIdAsync()`).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { AGENT_SESSIONS_BINDING } from "./agent-cell.ts";
import { type CellCallContext, checkGrants } from "./grant.ts";
import { D1_CELL_CLASS } from "./d1.ts";
import { KV_CELL_CLASS } from "./kv.ts";
import { CRON_CELL_CLASS } from "./cron-cell.ts";
import { WORKFLOW_BINDING } from "./workflow.ts";
import {
  cellDecode,
  cellEncode,
  type CellErrorInfo,
  cellErrorOf,
  CellSocket,
  NOT_RPC,
} from "./portable.ts";
import { CellError, type DurableObjectId, type DurableObjectNamespace } from "./types.ts";
import type { KeptSocket } from "./renewal.ts";
import {
  type CellOutcome,
  CONTEXT_HEADER,
  ERROR_HEADER,
  RUNTIME_SOURCE,
  SOCKET_HEADER,
  type WorkerdCellsProject,
} from "./workerd-runtime.ts";

/**
 * The workerd release this provider is written for and tested with: the version of the npm package
 * `workerd`, `1.<yyyymmdd>.<n>`. The only place that pins it.
 */
export const WORKERD_VERSION = "1.20261217.1";

/** The variable (and Worker secret) that carries the bearer token. */
const TOKEN = "ZENITH_CELLS_TOKEN";

/** A cell class to deploy to workerd. */
export interface WorkerdCellClass {
  /** Exported class name (also the Durable Object `class_name`). */
  className: string;
  /** Binding name in `env` (default: the class name). */
  binding?: string;
  /**
   * Path of the module that exports the class. A self-contained `.js` or `.mjs` file runs as it is; any
   * other extension makes workerd bundle the project with esbuild, which the operator installs.
   */
  module: string;
}

/** Options of `generateWorkerdProject`. */
export interface WorkerdProjectOptions {
  /** Worker name: part of the cell ids and of the state directory, so renaming it reaches new, empty cells. */
  name: string;
  /** Directory to write the project to (created if needed). */
  outDir: string;
  /** The cell classes. */
  classes: WorkerdCellClass[];
  /** The workflows: each module exports a class with `run(event, step)`, as in `Zen.Cells.defineWorkflow`. */
  workflows?: WorkerdCellClass[];
  /** Adds the class of the cron triggers, for an app with `cells.crons`. */
  crons?: boolean;
  /** Wrangler `compatibility_date` (default `"2026-01-01"`). */
  compatibilityDate?: string;
  /** Plain variables for every cell (`vars`). Never put secrets here: they are written to the project. */
  vars?: Record<string, string>;
  /**
   * Bundle with esbuild, which TypeScript modules and modules with imports need (default: only when a
   * module is not `.js` or `.mjs`). workerd looks for esbuild in `WORKERD_ESBUILD`, node_modules or `PATH`.
   */
  bundle?: boolean;
  /**
   * What each binding gets from Zenith: the same as `cells.grants` in the app's configuration, which is the one that
   * decides. Here it says what `env` shows.
   */
  grants?: Readonly<Record<string, readonly string[]>>;
  /**
   * Zenith's URL as workerd reaches it, which the grants other than `kv:` need: `https`, or `http` only to loopback.
   */
  zenithURL?: string;
  /** Adds the class of the agents' sessions (`AGENT_SESSIONS`), for an app with the agents piece. */
  agentSessions?: boolean;
}

/** The generated `wrangler.json`. */
export interface WorkerdWranglerConfig {
  /** Worker name. */
  name: string;
  /** Entry module. */
  main: string;
  /** Whether workerd loads the modules as they are, without esbuild. */
  no_bundle?: true;
  /** Compatibility date. */
  compatibility_date: string;
  /** Compatibility flags: the entry keeps each call's identity in an `AsyncLocalStorage`. */
  compatibility_flags: string[];
  /** Durable Object bindings. */
  durable_objects: { bindings: Array<{ name: string; class_name: string }> };
  /** The SQLite-class migration. */
  migrations: Array<{ tag: string; new_sqlite_classes: string[] }>;
  /** Secrets workerd takes from its environment; it does not start without them. */
  secrets: { required: string[] };
  /** Plain variables. */
  vars?: Record<string, string>;
}

/** What `generateWorkerdProject` wrote. */
export interface WorkerdProject {
  /** Project directory. */
  dir: string;
  /** Path of `wrangler.json`. */
  wranglerPath: string;
  /** Path of the entry module (imports `cloudflare:workers`: only workerd loads it). */
  entryPath: string;
  /** Path of the router module (the default export of the entry; plain JavaScript). */
  routerPath: string;
  /** Each source module and its copy, relative to `dir`. */
  modules: Record<string, string>;
  /** The configuration written. */
  config: WorkerdWranglerConfig;
  /** Path of `workerd.capnp`, when the cells call Zenith: `workerd serve` takes it instead of the directory. */
  capnpPath?: string;
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const ENTRY = "zenith-entry.js";
const ROUTER = "zenith-router.js";
const RUNTIME = "zenith-runtime.js";
const CAPNP = "workerd.capnp";
const KV_BINDING = `__${KV_CELL_CLASS}`;

interface ProjectClass {
  className: string;
  binding: string;
  /** Its module; without one, a class of the runtime. */
  module?: string;
  /** Its name, when it is a workflow. */
  workflow?: string;
}

/** Every class of the project, and what they get from Zenith. */
function projectOf(options: Omit<WorkerdProjectOptions, "outDir">) {
  const classes: ProjectClass[] = options.classes.map((c) => ({
    ...{ className: c.className, binding: c.binding ?? c.className, module: c.module },
  }));
  for (const { className, binding: workflow = className, module } of options.workflows ?? []) {
    classes.push({ className, binding: `${WORKFLOW_BINDING}${workflow}`, module, workflow });
  }
  const names = classes.map((c) => c.workflow ?? c.binding);
  const twice = names.find((n, i) => names.indexOf(n) < i);
  if (twice) throw new CellError("bad_request", `duplicated binding "${twice}"`);
  if (options.crons) {
    classes.push({ className: CRON_CELL_CLASS, binding: `__${CRON_CELL_CLASS}` });
  }
  const grants: Record<string, readonly string[]> = { ...(options.grants ?? {}) };
  if (options.agentSessions) {
    classes.push({ className: "ZenithAgentSession", binding: AGENT_SESSIONS_BINDING });
    grants[AGENT_SESSIONS_BINDING] ??= ["agents"];
  }
  checkGrants(grants, [...Object.keys(options.vars ?? {}), ...classes.map((c) => c.binding)]);
  const orphan = Object.keys(grants).find((b) =>
    !classes.some((c) => (c.workflow ?? c.binding) === b)
  );
  if (orphan) throw new CellError("bad_request", `grants.${orphan}: no class has that binding`);
  const all = Object.values(grants).flat();
  if (all.some((g) => g.startsWith("kv:"))) {
    classes.push({ className: KV_CELL_CLASS, binding: KV_BINDING });
  }
  if (all.some((g) => g.startsWith("d1:"))) {
    classes.push({ className: D1_CELL_CLASS, binding: `__${D1_CELL_CLASS}` });
  }
  const callsZenith = all.some((g) => !g.startsWith("kv:"));
  let url: string | undefined;
  if (callsZenith) {
    if (!options.zenithURL) {
      throw new CellError("bad_request", "zenithURL: these grants need the URL of Zenith");
    }
    url = checkWorkerdUrl(options.zenithURL, "zenithURL");
  }
  const project: WorkerdCellsProject = {
    ...{ url, grants, namespaces: classes.map((c) => c.binding) },
  };
  return { classes, project };
}

/** The `wrangler.json` for `options` (pure; `generateWorkerdProject` writes it). */
export function workerdWranglerConfig(
  options: Omit<WorkerdProjectOptions, "outDir">,
): WorkerdWranglerConfig {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(options.name)) {
    throw new CellError("bad_request", `invalid workerd worker name "${options.name}"`);
  }
  const given = [...options.classes, ...(options.workflows ?? [])];
  if (!given.length) throw new CellError("bad_request", "no cell classes to deploy");
  const bindings = new Set<string>();
  for (const c of given) {
    const b = c.binding ?? c.className;
    if (!IDENT.test(c.className) || !IDENT.test(b)) {
      throw new CellError("bad_request", `invalid class or binding name "${c.className}"/"${b}"`);
    }
    if (bindings.has(b)) throw new CellError("bad_request", `duplicated binding "${b}"`);
    bindings.add(b);
  }
  const { classes, project } = projectOf(options);
  if (bindings.has(TOKEN) || Object.hasOwn(options.vars ?? {}, TOKEN)) {
    throw new CellError(
      "bad_request",
      `${TOKEN} is a secret of the Worker: not a binding nor a var`,
    );
  }
  const bundle = options.bundle ?? given.some((c) => !/\.m?js$/i.test(c.module));
  if (bundle && project.url) {
    throw new CellError(
      "unsupported",
      "cells that call Zenith need self-contained .js or .mjs modules: bundle them before (esbuild --bundle)",
    );
  }
  const config: WorkerdWranglerConfig = {
    name: options.name,
    main: ENTRY,
    ...(bundle ? {} : { no_bundle: true as const }),
    compatibility_date: options.compatibilityDate ?? "2026-01-01",
    compatibility_flags: ["nodejs_als"],
    durable_objects: {
      bindings: classes.map((c) => ({ name: c.binding, class_name: c.className })),
    },
    migrations: [{ tag: "v1", new_sqlite_classes: classes.map((c) => c.className) }],
    secrets: { required: [TOKEN] },
  };
  if (options.vars && Object.keys(options.vars).length) config.vars = { ...options.vars };
  return config;
}

/**
 * The entry module. workerd and Cloudflare only accept RPC on classes that extend `DurableObject` from
 * `cloudflare:workers`, which Deno cannot import; so cell modules stay plain classes (portable to the
 * local provider) and the entry wraps each one in a `DurableObject` that holds an instance of it, runs each event as
 * whoever asked for it and gives it its bindings (workerd-runtime.ts). A class without `file` is one of the runtime's.
 */
export function workerdEntryModule(
  classes: Array<{ className: string; binding?: string; file?: string; workflow?: string }>,
  project: WorkerdCellsProject = {
    grants: {},
    namespaces: classes.map((c) => c.binding ?? c.className),
  },
): string {
  const own: Record<string, string> = {
    [KV_CELL_CLASS]: "ZenithKVCell",
    [D1_CELL_CLASS]: "ZenithD1Cell",
    [CRON_CELL_CLASS]: "ZenithCronCell",
    ZenithAgentSession: "AgentSessionCell",
  };
  const imports = classes.flatMap((c, i) =>
    c.file ? [`import { ${c.className} as __Zc${i} } from ${JSON.stringify(`./${c.file}`)};`] : []
  ).join("\n");
  const exports = classes.map((c, i) => {
    const name = JSON.stringify(c.workflow ?? c.binding ?? c.className);
    const cls = c.file ? `__Zc${i}` : own[c.className];
    return `export const ${c.className} = cells.wrap(${
      c.workflow === undefined ? cls : `workflowCell(${cls}, ${name})`
    }, DurableObject, ${name});`;
  }).join("\n");
  return `// Generated by Zenith (cells, workerd provider). Do not edit: regenerate it.
import { DurableObject } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import router from "./${ROUTER}";
import { AgentSessionCell, workerdCells, workflowCell, ZenithCronCell, ZenithD1Cell, ZenithKVCell } from "./${RUNTIME}";
${imports}

const cells = workerdCells(new AsyncLocalStorage(), ${JSON.stringify(project, null, 2)});
${exports}
export default router;
`;
}

/** The `workerd.capnp` of a project that calls Zenith: the same Worker and state, and a way out to Zenith alone. */
function capnpConfig(
  options: Omit<WorkerdProjectOptions, "outDir">,
  config: WorkerdWranglerConfig,
  files: string[],
  zenithURL: string,
): string {
  const q = (v: string) => {
    // deno-lint-ignore no-control-regex
    if (/[\x00-\x08\x0b-\x1f\x7f]/.test(v)) {
      throw new CellError("bad_request", "a control character in a name or a var");
    }
    const escaped = v.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n").replaceAll("\t", "\\t");
    return `"${escaped}"`;
  };
  const list = (rows: string[]) => `[\n${rows.map((r) => `        ${r},`).join("\n")}\n      ]`;
  const u = new URL(zenithURL);
  const tls = u.protocol === "https:";
  const address = `${u.hostname}:${u.port || (tls ? 443 : 80)}`;
  const out = tls
    ? `https = (options = (), tlsOptions = (trustBrowserCas = true), certificateHost = ${
      q(u.hostname)
    })`
    : "http = ()";
  const classes = config.durable_objects.bindings;
  return `# Generated by Zenith (cells, workerd provider). Do not edit: regenerate it.
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = ${q(options.name)}, worker = (
      modules = ${list(files.map((f) => `(name = ${q(f)}, esModule = embed ${q(f)})`))},
      compatibilityDate = ${q(config.compatibility_date)},
      compatibilityFlags = [${config.compatibility_flags.map(q).join(", ")}],
      bindings = ${
    list([
      ...classes.map((c) => `(name = ${q(c.name)}, durableObjectNamespace = ${q(c.class_name)})`),
      ...Object.entries(config.vars ?? {}).map(([k, v]) => `(name = ${q(k)}, text = ${q(v)})`),
      `(name = ${q(TOKEN)}, fromEnvironment = ${q(TOKEN)})`,
      `(name = "ZENITH", service = "zenith")`,
    ])
  },
      durableObjectNamespaces = ${
    list(classes.map((c) =>
      `(className = ${q(c.class_name)}, uniqueKey = ${
        q(`${options.name}-${c.class_name}`)
      }, enableSql = true)`
    ))
  },
      durableObjectStorage = (localDisk = "do-storage"),
    )),
    (name = "do-storage", disk = (writable = true)),
    (name = "zenith", external = (address = ${q(address)}, ${out})),
  ],
  sockets = [(name = "http", http = (), service = ${q(options.name)})],
);
`;
}

/** The Worker that exposes the cells to Zenith (no imports: it also runs in Deno, for tests). */
export function workerdRouterModule(): string {
  return `// Generated by Zenith (cells, workerd provider). Do not edit: regenerate it.
const PREFIX = "/__zenith/cells/";
const json = (status, body) => Response.json(body, { status });

function sameToken(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function idOf(ns, spec) {
  if (spec.startsWith("name:")) return ns.idFromName(decodeURIComponent(spec.slice(5)));
  if (spec.startsWith("id:")) return ns.idFromString(spec.slice(3));
  throw new TypeError("cell spec must be name:<name> or id:<hex>");
}

// workerd marks the errors of the cell's own code as remote; retryable or overloaded without that mark
// means the cell was not reached (its node died, or it is overloaded).
const unreachable = (e) => !e?.remote && Boolean(e?.retryable || e?.overloaded);

// A client cannot read why a WebSocket did not open. Zenith's asks for one of two protocols: with the second one, the
// first message is the answer of the cell.
async function opened(r) {
  const ok = r.status === 101 && r.webSocket;
  let webSocket = r.webSocket;
  if (!ok) {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    server.send(JSON.stringify({ status: r.status, headers: [...r.headers], body: await r.text() }));
    server.close(1000);
    webSocket = client;
  }
  const headers = { "sec-websocket-protocol": ok ? "zenith-open" : "zenith-refused" };
  return new Response(null, { status: 101, webSocket, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(PREFIX)) return json(404, { error: "not found" });
    if (!env.ZENITH_CELLS_TOKEN) return json(503, { error: "ZENITH_CELLS_TOKEN is not set" });
    const auth = request.headers.get("authorization") ?? "";
    if (!sameToken(auth, "Bearer " + env.ZENITH_CELLS_TOKEN)) return json(401, { error: "unauthorized" });
    const parts = url.pathname.slice(PREFIX.length).split("/");
    const ns = env[parts[0]];
    if (!ns || typeof ns.idFromName !== "function") return json(404, { error: "unknown binding" });
    try {
      if (parts[1] === "new-id" && request.method === "POST") {
        return json(200, { id: ns.newUniqueId().toString() });
      }
      const id = idOf(ns, parts[1] ?? "");
      const op = parts[2];
      if (op === "id") return json(200, { id: id.toString(), name: id.name ?? null });
      const stub = ns.get(id);
      if (op === "rpc" && request.method === "POST" && parts[3]) {
        const { args = [], context = null } = await request.json();
        return json(200, await stub.zenithCall(context, decodeURIComponent(parts[3]), args));
      }
      if (op === "renew" && request.method === "POST") {
        const { socket, context } = await request.json();
        return json(200, { renewed: await stub.zenithRenew(socket, context) });
      }
      if (op === "fetch") {
        const headers = new Headers(request.headers);
        headers.delete("authorization");
        const target = new URL("/" + parts.slice(3).join("/") + url.search, url);
        const socket = (headers.get("sec-websocket-protocol") ?? "").startsWith("zenith-open");
        if (socket) {
          const own = headers.get("zenith-cells-protocol");
          headers.delete("zenith-cells-protocol");
          own ? headers.set("sec-websocket-protocol", own) : headers.delete("sec-websocket-protocol");
        }
        const r = await stub.fetch(new Request(target, { method: request.method, headers, body: request.body }));
        return socket ? await opened(r) : r;
      }
      return json(404, { error: "unknown operation" });
    } catch (e) {
      return json(unreachable(e) ? 503 : 400, { error: String(e?.message ?? e) });
    }
  },
};
`;
}

/** Writes the Wrangler project of `options` (and copies each module into it). */
export async function generateWorkerdProject(
  options: WorkerdProjectOptions,
): Promise<WorkerdProject> {
  const config = workerdWranglerConfig(options);
  const { classes, project } = projectOf(options);
  const dir = options.outDir;
  await Deno.mkdir(`${dir}/cells`, { recursive: true });
  const files: Array<{ className: string; binding: string; file?: string; workflow?: string }> = [];
  const copied = new Map<string, string>();
  for (const { className, binding, module, workflow } of classes) {
    if (!module) {
      files.push({ className, binding });
      continue;
    }
    let file = copied.get(module);
    if (!file) {
      const base = module.split(/[\\/]/).pop()!;
      file = `cells/${copied.size}-${base}`;
      await Deno.copyFile(module, `${dir}/${file}`);
      copied.set(module, file);
    }
    files.push({ className, binding, file, workflow });
  }
  const wranglerPath = `${dir}/wrangler.json`;
  const entryPath = `${dir}/${ENTRY}`;
  const routerPath = `${dir}/${ROUTER}`;
  await Deno.writeTextFile(wranglerPath, JSON.stringify(config, null, 2) + "\n");
  await Deno.writeTextFile(entryPath, workerdEntryModule(files, project));
  await Deno.writeTextFile(routerPath, workerdRouterModule());
  await Deno.writeTextFile(
    `${dir}/${RUNTIME}`,
    `// Generated by Zenith (cells, workerd provider). Do not edit: regenerate it.\n${RUNTIME_SOURCE}\n`,
  );
  await Deno.writeTextFile(`${dir}/.gitignore`, ".cloudflare/\n");
  const modules = Object.fromEntries(copied);
  const written = { dir, wranglerPath, entryPath, routerPath, modules, config };
  const capnpPath = `${dir}/${CAPNP}`;
  if (!project.url) {
    // One of an earlier project here would be served instead of this one.
    await Deno.remove(capnpPath).catch(() => {});
    return written;
  }
  const embedded = [ENTRY, ROUTER, RUNTIME, ...copied.values()];
  await Deno.writeTextFile(capnpPath, capnpConfig(options, config, embedded, project.url));
  return { ...written, capnpPath };
}

/** Options of `startWorkerd`. */
export interface WorkerdNodeOptions {
  /** The generated project. */
  projectDir: string;
  /** Port of the Worker listener, always on 127.0.0.1. */
  port: number;
  /** The bearer token; it reaches workerd as the environment variable `ZENITH_CELLS_TOKEN`. */
  token: string;
  /** Path of the workerd executable (default `WORKERD_BIN`). */
  bin?: string;
  /** Where the cells' databases live (default `.cloudflare/state/workerd/v1/` in the project). */
  dataDir?: string;
  /** Accept a workerd other than `WORKERD_VERSION`. */
  anyVersion?: boolean;
  /** Join a cluster (experimental in workerd: it runs with `--experimental`). */
  cluster?: {
    /** Address and port this node listens on for its peers. Their traffic is not encrypted. */
    addr: string;
    /** The bucket the nodes share: `s3://NAME[/PREFIX]`, `gs://…` or `az://…`. */
    bucket: string;
    /** The key the nodes share, at least 32 bytes (`openssl rand -hex 32`). */
    key: string;
  };
  /**
   * More environment for the process (bucket credentials, `WORKERD_ESBUILD`). It inherits only `PATH`,
   * `HOME`, `TMPDIR` and the `WORKERD_*` variables, never the rest of Zenith's environment.
   */
  env?: Record<string, string>;
  /** How long to wait for the node to answer in ms (default 60 000). */
  readyTimeoutMs?: number;
  /** How long `close()` waits for the drain before it kills the process in ms (default 10 000). */
  stopTimeoutMs?: number;
}

/** A running workerd node. */
export interface WorkerdNode {
  /** Worker listener, e.g. `http://127.0.0.1:8787`. */
  url: string;
  /** Process id. */
  pid: number;
  /** Stops the node: SIGTERM, and SIGKILL if it has not drained in `stopTimeoutMs`. */
  close(): Promise<void>;
}

/** The workerd executable named by `bin` or `WORKERD_BIN`, once checked. Nothing is ever downloaded. */
async function workerdBin(bin: string | undefined, anyVersion: boolean): Promise<string> {
  const path = bin ?? Deno.env.get("WORKERD_BIN");
  const install = `install the npm package workerd@${WORKERD_VERSION} and give the path of the ` +
    "executable in its platform package (@cloudflare/workerd-<platform>/bin/workerd)";
  if (!path) {
    throw new CellError(
      "unsupported",
      `no workerd: set WORKERD_BIN or bin. Zenith does not download it; ${install}`,
    );
  }
  let magic: string;
  try {
    using file = await Deno.open(path);
    const head = new Uint8Array(2);
    await file.read(head);
    magic = String.fromCharCode(...head);
  } catch (e) {
    throw new CellError("unsupported", `cannot read workerd at ${path} (${(e as Error).name})`);
  }
  // npm's `workerd` command is a Node script that runs the real executable as a child, so the signals
  // that stop the node would not reach it.
  if (magic === "#!") {
    throw new CellError(
      "unsupported",
      `${path} is a script, not the workerd executable; ${install}`,
    );
  }
  if (anyVersion) return path;
  let version: string;
  try {
    const out = await new Deno.Command(path, { args: ["--version"], clearEnv: true }).output();
    version = new TextDecoder().decode(out.stdout);
  } catch (e) {
    throw new CellError("unsupported", `cannot run workerd at ${path}: ${(e as Error).message}`);
  }
  const [, y, m, d] = WORKERD_VERSION.match(/^\d+\.(\d{4})(\d{2})(\d{2})\./)!;
  const found = version.match(/^workerd (\S+)/)?.[1];
  if (found !== `${y}-${m}-${d}`) {
    throw new CellError(
      "unsupported",
      `${path} is workerd ${found ?? "of an unknown version"}, not ${WORKERD_VERSION}: ` +
        "install that version or set anyVersion",
    );
  }
  return path;
}

/**
 * Starts `workerd serve` with the project (its `workerd.capnp` if it has one) on 127.0.0.1 and waits until the Worker answers. For development
 * and tests: in production, run that command under your own supervisor. The token and the cluster key
 * go in the environment, never in the arguments or in a file.
 */
export async function startWorkerd(options: WorkerdNodeOptions): Promise<WorkerdNode> {
  if (!options.token) throw new CellError("bad_request", "startWorkerd needs a token");
  const { cluster } = options;
  if (cluster && new TextEncoder().encode(cluster.key).length < 32) {
    throw new CellError("bad_request", "the cluster key needs at least 32 bytes");
  }
  const bin = await workerdBin(options.bin, options.anyVersion ?? false);
  const capnp = `${options.projectDir}/${CAPNP}`;
  const own = await Deno.stat(capnp).then(() => true, () => false);
  const args = ["serve", own ? capnp : options.projectDir, "-s", `http=127.0.0.1:${options.port}`];
  // With wrangler.json workerd has a default of its own; with workerd.capnp the directory is always named.
  const dataDir = options.dataDir ??
    (own ? `${options.projectDir}/.cloudflare/state/workerd/v1` : undefined);
  if (dataDir) {
    await Deno.mkdir(dataDir, { recursive: true });
    args.push(...(own ? ["-d", `do-storage=${dataDir}`] : ["--data-dir", dataDir]));
  }
  if (cluster) args.push("--experimental", "--cluster-addr", cluster.addr);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(Deno.env.toObject())) {
    if (["PATH", "HOME", "TMPDIR"].includes(k) || k.startsWith("WORKERD_")) env[k] = v;
  }
  Object.assign(env, options.env, { [TOKEN]: options.token });
  if (cluster) {
    env.WORKERD_CLUSTER_KEY = cluster.key;
    env.WORKERD_CLUSTER_BUCKET = cluster.bucket;
  }
  const child = new Deno.Command(bin, {
    args,
    env,
    clearEnv: true,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  // The end of the output, for the error of a node that does not start; without the secrets, in case
  // workerd ever echoes one.
  const secrets = [options.token, ...(cluster ? [cluster.key] : [])];
  let tail = "";
  const drain = async (s: ReadableStream<Uint8Array>) => {
    for await (const chunk of s.pipeThrough(new TextDecoderStream())) {
      tail = (tail + chunk).slice(-8192);
    }
  };
  const drains = Promise.all([drain(child.stdout), drain(child.stderr)]).catch(() => {});
  const log = () => secrets.reduce((text, s) => text.replaceAll(s, "[redacted]"), tail);
  let exited = false;
  const status = child.status.then((s) => {
    exited = true;
    return s;
  });
  const kill = (signal: Deno.Signal) => {
    try {
      if (!exited) child.kill(signal);
    } catch { /* already gone */ }
  };
  const close = async () => {
    kill("SIGTERM");
    // An open WebSocket can hold the drain for ever.
    const timer = setTimeout(() => kill("SIGKILL"), options.stopTimeoutMs ?? 10_000);
    await status;
    clearTimeout(timer);
    await drains;
  };
  const url = `http://127.0.0.1:${options.port}`;
  const end = Date.now() + (options.readyTimeoutMs ?? 60_000);
  while (true) {
    if (exited) {
      await drains;
      throw new CellError("remote", `workerd exited before it was ready:\n${log()}`);
    }
    try {
      const r = await fetch(`${url}/__zenith/cells/`, { signal: AbortSignal.timeout(1000) });
      await r.body?.cancel();
      // Our router without a token, and not another server that already had the port.
      if (r.status === 401 && !exited) return { url, pid: child.pid, close };
    } catch { /* not listening yet */ }
    if (Date.now() > end) {
      await close();
      throw new CellError("timeout", `workerd was not ready in time:\n${log()}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** A cell id as the client knows it: a name or a hexadecimal id, resolved by workerd. */
class RemoteCellId implements DurableObjectId {
  readonly name?: string;
  readonly #hex?: string;
  constructor(spec: { name?: string; hex?: string }) {
    if (spec.name !== undefined) this.name = spec.name;
    this.#hex = spec.hex;
  }
  /** The spec in the URL. */
  get spec(): string {
    return this.#hex ? `id:${this.#hex}` : `name:${encodeURIComponent(this.name!)}`;
  }
  toString(): string {
    if (!this.#hex) {
      throw new CellError(
        "unsupported",
        "the hexadecimal id of a named workerd cell is known only to workerd: use resolveId()",
      );
    }
    return this.#hex;
  }
  equals(other: DurableObjectId): boolean {
    return other instanceof RemoteCellId ? other.spec === this.spec : false;
  }
}

/** A remote namespace: `DurableObjectNamespace` plus the asynchronous calls HTTP needs. */
export interface WorkerdCellsNamespace<T = unknown> extends DurableObjectNamespace<T> {
  /** A new random id, created by workerd. */
  newUniqueIdAsync(): Promise<DurableObjectId>;
  /** The hexadecimal id and name of `id` as workerd computes them. */
  resolveId(id: DurableObjectId): Promise<{ id: string; name: string | null }>;
}

/** Options of `WorkerdCellsClient`. */
export interface WorkerdClientOptions {
  /** Base URL of the workerd Worker listener (or its ingress). */
  url: string;
  /** The `ZENITH_CELLS_TOKEN` of the deployment. */
  token: string;
  /** `fetch` to use (tests). */
  fetch?: typeof fetch;
  /** Upper bound of one call in ms (default 30 000); of a `fetch()`, until its answer starts. */
  timeoutMs?: number;
  /** The identity each call takes to the cell (grant.ts). Without it, the cells cannot call Zenith. */
  context?: () => Promise<CellCallContext>;
  /** Told of each WebSocket with a cell, in the context of who opened it, to renew its identity (renewal.ts). */
  keep?: (socket: KeptSocket) => void;
}

/** Whether `host` (a URL hostname) is this machine: `localhost`, `*.localhost`, 127.0.0.0/8 or ::1. */
function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/**
 * Checks a URL between Zenith and workerd: `https`, or plain `http` only to loopback, since every call carries the bearer
 * token. Returns it without trailing slashes.
 */
export function checkWorkerdUrl(url: string, name = "cells.workerd.url"): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new CellError("bad_request", `${name} is not a URL: ${url}`);
  }
  if (u.protocol === "http:" && !isLoopbackHost(u.hostname)) {
    throw new CellError(
      "bad_request",
      `${name} must use https: the token would travel in clear text to ${u.hostname} ` +
        "(plain http is accepted only for localhost and loopback addresses)",
    );
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new CellError("bad_request", `${name} must be https, not ${u.protocol}`);
  }
  return url.replace(/\/+$/, "");
}

/** An error the cell threw. `remote` tells it from one of the way there. */
const remoteError = (info: CellErrorInfo) => Object.assign(cellErrorOf(info), { remote: true });

/** The HTTP client of the cells deployed to workerd. */
export class WorkerdCellsClient {
  readonly #o:
    & Required<Omit<WorkerdClientOptions, "context" | "keep">>
    & Pick<WorkerdClientOptions, "context" | "keep">;
  /** A client of the deployment at `options.url`. */
  constructor(options: WorkerdClientOptions) {
    if (!options.url || !options.token) {
      throw new CellError("bad_request", "the workerd client needs url and token");
    }
    const timeoutMs = options.timeoutMs ?? 30_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new CellError("bad_request", "cells.workerd.timeoutMs must be a positive number of ms");
    }
    this.#o = {
      fetch: globalThis.fetch.bind(globalThis),
      ...options,
      timeoutMs,
      url: checkWorkerdUrl(options.url),
    };
  }

  /**
   * One request to the Worker. Not reaching workerd is a gateway failure (502 `remote`, 504 `timeout`), not
   * a bad request: before, fetch's TypeError reached the routes as 400 `bad_request`.
   */
  async #call(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${this.#o.token}`);
    try {
      return await this.#o.fetch(`${this.#o.url}/__zenith/cells/${path}`, {
        ...init,
        headers,
        signal: init.signal ?? AbortSignal.timeout(this.#o.timeoutMs),
      });
    } catch (e) {
      const name = (e as Error)?.name;
      if (name === "TimeoutError") {
        throw new CellError("timeout", `workerd did not answer within ${this.#o.timeoutMs} ms`);
      }
      if (name === "AbortError") throw e;
      throw new CellError("remote", `workerd is unreachable: ${(e as Error)?.message ?? e}`);
    }
  }

  /** {@linkcode #call} for an answer that may be a long stream: the time limit is for its headers, not for its body. */
  async #fetch(path: string, init: RequestInit): Promise<Response> {
    const off = new AbortController();
    const late = () => off.abort(new DOMException("no answer", "TimeoutError"));
    const timer = setTimeout(late, this.#o.timeoutMs);
    try {
      return await this.#call(path, { ...init, signal: off.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async #json(path: string, init?: RequestInit): Promise<any> {
    const r = await this.#call(path, init);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      // A 401 or 503 from the Worker means a wrong token or a cell workerd cannot reach: a server-side failure
      // (502), not the caller's (it used to be 400). A missing binding or cell keeps its 404.
      throw new CellError(
        r.status === 404 ? "not_found" : "remote",
        `workerd ${r.status}: ${body.error ?? "error"}`,
      );
    }
    return body;
  }

  /** The namespace of `binding` in the deployment. */
  namespace<T = unknown>(binding: string): WorkerdCellsNamespace<T> {
    if (!IDENT.test(binding)) throw new CellError("bad_request", `invalid binding "${binding}"`);
    const check = (id: DurableObjectId): RemoteCellId => {
      if (!(id instanceof RemoteCellId)) {
        throw new TypeError("Durable Object ID is not valid for this namespace");
      }
      return id;
    };
    const ns: WorkerdCellsNamespace<T> = {
      idFromName: (name) => new RemoteCellId({ name: String(name) }),
      idFromString: (hex) => {
        const h = String(hex).toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(h)) throw new CellError("bad_id", "not 64 hex digits");
        return new RemoteCellId({ hex: h });
      },
      newUniqueId: () => {
        throw new CellError("unsupported", "workerd ids come from workerd: use newUniqueIdAsync()");
      },
      newUniqueIdAsync: async () =>
        new RemoteCellId({ hex: (await this.#json(`${binding}/new-id`, { method: "POST" })).id }),
      resolveId: (id) => this.#json(`${binding}/${check(id).spec}/id`),
      get: (id) => this.#stub(binding, check(id)) as any,
      getByName: (name) => this.#stub(binding, new RemoteCellId({ name: String(name) })) as any,
    };
    return ns;
  }

  /** Opens a WebSocket with a cell: its 101, with `webSocket`, or the answer the cell refused it with. */
  #open(path: string, headers: Headers): Promise<Response> {
    const { url, token, timeoutMs } = this.#o;
    const wanted = headers.get("sec-websocket-protocol");
    if (wanted) headers.set("zenith-cells-protocol", wanted);
    for (const h of [...headers.keys()]) {
      if (/^(upgrade|connection|host|content-length|sec-websocket-.*)$/.test(h)) headers.delete(h);
    }
    headers.set("authorization", `Bearer ${token}`);
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(
        `${url.replace(/^http/, "ws")}/__zenith/cells/${path}`,
        // Deno's own options: the browsers' constructor has no headers.
        { headers, protocols: ["zenith-open", "zenith-refused"] } as unknown as string[],
      );
      ws.binaryType = "arraybuffer";
      const end = new CellSocket(
        { send: (data) => ws.send(data), close: (code, reason) => ws.close(code, reason) },
        (event) => void event(),
      );
      const fail = (e: CellError) => {
        clearTimeout(timer);
        reject(e);
      };
      const timer = setTimeout(() => {
        fail(new CellError("timeout", `workerd did not answer within ${timeoutMs} ms`));
        ws.close();
      }, timeoutMs);
      let refused = false;
      ws.onopen = () => {
        clearTimeout(timer);
        refused = ws.protocol === "zenith-refused";
        if (refused) return;
        // `new Response()` does not take a 101.
        resolve(Object.defineProperties(new Response(null), {
          status: { value: 101 },
          webSocket: { value: end },
        }));
      };
      ws.onmessage = ({ data }) => {
        if (!refused) return end.receive({ type: "message", data });
        const answer = JSON.parse(data);
        const empty = [101, 204, 205, 304].includes(answer.status);
        resolve(new Response(empty ? null : answer.body, answer));
        ws.close(1000);
      };
      ws.onclose = ({ code, reason }) => {
        fail(new CellError("remote", "workerd closed the WebSocket before it opened"));
        end.receive({ type: "close", code, reason });
      };
      ws.onerror = () => {
        fail(
          new CellError(
            "remote",
            "workerd did not open the WebSocket (unreachable, or it refused the token)",
          ),
        );
        end.receive({ type: "error" });
      };
    });
  }

  /** Has the identity of a WebSocket renewed: the cell gets each new one in a call of its own, beside the socket. */
  #keep(path: string, socket: string, webSocket: CellSocket): void {
    const mint = AsyncLocalStorage.bind(async () => await this.#o.context?.());
    const send = (context: Partial<CellCallContext> | undefined) =>
      this.#json(path, { method: "POST", body: JSON.stringify({ socket, context }) });
    this.#o.keep?.({
      open: () => webSocket.readyState === 1,
      renew: async () => void await send(await mint()),
      end: async (code, error) => {
        // Unreachable, the cell loses it when its time comes; the socket is closed all the same.
        await send({ ended: error }).catch(() => {});
        webSocket.close(code, error.message);
      },
    });
  }

  #stub(binding: string, id: RemoteCellId): unknown {
    const base = {
      id,
      name: id.name,
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input instanceof URL ? input.href : input, init);
        const u = new URL(req.url);
        const path = `${binding}/${id.spec}/fetch${u.pathname}${u.search}`;
        const headers = new Headers(req.headers);
        // What a client sent under these names is not ours.
        for (const h of [CONTEXT_HEADER, SOCKET_HEADER, "zenith-cells-protocol"]) headers.delete(h);
        const context = await this.#o.context?.();
        if (context) headers.set(CONTEXT_HEADER, JSON.stringify(context));
        const socket = headers.get("upgrade")?.toLowerCase() === "websocket" && crypto.randomUUID();
        if (socket) headers.set(SOCKET_HEADER, socket);
        const r = socket
          ? await this.#open(path, headers)
          : await this.#fetch(path, { method: req.method, headers, body: req.body });
        if (r.headers.has(ERROR_HEADER)) throw remoteError(await r.json());
        const { webSocket } = r as { webSocket?: CellSocket };
        if (webSocket) this.#keep(`${binding}/${id.spec}/renew`, socket as string, webSocket);
        return r;
      },
    };
    return new Proxy(base, {
      get: (t, p) => {
        if (typeof p === "symbol") return undefined;
        if (p in t) return t[p as keyof typeof t];
        if (NOT_RPC.has(p)) return undefined;
        return async (...args: unknown[]) => {
          let sent: unknown;
          try {
            sent = cellEncode(args);
          } catch (e) {
            const why = (e as Error).message;
            throw new CellError("bad_request", `RPC arguments must be cloneable: ${why}`);
          }
          const context = await this.#o.context?.();
          const r: CellOutcome = await this.#json(
            `${binding}/${id.spec}/rpc/${encodeURIComponent(p)}`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ args: sent, context }),
            },
          );
          if (r.ok) return cellDecode(r.value);
          throw remoteError(r.error);
        };
      },
    });
  }
}
