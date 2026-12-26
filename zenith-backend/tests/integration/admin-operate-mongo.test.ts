/**
 * How the server is doing through `/admin`, on MongoDB and with people who sign in through engine-auth: its state and
 * traffic, the background jobs, the scheduled ones and the log, each by its permission and without what they carry.
 */
import { assert, assertEquals, assertFalse } from "@std/assert";
import { ZenCloud } from "../../src/core/cloud.ts";
import { adminLab, MISSING, type Person } from "./_admin_lab.ts";

const wait = async (what: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await what()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("it never happened");
};

Deno.test({
  name: "admin operate: state, traffic, jobs, schedules and the log, by permission",
  ignore: MISSING,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async (t) => {
    const lab = await adminLab("operate", {
      features: { admin: true },
      rateLimit: { requestsPerMinute: 10_000 },
      logs: { store: true },
    });
    const { call, asMaster, signup, role, engine } = lab;
    try {
      const ana = await signup("ana"), vera = await signup("vera"), nadia = await signup("nadia");
      await role("admin", [], ana.id);
      await role("viewer", [], vera.id);
      const as = (who: Person) => (method: string, path: string, body?: unknown) =>
        call(method, path, { token: who.token, body });
      const admin = as(ana), viewer = as(vera), outsider = as(nadia);
      const ok = async (r: ReturnType<typeof admin>) => {
        const a = await r;
        assertEquals(a.status, 200, a.text);
        return a.body;
      };

      await t.step("without the permission nothing is read nor done", async () => {
        const reads = [
          "system",
          "system/traffic",
          "system/jobs",
          "system/schedules",
          "system/runs",
        ];
        for (const path of reads) {
          await ok(viewer("GET", `/admin/${path}`));
          assertEquals((await outsider("GET", `/admin/${path}`)).status, 403, path);
        }
        // Whoever sees everything does not read the log: no pattern gives it.
        for (const who of [viewer, outsider]) {
          assertEquals((await who("GET", "/admin/logs")).status, 403);
          assertEquals((await who("POST", "/admin/system/jobs/x/retry")).status, 403);
          assertEquals((await who("POST", "/admin/system/schedules/x/run")).status, 403);
        }
        assertEquals((await call("GET", "/admin/system")).status, 401);
      });

      await t.step(
        "the state says what it depends on, and the traffic what it has answered",
        async () => {
          const state = await ok(admin("GET", "/admin/system"));
          assertEquals([state.status, state.logsStored, state.runsFailed], ["ready", true, 0]);
          assertEquals(state.checks.map((c: any) => [c.name, c.ok])[0], ["database", true]);
          assertEquals(state.jobs, { waiting: 0, failed: 0 });
          assert(Date.parse(state.startedAt) <= Date.now());

          const first = await ok(admin("GET", "/admin/system/traffic?limit=2"));
          assertEquals(first.results.length, 2);
          assert(first.count > 2 && first.total.requests > first.results[0].requests);
          assert(first.total.refused > 0 && first.results[0].requests >= first.results[1].requests);
          const next = await ok(admin("GET", "/admin/system/traffic?limit=2&skip=2"));
          assertEquals(next.results.length, 2);
          assertEquals((await ok(admin("GET", "/admin/system/traffic?skip=5000"))).results, []);
          // The route, not the address somebody asked for.
          const all = await ok(admin("GET", "/admin/system/traffic?limit=100"));
          assert(all.results.some((r: any) => r.route === "/admin/system/jobs/:jobId/retry"));
          assertEquals((await ok(admin("GET", "/admin/system/traffic?order=failed"))).count, 0);
          assertEquals((await admin("GET", "/admin/system/traffic?order=x")).status, 400);
        },
      );

      await t.step("a failed job is seen without what it carries, and tried again", async () => {
        let broken = true;
        engine.queue.registerWorker("invoice", () => {
          if (broken) throw new Error("https://u:hunter2pass@mail.example.test/x did not answer");
          return { secret: "result-not-told" };
        });
        await engine.queue.enqueue("invoice", { card: "data-not-told" }, { maxAttempts: 1 });
        await engine.queue.enqueue("nobody-does-it", {});
        await wait(async () => {
          await engine.queue.processNext();
          return (await ok(admin("GET", "/admin/system"))).jobs.failed === 1;
        });
        const failed = await admin("GET", "/admin/system/jobs?status=failed");
        const [job] = failed.body.results;
        assertEquals([job.type, job.status, job.attempts, failed.body.count], [
          "invoice",
          "failed",
          1,
          1,
        ]);
        assert(job.error);
        assertFalse(/hunter2pass|data-not-told/.test(failed.text), failed.text);
        assertEquals((await ok(admin("GET", "/admin/system/jobs?status=pending"))).count, 1);
        assertEquals((await ok(admin("GET", "/admin/system/jobs?status=running"))).count, 0);
        assertEquals((await admin("GET", "/admin/system/jobs?status=x")).status, 400);

        broken = false;
        const at = `/admin/system/jobs/${job.jobId}/retry`;
        assertEquals((await ok(admin("POST", at))).attempts, 0);
        await wait(async () => {
          await engine.queue.processNext();
          return (await ok(admin("GET", "/admin/system/jobs?status=completed"))).count === 1;
        });
        assertFalse((await admin("GET", "/admin/system/jobs")).text.includes("not-told"));
        assert((await admin("POST", at)).status >= 400, "only one that failed");
        assertEquals((await admin("POST", "/admin/system/jobs/nope/retry")).status, 404);
      });

      await t.step("a scheduled job runs now, and says how it went", async () => {
        let ran = 0;
        ZenCloud.job("clean", (r: any) => {
          r.message(`token=${"abc123".repeat(6)} for ${r.params.who}`);
          if (!ran++) throw new Error("the disk is full");
        });
        await asMaster("POST", "/cloud_code/jobs", {
          job_schedule: { jobName: "clean", cron: "0 3 * * *", params: { who: "param-not-told" } },
        });
        const list = await admin("GET", "/admin/system/schedules");
        const [one] = list.body.results.filter((s: any) => s.job === "clean");
        assertEquals([one.enabled, one.runnable, one.cron], [true, true, "0 3 * * *"]);
        assertFalse(list.text.includes("not-told"));
        const { runId } = await ok(admin("POST", `/admin/system/schedules/${one.objectId}/run`));
        const runs = async (q = "") => await ok(viewer("GET", `/admin/system/runs?job=clean${q}`));
        await wait(async () => (await runs("&status=failed")).count === 1);
        const [run] = (await runs()).results;
        assertEquals([run.objectId, run.message], [runId, "the disk is full"]);
        assertEquals((await ok(admin("GET", "/admin/system"))).runsFailed, 1);
        await ok(admin("POST", `/admin/system/schedules/${one.objectId}/run`));
        await wait(async () => (await runs("&status=succeeded")).count === 1);
        assertFalse(JSON.stringify(await runs()).includes("abc123abc123"));
        assertEquals((await admin("POST", "/admin/system/schedules/nope/run")).status, 404);
      });

      await t.step("the log is read by pages, searched, and without credentials", async () => {
        for (let i = 1; i <= 5; i++) {
          engine.observability.logger.warn(`till ${i} is offline`, { n: i });
        }
        engine.observability.logger.error("till at https://u:hunter2pass@till.example.test/x");
        const page = async (q: string) => await ok(admin("GET", `/admin/logs?search=till&${q}`));
        const first = await page("limit=2");
        assertEquals([first.count, first.stored, first.results.length], [6, true, 2]);
        assertEquals(first.results[0].level, "error");
        assertFalse(JSON.stringify(first).includes("hunter2pass"));
        const second = await page("limit=2&skip=2");
        assertEquals(second.results.map((e: any) => e.message.slice(0, 6)), ["till 4", "till 3"]);
        assertEquals((await page("level=error")).count, 1);
        assertEquals((await admin("GET", "/admin/logs?level=x")).status, 400);
        assertEquals((await admin("GET", "/admin/logs?since=x")).status, 400);
      });
    } finally {
      await lab.close();
    }
  },
});
