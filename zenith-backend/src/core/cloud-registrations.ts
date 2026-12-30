/**
 * @module @zenith/core/cloud-registrations
 *
 * What Cloud Code registers in a piece when it loads: the workers of the queue, the adapters of mail and calendar,
 * the agents and their tools, the actions of the automation rules, the workflows. In `zen dev` the engine is already composed at that point. In a compiled binary Cloud
 * Code is linked and runs before it, so each registration is kept and reaches the engine as soon as there is one.
 * As with `Zen.Cloud.define`, every app of the process gets them, unless one app's `cloud` registers them for itself.
 */
import { registeringApp } from "./app-scope.ts";
import { zenithContext } from "./context.ts";
import type {
  CalendarAdapterDef,
  CalendarSyncResult,
} from "../traits/calendar/calendar.sync.trait.ts";
import type { EmailAdapterDef, EmailSyncResult } from "../traits/email/email.sync.trait.ts";
import type { WorkflowConfig } from "../traits/workflow/workflow.trait.ts";
import type { EnqueueOptions, Job } from "../traits/queue/job.queue.trait.ts";

type Engine = Record<string, unknown>;
type Register = (piece: any, appId: string) => unknown;

const appIds = new WeakMap<Engine, string>();
const registrations = new Map<string, { piece: string; feature: string; register: Register }>();
/** The registrations that write to the database and have not finished. */
const pending = new Set<Promise<unknown>>();

/**
 * Runs `register` on `piece` of the engine there is (`current`) and, unless one app registers it for itself, of every
 * one composed later; the result is that of the engine there is. `api` names the registration: the same one again
 * replaces it.
 */
export function registerInPiece(
  current: Engine | null,
  api: string,
  piece: string,
  feature: string,
  register: Register,
): unknown {
  let result: unknown;
  if (current) {
    const found = current[piece];
    if (!found) throw new Error(`${api}: the ${feature} piece is off (features.${feature}).`);
    result = register(found, appIds.get(current) ?? "");
    if (result instanceof Promise) {
      const work = result;
      pending.add(work);
      // Whoever does not wait for it is told by the boot (settleRegistrations).
      work.then(() => pending.delete(work), () => {});
    }
  }
  if (registeringApp()) return result;
  registrations.delete(api);
  registrations.set(api, { piece, feature, register });
  return result;
}

/** Waits for what Cloud Code registered while it loaded in development; throws what could not be. */
export async function settleRegistrations(): Promise<void> {
  const work = [...pending];
  pending.clear();
  await Promise.all(work);
}

/** Gives a newly composed engine what Cloud Code registered before; throws what the engine does not take. */
export async function applyRegistrations(engine: Engine, appId: string): Promise<void> {
  appIds.set(engine, appId);
  for (const [api, { piece, feature, register }] of registrations) {
    if (engine[piece]) await register(engine[piece], appId);
    else {
      console.warn(
        `[${appId}] ${api}: ignored, the ${feature} piece is off (features.${feature}).`,
      );
    }
  }
}

/** What a worker knows of its job besides the data. */
export interface ZenQueueJob {
  /** The same on every attempt: with it, a worker can tell that it already did the job. */
  jobId: string;
  /** 1 on the first attempt. */
  attempt: number;
}

export interface ZenQueueAPI {
  /**
   * Who does the jobs of `type`, as the server. If it throws, the job goes back to the queue; it may run more than
   * once.
   */
  registerWorker<T = any>(
    type: string,
    worker: (data: T, job: ZenQueueJob) => unknown | Promise<unknown>,
  ): void;
  /** Stores a job, for any replica with a worker of its type. */
  enqueue(type: string, data?: unknown, options?: EnqueueOptions): Promise<Job>;
  get(jobId: string): Promise<Job | null>;
}

export interface ZenEmailAPI {
  /** Who reads and sends the mail of the channels of `adapter.provider`. */
  registerAdapter(adapter: EmailAdapterDef): void;
  /** Reads the new mail of a channel, as the server: for a scheduled job. */
  sync(channelId: string): Promise<EmailSyncResult>;
}

export interface ZenCalendarAPI {
  /** Who reads and writes the events of the channels of `adapter.provider`. */
  registerAdapter(adapter: CalendarAdapterDef): void;
  /** Reads the events of a channel, as the server: for a scheduled job. */
  sync(channelId: string): Promise<CalendarSyncResult>;
}

/** What a rule's action knows of the run besides its `params`. */
export interface ZenActionRun {
  /** The record that fired the rule, with its `className`. */
  record?: Record<string, unknown>;
  /** The event, such as `Deal.updated`. */
  event: string;
  ruleId: string;
  /** Who wrote the record; absent when nobody was signed in. */
  userId?: string;
  /** The same on every attempt of this action: for what must not happen twice. Absent in a test of the rule. */
  idempotencyKey?: string;
}

export interface ZenAutomationAPI {
  /**
   * An action of your own for the automation rules, run as the server. If it throws, the rule tries it again: it may
   * run more than once.
   */
  registerAction<P = any>(
    type: string,
    action: (params: P, run: ZenActionRun) => unknown | Promise<unknown>,
  ): void;
}

export interface ZenWorkflowsAPI {
  /**
   * Stores a workflow, or changes the one with that name. At load, a definition the engine refuses stops the boot. An
   * `http` trigger needs its `token` here: nobody would see one made by the server.
   */
  define(name: string, workflow: WorkflowConfig): Promise<void>;
}

/** The types the engine keeps for itself (`zen.event`). */
const RESERVED = /^zen\./;

export function createZenWorkers(deps: {
  current: () => Engine | null;
  piece: <T>(api: string, name: string, feature: string) => T;
}): {
  queue: ZenQueueAPI;
  email: ZenEmailAPI;
  calendar: ZenCalendarAPI;
  automation: ZenAutomationAPI;
  workflows: ZenWorkflowsAPI;
} {
  const queue = () => deps.piece<any>("Zen.Queue", "queue", "queue");
  const ownType = (type: unknown) => {
    if (typeof type !== "string" || !type || type.length > 200 || RESERVED.test(type)) {
      throw new TypeError(
        'Zen.Queue: a type of 1 to 200 characters that does not start with "zen."',
      );
    }
  };
  return {
    queue: {
      registerWorker(type, worker) {
        ownType(type);
        if (typeof worker !== "function") {
          throw new TypeError("Zen.Queue.registerWorker(type, worker)");
        }
        registerInPiece(
          deps.current(),
          `Zen.Queue.registerWorker("${type}")`,
          "queue",
          "queue",
          (piece, appId) =>
            // As a job of Zen.Cloud.job: in the app, and as the server.
            piece.registerWorker(
              type,
              (data: any, job: ZenQueueJob) =>
                zenithContext.run({ appId, job: type }, () => worker(data, job)),
            ),
        );
      },
      async enqueue(type, data, options) {
        ownType(type);
        return await queue().enqueue(type, data, options);
      },
      get: async (jobId) => await queue().get(jobId),
    },
    automation: {
      registerAction(type, action) {
        if (
          typeof type !== "string" || !type || type.length > 100 || typeof action !== "function"
        ) {
          throw new TypeError("Zen.Automation.registerAction(type, action)");
        }
        registerInPiece(
          deps.current(),
          `Zen.Automation.registerAction("${type}")`,
          "automation",
          "automation",
          (piece, appId) =>
            piece.registerAction(type, (params: any, ctx: any) => {
              const tenantId = zenithContext.getStore()?.tenantId;
              return zenithContext.run(
                { appId, ...(tenantId ? { tenantId } : {}), job: type },
                async () =>
                  await action(params, {
                    record: ctx.record,
                    event: ctx.triggerEvent,
                    ruleId: ctx.ruleId,
                    ...(ctx.actor?.userId ? { userId: ctx.actor.userId } : {}),
                    ...(ctx.idempotencyKey ? { idempotencyKey: ctx.idempotencyKey } : {}),
                  }),
              );
            }),
        );
      },
    },
    workflows: {
      async define(name, workflow) {
        if (workflow?.trigger?.type === "http" && !workflow.token) {
          throw new TypeError(
            `Zen.Workflows.define("${name}"): an http trigger needs its own token (32 characters or more).`,
          );
        }
        await registerInPiece(
          deps.current(),
          `Zen.Workflows.define("${name}")`,
          "workflow",
          "workflow",
          (piece) => piece.defineWorkflow(name, workflow),
        );
      },
    },
    email: {
      registerAdapter: (adapter) =>
        void registerInPiece(
          deps.current(),
          `Zen.Email.registerAdapter("${adapter?.provider}")`,
          "emailSync",
          "emailSync",
          (piece) => piece.registerAdapter(adapter),
        ),
      sync: async (channelId) =>
        await deps.piece<any>("Zen.Email", "emailSync", "emailSync").syncChannel(channelId),
    },
    calendar: {
      registerAdapter: (adapter) =>
        void registerInPiece(
          deps.current(),
          `Zen.Calendar.registerAdapter("${adapter?.provider}")`,
          "calendarSync",
          "calendarSync",
          (piece) => piece.registerAdapter(adapter),
        ),
      sync: async (channelId) =>
        await deps.piece<any>("Zen.Calendar", "calendarSync", "calendarSync").syncChannel(
          channelId,
        ),
    },
  };
}
