/**
 * @module @zenith/traits/cells/api
 *
 * The `cells` capability: one object that registers cell classes and hands out their namespaces, on
 * the provider `config.cells.provider` selects (`local` by default; `workerd` is experimental). Class
 * registrations are kept, so `configure()` can switch the provider after composition (mod.ts does it
 * with the app's config) and they are applied again.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { zenithContext } from "../../core/context.ts";
import { ZenithErrors } from "../../core/errors.ts";
import { AGENT_SESSIONS_BINDING, type AgentRuntime } from "./agent-cell.ts";
import { type BindingDeps, opError, runCellOp, runCellStream } from "./bindings.ts";
import {
  cellDeadline,
  checkGrants,
  GRANT_HEADER,
  GRANT_TTL_MS,
  type GrantedCall,
  grantKey,
  mintContext,
  verifyGrant,
} from "./grant.ts";
import { cellDecode, cellEncode, cellErrorOf, zenithBindings } from "./portable.ts";
import { KV_CELL_CLASS, type KVNamespace, kvNamespace, ZenithKVCell } from "./kv.ts";
import { type CellClassOptions, type CellsStats, LocalCellsProvider } from "./local.ts";
import { type CellLimits, checkLimits, type MeterDeps, metered } from "./meter.ts";
import { identityCheck, type IdentityDeps, keepIdentity, type KeptSocket } from "./renewal.ts";
import {
  type JobQueueLike,
  type Queue,
  queueBinding,
  type QueueConsumer,
  registerQueueConsumer,
} from "./queue.ts";
import {
  cellDefinitions,
  type CellsHandle,
  onCellDefinition,
  onQueueConsumer,
  queueConsumers,
  registerCellsApp,
  unregisterCellsApp,
} from "./registry.ts";
import { cellStream, STREAM_MS } from "./stream.ts";
import { type CellClass, type CellEnv, CellError, type DurableObjectNamespace } from "./types.ts";
import { WorkerdCellsClient } from "./workerd.ts";

/** `config.cells`. */
export interface CellsConfig {
  /** `local` (default) or `workerd` (experimental: needs `workerd.experimental: true`). */
  readonly provider?: "local" | "workerd";
  /** Directory of the local provider (default `ZENITH_CELLS_DIR`, else `.zenith/cells`, plus the app id). */
  readonly dir?: string;
  /** Most cells in memory (local; default 1000). */
  readonly maxResidentCells?: number;
  /** Largest database of one cell in bytes (local; default 256 MiB). */
  readonly maxStorageBytesPerCell?: number;
  /** Idle time before hibernation in ms (local; default 60 000). */
  readonly hibernateAfterMs?: number;
  /** Upper bound of `blockConcurrencyWhile()` in ms (local; default 30 000). */
  readonly blockTimeoutMs?: number;
  /** Retries of a failing alarm (local; default 6). */
  readonly alarmRetries?: number;
  /** First retry delay of a failing alarm in ms (local; default 2000). */
  readonly alarmRetryBaseMs?: number;
  /** Variables every cell receives in `env`. */
  readonly vars?: Record<string, unknown>;
  /** KV namespaces, each one backed by a cell. On `local`, also in the `env` of every class without `grants`. */
  readonly kv?: readonly string[];
  /** Queue producers over the `queue` capability (`local`), in the `env` of every class without `grants`. */
  readonly queues?: readonly string[];
  /**
   * What each cell class (by its binding) gets from Zenith in its `env`, the same on both providers: `db` (`env.DB`),
   * `db:server` (its `useMasterKey`), `ai` (`env.AI`), `function:<name>` (`env.FUNCTIONS`), `agents`
   * (`env.AGENT_RUNTIME`), `kv:<NAME>` and `queue:<NAME>` (`env.<NAME>`). On workerd, a class that is not here gets
   * none.
   */
  readonly grants?: Readonly<Record<string, readonly string[]>>;
  /**
   * How long a cell works as its caller without Zenith looking at them again, in ms: 300 000 (5 minutes) by default,
   * and at most. A WebSocket opened from Zenith is looked at, and renewed, after 2/5 of it.
   */
  readonly identityMs?: number;
  /**
   * The most requests a class (by its binding) takes from Zenith in a minute, all its cells or each one; past it, 429
   * with code 155. Counted where `rateLimit.store` says: with `mongo`, among all the replicas.
   */
  readonly limits?: Readonly<Record<string, CellLimits>>;
  /** The workerd deployment (provider `workerd`; see `generateWorkerdProject`). */
  readonly workerd?: {
    /** URL of the Worker listener, or of the proxy in front of it: `https`, or plain `http` only to localhost/loopback. */
    readonly url: string;
    /** Bearer token (prefer `tokenEnv`). */
    readonly token?: string;
    /** Environment variable that holds the token (default `ZENITH_CELLS_TOKEN`). */
    readonly tokenEnv?: string;
    /**
     * Upper bound of one call to workerd in ms (default 30 000); past it the route answers 504. Of a `fetch()`, until
     * its answer starts: a streamed body may take longer.
     */
    readonly timeoutMs?: number;
    /** Must be `true`: the workerd provider is experimental (ADR-025). */
    readonly experimental: boolean;
  };
}

/** `config.cells`, with what the app adds. */
export type CellsAppConfig = CellsConfig & {
  /** The app. */
  appId?: string;
  /** Its master key: the grants of the workerd cells are signed with a key derived from it. */
  masterKey?: string;
};

/** What the `cells` capability gives other traits and Cloud Code. */
export interface CellsApi extends CellsHandle {
  /** Applies `config.cells` (closes the previous provider; class registrations stay). */
  configure(config: CellsAppConfig): void;
  /** The active provider kind. */
  readonly provider: "local" | "workerd";
  /** Starts the provider now (the local one arms the pending alarms). Otherwise it starts on first use. */
  start(): void;
  /** Registers a cell class and returns its namespace (lazy: nothing starts until it is used). */
  define<T extends object>(
    className: string,
    cls: CellClass<T>,
    options?: CellClassOptions,
  ): DurableObjectNamespace<T>;
  /** The namespace of a binding or class name. */
  namespace<T = unknown>(binding: string): DurableObjectNamespace<T>;
  /** The env cells receive (namespaces, KV, queues, variables). */
  env(className?: string): CellEnv;
  /** The KV namespace `binding`: the entries of the customer whose request is running. */
  kv(binding: string): KVNamespace;
  /** A Queue producer binding (needs the `queue` capability). */
  queue<Body = unknown>(binding: string): Queue<Body>;
  /** Registers the consumer of a queue (needs the `queue` capability). */
  consume<Body = unknown>(queue: string, consumer: QueueConsumer<Body>): void;
  /** Counters of the provider. */
  stats(): CellsStats | { provider: "workerd"; url: string; classes: string[] };
  /** The local provider, when it is the active one (admin, tests). */
  local(): LocalCellsProvider | null;
  /**
   * The call back a request of a workerd cell may make, by its `Zen-Cells-Grant`. A 404 when this app has no cells on
   * workerd with grants; a 401 when the grant is not valid.
   */
  grantOf(req: Request): Promise<GrantedCall>;
  /** Runs an operation of a cell for the call `granted`, in its context. Throws what the cell gets. */
  runOp(granted: GrantedCall, op: string, args: unknown[], requestId?: string): Promise<unknown>;
  /** The events of an operation that answers in pieces, for the call `granted`. `signal` ends it. */
  runStream(
    granted: GrantedCall,
    op: string,
    args: unknown[],
    signal?: AbortSignal,
  ): AsyncGenerator<unknown>;
  /** Closes the provider. */
  close(): Promise<void>;
}

/** Dependencies of `createCellsApi`. */
export interface CellsDeps extends MeterDeps {
  /** The job queue for Queue bindings, when the `queue` capability is there. */
  jobs?: () => JobQueueLike | undefined;
  /** The app's database, for the writes of workerd cells that must run once. */
  db?: BindingDeps["db"];
  /** The `ai` piece, for `env.AI`. */
  ai?: BindingDeps["ai"];
  /** Who knows whether the caller of an open WebSocket still stands. */
  identity?: IdentityDeps;
}

/**
 * Refuses a provider this version does not have. `celld` stops the boot instead of being ignored like a
 * retired piece: falling back to `local` would open empty cells, one set per replica.
 */
function checkProvider(config: CellsConfig): void {
  const provider: string = config.provider ?? "local";
  if (provider === "celld") {
    throw new CellError(
      "unsupported",
      'cells.provider "celld" was removed: celld was archived and merged into workerd. Use "workerd" ' +
        "(cells.workerd, ADR-025) and generate the project again; the state in the celld bucket is not " +
        "carried over",
    );
  }
  if (provider !== "local" && provider !== "workerd") {
    throw new CellError("bad_request", `cells.provider "${provider}" is not "local" or "workerd"`);
  }
  if ("celld" in config) {
    console.warn('[cells] "cells.celld" was removed (ADR-025: use cells.workerd); ignored.');
  }
}

const defaultDir = (appId: string) =>
  `${Deno.env.get("ZENITH_CELLS_DIR") ?? ".zenith/cells"}/${appId.replace(/[^\w.-]/g, "_")}`;

/** Creates the `cells` capability. Nothing touches the disk until a cell runs. */
export function createCellsApi(
  initial: CellsAppConfig = {},
  deps: CellsDeps = {},
): CellsApi {
  let config: CellsAppConfig = initial;
  let appId = initial.appId ?? "zenith";
  const defs = new Map<string, { cls: CellClass; options: CellClassOptions }>();
  let local: LocalCellsProvider | null = null;
  let remote: WorkerdCellsClient | null = null;
  const queues = new Map<string, Queue>();

  const jobs = () => {
    const j = deps.jobs?.();
    if (!j) throw new CellError("unsupported", "Queue bindings need the queue feature");
    return j;
  };

  const kind = () => config.provider ?? "local";

  /** The grants of the class of `binding`; undefined when there are none declared. */
  const grantsOf = (binding: string): readonly string[] | undefined =>
    config.grants && Object.hasOwn(config.grants, binding)
      ? config.grants[binding]
      // The engine's own class, when a project of workerd has it (`agentSessions`).
      : binding === AGENT_SESSIONS_BINDING && kind() === "workerd"
      ? ["agents"]
      : undefined;
  const granted = () =>
    [...new Set([...Object.keys(config.grants ?? {}), AGENT_SESSIONS_BINDING])]
      .filter((b) => grantsOf(b)?.length);
  const bindingDeps: BindingDeps = {
    ...{ db: deps.db, ai: deps.ai, jobs },
    agents: () => {
      for (const d of defs.values()) {
        const runtime = d.options.env?.AGENT_RUNTIME;
        if (runtime) return runtime as AgentRuntime;
      }
    },
  };
  /** Runs what a cell asked of Zenith. It is Zenith's code and not the cell's, also when the cell is in this process. */
  const inZenith = <T>(context: GrantedCall["context"], fn: () => T): T =>
    cellDeadline.run(undefined as never, () => zenithContext.run(context, fn));
  const tenant = () => zenithContext.getStore()?.tenantId;
  /** Renews the identity of a WebSocket the running request opened, while it is open and its caller stands. */
  const keep = (socket: KeptSocket) => {
    const everyMs = (config.identityMs ?? GRANT_TTL_MS) * 0.4;
    identityCheck(zenithContext.getStore(), deps.identity ?? {}).then(
      (check) => check && keepIdentity(socket, check, everyMs, opError),
      (e) => console.warn("[cells] a WebSocket's identity will not be renewed:", e?.message ?? e),
    );
  };

  /** The `env` of a local class with grants: the same as on workerd, and the operations run here. */
  const localEnv = (binding: string, env: CellEnv, hold: (p: Promise<unknown>) => void) => {
    const grants = grantsOf(binding);
    if (!grants) return env;
    const out = { ...env };
    for (const name of [...(config.kv ?? []), ...(config.queues ?? [])]) delete out[name];
    const live = () => {
      const { ended, until = Infinity } = cellDeadline.getStore() ?? {};
      if (ended) throw cellErrorOf(ended);
      if (until >= Date.now()) return;
      throw cellErrorOf(opError(ZenithErrors.unauthorized("the cell's grant has expired")));
    };
    const caller = () => ({
      ...{ cls: binding, context: zenithContext.getStore() ?? { appId, job: "cells" } },
    });
    const call = async (op: string, args: unknown[]) => {
      live();
      const copy = cellDecode(cellEncode(args)) as unknown[];
      try {
        return cellDecode(cellEncode(await api.runOp(caller(), op, copy)));
      } catch (e) {
        throw cellErrorOf(opError(e));
      }
    };
    const stream = (op: string, args: unknown[]) => {
      const granted = caller();
      const check = AsyncLocalStorage.bind(live);
      return cellStream(async function* (signal) {
        // As on workerd, a cell stays in memory while it reads; one that leaves the stream half read, until its limit.
        const over = Promise.withResolvers<void>();
        const timer = setTimeout(over.resolve, STREAM_MS);
        hold(over.promise.finally(() => clearTimeout(timer)));
        signal.addEventListener("abort", () => over.resolve());
        try {
          check();
          const copy = cellDecode(cellEncode(args)) as unknown[];
          for await (const event of api.runStream(granted, op, copy, signal)) {
            yield cellDecode(cellEncode(event));
          }
        } catch (e) {
          throw cellErrorOf(opError(e));
        } finally {
          over.resolve();
        }
      });
    };
    return Object.assign(out, zenithBindings(grants, call, (name) => kv(name), stream));
  };
  const kvNames = () =>
    new Set([
      ...(config.kv ?? []),
      ...Object.values(config.grants ?? {}).flat().flatMap((g) => /^kv:(.+)$/.exec(g)?.[1] ?? []),
    ]);
  const kv = (name: string): KVNamespace =>
    kvNamespace(
      (kind() === "workerd" ? workerd() : localProvider()).namespace(`__${KV_CELL_CLASS}`),
      name,
      tenant,
    );

  const localProvider = (): LocalCellsProvider => {
    if (local) return local;
    const vars: Record<string, unknown> = { ...(config.vars ?? {}) };
    const p = new LocalCellsProvider({
      dir: config.dir ?? defaultDir(appId),
      scriptName: appId,
      maxResidentCells: config.maxResidentCells,
      maxStorageBytesPerCell: config.maxStorageBytesPerCell,
      hibernateAfterMs: config.hibernateAfterMs,
      blockTimeoutMs: config.blockTimeoutMs,
      alarmRetries: config.alarmRetries,
      alarmRetryBaseMs: config.alarmRetryBaseMs,
      vars,
      ...{ appId, identityMs: config.identityMs, keep },
      bindings: localEnv,
    });
    if (kvNames().size) {
      const ns = p.define(KV_CELL_CLASS, ZenithKVCell, { binding: `__${KV_CELL_CLASS}` });
      for (const name of config.kv ?? []) vars[name] = kvNamespace(ns, name, tenant);
    }
    for (const name of config.queues ?? []) vars[name] = api.queue(name);
    // The vars object is shared with the provider, so the bindings above are in every env.
    for (const [className, d] of defs) p.define(className, d.cls, d.options);
    local = p;
    return p;
  };

  const workerd = (): WorkerdCellsClient => {
    if (remote) return remote;
    const c = config.workerd;
    if (!c?.experimental) {
      throw new CellError(
        "unsupported",
        "the workerd provider is experimental: set cells.workerd.experimental = true (ADR-025)",
      );
    }
    const token = c.token ?? Deno.env.get(c.tokenEnv ?? "ZENITH_CELLS_TOKEN");
    if (!token) throw new CellError("bad_request", "cells.workerd needs a token (tokenEnv)");
    const classes = granted();
    if (classes.length && !config.masterKey && Object.keys(config.grants ?? {}).length) {
      throw new CellError("bad_request", "cells.grants on workerd needs the app's masterKey");
    }
    const { masterKey } = config;
    remote = new WorkerdCellsClient({
      ...{ url: c.url, token, timeoutMs: c.timeoutMs },
      ...(masterKey
        ? {
          keep,
          context: async () =>
            await mintContext(await signingKey(masterKey), appId, classes, config.identityMs),
        }
        : {}),
    });
    deployToken = token;
    return remote;
  };
  /** The namespace of a binding or class name, with the requests from Zenith counted. */
  const counted = <T>(name: string): DurableObjectNamespace<T> => {
    const cls = defs.get(name);
    const binding = cls ? cls.options.binding ?? name : name;
    const { limits = {}, grants = {} } = config;
    // On workerd the class may be only in the project, and a name nobody declared must not be a new series.
    const known = binding === AGENT_SESSIONS_BINDING || Object.hasOwn(limits, binding) ||
      Object.hasOwn(grants, binding) ||
      [...defs].some(([className, d]) => (d.options.binding ?? className) === binding);
    return metered((kind() === "workerd" ? workerd() : localProvider()).namespace<T>(name), {
      ...{ deps, appId, binding, label: known ? binding : "other" },
      limits: Object.hasOwn(limits, binding) ? limits[binding] : undefined,
    });
  };
  let deployToken = "";
  let derived: { from: string; key: Promise<Uint8Array> } | undefined;
  const signingKey = (masterKey: string) => {
    if (derived?.from !== masterKey + appId) {
      derived = { from: masterKey + appId, key: grantKey(masterKey, appId) };
    }
    return derived.key;
  };

  const api: CellsApi = {
    configure(c) {
      checkProvider(c);
      checkGrants(c.grants, Object.keys(c.vars ?? {}));
      checkLimits(c.limits, deps);
      const { identityMs = GRANT_TTL_MS } = c;
      if (!(identityMs > 0 && identityMs <= GRANT_TTL_MS)) {
        throw new CellError("bad_request", `cells.identityMs: from 1 to ${GRANT_TTL_MS}`);
      }
      const old = local;
      local = null;
      remote = null;
      queues.clear();
      old?.close();
      unregisterCellsApp(appId, api);
      config = c;
      if (c.appId) appId = c.appId;
      registerCellsApp(appId, api);
      wireDeclaredConsumers(true);
      if (kind() === "workerd") workerd(); // fail at boot, not at the first call
    },
    get provider() {
      return kind();
    },
    define<T extends object>(className: string, cls: CellClass<T>, options: CellClassOptions = {}) {
      defs.set(className, { cls: cls as CellClass, options });
      if (local) local.define(className, cls, options);
      // Lazy: registering a class touches no disk and opens no connection.
      const binding = options.binding ?? className;
      const ns = () => api.namespace<T>(binding);
      return {
        idFromName: (name) => ns().idFromName(name),
        idFromString: (id) => ns().idFromString(id),
        newUniqueId: (o) => ns().newUniqueId(o),
        get: (id) => ns().get(id),
        getByName: (name) => ns().getByName(name),
      } as DurableObjectNamespace<T>;
    },
    start() {
      if (kind() === "workerd") workerd();
      else localProvider();
    },
    namespace: (binding) => counted(binding),
    env(className) {
      if (kind() === "workerd") {
        const env: CellEnv = { ...(config.vars ?? {}) };
        for (const [name, d] of defs) {
          const b = d.options.binding ?? name;
          env[b] = counted(b);
        }
        for (const name of kvNames()) env[name] = kv(name);
        for (const name of config.queues ?? []) env[name] = api.queue(name);
        return env;
      }
      return localProvider().env(className);
    },
    kv(binding) {
      if (!kvNames().has(binding)) {
        throw new CellError("not_found", `no KV binding "${binding}" (cells.kv)`);
      }
      return kv(binding);
    },
    queue<Body = unknown>(binding: string) {
      let q = queues.get(binding);
      if (!q) {
        q = queueBinding(jobs(), binding);
        queues.set(binding, q);
      }
      return q as Queue<Body>;
    },
    consume(queue, consumer) {
      registerQueueConsumer(
        ...[jobs(), queue, consumer as QueueConsumer, () => api.env(), () => appId] as const,
      );
    },
    stats() {
      if (kind() === "workerd") {
        return { provider: "workerd", url: config.workerd!.url, classes: [...defs.keys()] };
      }
      return localProvider().stats();
    },
    local: () => (kind() === "local" ? localProvider() : null),
    async grantOf(req) {
      if (kind() !== "workerd" || !config.masterKey || !granted().length) {
        throw ZenithErrors.notFound("cells.grants");
      }
      workerd();
      const key = await signingKey(config.masterKey);
      return await verifyGrant(req.headers.get(GRANT_HEADER), { key, appId, token: deployToken });
    },
    runOp: ({ cls, context }, op, args, requestId) =>
      inZenith(context, () => {
        const grants = grantsOf(cls) ?? [];
        return runCellOp(bindingDeps, { ...{ cls, grants, op, args, requestId } });
      }),
    async *runStream({ cls, context }, op, args, signal) {
      const run = <T>(fn: () => T) => inZenith(context, fn);
      const grants = grantsOf(cls) ?? [];
      const events = run(() =>
        runCellStream(bindingDeps, { ...{ cls, grants, op, args } }, signal)
      );
      try {
        while (true) {
          const { value, done } = await run(() => events.next());
          if (done) return;
          yield value;
        }
      } finally {
        await events.return(undefined);
      }
    },
    async close() {
      off();
      offConsumers();
      unregisterCellsApp(appId, api);
      const p = local;
      local = null;
      await p?.close();
    },
  };

  // Cloud Code classes: the ones declared already and the ones to come.
  for (const d of cellDefinitions()) defs.set(d.className, { cls: d.cls, options: d.options });
  const off = onCellDefinition((d) => {
    defs.set(d.className, { cls: d.cls, options: d.options });
    if (local) local.define(d.className, d.cls, d.options);
  });
  // Cloud Code queue consumers (Zen.Cells.consume): on this app's job queue, once it exists. The queue capability
  // may be composed after this one, so the ones declared before are wired again at configure().
  const wiredConsumers = new Map<string, QueueConsumer>();
  let warnedNoQueue = false;
  const wireConsumer = (queue: string, consumer: QueueConsumer, warn: boolean) => {
    if (wiredConsumers.get(queue) === consumer) return;
    const j = deps.jobs?.();
    if (!j) {
      if (warn && !warnedNoQueue) {
        warnedNoQueue = true;
        console.warn(
          `[cells] ${appId}: Zen.Cells.consume("${queue}") needs the queue feature; its messages stay queued.`,
        );
      }
      return;
    }
    registerQueueConsumer(j, queue, consumer, () => api.env(), () => appId);
    wiredConsumers.set(queue, consumer);
  };
  function wireDeclaredConsumers(warn: boolean) {
    for (const [queue, consumer] of queueConsumers()) wireConsumer(queue, consumer, warn);
  }
  wireDeclaredConsumers(false);
  const offConsumers = onQueueConsumer((queue, consumer) => wireConsumer(queue, consumer, true));
  registerCellsApp(appId, api);
  return api;
}
