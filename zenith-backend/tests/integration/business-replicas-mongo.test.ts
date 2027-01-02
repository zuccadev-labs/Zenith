/**
 * What two replicas of an app must not do twice: a migration, a license, the handlers of a Stripe event; and the job
 * run a stopped server left as running. Needs ZENITH_TEST_MONGO.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { claimDelivery, whileClaimed } from "../../src/security/inbound-replay.ts";
import { dropApp } from "./_drop_app.ts";
import { MICRO_APPS } from "../../src/core/micro-apps.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";
import { failDeadRuns } from "../../src/traits/cloud/job-status-retention.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.test({
  name:
    "replicas: one migration run, one license and one Stripe event at a time; a dead server blocks nobody",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `bizrep${Date.now()}`;
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const start = () =>
      createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/?directConnection=true`,
        features: { saas: true, licenses: true, multiTenant: true },
      } as any);
    const apps: any[] = [];
    try {
      // Booting together, each migration of the engine is applied once.
      apps.push(...await Promise.all([start(), start()]));
      const [a, b] = apps;
      const names = (await client.db(appId).collection("_Migration").find().toArray())
        .map((m) => m.name);
      assert(names.length > 0);
      assertEquals(names.length, new Set(names).size, names.join());

      const call = async (replica: any, method: string, path: string, body?: unknown) => {
        const req = new Request(`http://localhost${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Master-Key": masterKey,
            "Content-Type": "application/json",
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        (req as any).__socketAddr = { transport: "tcp", hostname: "127.0.0.1", port: 1 };
        const res = await replica.handler(req);
        return { status: res.status, body: await res.json() };
      };

      // A turn is renewed while its work lasts, longer than the turn itself.
      const long = whileClaimed(a.engine.db, "test", "turn", 1, () => pause(2500));
      await pause(1800);
      assertEquals(await whileClaimed(b.engine.db, "test", "turn", 1, () => 1), { ran: false });
      assertEquals((await long).ran, true);
      assertEquals(await whileClaimed(b.engine.db, "test", "turn", 1, () => 1), {
        ran: true,
        result: 1,
      });

      let ups = 0;
      const answered = Promise.withResolvers<void>();
      const slow = {
        name: "900_slow",
        up: async () => {
          ups++;
          await answered.promise;
        },
        down: () => Promise.resolve(),
      };
      for (const r of [a, b]) r.engine.migrations.register(slow);
      const first = a.engine.migrations.migrate();
      await pause(100);
      const refused = await call(b, "POST", "/zen/migrations/run");
      answered.resolve();
      assertEquals(refused.status, 409);
      const second = await b.engine.migrations.migrate();
      assertEquals([(await first).applied, second.applied, ups], [1, 0, 1]);

      // A process that died in the middle: its turn runs out and the next one goes on.
      assert(await claimDelivery(a.engine.db, "migrations", "run", { ttlSeconds: 1 }));
      b.engine.migrations.register({ ...slow, name: "901_after" });
      assertEquals((await b.engine.migrations.migrate()).applied, 1);

      Zen.Apps.define({ id: appId, plans: { p: {} } });
      assertEquals(
        (await call(a, "POST", "/tenants", { tenantId: "acme", name: "A" })).status,
        201,
      );
      const grants = await Promise.all(
        [a, b, a, b].map((r) =>
          call(r, "POST", "/licenses", { tenantId: "acme", app: appId, plan: "p" })
        ),
      );
      assertEquals(grants.map((g) => g.status).sort(), [201, 409, 409, 409]);

      let handled = 0;
      for (const r of [a, b]) {
        r.engine.billing.useAdapter({ verifyWebhookSignature: () => Promise.resolve(true) });
        r.engine.billing.onEvent("invoice.paid", async () => {
          handled++;
          await pause(100);
        });
      }
      const event = JSON.stringify({ id: "evt_1", type: "invoice.paid" });
      const answers = await Promise.all(
        [a, b].map((r) => r.engine.billing.handleWebhook(event, "s")),
      );
      assertEquals(answers.map((r: Response) => r.status).sort(), [200, 409]);
      assertEquals(handled, 1);

      const runs = "_JobStatus";
      const soon = Date.now() + 60_000;
      const dead = await a.engine.db.create(runs, {
        jobName: "x",
        status: "running",
        leaseUntil: new Date().toISOString(),
      });
      const end = Promise.withResolvers<void>();
      Zen.Cloud.job(`${appId}job`, () => end.promise);
      const alive = await a.engine.cloud.startJob(`${appId}job`);
      assertEquals(await failDeadRuns(b.engine.db, soon), 1);
      const status = async (id: string) => (await b.engine.db.read(runs, id)).status;
      assertEquals([await status(dead.objectId), await status(alive.jobStatusId)], [
        "failed",
        "running",
      ]);
      end.resolve();
      await alive.done;
      assertEquals(await status(alive.jobStatusId), "succeeded");
    } finally {
      MICRO_APPS.delete(appId);
      await dropApp(client, appId, ...apps);
      await client.close();
    }
  },
});

Deno.test({
  name: "traces: with OTLP_URL, a real app sends the span of each request by its route",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `traces${Date.now()}`;
    const bodies: any[] = [];
    const collector = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, async (req) => {
      bodies.push(await req.json());
      return Response.json({});
    });
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    Deno.env.set("OTLP_URL", `http://127.0.0.1:${collector.addr.port}`);
    try {
      const { engine, handler } = await createZenithApp({
        appId,
        masterKey: crypto.randomUUID() + crypto.randomUUID(),
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/?directConnection=true`,
      } as any);
      for (const path of ["/classes/Order/s3cret?token=s3cret", "/s3cret"]) {
        const res = await handler!(
          new Request(`http://localhost${path}`, { headers: { "X-Parse-Application-Id": appId } }),
          { remoteAddr: { transport: "tcp", hostname: "203.0.113.9", port: 1 } } as any,
        );
        await res.body?.cancel();
      }
      await stopBackground(engine as any);
      const spans = bodies.flatMap((b) => b.resourceSpans[0].scopeSpans[0].spans);
      assertEquals(spans.map((s) => s.name), [
        "GET /classes/:className/:objectId",
        "GET unmatched",
      ]);
      assert(!JSON.stringify(bodies).includes("s3cret"));
    } finally {
      Deno.env.delete("OTLP_URL");
      await collector.shutdown();
      await dropApp(client, appId);
      await client.close();
    }
  },
});
