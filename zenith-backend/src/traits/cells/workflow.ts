/**
 * @module @zenith/traits/cells/workflow
 *
 * Workflows with Cloudflare's API, over cells: each instance is a cell, which keeps what every step gave, and the cell's
 * alarm runs it. `run()` starts again from the top each time the instance wakes up (a sleep that ended, an event, a
 * server that stopped), and a step that finished answers what it gave the first time.
 *
 * The alarm is the only thing that runs an instance, so it runs once wherever its calls come from, as the server in the
 * customer that created it. While it runs there is another alarm ahead: if the server stops, that one goes on.
 *
 * Differences from Cloudflare: there are neither `rollback` options, `subscribe()` nor streams as the result of a step
 * (they throw), nor a limit of concurrent instances; an attempt that a stopped server cut counts as one that failed.
 */
import { cellDecode, cellEncode, cellFailure } from "./portable.ts";
import type { CellClass, CellEnv, DurableObjectState } from "./types.ts";

/** What the binding of an engine cell that runs a workflow starts with; the workflow's name follows. */
export const WORKFLOW_BINDING = "__ZenithWF_";

/** Milliseconds, or a text such as `"10 seconds"` or `"1 hour"`. */
export type WorkflowDuration = number | string;

/** What started an instance. */
export interface WorkflowEvent<T = unknown> {
  /** The `params` of `create()`. */
  payload: Readonly<T>;
  /** When it was created. */
  timestamp: Date;
  /** Its id. */
  instanceId: string;
  /** The binding of the workflow. */
  workflowName: string;
  /** The cron trigger that created it, if one did. */
  schedule?: { cron: string; scheduledTime: number };
}

/** What the callback of a step gets. */
export interface WorkflowStepContext {
  /** The step: `count` is how many steps with this name the run has had, this one included. */
  step: { name: string; count: number };
  /** 1 the first time. */
  attempt: number;
  /** The configuration of the step, with the default values. */
  config: WorkflowStepConfig;
}

/** How a step is tried again. */
export interface WorkflowStepConfig {
  /** By default, 5 retries: 10 seconds after the first attempt, and twice as long each time. */
  retries?: {
    /** How many times it is tried again, 10 000 at most. */
    limit: number;
    /** How long it waits, or what says it. */
    delay:
      | WorkflowDuration
      | ((
        input: { ctx: WorkflowStepContext; error: Error },
      ) => WorkflowDuration | Promise<WorkflowDuration>);
    /** How the delay grows. */
    backoff?: "constant" | "linear" | "exponential";
  };
  /** How long one attempt may take (default 10 minutes). */
  timeout?: WorkflowDuration;
}

/** The steps of a workflow. */
export interface WorkflowStep {
  /** Runs `callback` until it works, and keeps what it gives (1 MiB at most). */
  do<T>(name: string, callback: (ctx: WorkflowStepContext) => Promise<T> | T): Promise<T>;
  /** The same, saying how it is tried again. */
  do<T>(
    name: string,
    config: WorkflowStepConfig,
    callback: (ctx: WorkflowStepContext) => Promise<T> | T,
  ): Promise<T>;
  /** Waits, five years at most. The server may stop meanwhile. */
  sleep(name: string, duration: WorkflowDuration): Promise<void>;
  /** Waits until `timestamp`; throws if it has passed already. */
  sleepUntil(name: string, timestamp: Date | number): Promise<void>;
  /** Waits for `sendEvent()` with this `type`; throws after `timeout` (default 24 hours). */
  waitForEvent<T = unknown>(
    name: string,
    options: { type: string; timeout?: WorkflowDuration },
  ): Promise<WorkflowStepEvent<T>>;
}

/** What `waitForEvent()` gives. */
export interface WorkflowStepEvent<T = unknown> {
  /** What was sent. */
  payload: Readonly<T>;
  /** When. */
  timestamp: Date;
  /** Its type. */
  type: string;
}

/** Optional base class of a workflow, as Cloudflare's: it keeps `ctx` and `env`. */
export class WorkflowEntrypoint<Env extends CellEnv = CellEnv> {
  /** Only `waitUntil()`. */
  protected ctx: { waitUntil(promise: Promise<unknown>): void };
  /** The bindings of the workflow (`cells.grants`). */
  protected env: Env;
  /** Keeps `ctx` and `env`. */
  constructor(ctx: { waitUntil(promise: Promise<unknown>): void }, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}

/** A class with a `(ctx, env)` constructor and `run(event, step)`. */
// deno-lint-ignore no-explicit-any
export type WorkflowClass = new (ctx: any, env: any) => {
  // deno-lint-ignore no-explicit-any
  run(event: any, step: any): unknown;
};

/** Thrown in a step, it is not tried again. An error whose `name` is `NonRetryableError` does the same. */
export class NonRetryableError extends Error {
  /** An error with this message. */
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableError";
  }
}

/** Options of `create()`. */
export interface WorkflowInstanceCreateOptions {
  /** Its id, of 100 characters at most (default: a random one). */
  id?: string;
  /** What `run()` gets as `event.payload`, 1 MiB at most. */
  params?: unknown;
  /** How long what it kept stays once it ends (default 7 days, 30 at most). */
  retention?: { successRetention?: WorkflowDuration; errorRetention?: WorkflowDuration };
}

/** How an instance is. */
export interface InstanceStatus {
  /** `waiting`: for a sleep, a retry or an event. `waitingForPause`: it finishes the steps it has started. */
  status:
    | ("queued" | "running" | "paused" | "errored" | "terminated" | "complete" | "waiting")
    | "waitingForPause";
  /** Why it failed. */
  error?: { name: string; message: string };
  /** What `run()` gave. */
  output?: unknown;
  /** Always null: there are no rollbacks. */
  rollback: null;
}

/** An instance of a workflow. */
export interface WorkflowInstance {
  /** Its id. */
  readonly id: string;
  /** How it is. */
  status(): Promise<InstanceStatus>;
  /** Stops it, once the steps it has started finish. */
  pause(): Promise<void>;
  /** Goes on with a paused one. */
  resume(): Promise<void>;
  /** Stops it for good. */
  terminate(): Promise<void>;
  /** Starts it again from the top, or from a step: the ones before keep what they gave. */
  restart(options?: {
    from?: { name: string; count?: number; type?: "do" | "sleep" | "waitForEvent" };
  }): Promise<void>;
  /** Deletes it and what it kept. */
  delete(): Promise<void>;
  /** Sends an event to `waitForEvent()`; one that comes before it is kept. */
  sendEvent(event: { type: string; payload?: unknown }): Promise<void>;
}

/** What `createBatch()` did. */
export interface WorkflowBatchCreateResult {
  /** The new instances. */
  created: WorkflowInstance[];
  /** The ones that were not created. */
  errors: Array<{ index: number; id: string; code: number; message: string }>;
}

/** `env.MY_WORKFLOW`: Cloudflare's `Workflow`. */
export interface Workflow {
  /** Starts an instance. */
  create(options?: WorkflowInstanceCreateOptions): Promise<WorkflowInstance>;
  /** Starts 100 instances at most. */
  createBatch(
    options:
      | { instances: WorkflowInstanceCreateOptions[] }
      | {
        count: number;
        params?: unknown;
        retention?: WorkflowInstanceCreateOptions["retention"];
      },
  ): Promise<WorkflowBatchCreateResult>;
  /** The instance `id`; throws if there is none. */
  get(id: string): Promise<WorkflowInstance>;
  /** Deletes 100 instances at most, and what they kept. */
  deleteBatch(ids: string[]): Promise<{
    deleted: Array<{ id: string }>;
    errors: Array<{ id: string; code: number; message: string }>;
  }>;
}

/** An instance to create, as it travels. */
export interface WorkflowNew {
  id: string;
  params?: unknown;
  retention?: { successRetention?: WorkflowDuration; errorRetention?: WorkflowDuration };
  schedule?: { cron: string; scheduledTime: number };
}

/** The cell of an instance, for the engine. */
export interface WorkflowCell {
  /** Creates it; false if there was one. `request`: the id of the call, which is done once. */
  create(request: string | null, o: WorkflowNew): Promise<boolean>;
  /** Runs `method` of `WorkflowInstance`. */
  act(request: string | null, method: string, arg?: unknown): Promise<InstanceStatus | undefined>;
  /** Deletes everything. */
  erase(): Promise<void>;
}

// deno-lint-ignore no-explicit-any
type Any = any;
interface Wait {
  /** When it ends by itself. */
  wake: number;
  /** Whether it has ended, and then it has been answered. */
  settle(): boolean;
}
interface Run {
  start: number;
  /** Attempts running now. */
  active: number;
  waits: Set<Wait>;
  counts: Map<string, number>;
  timer?: ReturnType<typeof setTimeout>;
  end: () => void;
}

// Everything from here on also runs in workerd, copied into its project (WORKFLOW_SOURCE): no imports nor constants of
// the module, as in portable.ts.

/** A duration in milliseconds. */
export function workflowMs(value: unknown, what: string): number {
  const unit: Record<string, number> = {
    ...{ second: 1000, minute: 60_000, hour: 3600_000, day: 86400_000, week: 604800_000 },
    ...{ month: 2592000_000, year: 31536000_000 },
  };
  const m = /^\s*(\d+(?:\.\d+)?)\s*(second|minute|hour|day|week|month|year)s?\s*$/
    .exec(String(value));
  const ms = typeof value === "number" ? value : m ? Number(m[1]) * unit[m[2]] : NaN;
  if (!(ms >= 0 && ms <= 5 * unit.year)) {
    throw cellFailure(
      "bad_request",
      `${what}: milliseconds or a text such as "10 minutes", 5 years at most`,
    );
  }
  return ms;
}

/** A value as it is kept: 1 MiB at most. */
function workflowPack(value: unknown, what: string): string {
  if (value instanceof ReadableStream) {
    throw cellFailure("unsupported", `${what}: a stream cannot be kept; put it in an R2 bucket`);
  }
  let text: string;
  try {
    text = JSON.stringify(cellEncode(value));
  } catch (e) {
    throw cellFailure("bad_request", `${what} cannot be kept: ${(e as Error).message}`);
  }
  if (new TextEncoder().encode(text).length > 1048576) {
    throw cellFailure("bad_request", `${what} is larger than 1 MiB`);
  }
  return text;
}

/** The cell class that runs `Inner`, the workflow `name`. */
export function workflowCell(Inner: Any, name: string): Any {
  const unpack = (text: unknown) => cellDecode(JSON.parse(String(text)));
  const errorOf = (e: Any) => ({
    name: String(e?.name ?? "Error"),
    message: String(e?.message ?? e),
  });
  const failure = (name: string, message: string) => {
    const e = new Error(message);
    e.name = name;
    return e;
  };
  const thrown = (text: unknown) => {
    const { name, message } = JSON.parse(String(text));
    return failure(name, message);
  };
  const over = (status: string) => ["complete", "errored", "terminated"].includes(status);

  class ZenithWorkflow {
    #ctx: DurableObjectState;
    #env: CellEnv;
    /** The run in this process. Another one, or none, and what the old one still does is not kept. */
    #run: Run | undefined;
    constructor(ctx: DurableObjectState, env: CellEnv) {
      this.#ctx = ctx;
      this.#env = env;
    }

    // ─── What it keeps ──────────────────────────────────────────────────────

    #sql(query: string, ...params: unknown[]): Any[] {
      return this.#ctx.storage.sql.exec(query, ...params as []).toArray();
    }
    #tables() {
      // The tables are not made by asking for an instance that does not exist.
      return this.#sql("SELECT 1 FROM sqlite_master WHERE name = 'zenith_workflow'").length > 0;
    }
    #get(key: string): Any {
      const [row] = this.#sql("SELECT v FROM zenith_workflow WHERE k = ?", key);
      return row && unpack(row.v);
    }
    #put(key: string, text: string) {
      this.#sql("INSERT OR REPLACE INTO zenith_workflow VALUES (?, ?)", key, text);
    }
    #instance(): Any {
      return this.#tables() ? this.#get("instance") : undefined;
    }
    /** Keeps `i` and the time of its next alarm, both or none, with what `also` writes. */
    async #save(i: Any, at: number | null, also?: () => void) {
      const { storage } = this.#ctx;
      let armed: Promise<void> | undefined;
      storage.transactionSync(() => {
        also?.();
        this.#put("instance", JSON.stringify(cellEncode(i)));
        armed = at === null ? storage.deleteAlarm() : storage.setAlarm(at);
      });
      await armed;
    }

    // ─── What it is asked ───────────────────────────────────────────────────

    async create(request: string | null, o: WorkflowNew): Promise<boolean> {
      const old = this.#instance();
      if (old) return request !== null && old.requests.includes(request);
      const params = workflowPack(o.params ?? {}, "params");
      const { successRetention = "7 days", errorRetention = "7 days" } = o.retention ?? {};
      const now = Date.now();
      await this.#save(
        {
          ...{ id: o.id, status: "queued", created: now, schedule: o.schedule },
          keep: [
            workflowMs(successRetention, "retention"),
            workflowMs(errorRetention, "retention"),
          ],
          requests: request === null ? [] : [request],
        },
        now,
        () => {
          this.#sql("CREATE TABLE zenith_workflow (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID");
          this.#sql(
            "CREATE TABLE zenith_steps (n INTEGER PRIMARY KEY, type TEXT, name TEXT, count INTEGER, state TEXT," +
              " attempt INTEGER, wake INTEGER, value TEXT, UNIQUE (type, name, count))",
          );
          this.#sql(
            "CREATE TABLE zenith_events (n INTEGER PRIMARY KEY, type TEXT, at INTEGER, payload TEXT)",
          );
          this.#put("params", params);
        },
      );
      return true;
    }

    async act(request: string | null, method: string, arg?: Any): Promise<Any> {
      const i = this.#instance();
      if (!i) throw cellFailure("not_found", "there is no such instance (instance.not_found)");
      if (method === "status") {
        const output = i.status === "complete" ? this.#get("output") : undefined;
        return {
          status: i.status,
          ...(i.error ? { error: i.error } : {}),
          ...(output === undefined ? {} : { output }),
          rollback: null,
        };
      }
      // Its answer was lost and it is asked again.
      if (request !== null && i.requests.includes(request)) return;
      if (request !== null) i.requests = [...i.requests, request].slice(-50);
      const now = Date.now();
      const refuse = () => {
        throw cellFailure("bad_request", `${method}(): the instance is ${i.status}`);
      };
      switch (method) {
        case "pause":
          if (over(i.status)) refuse();
          if (i.status === "paused" || i.status === "waitingForPause") return;
          if (this.#run?.active) {
            i.status = "waitingForPause";
            await this.#save(i, now + 10_000);
          } else {
            i.status = "paused";
            this.#stop();
            await this.#save(i, null);
          }
          return;
        case "resume":
          if (i.status === "waitingForPause" && this.#run) {
            i.status = "running";
            await this.#save(i, now + 10_000);
            this.#check();
          } else if (i.status === "paused" || i.status === "waitingForPause") {
            i.status = "queued";
            await this.#save(i, now);
          } else refuse();
          return;
        case "terminate":
          if (over(i.status)) refuse();
          this.#stop();
          i.status = "terminated";
          i.expires = now + i.keep[0];
          await this.#save(i, i.expires);
          return;
        case "restart": {
          let from = 0;
          if (arg?.from) {
            const { name, count = 1, type = "do" } = arg.from;
            const [row] = this.#sql(
              "SELECT n FROM zenith_steps WHERE type = ? AND name = ? AND count = ?",
              ...[type, name, count],
            );
            if (!row) throw cellFailure("not_found", `restart(): it has had no step "${name}"`);
            from = row.n;
          }
          this.#stop();
          i.status = "queued";
          delete i.error;
          delete i.expires;
          await this.#save(i, now, () => {
            this.#sql("DELETE FROM zenith_steps WHERE n >= ?", from);
            this.#sql("DELETE FROM zenith_events");
            this.#sql("DELETE FROM zenith_workflow WHERE k = 'output'");
          });
          return;
        }
        case "sendEvent": {
          if (over(i.status)) refuse();
          const payload = workflowPack(arg.payload, "the payload of an event");
          const wakes = i.status === "waiting";
          const at = await this.#ctx.storage.getAlarm();
          await this.#save(i, wakes ? now : at, () => {
            this.#sql("INSERT INTO zenith_events (type, at, payload) VALUES (?, ?, ?)", ...[
              ...[arg.type, now, payload],
            ]);
          });
          this.#check();
          return;
        }
        case "delete":
          return await this.erase();
      }
      throw cellFailure("bad_request", `no operation "${method}"`);
    }

    async erase() {
      this.#stop();
      await this.#ctx.storage.deleteAlarm();
      await this.#ctx.storage.deleteAll();
    }

    // ─── Running it ─────────────────────────────────────────────────────────

    /** Leaves the run of this process: nothing it does from here on is kept. */
    #stop() {
      const run = this.#run;
      this.#run = undefined;
      clearTimeout(run?.timer);
      run?.end();
    }

    async alarm() {
      const i = this.#instance();
      if (!i || i.status === "paused") return;
      if (this.#run) return await this.#ctx.storage.setAlarm(Date.now() + 10_000);
      if (over(i.status)) {
        if (Date.now() >= i.expires) await this.erase();
        else await this.#ctx.storage.setAlarm(i.expires);
        return;
      }
      if (i.status === "waitingForPause") { // its server stopped, and with it the steps it waited for
        i.status = "paused";
        return await this.#save(i, null);
      }
      let end = () => {};
      const ended = new Promise<void>((resolve) => end = resolve);
      const run: Run = {
        ...{ start: Date.now(), active: 0, waits: new Set(), counts: new Map(), end },
      };
      this.#run = run;
      i.status = "running";
      // If this server stops, this alarm goes on.
      await this.#save(i, Date.now() + 10_000);
      const event = {
        ...{ payload: this.#get("params"), timestamp: new Date(i.created), instanceId: i.id },
        ...{ workflowName: name, ...(i.schedule ? { schedule: i.schedule } : {}) },
      };
      const context = { waitUntil: (p: Promise<unknown>) => this.#ctx.waitUntil(p) };
      (async () => await new Inner(context, this.#env).run(event, this.#steps(run)))()
        .then((value) => this.#finish(run, "complete", workflowPack(value, "what run() gives")))
        .catch((e) => this.#finish(run, "errored", undefined, errorOf(e)))
        .catch((e) => { // not kept: the alarm that is ahead tries again
          if (e?.code !== "closed") console.error(`[cells] workflow ${name}: ${e}`);
          if (this.#run === run) this.#stop();
        });
      await ended;
    }

    async #finish(run: Run, status: string, output?: string, error?: unknown) {
      if (this.#run !== run) return;
      const i = this.#instance();
      i.status = status;
      if (error) i.error = error;
      i.expires = Date.now() + i.keep[error ? 1 : 0];
      await this.#save(i, i.expires, () => {
        if (output !== undefined) this.#put("output", output);
        this.#sql("DELETE FROM zenith_events");
      });
      if (this.#run === run) this.#stop();
    }

    #later(run: Run, what: () => void, ms: number) {
      run.timer = setTimeout(() => {
        if (this.#run !== run) return;
        try {
          what();
        } catch { // the cell left this process: its alarm goes on in the next one
          this.#stop();
        }
      }, ms);
    }

    /** Goes on with what no longer has to wait, and leaves the process when nothing is running. */
    #check() {
      const run = this.#run;
      if (!run) return;
      clearTimeout(run.timer);
      const i = this.#instance();
      const pausing = i.status === "waitingForPause";
      // The identity of an alarm lasts five minutes on `local`: the next steps go in another one.
      const late = Date.now() - run.start > 240_000;
      if (!pausing && !late) {
        for (const wait of [...run.waits]) if (wait.settle()) run.waits.delete(wait);
      }
      const next = Math.min(...[...run.waits].map((w) => w.wake));
      const left = next - Date.now();
      if (run.active || (!pausing && !run.waits.size) || (left <= 1000 && !pausing && !late)) {
        // Active, or run() is between two steps, or it is not worth leaving.
        this.#later(run, () => this.#check(), Math.max(1, Math.min(left, 30_000)));
        return;
      }
      // What a step gave may lead to the next one: a moment for run() to ask for it.
      const [active, waits] = [run.active, run.waits.size];
      this.#later(run, () => {
        if (run.active !== active || run.waits.size !== waits) return this.#check();
        const now = this.#instance();
        if ((now.status === "waitingForPause") !== pausing) return this.#check();
        now.status = pausing ? "paused" : "waiting";
        // Left first: no step starts from here on.
        this.#stop();
        this.#save(now, pausing ? null : Math.max(Date.now(), late ? 0 : next)).catch((e) =>
          console.error(`[cells] workflow ${name}: ${e}`)
        );
      }, 50);
    }

    #steps(run: Run) {
      const never = new Promise<never>(() => {});
      const here = () => this.#run === run;
      /** The step in this run and what is kept of it. `make` gives what a new one starts with. */
      const step = (type: string, name: unknown, make: () => { wake: number; value?: string }) => {
        if (typeof name !== "string" || !name || name.length > 256) {
          throw cellFailure("bad_request", `step.${type}(): a name of 1 to 256 characters`);
        }
        const key = `${type}:${name}`;
        const count = (run.counts.get(key) ?? 0) + 1;
        run.counts.set(key, count);
        const find = () =>
          this.#sql(
            "SELECT * FROM zenith_steps WHERE type = ? AND name = ? AND count = ?",
            ...[type, name, count],
          )[0];
        const row = find();
        if (row) return row;
        const [{ n }] = this.#sql("SELECT count(*) AS n FROM zenith_steps WHERE type <> 'sleep'");
        if (n >= 10_000 && type !== "sleep") {
          throw cellFailure("capacity", "a workflow has 10 000 steps at most");
        }
        const { wake, value = null } = make();
        this.#sql(
          "INSERT INTO zenith_steps (type, name, count, state, attempt, wake, value) VALUES (?, ?, ?, 'new', 0, ?, ?)",
          ...[type, name, count, wake, value],
        );
        return find();
      };
      const keep = (n: number, state: string, value: string | null) =>
        this.#sql("UPDATE zenith_steps SET state = ?, value = ? WHERE n = ?", state, value, n);
      /** Waits until `settle` answers. */
      const wait = <T>(
        wake: number,
        settle: (resolve: (v: T) => void, reject: (e: Error) => void) => boolean,
      ) =>
        new Promise<T>((resolve, reject) => {
          run.waits.add({ wake, settle: () => settle(resolve, reject) });
          this.#check();
        });
      const answered = (row: Any) => {
        if (row.state === "failed") throw thrown(row.value);
        return row.state === "done";
      };

      const sleep = async (name: string, make: () => number) => {
        if (!here()) return await never;
        const row = step("sleep", name, () => ({ wake: Math.ceil(make()) }));
        if (answered(row)) return;
        await wait<void>(row.wake, (resolve) => {
          if (Date.now() < row.wake) return false;
          keep(row.n, "done", null);
          resolve();
          return true;
        });
      };

      return {
        do: async (name: string, ...rest: Any[]) => {
          if (!here()) return await never;
          const given = typeof rest[0] === "function" ? {} : rest.shift();
          const [callback, rollback] = rest;
          if (typeof callback !== "function" || !given || typeof given !== "object") {
            throw cellFailure("bad_request", "step.do(name, config?, callback)");
          }
          if (rollback !== undefined) {
            throw cellFailure("unsupported", "step.do(): there are no rollback options");
          }
          const unknown = Object.keys(given).find((k) => k !== "retries" && k !== "timeout");
          if (unknown) {
            throw cellFailure("unsupported", `step.do(): there is no option "${unknown}"`);
          }
          const config = {
            retries: { limit: 5, delay: 10_000, backoff: "exponential", ...given.retries },
            timeout: given.timeout ?? "10 minutes",
          };
          const { limit, delay, backoff } = config.retries;
          if (!Number.isInteger(limit) || limit < 0 || limit > 10_000) {
            throw cellFailure("bad_request", "step.do(): retries.limit, 0 to 10 000");
          }
          if (!["constant", "linear", "exponential"].includes(backoff)) {
            throw cellFailure("bad_request", "step.do(): backoff, constant, linear or exponential");
          }
          if (typeof delay !== "function") workflowMs(delay, "retries.delay");
          const timeout = workflowMs(config.timeout, "timeout");
          const row = step("do", name, () => ({ wake: 0 }));
          if (answered(row)) return unpack(row.value);
          for (;;) {
            let error: Error | undefined;
            let text = "";
            const context = () => ({
              ...{ step: { name, count: row.count }, attempt: row.attempt, config },
            });
            if (row.state === "running") {
              error = failure("WorkflowInterruptedError", "the server stopped during the attempt");
            } else {
              await wait<void>(row.wake, (resolve) => {
                if (Date.now() < row.wake) return false;
                row.attempt++;
                // Written before, so that an attempt the server does not survive is known.
                this.#sql(
                  "UPDATE zenith_steps SET state = 'running', attempt = ? WHERE n = ?",
                  ...[row.attempt, row.n],
                );
                run.active++;
                resolve();
                return true;
              });
              let timer: ReturnType<typeof setTimeout> | undefined;
              try {
                const value = await Promise.race([
                  (async () => await callback(context()))(),
                  new Promise((_, reject) => {
                    // A timer takes 24 days at most.
                    timer = setTimeout(
                      () =>
                        reject(
                          failure("WorkflowTimeoutError", `it took longer than ${timeout} ms`),
                        ),
                      Math.min(timeout, 2 ** 31 - 1),
                    );
                  }),
                ]);
                text = workflowPack(value, `what the step "${name}" gives`);
              } catch (e) {
                error = e instanceof Error ? e : new Error(String(e));
              } finally {
                clearTimeout(timer);
                run.active--;
              }
              if (!here()) return await never;
            }
            if (!error) {
              keep(row.n, "done", text);
              this.#check();
              return unpack(text);
            }
            if (error.name === "NonRetryableError" || row.attempt > limit) {
              const kept = JSON.stringify(errorOf(error));
              keep(row.n, "failed", kept);
              this.#check();
              throw thrown(kept);
            }
            const factor = backoff === "exponential"
              ? 2 ** (row.attempt - 1)
              : backoff === "linear"
              ? row.attempt
              : 1;
            const base = typeof delay === "function"
              ? workflowMs(await delay({ ctx: context(), error }), "retries.delay")
              : workflowMs(delay, "retries.delay") * factor;
            if (!here()) return await never;
            row.wake = Math.ceil(Date.now() + Math.min(base, 31536000_000));
            row.state = "retry";
            this.#sql(
              "UPDATE zenith_steps SET state = 'retry', wake = ? WHERE n = ?",
              ...[row.wake, row.n],
            );
          }
        },
        sleep: (name: string, duration: unknown) =>
          sleep(name, () => Date.now() + workflowMs(duration, "step.sleep()")),
        sleepUntil: (name: string, timestamp: unknown) =>
          sleep(name, () => {
            const at = timestamp instanceof Date ? timestamp.getTime() : Number(timestamp);
            const left = at - Date.now();
            if (!(left > 0)) {
              throw cellFailure("bad_request", "step.sleepUntil(): a time that has not passed");
            }
            workflowMs(left, "step.sleepUntil()");
            return at;
          }),
        waitForEvent: async (name: string, options: Any) => {
          if (!here()) return await never;
          const { type, timeout = "24 hours" } = options ?? {};
          if (!/^[a-zA-Z0-9_][a-zA-Z0-9-_]{0,99}$/.test(type)) {
            throw cellFailure(
              "bad_request",
              "step.waitForEvent(): type, up to 100 letters, digits, - and _",
            );
          }
          const ms = workflowMs(timeout, "step.waitForEvent()");
          const row = step("waitForEvent", name, () => ({ wake: Math.ceil(Date.now() + ms) }));
          if (answered(row)) return unpack(row.value);
          return await wait(row.wake, (resolve, reject) => {
            const [event] = this.#sql(
              "SELECT * FROM zenith_events WHERE type = ? ORDER BY n LIMIT 1",
              type,
            );
            if (event) {
              const text = JSON.stringify(cellEncode({
                ...{ payload: unpack(event.payload), timestamp: new Date(event.at), type },
              }));
              this.#ctx.storage.transactionSync(() => {
                keep(row.n, "done", text);
                this.#sql("DELETE FROM zenith_events WHERE n = ?", event.n);
              });
              resolve(unpack(text));
              return true;
            }
            if (Date.now() < row.wake) return false;
            const kept = JSON.stringify({
              ...{ name: "WorkflowTimeoutError", message: `no "${type}" event came in ${ms} ms` },
            });
            keep(row.n, "failed", kept);
            reject(thrown(kept));
            return true;
          });
        },
      };
    }
  }
  return ZenithWorkflow;
}

/** The `Workflow` binding `name`. */
export function workflowBinding(
  name: string,
  call: (op: string, args: unknown[]) => Promise<unknown>,
): Workflow {
  const missing = (what: string) => () => {
    throw cellFailure("unsupported", `Workflows: there is no ${what} in Zenith`);
  };
  const instance = (id: string): WorkflowInstance => {
    const act = (method: string) => async (arg?: Any) => {
      if (method === "terminate" && arg?.rollback) missing("rollback")();
      return await call("workflow.act", [name, id, method, arg]) as Any;
    };
    const methods = ["status", "pause", "resume", "terminate", "restart", "delete", "sendEvent"];
    return Object.assign(
      { id, subscribe: missing("subscribe()") },
      Object.fromEntries(methods.map((m) => [m, act(m)])),
    ) as unknown as WorkflowInstance;
  };
  const start = async (list: WorkflowInstanceCreateOptions[]) => {
    const all: Any[] = list.map((o, index) => {
      const entry = { ...o, id: o?.id ?? crypto.randomUUID() };
      try {
        workflowPack(entry.params, "params");
        return { index, id: entry.id, entry };
      } catch (e) {
        return { index, id: entry.id, code: 10002, message: (e as Error).message };
      }
    });
    const sent = all.filter((m) => m.entry);
    if (sent.length || !all.length) {
      const answers = await call("workflow.create", [name, sent.map((m) => m.entry)]) as Any[];
      answers.forEach((answer, i) => Object.assign(sent[i], answer, { entry: undefined }));
    }
    return all.map(({ entry: _, ...m }) => m);
  };
  return {
    async create(options = {}) {
      const [made] = await start([options]);
      if (made.message) throw cellFailure("bad_request", made.message);
      return instance(made.id);
    },
    async createBatch(options: Any) {
      const listed = Array.isArray(options) ? options : options?.instances;
      const { count, params, retention } = options ?? {};
      if ((listed === undefined) === (count === undefined)) {
        throw cellFailure("bad_request", "createBatch(): instances or count (body)");
      }
      if (listed === undefined && !(Number.isInteger(count) && count >= 1 && count <= 100)) {
        throw cellFailure("bad_request", "createBatch(): count, 1 to 100 (body)");
      }
      const all = await start(listed ?? Array(count).fill({ params, retention }));
      const created = all.filter((m) => !m.message).map((m) => instance(m.id));
      // Cloudflare's older form: only the ones it made.
      if (Array.isArray(options)) return created as Any;
      return { created, errors: all.filter((m) => m.message) };
    },
    async get(id) {
      const found = instance(id);
      await found.status();
      return found;
    },
    async deleteBatch(ids) {
      return await call("workflow.delete", [name, ids]) as Any;
    },
  };
}

/** The code of the workflows as JavaScript, for the workerd project. */
export const WORKFLOW_SOURCE: string = [workflowMs, workflowPack, workflowCell, workflowBinding]
  .map(String).join("\n");

/** What runs `Inner`, as a cell class. */
export function workflowClass(Inner: WorkflowClass, name: string): CellClass {
  return workflowCell(Inner, name);
}
