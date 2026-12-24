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
 * Limits: a cell module must be self-contained (one JavaScript file; TypeScript or imports need
 * esbuild), RPC arguments and results travel as JSON (no `Map`, `Date` or binary), `newUniqueId()` is
 * asynchronous (`newUniqueIdAsync()`), the client does not open WebSockets, and cells on workerd do not
 * see Zenith's in-process capabilities (AI, db…), only their `env`.
 */
import { CellError, type DurableObjectId, type DurableObjectNamespace } from "./types.ts";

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
  /** Wrangler `compatibility_date` (default `"2026-01-01"`). */
  compatibilityDate?: string;
  /** Plain variables for every cell (`vars`). Never put secrets here: they are written to the project. */
  vars?: Record<string, string>;
  /**
   * Bundle with esbuild, which TypeScript modules and modules with imports need (default: only when a
   * module is not `.js` or `.mjs`). workerd looks for esbuild in `WORKERD_ESBUILD`, node_modules or `PATH`.
   */
  bundle?: boolean;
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
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const ENTRY = "zenith-entry.js";
const ROUTER = "zenith-router.js";

/** The `wrangler.json` for `options` (pure; `generateWorkerdProject` writes it). */
export function workerdWranglerConfig(
  options: Omit<WorkerdProjectOptions, "outDir">,
): WorkerdWranglerConfig {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(options.name)) {
    throw new CellError("bad_request", `invalid workerd worker name "${options.name}"`);
  }
  if (!options.classes.length) throw new CellError("bad_request", "no cell classes to deploy");
  const bindings = new Set<string>();
  for (const c of options.classes) {
    const b = c.binding ?? c.className;
    if (!IDENT.test(c.className) || !IDENT.test(b)) {
      throw new CellError("bad_request", `invalid class or binding name "${c.className}"/"${b}"`);
    }
    if (bindings.has(b)) throw new CellError("bad_request", `duplicated binding "${b}"`);
    bindings.add(b);
  }
  if (bindings.has(TOKEN) || Object.hasOwn(options.vars ?? {}, TOKEN)) {
    throw new CellError(
      "bad_request",
      `${TOKEN} is a secret of the Worker: not a binding nor a var`,
    );
  }
  const bundle = options.bundle ?? options.classes.some((c) => !/\.m?js$/i.test(c.module));
  const config: WorkerdWranglerConfig = {
    name: options.name,
    main: ENTRY,
    ...(bundle ? {} : { no_bundle: true as const }),
    compatibility_date: options.compatibilityDate ?? "2026-01-01",
    durable_objects: {
      bindings: options.classes.map((c) => ({
        name: c.binding ?? c.className,
        class_name: c.className,
      })),
    },
    migrations: [{ tag: "v1", new_sqlite_classes: options.classes.map((c) => c.className) }],
    secrets: { required: [TOKEN] },
  };
  if (options.vars && Object.keys(options.vars).length) config.vars = { ...options.vars };
  return config;
}

/**
 * The entry module. workerd and Cloudflare only accept RPC on classes that extend `DurableObject` from
 * `cloudflare:workers`, which Deno cannot import; so cell modules stay plain classes (portable to the
 * local provider) and the entry wraps each one in a `DurableObject` subclass that forwards every
 * method to an inner instance. A class that already extends `DurableObject` is exported as it is.
 */
export function workerdEntryModule(classes: Array<{ className: string; file: string }>): string {
  const imports = classes.map((c, i) =>
    `import { ${c.className} as __Zc${i} } from ${JSON.stringify(`./${c.file}`)};`
  )
    .join("\n");
  const exports = classes.map((c, i) => `export const ${c.className} = zenithCell(__Zc${i});`)
    .join("\n");
  return `// Generated by Zenith (cells, workerd provider). Do not edit: regenerate it.
import { DurableObject } from "cloudflare:workers";
import router from "./${ROUTER}";
${imports}

function zenithCell(Inner) {
  if (Inner.prototype instanceof DurableObject) return Inner;
  class Cell extends DurableObject {
    constructor(ctx, env) {
      super(ctx, env);
      this.__zenithInner = new Inner(ctx, env);
    }
  }
  for (let p = Inner.prototype; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const key of Object.getOwnPropertyNames(p)) {
      if (key === "constructor" || Object.prototype.hasOwnProperty.call(Cell.prototype, key)) continue;
      const d = Object.getOwnPropertyDescriptor(p, key);
      if (typeof d?.value !== "function") continue;
      Object.defineProperty(Cell.prototype, key, {
        configurable: true,
        writable: true,
        value: function (...args) {
          return this.__zenithInner[key](...args);
        },
      });
    }
  }
  Object.defineProperty(Cell, "name", { value: Inner.name });
  return Cell;
}

${exports}
export default router;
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
        const { args = [] } = await request.json();
        try {
          const value = await stub[parts[3]](...args);
          return json(200, { ok: true, value: value === undefined ? null : value });
        } catch (e) {
          if (unreachable(e)) throw e;
          return json(200, { ok: false, error: { name: e?.name ?? "Error", message: String(e?.message ?? e) } });
        }
      }
      if (op === "fetch") {
        const headers = new Headers(request.headers);
        headers.delete("authorization");
        const target = new URL("/" + parts.slice(3).join("/") + url.search, url);
        return await stub.fetch(new Request(target, { method: request.method, headers, body: request.body }));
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
  const dir = options.outDir;
  await Deno.mkdir(`${dir}/cells`, { recursive: true });
  const files: Array<{ className: string; file: string }> = [];
  const copied = new Map<string, string>();
  for (const c of options.classes) {
    let file = copied.get(c.module);
    if (!file) {
      const base = c.module.split(/[\\/]/).pop()!;
      file = `cells/${copied.size}-${base}`;
      await Deno.copyFile(c.module, `${dir}/${file}`);
      copied.set(c.module, file);
    }
    files.push({ className: c.className, file });
  }
  const wranglerPath = `${dir}/wrangler.json`;
  const entryPath = `${dir}/${ENTRY}`;
  const routerPath = `${dir}/${ROUTER}`;
  await Deno.writeTextFile(wranglerPath, JSON.stringify(config, null, 2) + "\n");
  await Deno.writeTextFile(entryPath, workerdEntryModule(files));
  await Deno.writeTextFile(routerPath, workerdRouterModule());
  await Deno.writeTextFile(`${dir}/.gitignore`, ".cloudflare/\n");
  return { dir, wranglerPath, entryPath, routerPath, modules: Object.fromEntries(copied), config };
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
 * Starts `workerd serve <projectDir>` on 127.0.0.1 and waits until the Worker answers. For development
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
  const args = ["serve", options.projectDir, "-s", `http=127.0.0.1:${options.port}`];
  if (options.dataDir) {
    await Deno.mkdir(options.dataDir, { recursive: true });
    args.push("--data-dir", options.dataDir);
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
  /** Upper bound of one call in ms (default 30 000). */
  timeoutMs?: number;
}

/** Whether `host` (a URL hostname) is this machine: `localhost`, `*.localhost`, 127.0.0.0/8 or ::1. */
function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h.endsWith(".localhost") || h === "::1" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

/**
 * Checks the workerd URL: `https`, or plain `http` only to loopback, since every call carries the bearer
 * token. Returns it without trailing slashes.
 */
export function checkWorkerdUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new CellError("bad_request", `cells.workerd.url is not a URL: ${url}`);
  }
  if (u.protocol === "http:" && !isLoopbackHost(u.hostname)) {
    throw new CellError(
      "bad_request",
      `cells.workerd.url must use https: the token would travel in clear text to ${u.hostname} ` +
        "(plain http is accepted only for localhost and loopback addresses)",
    );
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new CellError("bad_request", `cells.workerd.url must be https, not ${u.protocol}`);
  }
  return url.replace(/\/+$/, "");
}

/** The HTTP client of the cells deployed to workerd. */
export class WorkerdCellsClient {
  readonly #o: Required<WorkerdClientOptions>;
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

  #stub(binding: string, id: RemoteCellId): unknown {
    const base = {
      id,
      name: id.name,
      fetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input instanceof URL ? input.href : input, init);
        if (req.headers.get("upgrade")) {
          throw new CellError(
            "unsupported",
            "the workerd client does not open WebSockets (ADR-025)",
          );
        }
        const u = new URL(req.url);
        return this.#call(`${binding}/${id.spec}/fetch${u.pathname}${u.search}`, {
          method: req.method,
          headers: req.headers,
          body: req.body,
        });
      },
    };
    return new Proxy(base, {
      get: (t, p) => {
        if (typeof p === "symbol") return undefined;
        if (p in t) return t[p as keyof typeof t];
        if (p === "then") return undefined;
        return async (...args: unknown[]) => {
          const r = await this.#json(`${binding}/${id.spec}/rpc/${encodeURIComponent(p)}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ args }),
          });
          if (r.ok) return r.value;
          const e = new Error(r.error?.message ?? "remote error");
          e.name = r.error?.name ?? "Error";
          (e as Error & { remote: boolean }).remote = true;
          throw e;
        };
      },
    });
  }
}
