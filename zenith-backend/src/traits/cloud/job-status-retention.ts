/**
 * How long `_JobStatus` keeps a run. Each job run (scheduled, from the API or from Cloud Code) leaves one record, and
 * a schedule every 15 minutes alone writes ~35,000 a year, so the cloud trait deletes the ones whose `startedAt` is
 * older than the retention: `ZENITH_JOB_STATUS_RETENTION_DAYS` (a whole number of days; `0` keeps them forever),
 * 30 days by default. A pass runs a minute after boot and then every hour on each instance; the deletes are by id,
 * so two instances deleting at once only find fewer rows. Indexes `{ startedAt: 1 }` (the purge) and
 * `{ jobName: 1, startedAt: -1 }` (a job's latest runs) are created at boot.
 *
 * A run says it is alive: while its job works, its process renews the record's `leaseUntil`. When that date passes, the
 * process died (a restart, a crash) and any instance marks the run `failed`. A run without `leaseUntil`, from a version
 * before this, is left as it is: nothing tells whether it is still running.
 */
import { SCHEDULE_LEASE_MS } from "./scheduler.ts";

export const JOB_STATUS_CLASS = "_JobStatus";
export const DEFAULT_JOB_STATUS_RETENTION_DAYS = 30;
/** The longest retention the variable accepts: ten years. */
export const MAX_JOB_STATUS_RETENTION_DAYS = 3650;
export const JOB_STATUS_PURGE_EVERY_MS = 3_600_000;
export const JOB_STATUS_FIRST_PURGE_MS = 60_000;
/** Rows read per round, and the most one pass deletes (the rest waits for the next hour). */
const PAGE = 500;
const MAX_PER_PASS = 20_000;

export const JOB_STATUS_INDEXES: Array<[string, Record<string, 1 | -1>]> = [
  [JOB_STATUS_CLASS, { startedAt: 1 }],
  [JOB_STATUS_CLASS, { jobName: 1, startedAt: -1 }],
  [JOB_STATUS_CLASS, { status: 1, leaseUntil: 1 }],
];

/**
 * `ZENITH_JOB_STATUS_RETENTION_DAYS`: days, `0` for forever (null). Anything else that is not a whole number from 0 to
 * 3650 warns once and falls back to 30.
 */
export function jobStatusRetentionDays(
  raw: string | undefined = readEnv(),
  warn: (m: string) => void = console.warn,
): number | null {
  if (raw === undefined || raw.trim() === "") return DEFAULT_JOB_STATUS_RETENTION_DAYS;
  const n = Number(raw.trim());
  if (!Number.isInteger(n) || n < 0 || n > MAX_JOB_STATUS_RETENTION_DAYS) {
    warn(
      `[cloud] ZENITH_JOB_STATUS_RETENTION_DAYS="${raw}" is not a whole number of days from 0 to ` +
        `${MAX_JOB_STATUS_RETENTION_DAYS}; keeping ${DEFAULT_JOB_STATUS_RETENTION_DAYS} days.`,
    );
    return DEFAULT_JOB_STATUS_RETENTION_DAYS;
  }
  return n === 0 ? null : n;
}

function readEnv(): string | undefined {
  try {
    return Deno.env.get("ZENITH_JOB_STATUS_RETENTION_DAYS");
  } catch (_e) {
    return undefined; // no env permission: the default
  }
}

/** The part of the db capability the purge uses. */
export interface JobStatusDb {
  find(
    cls: string,
    where: Record<string, unknown>,
    opts: { limit?: number; order?: string },
  ): Promise<Array<{ objectId?: unknown }>>;
  delete(cls: string, filter: string): Promise<unknown>;
}

/** Deletes the runs that started before `now - days`; how many it deleted. */
export async function purgeJobStatus(
  db: JobStatusDb,
  days: number,
  now = Date.now(),
): Promise<number> {
  const before = new Date(now - days * 86_400_000).toISOString();
  let deleted = 0;
  while (deleted < MAX_PER_PASS) {
    const rows = await db.find(JOB_STATUS_CLASS, { startedAt: { $lt: before } }, {
      limit: PAGE,
      order: "startedAt",
    });
    for (const r of rows) {
      if (typeof r.objectId !== "string") continue;
      // Another instance may have deleted it already.
      await db.delete(JOB_STATUS_CLASS, r.objectId).catch(() => {});
      deleted++;
    }
    if (rows.length < PAGE) break;
  }
  return deleted;
}

/** Until when a run counts as alive without a renewal: the lease of a schedule. */
export const jobLease = (now = Date.now()): string =>
  new Date(now + SCHEDULE_LEASE_MS).toISOString();

/** Marks `failed` the runs whose process stopped renewing them; how many. */
export async function failDeadRuns(
  db: Pick<JobStatusDb, "find"> & {
    updateIf(
      cls: string,
      id: string,
      conditions: Record<string, unknown>,
      data: Record<string, unknown>,
    ): Promise<unknown>;
  },
  now = Date.now(),
): Promise<number> {
  const at = new Date(now).toISOString();
  const rows: Array<{ objectId?: unknown; leaseUntil?: unknown }> = await db.find(
    JOB_STATUS_CLASS,
    { status: "running", leaseUntil: { $lt: at } },
    { limit: PAGE },
  );
  let failed = 0;
  for (const r of rows) {
    // Only if nobody renewed or ended it since it was read.
    const won = await db.updateIf(JOB_STATUS_CLASS, String(r.objectId), {
      status: "running",
      leaseUntil: r.leaseUntil,
    }, {
      status: "failed",
      message: "The server that ran this job stopped before it ended.",
      finishedAt: at,
    });
    if (won) failed++;
  }
  return failed;
}
