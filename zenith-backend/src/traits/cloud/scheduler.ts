/**
 * Runs the schedules of `Zen.Cloud.schedule` (core/cloud-schedule.ts) in the engine, once per tick across every
 * instance of an app.
 *
 * Each schedule has a `_JobSchedule` record (`name`, `job`, `signature`, `nextAttemptAt`, `leaseUntil`). Every
 * `tickMs` each instance looks for records that are due and **claims** one with the outbox's conditional update
 * (core/outbox.ts, `claimDue`): only the instance whose update matched runs the job; the others skip it. After the
 * run the record gets its next tick and loses the lease. If the instance dies mid-run, another one runs the job again
 * once the lease (1 h) expires: at least once, so jobs must be idempotent. Ticks missed while nothing ran are not
 * replayed: the job runs once, then on the next tick.
 *
 * Two records with the same name (two instances creating it at once on a database without unique indexes) never
 * run twice: only the oldest one is ever claimed.
 */
import { claimDue, type OutboxRecord } from "../../core/outbox.ts";
import { type CloudSchedule, nextRun } from "../../core/cloud-schedule.ts";

export const SCHEDULE_CLASS = "_JobSchedule";
/** How long a claimed run keeps others away. */
export const SCHEDULE_LEASE_MS = 3_600_000;

interface ScheduleRecord extends OutboxRecord {
  name: string;
  job: string;
  signature: string;
  createdAt?: string;
  lastRunAt?: string;
}

export interface SchedulerDeps {
  /** The db capability (read when a tick runs, so it may come later than the scheduler). */
  // deno-lint-ignore no-explicit-any
  db: () => any;
  schedules: () => CloudSchedule[];
  /** Starts the job and resolves when it ends (`_JobStatus` is the trait's). `null` when the job does not exist. */
  runJob: (s: CloudSchedule, tenantId: string | undefined) => Promise<boolean>;
  /** The active customers, for `tenant: "all"`; undefined when the multiTenant piece is off. */
  tenants: () => Promise<string[] | undefined>;
  /** Whether the customer exists and is not suspended, for `tenant: "<id>"`. */
  tenantActive: (tenantId: string) => Promise<boolean>;
  now?: () => number;
  warn?: (m: string) => void;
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
  const warned = new Set<string>();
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
      }, { signature: s.signature, job: s.job, nextAttemptAt: iso(nextRun(s.timing, now)) });
      return reset ?? undefined;
    }
    return rec;
  };

  /** Runs what is due now; returns the names that ran on this instance. */
  const tick = async (): Promise<string[]> => {
    const ran: string[] = [];
    for (const s of deps.schedules()) {
      const now = clock();
      const rec = await recordOf(s, now);
      if (!rec) continue;
      const [won] = await claimDue<ScheduleRecord>(db(), SCHEDULE_CLASS, {
        now,
        limit: 1,
        leaseMs: SCHEDULE_LEASE_MS,
        where: { name: s.name },
        accept: (r) => r.objectId === rec.objectId,
      });
      if (!won) continue;
      try {
        let targets: Array<string | undefined> = [undefined];
        if (s.tenant === "all") {
          const all = await deps.tenants();
          if (all === undefined) {
            warnOnce(
              `${s.name}:tenants`,
              `[schedule] ${s.name}: tenant "all" needs the multiTenant piece; not run.`,
            );
            targets = [];
          } else targets = all;
        } else if (s.tenant !== undefined) {
          targets = (await deps.tenantActive(s.tenant)) ? [s.tenant] : [];
          if (!targets.length) {
            warnOnce(
              `${s.name}:${s.tenant}`,
              `[schedule] ${s.name}: customer ${s.tenant} does not exist or is suspended; not run.`,
            );
          }
        }
        for (const tenantId of targets) {
          if (!(await deps.runJob(s, tenantId))) {
            warnOnce(`${s.name}:job`, `[schedule] ${s.name}: no job named ${s.job}; not run.`);
            break;
          }
        }
        ran.push(s.name);
      } catch (e) {
        warn(`[schedule] ${s.name}: ${(e as Error)?.message ?? e}`);
      } finally {
        await db().update(SCHEDULE_CLASS, { objectId: won.objectId }, {
          nextAttemptAt: iso(nextRun(s.timing, clock())),
          leaseUntil: null,
          lastRunAt: iso(now),
        }).catch((e: unknown) => warn(`[schedule] ${s.name}: ${(e as Error)?.message ?? e}`));
      }
    }
    return ran;
  };

  return { tick };
}
