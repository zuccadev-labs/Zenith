import { assertEquals } from "@std/assert";
import { ZenCloud } from "../../src/core/cloud.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { fakeDb } from "./_fake_db.ts";
import {
  DEFAULT_JOB_STATUS_RETENTION_DAYS,
  failDeadRuns,
  JOB_STATUS_CLASS,
  jobLease,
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

Deno.test("dead runs: only a run whose server stopped renewing it is marked failed", async () => {
  const db = fakeDb();
  const lease = (ms: number) => new Date(NOW + ms).toISOString();
  for (
    const row of [
      { objectId: "dead", status: "running", leaseUntil: lease(-1000) },
      { objectId: "alive", status: "running", leaseUntil: lease(1000) },
      { objectId: "ended", status: "succeeded", leaseUntil: lease(-1000) },
      { objectId: "before", status: "running" },
    ]
  ) await db.create(JOB_STATUS_CLASS, row);
  assertEquals(await failDeadRuns(db, NOW), 1);
  assertEquals(await failDeadRuns(db, NOW), 0);
  assertEquals(
    Object.fromEntries(db.rows[JOB_STATUS_CLASS].map((r) => [r.objectId, r.status])),
    { dead: "failed", alive: "running", ended: "succeeded", before: "running" },
  );
  assertEquals(db.rows[JOB_STATUS_CLASS][0].finishedAt, new Date(NOW).toISOString());
});

Deno.test("dead runs: one renewed between the look and the mark stays running", async () => {
  const db = fakeDb();
  await db.create(JOB_STATUS_CLASS, {
    objectId: "r",
    status: "running",
    leaseUntil: new Date(NOW - 1).toISOString(),
  });
  const racing = {
    ...db,
    find: async (...a: Parameters<typeof db.find>) => {
      const rows = await db.find(...a);
      await db.update(JOB_STATUS_CLASS, "r", { leaseUntil: jobLease(NOW) });
      return rows;
    },
  };
  assertEquals(await failDeadRuns(racing, NOW), 0);
  assertEquals(db.rows[JOB_STATUS_CLASS][0].status, "running");
});

Deno.test("a job at work renews its record, and stops when it ends", async () => {
  const beats: Array<() => void> = [];
  let cleared = 0;
  const { setInterval: set, clearInterval: clear } = globalThis;
  const db = fakeDb();
  const end = Promise.withResolvers<void>();
  const name = `beats${crypto.randomUUID().slice(0, 8)}`;
  ZenCloud.job(name, () => end.promise);
  // deno-lint-ignore no-explicit-any
  const { cloud } = (CloudCodeTrait as any).create({ traits: { db } });
  try {
    // deno-lint-ignore no-explicit-any
    globalThis.setInterval = ((fn: () => void) => (beats.push(fn), set(() => {}, 1e6))) as any;
    // deno-lint-ignore no-explicit-any
    globalThis.clearInterval = ((id: number) => (cleared++, clear(id))) as any;
    const { done } = await cloud.startJob(name);
    await new Promise((r) => setTimeout(r, 5));
    const row = db.rows[JOB_STATUS_CLASS][0];
    row.leaseUntil = "2000-01-01T00:00:00.000Z";
    assertEquals(beats.length, 1);
    beats[0]();
    await new Promise((r) => setTimeout(r, 5));
    assertEquals(row.leaseUntil > new Date().toISOString(), true);
    end.resolve();
    await done;
    assertEquals([row.status, cleared], ["succeeded", 1]);
  } finally {
    globalThis.setInterval = set;
    globalThis.clearInterval = clear;
  }
});

Deno.test("a job knows its name, has a log, and the text it returns is its message", async () => {
  const db = fakeDb();
  const name = `told${crypto.randomUUID().slice(0, 8)}`;
  const seen: unknown[] = [];
  ZenCloud.job(name, ({ jobName, log, message, params }) => {
    message("half way");
    seen.push(jobName, Object.keys(log).sort());
    return params.quiet ? 7 : `done with ${params.token}`;
  });
  // deno-lint-ignore no-explicit-any
  const { cloud } = (CloudCodeTrait as any).create({ traits: { db } });
  await (await cloud.startJob(name, { token: "abcd1234" })).done;
  await (await cloud.startJob(name, { quiet: true })).done;
  assertEquals(seen.slice(0, 2), [name, ["debug", "error", "info", "verbose", "warn"]]);
  assertEquals(
    db.rows[JOB_STATUS_CLASS].map((r: Record<string, unknown>) => [r.status, r.message]),
    [["succeeded", "done with [redacted]"], ["succeeded", "half way"]],
  );
});

Deno.test("stopping waits for the jobs in progress, which record how they ended", async () => {
  const db = fakeDb();
  const end = Promise.withResolvers<void>();
  const name = `stop${crypto.randomUUID().slice(0, 8)}`;
  ZenCloud.job(name, () => end.promise);
  // deno-lint-ignore no-explicit-any
  const { cloud } = (CloudCodeTrait as any).create({ traits: { db } });
  await cloud.startJob(name);
  await new Promise((r) => setTimeout(r, 5));
  let stopped = false;
  const stop = cloud.stopBackground().then(() => stopped = true);
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(stopped, false);
  end.resolve();
  await stop;
  assertEquals(db.rows[JOB_STATUS_CLASS][0].status, "succeeded");
});
