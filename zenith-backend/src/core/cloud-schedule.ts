/**
 * @module @zenith/core/cloud-schedule
 *
 * When a job runs by itself. Cloud Code declares schedules with `Zen.Cloud.schedule`:
 *
 * - **Every N** (`every: "15m"`, `"2h"`, `"1d"`; from 1 minute to 7 days): on the multiples of N since the Unix
 *   epoch, so every instance agrees on the ticks (`15m` runs at :00, :15, :30 and :45).
 * - **Daily** (`at: "03:30"`): once a day at that time.
 * - **Cron** (`cron: "0 9 * * MON-FRI"`): the five standard fields (core/cron.ts).
 *
 * `at` and `cron` are UTC, or those of `timezone`. The schedules created through `/cloud_code/jobs`
 * (traits/cloud/job-schedules.ts) take a cron expression too, or Parse Server's fields: a start, and optionally how
 * often, on which days and from what time. The engine runs them all (traits/cloud/scheduler.ts).
 */
import { type Cron, nextCron, parseCron } from "./cron.ts";

/** What `Zen.Cloud.schedule(name, options)` takes. Exactly one of `every`, `at` or `cron`. */
export interface CloudScheduleOptions {
  /** A fixed interval: `<n>m`, `<n>h` or `<n>d` (1 minute to 7 days). */
  every?: string;
  /** Daily at this time, `HH:MM`. */
  at?: string;
  /** A cron expression of five fields: `minute hour day month weekday`. */
  cron?: string;
  /** The IANA timezone of `at` or `cron` (`"Europe/Madrid"`). UTC by default. */
  timezone?: string;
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

/** A schedule once validated. */
export type ScheduleTiming =
  | { kind: "every"; ms: number }
  | { kind: "daily"; minute: number }
  | { kind: "cron"; cron: Cron }
  | {
    /** Parse Server's `_JobSchedule`. All in UTC. */
    kind: "parse";
    /** Not before this moment; without `everyMs`, once, then. */
    startAt: number;
    everyMs?: number;
    /** The days it runs on (0 is Sunday). */
    weekdays?: readonly number[];
    /** Each day starts again from this minute, instead of counting from `startAt`. */
    fromMinute?: number;
  };

export interface CloudSchedule {
  name: string;
  job: string;
  params: Record<string, unknown>;
  tenant?: string;
  app?: string;
  timing: ScheduleTiming;
  /** The timing as text, stored with the schedule's record: a change resets its next run. */
  signature: string;
  /** The timing as it was declared. */
  spec: Pick<CloudScheduleOptions, "every" | "at" | "cron" | "timezone">;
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

/** The timing of a cron expression. The shapes that `every` and `at` also say are kept as those. */
export function cronTiming(expression: string, timezone = "UTC"): ScheduleTiming {
  const cron = parseCron(expression, timezone);
  if (cron.timezone === "UTC") {
    const [minute, hour, ...days] = cron.expression.split(" ");
    if (days.every((x) => x === "*")) {
      const step = /^\*\/(\d+)$/.exec(minute);
      if (step && hour === "*" && 60 % Number(step[1]) === 0) {
        return { kind: "every", ms: Number(step[1]) * MINUTE };
      }
      if (/^\d+$/.test(minute) && /^\d+$/.test(hour)) {
        return { kind: "daily", minute: Number(hour) * 60 + Number(minute) };
      }
    }
  }
  return { kind: "cron", cron };
}

/** The timing as text: two that run at the same times by the same rule say the same. */
export function timingSignature(t: ScheduleTiming): string {
  switch (t.kind) {
    case "every":
      return `every:${t.ms}`;
    case "daily":
      return `daily:${t.minute}`;
    case "cron":
      return `cron:${t.cron.expression}@${t.cron.timezone}`;
    case "parse":
      return `parse:${t.startAt}:${t.everyMs ?? ""}:${t.weekdays?.join("") ?? ""}:${
        t.fromMinute ?? ""
      }`;
  }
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
  if (o.timezone !== undefined && o.every !== undefined) {
    fail(name, "timezone goes with at or cron: an interval has none.");
  }
  let timing: ScheduleTiming;
  if (o.every !== undefined) timing = parseEvery(name, o.every);
  else {
    if (o.at !== undefined) timing = parseAt(name, o.at);
    try {
      if (o.at === undefined) timing = cronTiming(o.cron!, o.timezone);
      else if (o.timezone !== undefined) {
        const [h, m] = o.at.split(":").map(Number);
        timing = cronTiming(`${m} ${h} * * *`, o.timezone);
      }
    } catch (e) {
      fail(name, (e as Error).message);
    }
  }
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
    timing: timing!,
    signature: timingSignature(timing!),
    spec: {
      [given[0]]: o[given[0]],
      ...(o.timezone !== undefined ? { timezone: o.timezone } : {}),
    },
  };
}

/** The first tick strictly after `now` (ms since the epoch), or null when there are no more. */
export function nextRun(timing: ScheduleTiming, now: number): number | null {
  switch (timing.kind) {
    case "every":
      return (Math.floor(now / timing.ms) + 1) * timing.ms;
    case "daily": {
      const today = Math.floor(now / DAY) * DAY + timing.minute * MINUTE;
      return today > now ? today : today + DAY;
    }
    case "cron":
      return nextCron(timing.cron, now);
    case "parse":
      return nextParseRun(timing, now);
  }
}

function nextParseRun(
  t: Extract<ScheduleTiming, { kind: "parse" }>,
  now: number,
): number | null {
  const { startAt, everyMs, weekdays, fromMinute } = t;
  if (!everyMs) return startAt > now ? startAt : null;
  /** The first of `base`, `base + everyMs`… that is after `now` and not before the start. */
  const from = (base: number) => {
    const least = Math.max(now + 1, startAt);
    return base >= least ? base : base + Math.ceil((least - base) / everyMs) * everyMs;
  };
  const day0 = Math.floor(Math.max(now, startAt) / DAY) * DAY;
  // Eight days see every weekday, today's twice: today may have no run left.
  for (let day = day0; day <= day0 + 8 * DAY; day += DAY) {
    if (weekdays && !weekdays.includes(new Date(day).getUTCDay())) continue;
    let at = from(fromMinute === undefined ? startAt : day + fromMinute * MINUTE);
    if (at < day) at += Math.ceil((day - at) / everyMs) * everyMs;
    if (at < day + DAY) return at;
  }
  return null;
}
