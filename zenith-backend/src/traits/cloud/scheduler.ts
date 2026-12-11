/**
 * Runs the schedules of `Zen.Cloud.schedule` (core/cloud-schedule.ts) in the engine, once per tick across every
 * instance of an app.
 *
 * Each schedule has a `_JobSchedule` record (`name`, `job`, `signature`, `nextAttemptAt`, `leaseUntil`, `claims`).
 * Every tick each instance looks at the records that are due and **claims** one with a conditional update, the
 * outbox's pattern (core/outbox.ts): the condition is the `nextAttemptAt`, `leaseUntil` and `claims` it read, and
 * the update bumps `claims`. Only the instance whose update matched runs the job; for the others the record changed
 * and they skip it. The `claims` value it wrote is its ownership token:
 *
 * - while the job runs, the lease (10 min) is renewed every 3 min, only while the token still matches;
 * - after the run, the record gets its next tick and loses the lease, again only if the token still matches. An
 *   instance that lost the record (it stalled past its lease and another one took over) never moves it.
 *
 * If the instance dies mid-run, another one runs the job again once the lease expires: at least once, so jobs must
 * be idempotent. Ticks missed while nothing ran are not replayed: the job runs once, then on the next tick. Each
 * schedule runs on its own: a long one never holds back the others.
 *
 * Two records with the same name (two instances creating it at once on a database without unique indexes) never
 * run twice: only the oldest one is ever claimed.
 */
import { isDue, type OutboxRecord } from "../../core/outbox.ts";
import { type CloudSchedule, nextRun } from "../../core/cloud-schedule.ts";

export const SCHEDULE_CLASS = "_JobSchedule";
/** How long a claimed run keeps others away without a renewal. */
export const SCHEDULE_LEASE_MS = 600_000;
/** How often a running job's lease is renewed. */
export const SCHEDULE_RENEW_MS = 180_000;

interface ScheduleRecord extends OutboxRecord {
  name: string;
  job: string;
  signature: string;
  claims?: number;
  createdAt?: string;
  lastRunAt?: string;
}

export interface SchedulerDeps {
  /** The db capability (read when a tick runs, so it may come later than the scheduler). */
  // deno-lint-ignore no-explicit-any
  db: () => any;
  schedules: () => CloudSchedule[];
  /** Starts the job and resolves when it ends (`_JobStatus` is the trait's). False when the job does not exist. */
  runJob: (s: CloudSchedule, tenantId: string | undefined) => Promise<boolean>;
  /** The active customers, for `tenant: "all"`; undefined when the multiTenant piece is off. */
  tenants: () => Promise<string[] | undefined>;
  /** Whether the customer exists and is not suspended, for `tenant: "<id>"`. */
  tenantActive: (tenantId: string) => Promise<boolean>;
  /**
   * Whether the customer holds a licence in force for the schedule's micro-app (its `app`, or the app its job's
   * name belongs to). True when no micro-app applies or the licenses piece is off.
   */
  licensed?: (s: CloudSchedule, tenantId: string) => Promise<boolean>;
  now?: () => number;
  warn?: (m: string) => void;
  leaseMs?: number;
  renewMs?: number;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The record every instance agrees on for a name: the oldest, then the smallest id. */
const canonical = (rows: ScheduleRecord[]) =>
  [...rows].sort((a, b) =>
    String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? "")) ||
    a.objectId.localeCompare(b.objectId)
  )[0];

export function createScheduler(deps: SchedulerDeps) {
  const clock = deps.now ?? Date.now;
  const db = deps.db;
  const warn = deps.warn ?? console.warn;
  const leaseMs = deps.leaseMs ?? SCHEDULE_LEASE_MS;
  const renewMs = deps.renewMs ?? SCHEDULE_RENEW_MS;
  const warned = new Set<string>();
  const busy = new Set<string>();
  const warnOnce = (key: string, m: string) => {
    if (warned.has(key)) return;
    warned.add(key);
    warn(m);
  };

  /** The record of a schedule, created or reset (its timing changed) as needed. */
  const recordOf = async (s: CloudSchedule, now: number): Promise<ScheduleRecord | undefined> => {
    let rows: ScheduleRecord[] = await db().find(SCHEDULE_CLASS, { name: s.name });
    if (!rows.length) {
      try {
        await db().create(SCHEDULE_CLASS, {
          name: s.name,
          job: s.job,
          signature: s.signature,
          status: "pending",
          attempts: 0,
          claims: 0,
          nextAttemptAt: iso(nextRun(s.timing, now)),
          leaseUntil: null,
        });
      } catch (_e) {
        // Another instance created it first (unique index on name).
      }
      rows = await db().find(SCHEDULE_CLASS, { name: s.name });
    }
    const rec = rows.length ? canonical(rows) : undefined;
    if (rec && (rec.signature !== s.signature || rec.job !== s.job)) {
      // A new timing (or job) from a deploy: the next run follows it, from now.
      const reset = await db().updateIf(SCHEDULE_CLASS, rec.objectId, {
        signature: rec.signature,
        claims: rec.claims ?? 0,
      }, { signature: s.signature, job: s.job, nextAttemptAt: iso(nextRun(s.timing, now)) });
      return reset ?? undefined;
    }
    return rec;
  };

  /** The customers this run is for, or none (with the reason logged once). */
  const targetsOf = async (s: CloudSchedule): Promise<Array<string | undefined>> => {
    let targets: string[];
    if (s.tenant === undefined) return [undefined];
    if (s.tenant === "all") {
      const all = await deps.tenants();
      if (all === undefined) {
        warnOnce(
          `${s.name}:tenants`,
          `[schedule] ${s.name}: tenant "all" needs the multiTenant piece; not run.`,
        );
        return [];
      }
      targets = all;
    } else {
      if (!(await deps.tenantActive(s.tenant))) {
        warnOnce(
          `${s.name}:${s.tenant}`,
          `[schedule] ${s.name}: customer ${s.tenant} does not exist or is suspended; not run.`,
        );
        return [];
      }
      targets = [s.tenant];
    }
    if (!deps.licensed) return targets;
    const out: string[] = [];
    for (const t of targets) if (await deps.licensed(s, t)) out.push(t);
    return out;
  };

  /** Claims, runs and releases one schedule if it is due; whether it ran here. */
  const runOne = async (s: CloudSchedule): Promise<boolean> => {
    const now = clock();
    const rec = await recordOf(s, now);
    if (!rec || !isDue(rec, now)) return false;
    const token = (rec.claims ?? 0) + 1;
    const won = await db().updateIf(SCHEDULE_CLASS, rec.objectId, {
      status: "pending",
      nextAttemptAt: rec.nextAttemptAt ?? null,
      leaseUntil: rec.leaseUntil ?? null,
      claims: rec.claims ?? 0,
    }, { leaseUntil: iso(now + leaseMs), claims: token });
    if (!won) return false;
    const mine = { claims: token };
    const renew = setInterval(() => {
      void db().updateIf(SCHEDULE_CLASS, rec.objectId, mine, {
        leaseUntil: iso(clock() + leaseMs),
      }).then((r: unknown) => {
        if (!r) warn(`[schedule] ${s.name}: lost the lease while running.`);
      }).catch((e: unknown) => warn(`[schedule] ${s.name}: ${(e as Error)?.message ?? e}`));
    }, renewMs);
    Deno.unrefTimer(renew);
    try {
      for (const tenantId of await targetsOf(s)) {
        if (!(await deps.runJob(s, tenantId))) {
          warnOnce(`${s.name}:job`, `[schedule] ${s.name}: no job named ${s.job}; not run.`);
          break;
        }
      }
    } catch (e) {
      warn(`[schedule] ${s.name}: ${(e as Error)?.message ?? e}`);
    } finally {
      clearInterval(renew);
      // Only while the record is still ours: an instance that lost it never moves the next run.
      const done = await db().updateIf(SCHEDULE_CLASS, rec.objectId, mine, {
        nextAttemptAt: iso(nextRun(s.timing, clock())),
        leaseUntil: null,
        lastRunAt: iso(now),
      }).catch((e: unknown) => {
        warn(`[schedule] ${s.name}: ${(e as Error)?.message ?? e}`);
        return null;
      });
      if (!done) warn(`[schedule] ${s.name}: the record changed hands; left as it is.`);
    }
    return true;
  };

  /**
   * Starts every schedule that is due and not already running here, each on its own, and resolves when those
   * finish with the names that ran on this instance.
   */
  const tick = async (): Promise<string[]> => {
    const started = deps.schedules().filter((s) => !busy.has(s.name)).map(async (s) => {
      busy.add(s.name);
      try {
        return (await runOne(s)) ? s.name : null;
      } catch (e) {
        warn(`[schedule] ${s.name}: ${(e as Error)?.message ?? e}`);
        return null;
      } finally {
        busy.delete(s.name);
      }
    });
    return (await Promise.all(started)).filter((n): n is string => n !== null);
  };

  return { tick, running: () => [...busy] };
}
