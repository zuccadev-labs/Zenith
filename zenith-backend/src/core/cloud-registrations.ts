/**
 * @module @zenith/core/cloud-registrations
 *
 * What Cloud Code registers in a piece when it loads: the workers of the queue, the adapters of mail and calendar,
 * the agents and their tools. In `zen dev` the engine is already composed at that point. In a compiled binary Cloud
 * Code is linked and runs before it, so each registration is kept and reaches the engine as soon as there is one.
 * As with `Zen.Cloud.define`, every app of the process gets them.
 */
import { zenithContext } from "./context.ts";
import type { CalendarAdapterDef } from "../traits/calendar/calendar.sync.trait.ts";
import type { EmailAdapterDef } from "../traits/email/email.sync.trait.ts";
import type { EnqueueOptions, Job } from "../traits/queue/job.queue.trait.ts";

type Engine = Record<string, unknown>;
type Register = (piece: any, appId: string) => void;

const appIds = new WeakMap<Engine, string>();
const registrations: { api: string; piece: string; feature: string; register: Register }[] = [];

/** Runs `register` on `piece` of the engine there is (`current`) and of every one composed later. */
export function registerInPiece(
  current: Engine | null,
  api: string,
  piece: string,
  feature: string,
  register: Register,
): void {
  if (current) {
    const found = current[piece];
    if (!found) throw new Error(`${api}: the ${feature} piece is off (features.${feature}).`);
    register(found, appIds.get(current) ?? "");
  }
  registrations.push({ api, piece, feature, register });
}

/** Gives a newly composed engine what Cloud Code registered before. */
export function applyRegistrations(engine: Engine, appId: string): void {
  appIds.set(engine, appId);
  for (const { api, piece, feature, register } of registrations) {
    if (engine[piece]) register(engine[piece], appId);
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
  sync(channelId: string): Promise<{ synced: number; threads: number }>;
}

export interface ZenCalendarAPI {
  /** Who reads and writes the events of the channels of `adapter.provider`. */
  registerAdapter(adapter: CalendarAdapterDef): void;
  /** Reads the events of a channel, as the server: for a scheduled job. */
  sync(channelId: string): Promise<{ synced: number; created: number; updated: number }>;
}

/** The types the engine keeps for itself (`zen.event`). */
const RESERVED = /^zen\./;

export function createZenWorkers(deps: {
  current: () => Engine | null;
  piece: <T>(api: string, name: string, feature: string) => T;
}): { queue: ZenQueueAPI; email: ZenEmailAPI; calendar: ZenCalendarAPI } {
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
    email: {
      registerAdapter: (adapter) =>
        registerInPiece(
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
        registerInPiece(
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
