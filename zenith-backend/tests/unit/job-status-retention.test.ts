import { assertEquals } from "@std/assert";
import {
  DEFAULT_JOB_STATUS_RETENTION_DAYS,
  JOB_STATUS_CLASS,
  type JobStatusDb,
  jobStatusRetentionDays,
  purgeJobStatus,
} from "../../src/traits/cloud/job-status-retention.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-23T12:00:00.000Z");

/** An in-memory `_JobStatus` with the two calls the purge makes. */
function memoryDb(rows: Array<{ objectId: string; jobName: string; startedAt: string }>) {
  const store = new Map(rows.map((r) => [r.objectId, r]));
  const classes: string[] = [];
  const db: JobStatusDb = {
    find: (cls, where, opts) => {
      classes.push(cls);
      const before = (where.startedAt as { $lt: string }).$lt;
      const out = [...store.values()].filter((r) => r.startedAt < before)
        .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
        .slice(0, opts.limit);
      return Promise.resolve(out);
    },
    delete: (cls, id) => {
      classes.push(cls);
      if (!store.delete(id)) return Promise.reject(new Error("not found"));
      return Promise.resolve({});
    },
  };
  return { db, store, classes };
}

const run = (i: number, ageDays: number) => ({
  objectId: `r${i}`,
  jobName: i % 2 ? "vault_job_expire_leases" : "reso_background",
  startedAt: new Date(NOW - ageDays * DAY).toISOString(),
});

Deno.test("purge: deletes the runs older than the retention, of every job, and nothing else", async () => {
  const { db, store, classes } = memoryDb([run(1, 45), run(2, 31), run(3, 29), run(4, 0)]);
  assertEquals(await purgeJobStatus(db, 30, NOW), 2);
  assertEquals([...store.keys()].sort(), ["r3", "r4"]);
  assertEquals(new Set(classes), new Set([JOB_STATUS_CLASS]));
});

Deno.test("purge: goes page by page past 500 rows", async () => {
  const rows = Array.from({ length: 1203 }, (_, i) => run(i, 40));
  const { db, store } = memoryDb([...rows, run(9999, 1)]);
  assertEquals(await purgeJobStatus(db, 30, NOW), 1203);
  assertEquals([...store.keys()], ["r9999"]);
});

Deno.test("purge: a row another instance deleted first does not stop the pass", async () => {
  const { db, store } = memoryDb([run(1, 40), run(2, 40)]);
  const racing: JobStatusDb = {
    find: async (cls, where, opts) => {
      const rows = await db.find(cls, where, opts);
      store.delete("r1"); // gone between the read and the delete
      return rows;
    },
    delete: db.delete,
  };
  await purgeJobStatus(racing, 30, NOW);
  assertEquals(store.size, 0);
});

Deno.test("retention: ZENITH_JOB_STATUS_RETENTION_DAYS, 0 for forever, a bad value warns and keeps 30", () => {
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  assertEquals(jobStatusRetentionDays(undefined, warn), DEFAULT_JOB_STATUS_RETENTION_DAYS);
  assertEquals(jobStatusRetentionDays("", warn), 30);
  assertEquals(jobStatusRetentionDays("7", warn), 7);
  assertEquals(jobStatusRetentionDays(" 90 ", warn), 90);
  assertEquals(jobStatusRetentionDays("0", warn), null);
  assertEquals(warnings, []);
  for (const bad of ["-1", "1.5", "abc", "3651"]) {
    assertEquals(jobStatusRetentionDays(bad, warn), 30);
  }
  assertEquals(warnings.length, 4);
});
