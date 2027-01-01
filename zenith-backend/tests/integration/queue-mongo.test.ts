/**
 * The job queue on a real MongoDB: the due jobs by priority without reading the ones that wait, jobs nobody here can
 * run that do not hide the rest, and one job per idempotency key when several requests race.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { isMongo } from "./_mongo.ts";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { ensureRetention } from "../../src/core/retention.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { createJobQueueTrait, JOB_CLASS } from "../../src/traits/queue/job.queue.trait.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "queue on MongoDB: indexed, in order, not starved, and one job per idempotency key",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const database = client.db(`queue${Date.now()}`);
    const jobs = database.collection(JOB_CLASS);
    try {
      const adapter = createMongoAdapter(database);
      const db = createDb(() => adapter as never);
      // deno-lint-ignore no-explicit-any
      const queue = (createJobQueueTrait({ intervalMs: 3_600_000 }) as any)
        .create({ traits: { db } }).queue;
      queue.startBackground();
      for (let i = 0; i < 100; i++) {
        if ((await jobs.indexes().catch(() => [])).length === 7) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      assertEquals((await jobs.indexes()).length, 7);
      // Only what ended expires.
      const ttl = () => jobs.indexes().then((all) => all.find((i) => i.name === "zenith_ttl"));
      assertEquals((await ttl())?.expireAfterSeconds, 90 * 86_400);
      assertEquals(
        (await ttl())?.partialFilterExpression,
        { status: { $in: ["completed", "failed"] } },
      );
      const ended = ["completed", "failed"];
      await ensureRetention(db, "queue", JOB_CLASS, ended, 7);
      assertEquals((await ttl())?.expireAfterSeconds, 7 * 86_400);
      await ensureRetention(db, "queue", JOB_CLASS, ended, null);
      assertEquals(await ttl(), undefined);

      // 450 due jobs of a type without a worker here, ahead of the others, and many that wait.
      const now = Date.now();
      const row = (type: string, priority: number, at: number, i: number) => ({
        jobId: `${type}${i}`,
        type,
        data: { i },
        status: "pending",
        priority,
        attempts: 0,
        maxAttempts: 3,
        nextAttemptAt: new Date(at).toISOString(),
        leaseUntil: null,
        createdAt: new Date(now),
      });
      await jobs.insertMany([
        ...Array.from({ length: 450 }, (_, i) => row("foreign", 9, now - 1000, i)),
        ...Array.from({ length: 2000 }, (_, i) => row("later", 5, now + 3_600_000, i)),
        row("mine", 1, now - 500, 0),
        row("mine", 3, now - 100, 1),
        row("mine", 3, now - 900, 2),
      ]);
      const ran: number[] = [];
      queue.registerWorker("mine", (d: { i: number }) => {
        ran.push(d.i);
      });
      while (await queue.processNext());
      assertEquals(ran, [2, 1, 0], "priority first, then the oldest");
      assertEquals(await jobs.countDocuments({ status: "pending" }), 2450);

      const plan = await jobs.find({
        status: "pending",
        type: { $in: ["foreign", "later"] },
        nextAttemptAt: { $lte: new Date(0).toISOString() },
      }).sort({ priority: -1, nextAttemptAt: 1 }).limit(200).explain("executionStats");
      assert(
        !(await isMongo(jobs.db)) || plan.executionStats.totalDocsExamined === 0,
        "waiting jobs are not read",
      );

      // A date as text, as the webhooks' recover asks: it compares with the stored date.
      const day = 86_400_000;
      const since = (ms: number) =>
        db.find(JOB_CLASS, { type: "mine", createdAt: { $gte: new Date(ms).toISOString() } });
      assertEquals([(await since(now - day)).length, (await since(now + day)).length], [3, 0]);

      const same = await Promise.all(
        Array.from({ length: 10 }, () => queue.enqueue("later", {}, { idempotencyKey: "k1" })),
      );
      assertEquals(new Set(same.map((j: { jobId: string }) => j.jobId)).size, 1);
      assertEquals(await jobs.countDocuments({ idempotencyKey: "k1" }), 1);
      // Jobs without a key are not affected by the unique index.
      await Promise.all([queue.enqueue("later", {}), queue.enqueue("later", {})]);
      assertEquals((await queue.list("completed")).length, 3);
      assertEquals((await queue.list(undefined, 7)).length, 7);
    } finally {
      await database.dropDatabase();
      await client.close();
    }
  },
});
