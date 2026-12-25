/**
 * Workflows: a trigger (an event, a schedule, an HTTP call or by hand) and the steps it runs, in order.
 *
 * - **Stored.** The definitions are `_Workflow` records and each run is a `_WorkflowExecution`, so both survive a
 *   restart and every replica sees them. Each run keeps its own copy of the steps and what each one gave.
 * - **Schedules** are cron expressions of five fields with a timezone (core/cron.ts). A due time makes one run across
 *   replicas: one claims it, and the run's key (workflow and time) is unique.
 * - **Retries.** The steps run in order. One that fails stops the run, which is tried again from that step, with more
 *   time between attempts each time, up to `retry.maxAttempts`. `continueOnError` goes on instead, and `when` skips a
 *   step by what happened before (core/durable-worker.ts, at least once).
 * - **HTTP trigger:** `POST /workflow-hooks/:path` with the workflow's own token, kept as a hash.
 */
import {
  describeAnswers,
  describeBodies,
  empty,
  free,
  listOf,
  object,
  oneOf,
  results,
  ruled,
} from "../../core/openapi-body.ts";
import { clientClassName } from "../rest/crud.guard.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { cronTiming, nextRun } from "../../core/cloud-schedule.ts";
import { zenithContext } from "../../core/context.ts";
import { randomBytes, sha256Hex, timingSafeEqualString, toBase64Url } from "../../core/crypto.ts";
import { durableWorker, type Lease } from "../../core/durable-worker.ts";
import { ZenithErrors } from "../../core/errors.ts";
import { bodyObject, type FieldRules, pickFields } from "../../core/fields.ts";
import { ensureIndexes } from "../../core/gates.ts";
import type { OutboxRecord } from "../../core/outbox.ts";
import { productionMode } from "../../core/pipeline.ts";
import {
  errRes,
  findPage,
  jsonObject,
  jsonRes,
  parsePage,
  queryParams,
} from "../../core/trait-utils.ts";
import {
  type OutboundPolicy,
  safeFetch,
  webhookOutboundPolicy,
} from "../../security/outbound-http.ts";
import {
  type AutoConditionGroup,
  checkConditions,
  evalGroup,
  eventSealer,
} from "../automation/automation.trait.ts";
import { backoffMs } from "../queue/job.queue.trait.ts";

export const WORKFLOW_CLASS = "_Workflow";
export const EXECUTION_CLASS = "_WorkflowExecution";
/** How long a run is kept. */
const KEEP_RUNS_S = 30 * 86_400;
const MAX_STEPS = 50;
const MAX_INPUT = 256 * 1024;
/** A step's result longer than this, as JSON, is left out of the run. */
const MAX_RESULT = 16 * 1024;
const TRIGGERS_TTL_MS = 5_000;
const NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const PATH = /^[A-Za-z0-9_-]{1,128}$/;

/** What starts a workflow. */
export interface WorkflowTrigger {
  type: "event" | "schedule" | "http" | "manual";
  /** `event`: its name, or a prefix (`"Order.*"`). */
  eventName?: string;
  /** `schedule`: a cron expression of five fields. */
  schedule?: string;
  /** `schedule`: its IANA timezone, UTC by default. */
  timezone?: string;
  /** `http`: the last segment of `/workflow-hooks/:path`; the workflow's name by default. */
  path?: string;
}

/** One step of a workflow. */
export interface WorkflowAction {
  type: "cloud-function" | "http" | "db-write" | "send-webhook";
  /**
   * `cloud-function`: `{function, params?}`. `http`: `{url, method?, headers?, body?}`. `send-webhook`:
   * `{url, headers?, payload?}`. `db-write`: `{className, data}`.
   */
  config: Record<string, any>;
  /** Runs only when `{input, results}` meets it, with the conditions of the automation rules. */
  when?: AutoConditionGroup;
  /** Its failure is noted and the next step runs. */
  continueOnError?: boolean;
}

/** What `defineWorkflow` and `POST /workflows` take. */
export interface WorkflowConfig {
  description?: string;
  trigger: WorkflowTrigger;
  actions: WorkflowAction[];
  enabled?: boolean;
  /** Attempts of a run, 1 to 20; 5 by default. */
  retry?: { maxAttempts?: number };
  /** `http`: a token of your own (32 characters or more), instead of one the server makes. */
  token?: string;
}

interface StoredWorkflow extends OutboxRecord {
  name: string;
  description: string;
  trigger: WorkflowTrigger;
  actions: WorkflowAction[];
  enabled: boolean;
  maxAttempts: number;
  /** The path of an HTTP trigger; only those have one. */
  hookPath?: string | null;
  tokenHash?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

/** What a step left. */
interface StepResult {
  action: string;
  skipped?: true;
  result?: unknown;
  status?: number;
  id?: string;
  error?: string;
}

interface StoredExecution extends OutboxRecord {
  workflow: string;
  trigger: { type: WorkflowTrigger["type"]; event?: string; scheduledFor?: string };
  /** JSON text: a payload may have keys the database does not take. Sealed when it carries sensitive fields. */
  input: string;
  actions: WorkflowAction[];
  results: StepResult[];
  /** The workflows whose steps led here, this one included: none of them runs again because of it. */
  chain: string[];
  context: { appId: string; tenantId?: string } | null;
  attempts: number;
  maxAttempts: number;
  error?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  createdAt?: string;
}

const invalid = (why: string) => ZenithErrors.validationFailed(why);
const iso = (ms: number) => new Date(ms).toISOString();

function checkUrl(url: unknown, what: string): void {
  if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/.test(url)) {
    throw invalid(`${what}: an http(s) URL.`);
  }
}

function checkAction(value: unknown, i: number): WorkflowAction {
  const at = `actions[${i}]`;
  const { type, config = {}, when, continueOnError, ...rest } = bodyObject(value);
  const [unknown] = Object.keys(rest);
  if (unknown) throw invalid(`${at}: ${JSON.stringify(unknown)} cannot be set.`);
  const c = bodyObject(config);
  switch (type) {
    case "cloud-function":
      if (typeof c.function !== "string" || !c.function) {
        throw invalid(`${at}.config.function: the name of a Cloud Code function.`);
      }
      if (c.params !== undefined) bodyObject(c.params);
      break;
    case "http":
      checkUrl(c.url, `${at}.config.url`);
      if (
        c.method !== undefined && !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(c.method)
      ) throw invalid(`${at}.config.method: GET, POST, PUT, PATCH or DELETE.`);
      break;
    case "send-webhook":
      checkUrl(c.url, `${at}.config.url`);
      if (c.payload !== undefined) bodyObject(c.payload);
      break;
    case "db-write":
      if (typeof c.className !== "string" || !/^_?[A-Za-z][A-Za-z0-9_]*$/.test(c.className)) {
        throw invalid(`${at}.config.className: a class name.`);
      }
      clientClassName(c.className);
      bodyObject(c.data);
      break;
    default:
      throw invalid(`${at}.type: cloud-function, http, send-webhook or db-write.`);
  }
  if (c.headers !== undefined) {
    if (Object.values(bodyObject(c.headers)).some((v) => typeof v !== "string")) {
      throw invalid(`${at}.config.headers: strings.`);
    }
  }
  if (when !== undefined) checkConditions(when, `${at}.when`);
  if (continueOnError !== undefined && typeof continueOnError !== "boolean") {
    throw invalid(`${at}.continueOnError: a boolean.`);
  }
  return {
    type,
    config: c,
    // evalGroup reads a group at the top.
    ...(when ? { when: "field" in when ? { and: [when] } : when } : {}),
    ...(continueOnError ? { continueOnError } : {}),
  };
}

const TRIGGER_RULES: FieldRules = {
  type: { type: "enum", values: ["event", "schedule", "http", "manual"] },
  eventName: { type: "string", max: 200 },
  schedule: { type: "string", max: 200 },
  timezone: { type: "string", max: 64 },
  path: { type: "string", max: 129 },
};

function checkTrigger(value: unknown, name: string): WorkflowTrigger {
  const t = pickFields(value, TRIGGER_RULES, ["type"]) as WorkflowTrigger;
  switch (t.type) {
    case "event":
      if (!t.eventName) throw invalid("trigger.eventName: the name of an event.");
      break;
    case "schedule":
      if (!t.schedule) throw invalid("trigger.schedule: a cron expression.");
      try {
        cronTiming(t.schedule, t.timezone);
      } catch (e) {
        throw invalid(`trigger.schedule: ${(e as Error).message}`);
      }
      break;
    case "http": {
      const path = (t.path ?? name).replace(/^\//, "");
      if (!PATH.test(path)) {
        throw invalid("trigger.path: one segment of letters, digits, _ and -.");
      }
      return { ...t, path };
    }
  }
  return t;
}

const nextTime = (t: WorkflowTrigger, after: number): string | null =>
  t.type === "schedule" ? iso(nextRun(cronTiming(t.schedule!, t.timezone), after)!) : null;

/** A definition as the routes answer it: everything but the token's hash and the scheduler's state. */
const view = (w: StoredWorkflow) => ({
  objectId: w.objectId,
  name: w.name,
  description: w.description ?? "",
  trigger: w.trigger,
  actions: w.actions,
  enabled: w.enabled,
  retry: { maxAttempts: w.maxAttempts },
  ...(w.trigger.type === "http" ? { url: `/workflow-hooks/${w.trigger.path}` } : {}),
  nextRunAt: w.enabled ? w.nextAttemptAt ?? null : null,
  createdAt: w.createdAt,
  updatedAt: w.updatedAt,
});

/**
 * @barrits-trait ZenithWorkflow
 * @barrits-summary ZenithWorkflow
 * @barrits-provides workflow-routes, workflow, workflowEngine
 * @barrits-consumes cloud, db
 * @barrits-tags uses:events, uses:field-encryption, uses:runtime-features
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const WorkflowTrait = createTraitDescriptor({
  name: "ZenithWorkflow",
  provides: ["workflow-routes", "workflow", "workflowEngine"],
  consumes: ["cloud", "db"],
  tags: ["uses:events", "uses:field-encryption", "uses:runtime-features"],
  state: [],
  runtimes: ["deno"],
  summary:
    "Workflows: a trigger (event, cron schedule, authenticated HTTP call or by hand) and its steps in order, stored, with retries from the step that failed, conditions and history.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];
    const cloud = deps.traits["cloud"];
    const features = deps.traits["runtime-features"];
    const enabled = () => !features?.isEnabled || features.isEnabled("workflow");
    const sealing = eventSealer(deps);

    let appId = "";
    let policy: OutboundPolicy | undefined;
    /** The workflows whose steps are running, for the events those steps cause. */
    const running = new AsyncLocalStorage<ReadonlySet<string>>();

    // ── Steps ─────────────────────────────────────────────────────────────────

    async function runStep(
      run: StoredExecution,
      action: WorkflowAction,
      input: unknown,
    ): Promise<Omit<StepResult, "action">> {
      const c = action.config;
      const step = run.results.length;
      const about = { name: run.workflow, executionId: run.objectId, step };
      // The same in every attempt of this step, and in no other.
      const idempotencyKey = `${run.objectId}:${step}`;
      const call = async (method: string, body?: unknown) => {
        const res = await safeFetch(String(c.url), {
          method,
          headers: {
            ...(c.headers ?? {}),
            ...(body === undefined ? {} : { "content-type": "application/json" }),
            "idempotency-key": idempotencyKey,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }, policy ?? webhookOutboundPolicy(productionMode()));
        await res.body?.cancel();
        if (!res.ok) throw new Error(`the server answered HTTP ${res.status}`);
        return { status: res.status };
      };
      switch (action.type) {
        case "cloud-function": {
          // As the server: whoever holds the master key wrote the workflow. The trigger's data is only data.
          const result = await cloud.run(c.function, {
            ...(c.params ?? {}),
            workflow: { ...about, input, results: run.results },
          }, {
            master: true,
            ...(run.context?.tenantId ? { tenantId: run.context.tenantId } : {}),
          }) ?? null;
          return JSON.stringify(result).length > MAX_RESULT
            ? { result: { omitted: `longer than ${MAX_RESULT} bytes` } }
            : { result };
        }
        case "http": {
          const method = c.method ?? "POST";
          return await call(method, method === "GET" ? undefined : c.body ?? input);
        }
        case "send-webhook":
          return await call("POST", {
            ...(c.payload ?? {}),
            workflow: about,
            input,
            timestamp: iso(Date.now()),
          });
        case "db-write":
          // Also here: a workflow stored before a class was reserved.
          clientClassName(c.className);
          return { id: (await db.create(c.className, structuredClone(c.data))).objectId };
      }
    }

    // ── Runs ──────────────────────────────────────────────────────────────────

    /** One attempt at a run, from the first step it has no result of. */
    async function advance(
      run: StoredExecution,
      lease: Lease<StoredExecution>,
    ): Promise<Partial<StoredExecution>> {
      const over = (status: "succeeded" | "failed", error: string | null) => ({
        status,
        error,
        completedAt: iso(Date.now()),
        nextAttemptAt: null,
      });
      // Every attempt was used and none finished: the last one took its replica with it.
      if (run.attempts > run.maxAttempts) {
        return over("failed", run.error ?? "the run was interrupted too many times");
      }
      const results = [...run.results];
      const input = run.trigger.event
        ? await sealing("openEvent", run.trigger.event, JSON.parse(run.input))
        : JSON.parse(run.input);
      if (!run.startedAt) await lease.save({ startedAt: iso(Date.now()) });
      for (let i = results.length; i < run.actions.length; i++) {
        const action = run.actions[i];
        if (action.when && !evalGroup(action.when, { input, results })) {
          results.push({ action: action.type, skipped: true });
        } else {
          try {
            results.push({
              action: action.type,
              ...await runStep({ ...run, results }, action, input),
            });
          } catch (e) {
            const message = String((e as Error)?.message ?? e).slice(0, 1000);
            if (!action.continueOnError) {
              const error = `step ${i} (${action.type}): ${message}`;
              if (run.attempts >= run.maxAttempts) return { ...over("failed", error), results };
              return { error, results, nextAttemptAt: iso(Date.now() + backoffMs(run.attempts)) };
            }
            results.push({ action: action.type, error: message });
          }
        }
        await lease.save({ results: [...results] });
      }
      return { ...over("succeeded", null), results };
    }

    const runs = durableWorker<StoredExecution>({
      db,
      cls: EXECUTION_CLASS,
      name: "workflow",
      enabled,
      // The run's own context: neither the user of the request that caused it nor their rights.
      run: (run, lease) =>
        zenithContext.run(
          { ...(run.context ?? { appId }), job: `workflow:${run.workflow}` },
          () => running.run(new Set(run.chain), () => advance(run, lease)),
        ),
    });

    /** Stores a run. With a `key`, one per key: a second one answers the first. */
    async function enqueue(
      w: StoredWorkflow,
      trigger: StoredExecution["trigger"],
      input: Record<string, unknown>,
      key?: string,
    ): Promise<StoredExecution> {
      const text = JSON.stringify(
        trigger.event ? await sealing("sealEvent", trigger.event, input) : input,
      );
      if (text.length > MAX_INPUT) throw invalid(`The input takes ${MAX_INPUT} bytes at most.`);
      const ctx = zenithContext.getStore();
      try {
        return await db.create(EXECUTION_CLASS, {
          workflow: w.name,
          trigger,
          input: text,
          actions: w.actions,
          results: [],
          chain: [...(running.getStore() ?? []), w.name],
          context: {
            appId: ctx?.appId || appId,
            ...(ctx?.tenantId ? { tenantId: ctx.tenantId } : {}),
          },
          ...(key ? { key } : {}),
          status: "pending",
          attempts: 0,
          maxAttempts: w.maxAttempts,
          nextAttemptAt: iso(Date.now()),
          leaseUntil: null,
        });
      } catch (e) {
        if ((e as { code?: unknown }).code !== 11000 || !key) throw e;
        return await db.findOne(EXECUTION_CLASS, { key });
      }
    }

    /** Starts a stored run here, now; if it cannot, whoever polls next takes it. */
    const kick = (run: StoredExecution) =>
      runs.processDue({ objectId: run.objectId }).catch((e) =>
        console.warn(`[workflow] ${run.objectId}: ${(e as Error).message}`)
      );

    // ── Schedules ─────────────────────────────────────────────────────────────

    /** A due workflow: its run is stored and its next time set. */
    const schedules = durableWorker<StoredWorkflow>({
      db,
      cls: WORKFLOW_CLASS,
      name: "workflow",
      enabled,
      run: async (w) => {
        const run = await zenithContext.run(
          { appId },
          () =>
            enqueue(
              w,
              { type: "schedule", scheduledFor: w.nextAttemptAt! },
              {},
              // A replica that dies before setting the next time does not make a second run.
              `schedule:${w.objectId}:${w.nextAttemptAt}`,
            ),
        );
        void kick(run);
        // From now: the times missed while nothing ran are not replayed.
        return { attempts: 0, nextAttemptAt: nextTime(w.trigger, Date.now()) };
      },
    });

    // ── Events ────────────────────────────────────────────────────────────────

    // Read again after a while: each event would otherwise cost a query. A change counts here at once.
    let cached: { rows: Promise<StoredWorkflow[]>; until: number } | undefined;
    const onEvents = (): Promise<StoredWorkflow[]> => {
      if (!cached || cached.until <= Date.now()) {
        const entry = {
          rows: db.find(WORKFLOW_CLASS, { "trigger.type": "event", enabled: true }) as Promise<
            StoredWorkflow[]
          >,
          until: Date.now() + TRIGGERS_TTL_MS,
        };
        entry.rows.catch(() => cached === entry && (cached = undefined));
        cached = entry;
      }
      return cached.rows;
    };
    events?.on?.("*", (e: { event?: string; payload?: unknown }) => {
      if (!e?.event || !enabled()) return;
      const { event, payload } = e;
      const input = payload && typeof payload === "object" && !Array.isArray(payload)
        ? payload as Record<string, unknown>
        : { value: payload ?? null };
      // After the emitter goes on: it does not wait for the workflows.
      void Promise.resolve().then(async () => {
        for (const w of await onEvents()) {
          const pattern = w.trigger.eventName!;
          const matches = pattern === "*" || pattern === event ||
            (pattern.endsWith(".*") && event.startsWith(pattern.slice(0, -1)));
          // A workflow whose own steps cause its event does not run again: it would never end.
          if (!matches || running.getStore()?.has(w.name)) continue;
          await enqueue(w, { type: "event", event }, input).then(
            (run) => void kick(run),
            (err) => console.warn(`[workflow] ${w.name}: ${(err as Error).message}`),
          );
        }
      }).catch((err) => console.warn(`[workflow] ${event}: ${(err as Error).message}`));
    });

    // ── Definitions ───────────────────────────────────────────────────────────

    const find = async (name: string): Promise<StoredWorkflow> => {
      const w = await db.findOne(WORKFLOW_CLASS, { name });
      if (!w) throw ZenithErrors.notFound("Workflow", name);
      return w;
    };

    const newToken = async () => {
      const token = `zwf_${toBase64Url(randomBytes(32))}`;
      return { token, tokenHash: await sha256Hex(token) };
    };

    /** Creates `name`, or changes the fields given of the one there is. */
    async function save(
      name: string,
      body: Record<string, unknown>,
    ): Promise<{ workflow: StoredWorkflow; token?: string }> {
      if (typeof name !== "string" || !NAME.test(name)) {
        throw invalid("name: 1 to 128 letters, digits, _, . or -.");
      }
      const { trigger, actions, retry, token, ...rest } = body;
      const fields: Record<string, any> = pickFields(rest, {
        description: { type: "string", max: 1000 },
        enabled: { type: "boolean" },
      });
      if (trigger !== undefined) fields.trigger = checkTrigger(trigger, name);
      if (actions !== undefined) {
        if (!Array.isArray(actions) || !actions.length || actions.length > MAX_STEPS) {
          throw invalid(`actions: 1 to ${MAX_STEPS} steps.`);
        }
        fields.actions = actions.map(checkAction);
      }
      if (retry !== undefined) {
        const { maxAttempts = 5 } = pickFields(retry, {
          maxAttempts: { type: "number", integer: true, min: 1, max: 20 },
        });
        fields.maxAttempts = maxAttempts;
      }
      if (token !== undefined && (typeof token !== "string" || token.length < 32)) {
        throw invalid("token: 32 characters or more.");
      }

      const before: StoredWorkflow | null = await db.findOne(WORKFLOW_CLASS, { name });
      const now = { ...before, ...fields } as StoredWorkflow;
      if (!now.trigger || !now.actions) throw invalid("trigger and actions are required.");
      const http = now.trigger.type === "http";
      if (http) {
        const other = await db.findOne(WORKFLOW_CLASS, { hookPath: now.trigger.path });
        if (other && other.name !== name) {
          throw ZenithErrors.duplicate("trigger.path", now.trigger.path);
        }
      }
      let shown: string | undefined;
      if (!http) fields.tokenHash = null;
      else if (typeof token === "string") fields.tokenHash = await sha256Hex(token);
      else if (!before?.tokenHash) {
        const made = await newToken();
        fields.tokenHash = made.tokenHash;
        shown = made.token;
      }
      const isOn = fields.enabled ?? before?.enabled ?? true;
      const due = isOn && now.trigger.type === "schedule";
      // Defined again as it was (every boot of every replica does): its next time stays.
      const sameTime = before && before.enabled === isOn &&
        JSON.stringify(before.trigger) === JSON.stringify(now.trigger);
      const row = {
        ...fields,
        enabled: isOn,
        hookPath: http ? now.trigger.path : null,
        ...(sameTime ? {} : {
          status: due ? "pending" : "idle",
          nextAttemptAt: due ? nextTime(now.trigger, Date.now()) : null,
          // Whoever was working out the next time of the old schedule loses it.
          leaseUntil: null,
        }),
      };
      let workflow: StoredWorkflow;
      try {
        workflow = before
          ? await db.update(WORKFLOW_CLASS, { objectId: before.objectId }, {
            ...row,
            updatedAt: iso(Date.now()),
          })
          : await db.create(WORKFLOW_CLASS, {
            description: "",
            maxAttempts: 5,
            ...row,
            name,
            attempts: 0,
          });
      } catch (e) {
        // Another replica defined it at the same time (unique name): this is a change of that one.
        if ((e as { code?: unknown }).code === 11000 && !before) return await save(name, body);
        throw e;
      }
      cached = undefined;
      return { workflow, ...(shown ? { token: shown } : {}) };
    }

    const executionView = async (r: StoredExecution) => ({
      objectId: r.objectId,
      workflow: r.workflow,
      trigger: r.trigger,
      // Sealed fields stay sealed: they are read in their class.
      input: JSON.parse(r.input),
      status: r.status,
      results: r.results,
      attempts: r.attempts,
      maxAttempts: r.maxAttempts,
      error: r.error ?? null,
      nextAttemptAt: r.status === "pending" ? r.nextAttemptAt : null,
      startedAt: r.startedAt ?? null,
      completedAt: r.completedAt ?? null,
      createdAt: r.createdAt,
    });

    /** What makes a name, a time and a key run once: made before the first definition and the first claim. */
    let made: Promise<unknown> | undefined;
    const indexes = () =>
      made ??= ensureIndexes(db, "workflow", [
        [WORKFLOW_CLASS, { name: 1 }, { unique: true }],
        [WORKFLOW_CLASS, { status: 1, nextAttemptAt: 1 }],
        [WORKFLOW_CLASS, { hookPath: 1 }, {
          unique: true,
          partialFilterExpression: { hookPath: { $type: "string" } },
        }],
        [EXECUTION_CLASS, { key: 1 }, {
          unique: true,
          partialFilterExpression: { key: { $type: "string" } },
        }],
        [EXECUTION_CLASS, { status: 1, nextAttemptAt: 1 }],
        [EXECUTION_CLASS, { workflow: 1, createdAt: -1, _id: 1 }],
        [EXECUTION_CLASS, { createdAt: 1 }, { expireAfterSeconds: KEEP_RUNS_S }],
      ]).catch((e) => {
        made = undefined;
        throw e;
      });

    const api = {
      /** Stores a workflow, or changes it when it exists. The token of an HTTP trigger comes only the first time. */
      defineWorkflow: async (name: string, config: WorkflowConfig) => {
        await indexes();
        const { workflow, token } = await save(name, { ...config });
        return { ...view(workflow), ...(token ? { token } : {}) };
      },
      list: async () =>
        (await db.find(WORKFLOW_CLASS, {}, { order: "name", limit: 1000 }) as StoredWorkflow[])
          .map(view),
      get: async (name: string) => view(await find(name)),
      update: async (name: string, changes: Partial<WorkflowConfig>) => {
        await find(name);
        return await api.defineWorkflow(name, changes as WorkflowConfig);
      },
      remove: async (name: string) => {
        const w = await find(name);
        await db.delete(WORKFLOW_CLASS, { objectId: w.objectId });
        cached = undefined;
      },
      scheduleWorkflow: (name: string, schedule: string, timezone?: string) =>
        api.update(name, {
          trigger: { type: "schedule", schedule, ...(timezone ? { timezone } : {}) },
        }),
      enable: (name: string) => api.update(name, { enabled: true }),
      disable: (name: string) => api.update(name, { enabled: false }),
      /** Runs it now, whatever its trigger, and answers the run after its first attempt. */
      executeWorkflow: async (name: string, input: Record<string, unknown> = {}) => {
        const w = await find(name);
        if (!w.enabled) throw ZenithErrors.forbidden(`The workflow ${name} is disabled.`);
        const run = await enqueue(w, { type: "manual" }, input);
        await kick(run);
        return await executionView(await db.read(EXECUTION_CLASS, run.objectId) ?? run);
      },
      executions: async (name: string, q: Record<string, any> = {}) => {
        const where = {
          workflow: name,
          ...(typeof q.status === "string" && q.status ? { status: q.status } : {}),
        };
        const { results, total } = await findPage(
          db,
          EXECUTION_CLASS,
          where,
          "-createdAt",
          parsePage(q),
        );
        return { results: await Promise.all(results.map(executionView)), count: total };
      },
      execution: async (name: string, id: string) => {
        const run = await db.read(EXECUTION_CLASS, id);
        if (run?.workflow !== name) throw ZenithErrors.notFound(EXECUTION_CLASS, id);
        return await executionView(run);
      },
      /** Tries a failed run again, from the step that failed. */
      retry: async (name: string, id: string) => {
        await api.execution(name, id);
        const run = await db.updateIf(EXECUTION_CLASS, id, { status: "failed" }, {
          status: "pending",
          attempts: 0,
          nextAttemptAt: iso(Date.now()),
          completedAt: null,
        });
        if (!run) throw invalid("Only a failed run can be tried again.");
        await kick(run);
        return await api.execution(name, id);
      },
      /** A new token for an HTTP trigger; the one before stops working. */
      rotateToken: async (name: string) => {
        const w = await find(name);
        if (w.trigger.type !== "http") throw invalid("Only an http trigger has a token.");
        const { token, tokenHash } = await newToken();
        await db.update(WORKFLOW_CLASS, { objectId: w.objectId }, { tokenHash });
        return { token };
      },
      /** What a call to `/workflow-hooks/:path` starts, once its token is right. */
      hook: async (path: string, token: string, input: Record<string, unknown>, key?: string) => {
        const w: StoredWorkflow | null = PATH.test(path)
          ? await db.findOne(WORKFLOW_CLASS, { hookPath: path })
          : null;
        // The same answer for a path that does not exist and for a wrong token, after the same work.
        const right = await timingSafeEqualString(await sha256Hex(token), w?.tokenHash ?? "");
        if (!w || !right) throw ZenithErrors.forbidden("Unknown workflow or wrong token.");
        if (!w.enabled) throw ZenithErrors.forbidden("The workflow is disabled.");
        const run = await enqueue(
          w,
          { type: "http" },
          input,
          key === undefined ? undefined : `http:${w.objectId}:${await sha256Hex(key)}`,
        );
        void kick(run);
        return { executionId: run.objectId };
      },

      configure: (o: { appId?: string; outbound?: OutboundPolicy } = {}) => {
        if (o.appId) appId = o.appId;
        if (o.outbound) policy = o.outbound;
      },
      /** Runs what is due now: schedules, retries and runs another replica left. The background work does it. */
      processDue: async () => await schedules.processDue() + await runs.processDue(),
      startBackground: async () => {
        await indexes();
        schedules.start();
        runs.start();
      },
      stopBackground: async () => {
        await schedules.stop();
        await runs.stop();
      },
    };

    // ── Routes ────────────────────────────────────────────────────────────────

    const route = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      summary: string,
      description: string,
      handler: (
        req: Request,
        p: Record<string, string>,
        readOnly: boolean,
      ) => Promise<Response>,
      access: "master" | "public" = "master",
    ) => ({
      method,
      path,
      access,
      // The steps may call a URL that carries a credential.
      readOnly: method === "GET" ? "mask-urls" as const : false,
      _openapi: { summary, description, tags: ["Workflow"] },
      handler: async (req: Request, ctx: any) => {
        try {
          return await handler(req, ctx?.params ?? {}, ctx?.readOnly === true);
        } catch (e) {
          return errRes(e);
        }
      },
    });
    /** A run without its input, what its steps answered or their errors: copies of records, and free text. */
    const outline = (
      { input: _, error: _e, results, ...run }: Awaited<ReturnType<typeof api.execution>>,
    ) => ({
      ...run,
      results: results.map(({ action, skipped, status }) => ({ action, skipped, status })),
    });
    const query = (req: Request) => queryParams(new URL(req.url));
    /** The body as the input: none is `{}`. */
    const inputOf = async (req: Request): Promise<Record<string, unknown>> =>
      req.body === null ? {} : await jsonObject(req);

    const workflow_routes = [
      route(
        "GET",
        "/workflows",
        "Lista los workflows",
        "{ results }, por nombre. El token de un disparador http no sale.",
        async () => jsonRes({ results: await api.list() }),
      ),
      route(
        "POST",
        "/workflows",
        "Define un workflow",
        "Cuerpo: { name, trigger, actions, description?, enabled?, retry?: { maxAttempts } }. Si ya existe uno con ese nombre, lo cambia. Con un disparador http responde además su token, una sola vez.",
        async (req) => {
          const { name, ...config } = await jsonObject(req);
          return jsonRes({ defined: true, ...await api.defineWorkflow(name, config as any) }, 201);
        },
      ),
      route(
        "GET",
        "/workflows/:name",
        "Lee un workflow",
        "Con nextRunAt, si tiene horario.",
        async (_req, p) => jsonRes(await api.get(p.name)),
      ),
      route(
        "PUT",
        "/workflows/:name",
        "Cambia un workflow",
        "Solo los campos que llegan; enabled: false lo apaga. Las ejecuciones en curso siguen con los pasos que tenían.",
        async (req, p) => jsonRes(await api.update(p.name, await jsonObject(req))),
      ),
      route(
        "DELETE",
        "/workflows/:name",
        "Borra un workflow",
        "Su historial se queda hasta que caduca.",
        async (_req, p) => {
          await api.remove(p.name);
          return jsonRes({});
        },
      ),
      route(
        "POST",
        "/workflows/:name/execute",
        "Lanza un workflow a mano",
        "El cuerpo es su entrada. Responde la ejecución tras su primer intento: si falla y le quedan, status sigue en pending.",
        async (req, p) => jsonRes(await api.executeWorkflow(p.name, await inputOf(req))),
      ),
      route(
        "GET",
        "/workflows/:name/executions",
        "Historial de un workflow",
        "{ results, count }, de la más nueva a la más antigua. Filtro status (pending, succeeded, failed); limit y skip.",
        async (req, p, readOnly) => {
          const { results, count } = await api.executions(p.name, query(req));
          return jsonRes({ results: readOnly ? results.map(outline) : results, count });
        },
      ),
      route(
        "GET",
        "/workflows/:name/executions/:executionId",
        "Lee una ejecución",
        "Con el resultado de cada paso.",
        async (_req, p, readOnly) => {
          const run = await api.execution(p.name, p.executionId);
          return jsonRes(readOnly ? outline(run) : run);
        },
      ),
      route(
        "POST",
        "/workflows/:name/executions/:executionId/retry",
        "Reintenta una ejecución fallida",
        "Desde el paso que falló.",
        async (_req, p) => jsonRes(await api.retry(p.name, p.executionId)),
      ),
      route(
        "POST",
        "/workflows/:name/rotate-token",
        "Cambia el token de un disparador http",
        "Responde { token }, una sola vez. El anterior deja de valer.",
        async (_req, p) => jsonRes(await api.rotateToken(p.name)),
      ),
      route(
        "POST",
        "/workflow-hooks/:path",
        "Dispara un workflow por HTTP",
        "Con el token del workflow en la cabecera Zen-Workflow-Token; sin él, 403 (119). El cuerpo, un objeto JSON, es su entrada. Con Idempotency-Key, dos llamadas con la misma clave son una ejecución. Responde 202 { executionId }.",
        async (req, p) => {
          const key = req.headers.get("idempotency-key") ?? undefined;
          if (key !== undefined && key.length > 255) {
            throw invalid("Idempotency-Key: 255 characters at most.");
          }
          const token = req.headers.get("zen-workflow-token") ?? "";
          return jsonRes(await api.hook(p.path, token, await inputOf(req), key), 202);
        },
        "public",
      ),
    ];

    const config = {
      description: "string",
      trigger: ruled(TRIGGER_RULES, ["type"]),
      actions: listOf(object({
        type: oneOf(["cloud-function", "http", "db-write", "send-webhook"]),
        config: free("Lo que pide cada tipo", {
          function: "string",
          params: "object",
          url: "string",
          method: "string",
          headers: "object",
          body: "any",
          payload: "object",
          className: "string",
          data: "object",
        }),
        when: free(
          "Condiciones sobre { input, results }, como las de las reglas de automatización",
        ),
        continueOnError: "boolean",
      }, { required: ["type"] })),
      enabled: "boolean",
      retry: object({ maxAttempts: { type: "integer", minimum: 1, maximum: 20, default: 5 } }),
      token: {
        type: "string" as const,
        minLength: 32,
        description: "Disparador http: un token tuyo",
      },
    };
    describeBodies(workflow_routes, {
      "POST /workflows": object({ name: "string!", ...config }, {
        required: ["trigger", "actions"],
      }),
      "PUT /workflows/:name": object(config),
      "POST /workflows/:name/execute": free("La entrada del workflow"),
      "POST /workflows/:name/executions/:executionId/retry": null,
      "POST /workflows/:name/rotate-token": null,
      "POST /workflow-hooks/:path": free("La entrada del workflow"),
    });

    const workflow = {
      objectId: "string!",
      name: "string!",
      description: "string!",
      trigger: config.trigger,
      actions: config.actions,
      enabled: "boolean!",
      retry: object({ maxAttempts: "integer!" }),
      url: "string Con un disparador http",
      nextRunAt: "date?!",
      createdAt: "date",
      updatedAt: "date",
    };
    const token = "string Con un disparador http, solo la primera vez";
    const always = { required: ["trigger", "actions", "retry"] };
    const execution = object({
      objectId: "string!",
      workflow: "string!",
      trigger: object({
        type: config.trigger.properties!.type,
        event: "string",
        scheduledFor: "date",
      }),
      input: "any No sale con acceso de solo lectura",
      status: oneOf(["pending", "succeeded", "failed"]),
      results: listOf(object({
        action: "string!",
        skipped: "boolean No cumplía su when",
        result: "any Lo que devolvió la función",
        status: "integer El de la respuesta HTTP",
        id: "string El objeto creado",
        error: "string",
      })),
      attempts: "integer!",
      maxAttempts: "integer!",
      error: "string?",
      nextAttemptAt: "date?!",
      startedAt: "date?!",
      completedAt: "date?!",
      createdAt: "date",
    }, { required: ["trigger", "status", "results"] });
    describeAnswers(workflow_routes, {
      "GET /workflows": results(object(workflow, always)),
      "POST /workflows": { 201: object({ defined: "boolean!", ...workflow, token }, always) },
      "GET /workflows/:name": object(workflow, always),
      "PUT /workflows/:name": object({ ...workflow, token }, always),
      "DELETE /workflows/:name": empty,
      "POST /workflows/:name/execute": execution,
      "GET /workflows/:name/executions": results(execution, { count: "integer!" }),
      "GET /workflows/:name/executions/:executionId": execution,
      "POST /workflows/:name/executions/:executionId/retry": execution,
      "POST /workflows/:name/rotate-token": object({ token: "string!" }),
      "POST /workflow-hooks/:path": { 202: object({ executionId: "string!" }) },
    });

    return {
      "workflow-routes": workflow_routes,
      "workflow": api,
      "workflowEngine": api,
    };
  },
});
