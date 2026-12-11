/**
 * @module @zenith/core/cloud-schedule
 *
 * Schedules of Cloud Code jobs (`Zen.Cloud.schedule`): when a job runs by itself. Two kinds only, both in UTC:
 *
 * - **Every N** (`every: "15m"`, `"2h"`, `"1d"`; from 1 minute to 7 days): on the multiples of N since the Unix
 *   epoch, so every instance agrees on the ticks (`15m` runs at :00, :15, :30 and :45).
 * - **Daily** (`at: "03:30"`): once a day at that UTC time.
 *
 * `cron` takes the two cron shapes that say the same (`"*\/15 * * * *"`, `"30 3 * * *"`); any other expression is
 * refused when declared, never read as something else. The engine runs the schedules (traits/cloud/scheduler.ts).
 */

/** What `Zen.Cloud.schedule(name, options)` takes. Exactly one of `every`, `at` or `cron`. */
export interface CloudScheduleOptions {
  /** A fixed interval: `<n>m`, `<n>h` or `<n>d` (1 minute to 7 days). */
  every?: string;
  /** Daily at this UTC time, `HH:MM`. */
  at?: string;
  /** `*\/N * * * *` (every N minutes) or `M H * * *` (daily at H:M UTC); nothing else. */
  cron?: string;
  /** The job to run (`Zen.Cloud.job`). */
  job: string;
  /** Params the job receives (`request.params`). */
  params?: Record<string, unknown>;
  /**
   * Whose job it is: absent, one run for the app; a customer's id, one run for it; `"all"`, one run per active
   * customer (multiTenant piece). The job sees it in `request.tenantId`.
   */
  tenant?: "all" | string;
  /**
   * The micro-app the job serves (`Zen.Apps.define`). With a `tenant`, customers without a licence in force for it
   * are skipped. Without it, the app whose function prefix the job's name carries, if any.
   */
  app?: string;
}

/** A schedule once validated: the period or the daily minute, in UTC. */
export type ScheduleTiming = { kind: "every"; ms: number } | { kind: "daily"; minute: number };

export interface CloudSchedule {
  name: string;
  job: string;
  params: Record<string, unknown>;
  tenant?: string;
  app?: string;
  timing: ScheduleTiming;
  /** The timing as text, stored with the schedule's record: a change resets its next run. */
  signature: string;
}

const MINUTE = 60_000;
const DAY = 1_440 * MINUTE;
const NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const TENANT = /^[A-Za-z0-9_-]{1,64}$/;
const APP = /^[a-z0-9][a-z0-9_-]{0,62}$/;

const fail = (name: string, why: string): never => {
  throw new Error(`Zen.Cloud.schedule(${JSON.stringify(name)}): ${why}`);
};

function parseEvery(name: string, every: string): ScheduleTiming {
  const m = /^([1-9][0-9]{0,4})([mhd])$/.exec(every);
  if (!m) fail(name, `every: "<n>m", "<n>h" or "<n>d", not ${JSON.stringify(every)}.`);
  const ms = Number(m![1]) * ({ m: MINUTE, h: 60 * MINUTE, d: DAY } as const)[m![2] as "m"];
  if (ms > 7 * DAY) fail(name, "every: 7 days at most.");
  return { kind: "every", ms };
}

function parseAt(name: string, at: string): ScheduleTiming {
  const m = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(at);
  if (!m) fail(name, `at: "HH:MM" in UTC, not ${JSON.stringify(at)}.`);
  return { kind: "daily", minute: Number(m![1]) * 60 + Number(m![2]) };
}

function parseCron(name: string, cron: string): ScheduleTiming {
  const f = cron.trim().split(/\s+/);
  if (f.length === 5 && f.slice(2).every((x) => x === "*")) {
    const step = /^\*\/([1-9][0-9]{0,3})$/.exec(f[0]);
    if (step && f[1] === "*") return parseEvery(name, `${step[1]}m`);
    if (/^[0-9]{1,2}$/.test(f[0]) && /^[0-9]{1,2}$/.test(f[1])) {
      const [mi, h] = [Number(f[0]), Number(f[1])];
      if (mi < 60 && h < 24) return { kind: "daily", minute: h * 60 + mi };
    }
  }
  return fail(
    name,
    `cron: only "*/N * * * *" and "M H * * *" (UTC) are supported, not ${JSON.stringify(cron)}.`,
  );
}

/** Validates a declaration; throws an Error naming what is wrong. */
export function parseSchedule(name: string, o: CloudScheduleOptions): CloudSchedule {
  if (typeof name !== "string" || !NAME.test(name)) {
    fail(String(name), "the name is 1 to 128 letters, digits, _, . or -.");
  }
  if (!o || typeof o !== "object") fail(name, "options are required.");
  if (typeof o.job !== "string" || !o.job) fail(name, "job: the name of a Zen.Cloud.job.");
  const given = (["every", "at", "cron"] as const).filter((k) => o[k] !== undefined);
  if (given.length !== 1) fail(name, "give exactly one of every, at or cron.");
  for (const k of given) if (typeof o[k] !== "string") fail(name, `${k} must be a string.`);
  const timing = o.every !== undefined
    ? parseEvery(name, o.every)
    : o.at !== undefined
    ? parseAt(name, o.at)
    : parseCron(name, o.cron!);
  if (
    o.params !== undefined &&
    (o.params === null || typeof o.params !== "object" || Array.isArray(o.params))
  ) {
    fail(name, "params must be an object.");
  }
  if (o.tenant !== undefined && (typeof o.tenant !== "string" || !TENANT.test(o.tenant))) {
    fail(name, `tenant: "all" or a customer's id.`);
  }
  if (o.app !== undefined && (typeof o.app !== "string" || !APP.test(o.app))) {
    fail(name, "app: a micro-app id (lowercase letters, digits, - and _).");
  }
  return {
    name,
    job: o.job,
    ...(o.app !== undefined ? { app: o.app } : {}),
    params: structuredClone(o.params ?? {}),
    ...(o.tenant !== undefined ? { tenant: o.tenant } : {}),
    timing,
    signature: timing.kind === "every" ? `every:${timing.ms}` : `daily:${timing.minute}`,
  };
}

/** The first tick strictly after `now` (ms since the epoch, UTC). */
export function nextRun(timing: ScheduleTiming, now: number): number {
  if (timing.kind === "every") return (Math.floor(now / timing.ms) + 1) * timing.ms;
  const today = Math.floor(now / DAY) * DAY + timing.minute * MINUTE;
  return today > now ? today : today + DAY;
}
