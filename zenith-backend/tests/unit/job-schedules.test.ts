/** `/cloud_code/jobs`: Parse Server's schedule routes, and that what they store really runs, once. */
import { assert, assertEquals } from "@std/assert";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { _cloudCodeRegistry, ZenCloud } from "../../src/core/cloud.ts";
import { nextRun } from "../../src/core/cloud-schedule.ts";
import { SCHEDULE_CLASS } from "../../src/traits/cloud/scheduler.ts";
import { storedSchedule } from "../../src/traits/cloud/job-schedules.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

const uid = () => crypto.randomUUID().slice(0, 8);

function replica(db: Any) {
  const caps = (CloudCodeTrait as Any).create({ traits: { db } });
  caps.cloud.configure({ appId: "a" });
  return { cloud: caps.cloud, call: routerFor(caps["cloudcode-routes"]) };
}
const past = (db: Any, id: string) => {
  const row = db.rows[SCHEDULE_CLASS].find((r: Any) => r.objectId === id);
  row.nextAttemptAt = new Date(Date.now() - 1000).toISOString();
  return row;
};
const settled = () => new Promise((r) => setTimeout(r, 20));

Deno.test("/cloud_code/jobs: only the master key", async () => {
  const { call } = replica(memDb());
  for (const ctx of [anon, user("u"), keyOnly]) {
    for (
      const [m, p] of [
        ["GET", "/cloud_code/jobs"],
        ["GET", "/cloud_code/jobs/data"],
        ["GET", "/cloud_code/jobs/status"],
        ["POST", "/cloud_code/jobs"],
        ["PUT", "/cloud_code/jobs/x"],
        ["DELETE", "/cloud_code/jobs/x"],
        ["POST", "/cloud_code/jobs/x/run"],
      ]
    ) {
      const { status } = await call(ctx, m, p, m === "GET" ? undefined : {});
      assert(status === 401 || status === 403, `${m} ${p}: ${status}`);
    }
  }
});

Deno.test("/cloud_code/jobs: create as Parse's dashboard does, list, run on time once, edit, delete", async () => {
  const db = memDb();
  const [a, b] = [replica(db), replica(db)];
  const job = `clean${uid()}`;
  const seen: Any[] = [];
  ZenCloud.job(job, (req) => {
    seen.push(req);
    req.message("half way");
  });
  const undeployed = await a.call(master, "POST", "/cloud_code/jobs", {
    job_schedule: { jobName: "nope" },
  });
  assertEquals([undeployed.status, undeployed.body.code], [400, 1]);

  const created = await a.call(master, "POST", "/cloud_code/jobs", {
    job_schedule: {
      jobName: job,
      description: "Night cleaning",
      params: '{"days":7,"token":"s3cret"}',
      startAfter: new Date().toISOString(),
      repeatMinutes: 60,
      daysOfWeek: ["1", "1", "1", "1", "1", "1", "1"],
      timeOfDay: "03:30:00.000Z",
    },
  });
  assertEquals(created.status, 201);
  const id = created.body.objectId;
  assertEquals(Object.keys(created.body).sort(), ["createdAt", "objectId"]);
  const { body: { results } } = await b.call(master, "GET", "/cloud_code/jobs");
  const listed = results.find((r: Any) => r.objectId === id);
  assertEquals(
    [listed.jobName, listed.source, listed.repeatMinutes, listed.enabled, listed.lastRunAt],
    [job, "api", 60, true, null],
  );
  assert(!("claims" in listed) && Date.parse(listed.nextRunAt) > Date.now());
  const data = (await a.call(master, "GET", "/cloud_code/jobs/data")).body;
  assert(data.in_use.includes(job) && data.jobs.includes(job));

  // Not due: nobody runs it. Due: one replica does, with its params.
  assertEquals([...await a.cloud.runSchedules(), ...await b.cloud.runSchedules()], []);
  const row = past(db, id);
  const ran = await Promise.all([a.cloud.runSchedules(), b.cloud.runSchedules()]);
  assertEquals(ran.flat().length, 1);
  assertEquals(seen.map((r) => r.params), [{ days: 7, token: "s3cret" }]);
  assert(Date.parse(row.nextAttemptAt) > Date.now() && row.leaseUntil === null);
  assertEquals(new Date(row.nextAttemptAt).getUTCMinutes(), 30);

  const status = (await a.call(master, "GET", `/cloud_code/jobs/status?jobName=${job}`)).body;
  assertEquals(status.count, 1);
  const run = status.results[0];
  assertEquals(
    [run.source, run.status, run.scheduleId, run.message, run.params.days],
    ["schedule", "succeeded", id, "half way", 7],
  );
  assert(run.startedAt && run.finishedAt && run.params.token !== "s3cret");
  assertEquals(
    (await a.call(master, "GET", `/cloud_code/jobs/status/${run.objectId}`)).body.jobName,
    job,
  );
  assertEquals((await a.call(master, "GET", "/cloud_code/jobs/status/zz")).status, 404);

  // Run now, without moving its time.
  const before = row.nextAttemptAt;
  const now = await a.call(master, "POST", `/cloud_code/jobs/${id}/run`);
  await settled();
  assertEquals([now.status, seen.length, row.nextAttemptAt], [200, 2, before]);
  assert(now.body.jobStatusId);

  // Paused: due, and not run. On again, with a cron instead.
  assertEquals(
    (await a.call(master, "PUT", `/cloud_code/jobs/${id}`, { job_schedule: { enabled: false } }))
      .status,
    200,
  );
  past(db, id);
  assertEquals(await a.cloud.runSchedules(), []);
  await a.call(master, "PUT", `/cloud_code/jobs/${id}`, {
    job_schedule: {
      enabled: true,
      cron: "0 9 * * MON",
      timezone: "Europe/Madrid",
      repeatMinutes: null,
      daysOfWeek: null,
      timeOfDay: null,
    },
  });
  assertEquals(row.status, "pending");
  assertEquals(new Date(row.nextAttemptAt).getUTCDay(), 1);

  assertEquals((await a.call(master, "DELETE", `/cloud_code/jobs/${id}`)).body, {});
  assertEquals((await a.call(master, "DELETE", `/cloud_code/jobs/${id}`)).status, 404);
});

Deno.test("/cloud_code/jobs: without repeatMinutes it runs once; a change made while it runs counts", async () => {
  const db = memDb();
  const { cloud, call } = replica(db);
  const job = `once${uid()}`;
  let during = async () => {};
  let runs = 0;
  ZenCloud.job(job, async () => {
    runs++;
    await during();
  });
  const make = async (fields: Any) =>
    (await call(master, "POST", "/cloud_code/jobs", { jobName: job, ...fields })).body.objectId;
  const once = await make({});
  await new Promise((r) => setTimeout(r, 5));
  assertEquals((await cloud.runSchedules()).length, 1);
  assertEquals([(await cloud.runSchedules()).length, runs], [0, 1]);
  assertEquals(db.rows[SCHEDULE_CLASS].find((r) => r.objectId === once)!.status, "done");

  const every = await make({ repeatMinutes: 5 });
  during = async () => {
    await call(master, "PUT", `/cloud_code/jobs/${every}`, { cron: "0 0 1 1 *", repeatMinutes: 0 });
  };
  const row = past(db, every);
  await cloud.runSchedules();
  assertEquals(row.nextAttemptAt.slice(5, 16), "01-01T00:00");
  // Deleted while it runs: nothing is left, and nothing fails.
  during = async () => {
    await call(master, "DELETE", `/cloud_code/jobs/${every}`);
  };
  past(db, every);
  assertEquals((await cloud.runSchedules()).length, 1);
  assertEquals(db.rows[SCHEDULE_CLASS].some((r) => r.objectId === every), false);
});

Deno.test("/cloud_code/jobs: the ones Cloud Code declares are listed and only change there", async () => {
  const { call } = replica(memDb());
  const job = `declared${uid()}`, name = `s${uid()}`;
  ZenCloud.job(job, () => {});
  ZenCloud.schedule(name, { cron: "0 9 * * 1", timezone: "Europe/Madrid", job, params: { a: 1 } });
  try {
    const { results } = (await call(master, "GET", "/cloud_code/jobs")).body;
    const s = results.find((r: Any) => r.schedule === name);
    assertEquals(
      [s.source, s.cron, s.timezone, s.params, s.jobName],
      ["code", "0 9 * * 1", "Europe/Madrid", '{"a":1}', job],
    );
    for (const m of ["PUT", "DELETE"]) {
      const r = await call(master, m, `/cloud_code/jobs/${s.objectId}`, {});
      assertEquals([r.status, r.body.code], [403, 119]);
    }
    assertEquals((await call(master, "POST", `/cloud_code/jobs/${s.objectId}/run`)).status, 200);
    await settled();
  } finally {
    _cloudCodeRegistry.unschedule(name);
  }
});

Deno.test("/cloud_code/jobs: a schedule that could not run is refused", async () => {
  const { call } = replica(memDb());
  const job = `v${uid()}`;
  ZenCloud.job(job, () => {});
  for (
    const fields of [
      { cron: "61 * * * *" },
      { cron: "0 9 * * *", timezone: "Nowhere/City" },
      { cron: "0 9 * * *", repeatMinutes: 5 },
      { timezone: "Europe/Madrid", repeatMinutes: 5 },
      { repeatMinutes: 1.5 },
      { repeatMinutes: 5, daysOfWeek: [1, 1] },
      { repeatMinutes: 5, daysOfWeek: [0, 0, 0, 0, 0, 0, 0] },
      { repeatMinutes: 5, timeOfDay: "25:00" },
      { timeOfDay: "10:00" },
      { params: "[1]" },
      { params: "{" },
      { startAfter: "soon" },
      { unknown: 1 },
    ]
  ) {
    const r = await call(master, "POST", "/cloud_code/jobs", { jobName: job, ...fields });
    assertEquals([r.status, r.body.code], [400, 142], JSON.stringify(fields));
  }
});

Deno.test("/cloud_code/jobs: Parse's fields give Parse's times", () => {
  const times = (fields: Any, from: string, n: number) => {
    const { timing } = storedSchedule({ name: "s", jobName: "j", ...fields } as Any);
    const out: string[] = [];
    let t = Date.parse(from);
    for (let i = 0; i < n; i++) {
      t = nextRun(timing, t)!;
      out.push(new Date(t).toISOString().slice(0, 16));
    }
    return out;
  };
  // Every 8 hours from 05:30, Mondays and Wednesdays. 2026-01-10 is a Saturday.
  assertEquals(
    times(
      {
        startAfter: "2026-01-01T00:00:00Z",
        repeatMinutes: 480,
        daysOfWeek: [0, 1, 0, 1, 0, 0, 0],
        timeOfDay: "05:30:00.000Z",
      },
      "2026-01-10T00:00:00Z",
      4,
    ),
    ["2026-01-12T05:30", "2026-01-12T13:30", "2026-01-12T21:30", "2026-01-14T05:30"],
  );
  // Without a time of day, it counts from the start, also across days.
  assertEquals(
    times({ startAfter: "2026-01-10T20:00:00Z", repeatMinutes: 300 }, "2026-01-09T00:00:00Z", 3),
    ["2026-01-10T20:00", "2026-01-11T01:00", "2026-01-11T06:00"],
  );
  assertEquals(
    times({ startAfter: "2026-01-10T20:00:00Z", repeatMinutes: 10_080 }, "2026-01-10T20:00:00Z", 1),
    ["2026-01-17T20:00"],
  );
});
