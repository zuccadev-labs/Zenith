/**
 * Stored job schedules in two replicas of an app on MongoDB: one created in a replica runs in whichever claims it,
 * once per time, and a replica started later goes on with it.
 *
 * Needs ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999.
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";
import { jobScheduleRoutes } from "../../src/traits/cloud/job-schedules.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "stored job schedules on MongoDB: once across replicas, and after a restart",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `jobs${Date.now()}`;
    const boot = async () => {
      const { engine } = await createZenithApp({
        appId,
        masterKey: crypto.randomUUID() + crypto.randomUUID(),
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
      } as any);
      return engine as any;
    };
    const ran: string[] = [];
    Zen.Cloud.job("tick", (req) => void ran.push(String(req.params.n)));
    const [a, b] = [await boot(), await boot()];
    const db = a.db;
    const routes = jobScheduleRoutes({
      db: () => db,
      jobs: () => ["tick"],
      declared: () => [],
      recordOf: () => Promise.resolve(undefined),
      startJob: a.cloud.startJob,
    });
    const create = async (fields: Record<string, unknown>) => {
      const res = await routes.find((r) => r.method === "POST")!.handler(
        new Request("http://x/cloud_code/jobs", {
          method: "POST",
          body: JSON.stringify({ job_schedule: { jobName: "tick", ...fields } }),
        }),
        {},
      );
      const body = await res.json();
      assertEquals(res.status, 201, JSON.stringify(body));
      return body.objectId as string;
    };
    try {
      // The unique index on `name` holds many stored schedules.
      const ids = [];
      for (let n = 0; n < 10; n++) ids.push(await create({ params: { n }, repeatMinutes: 5 }));
      assertEquals(await b.cloud.runSchedules(), []);
      const past = () =>
        Promise.all(
          ids.map((id) =>
            db.update("_JobSchedule", { objectId: id }, {
              nextAttemptAt: new Date(Date.now() - 1000).toISOString(),
            })
          ),
        );
      await past();
      await Promise.all([a, b, a, b].map((r) => r.cloud.runSchedules()));
      const all = Array.from({ length: 10 }, (_, n) => String(n));
      assertEquals([...ran].sort(), all);
      const runs = await db.find("_JobStatus", { jobName: "tick" });
      assertEquals(runs.length, 10);
      assert(runs.every((r: any) => r.status === "succeeded" && ids.includes(r.scheduleId)));

      // Both replicas stop; one started later finds what is due.
      await Promise.all([stopBackground(a), stopBackground(b)]);
      const c = await boot();
      const db2 = c.db;
      for (const id of ids) {
        await db2.update("_JobSchedule", { objectId: id }, {
          nextAttemptAt: new Date(Date.now() - 1000).toISOString(),
        });
      }
      ran.length = 0;
      await c.cloud.runSchedules();
      assertEquals([...ran].sort(), all);
      await c.db.delete("_JobSchedule", {});
      await stopBackground(c);
    } finally {
      const { MongoClient } = await import("mongodb");
      const client = await new MongoClient(MONGO!).connect();
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});
