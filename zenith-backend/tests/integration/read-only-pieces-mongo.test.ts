/**
 * Read-only master access through the pieces, on MongoDB: the CRM and ERP lists follow the rules of `/classes`, the
 * schemas keep the default value of a secret, installations keep their credential, and jobs and webhooks answer no
 * copy of a record.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/read-only-pieces-mongo.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
// deno-lint-ignore no-explicit-any
type Any = any;

Deno.test({
  name: "read-only master access: CRM, ERP, schemas, installations and jobs",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `rop${Date.now()}`;
    const [masterKey, readOnlyMasterKey] = [crypto.randomUUID(), crypto.randomUUID()];
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const db = client.db(appId);
    let app: Awaited<ReturnType<typeof createZenithApp>> | undefined;
    try {
      app = await createZenithApp({
        appId,
        masterKey,
        readOnlyMasterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: {
          ...{ crm: true, erp: true, queue: true, multiTenant: true, licenses: true },
          ...{
            compliance: true,
            agents: true,
            workflow: true,
            push: true,
            iot: true,
            timeseries: true,
            events: true,
            ai: true,
            webhooks: true,
            automation: true,
          },
        },
      } as Any);
      const { handler } = app;
      const call = async (
        path: string,
        key = readOnlyMasterKey,
        method = "GET",
        body?: unknown,
      ) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            "X-Parse-Master-Key": key,
            "content-type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        (req as Any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json() as Any };
      };
      const row = { apiKey: "sk-1", extra: { n: 1 }, tier: "gold", createdAt: new Date() };
      const lists: Record<string, string> = {
        Contact: "/zen/crm/contacts",
        Lead: "/zen/crm/leads",
        Deal: "/zen/crm/deals",
        Product: "/zen/erp/products",
        Employee: "/zen/erp/employees",
        Invoice: "/zen/erp/invoices",
        ErpOrder: "/zen/erp/orders",
      };
      const q = (v: unknown) => encodeURIComponent(JSON.stringify(v));
      for (const [cls, path] of Object.entries(lists)) {
        await db.collection(cls).insertOne({ _id: "r1" as Any, ...row });
        const { body } = await call(path);
        assertEquals(body.results?.length, 1, `${path} ${JSON.stringify(body)}`);
        assertEquals([body.results[0].apiKey, body.results[0].tier], ["[redacted]", "gold"], path);
        for (
          const bad of [
            `where=${q({ apiKey: { $regex: "^sk" } })}`,
            `where=${q({ $or: [{ apiKey: "sk-1" }] })}`,
            `where=${q({ $expr: { $eq: ["$apiKey", "sk-1"] } })}`,
            `where=${q({ $where: "this.apiKey == 'sk-1'" })}`,
            `where=${q({ tier: { $where: "1" } })}`,
            "order=apiKey",
            "order=-extra",
          ]
        ) {
          const r = await call(`${path}?${bad}`);
          assert(r.status >= 400 && !r.body.results, `${path}?${bad} ${r.status}`);
        }
        // A server-side script is refused to everyone.
        assert(
          (await call(`${path}?where=${q({ $where: "1" })}`, masterKey)).status >= 400,
          `${path} $where`,
        );
        assertEquals((await call(`${path}?limit=0`)).body.results, []);
        if (cls === "Employee") continue;
        assertEquals((await call(`${path}/r1`)).body.apiKey, "[redacted]", path);
        assertEquals((await call(`${path}/r1`, masterKey)).body.apiKey, "sk-1", path);
      }

      // Whatever reads, the triggers know that this access may not write.
      const seen: Any[] = [];
      Zen.Cloud.beforeFind("Product", (req: Any) => void seen.push([req.master, req.readOnly]));
      Zen.Cloud.afterFind("Product", (req: Any) => {
        seen.push([req.master, req.readOnly]);
        return req.objects;
      });
      for (const path of ["/zen/erp/products", "/classes/Product", "/classes/Product/r1"]) {
        for (
          const [key, readOnly] of [[readOnlyMasterKey, true], [masterKey, undefined]] as const
        ) {
          seen.length = 0;
          await call(path, key);
          assertEquals(seen, [[true, readOnly], [true, readOnly]], path);
        }
      }

      // The models are listed; asking one costs money.
      assert(Array.isArray((await call("/ai/providers")).body.results));
      for (const path of ["/ai/chat", "/ai/rag"]) {
        const r = await call(path, readOnlyMasterKey, "POST", { messages: [], query: "x" });
        assertEquals([r.status, r.body.code], [403, 119], path);
      }

      // The event log holds whole payloads; the points of a series, only tags to hide.
      assertEquals((await call("/events/replay")).status, 403);
      const point = { metric: "temp", value: 1, tags: { room: "r", apiKey: "sk-1" } };
      assertEquals((await call("/timeseries/write", readOnlyMasterKey, "POST", point)).status, 403);
      assertEquals((await call("/timeseries/write", masterKey, "POST", point)).status, 201);
      const series = (tags: Any) =>
        call("/timeseries/query", readOnlyMasterKey, "POST", { metric: "temp", tags });
      assertEquals((await series({ room: "r" })).body.points[0].tags, {
        room: "r",
        apiKey: "[redacted]",
      });
      assertEquals((await series({ apiKey: "sk-1" })).body.code, 119);
      assertEquals((await call("/timeseries/metrics")).body.metrics, ["temp"]);

      const stored = { name: "greeter", systemPrompt: "Greet." };
      assertEquals((await call("/agents", masterKey, "POST", stored)).status, 201);
      const quiet = await call("/agents");
      assertEquals([quiet.status, quiet.body.definitions], [200, [{ name: "greeter" }]]);
      assertEquals((await call("/agents", masterKey)).body.definitions, [stored]);
      assertEquals((await call("/classes/_AgentDefinition")).status, 403);
      assertEquals((await call("/zen/search/indexes")).body, { results: [] });
      assertEquals((await call("/zen/search/indexes/rebuild", undefined, "POST", {})).status, 403);
      const { agents } = (await call("/zen/agents")).body;
      assert(agents.length && agents.every((a: Any) => a.name && !("systemPrompt" in a)));
      const one = await call(`/zen/agents/${agents[0].id}`);
      assertEquals([one.status, "systemPrompt" in one.body], [200, false]);

      // The default value of a secret is in its schema.
      const made = await call("/schemas/Conn", masterKey, "POST", {
        fields: {
          apiKey: { type: "String", defaultValue: "sk-d" },
          site: { type: "String", defaultValue: "https://u:p@h.test/" },
          color: { type: "String", defaultValue: "red" },
        },
      });
      assertEquals(made.status, 200, JSON.stringify(made.body));
      for (
        const s of [
          (await call("/schemas/Conn")).body,
          (await call("/schemas")).body.results.find((c: Any) => c.className === "Conn"),
        ]
      ) {
        assertEquals(s.fields.apiKey, { type: "String", defaultValue: "[redacted]" });
        assertEquals(s.fields.site.defaultValue, "https://[redacted]@h.test/");
        assertEquals(s.fields.color.defaultValue, "red");
      }
      assertEquals(
        (await call("/schemas/Conn", masterKey)).body.fields.apiKey.defaultValue,
        "sk-d",
      );

      // The id of an installation is what lets a device change it.
      for (const cls of ["_Installation", "_Session"]) {
        await db.collection(cls).insertOne(
          { _id: "i1" as Any, installationId: "inst-1", deviceType: "ios" } as Any,
        );
        assertEquals((await call(`/classes/${cls}`)).body.results[0].installationId, "[redacted]");
        for (const bad of [`where=${q({ installationId: "inst-1" })}`, "order=installationId"]) {
          assertEquals((await call(`/classes/${cls}?${bad}`)).body.code, 119, `${cls} ${bad}`);
        }
      }

      // The other pieces: a mark kept where each one may hold a secret comes out of none of its routes.
      const M = "canary";
      const secret = { token: M, headers: { "X-Any": M }, url: `https://u:${M}@h.test/?sig=${M}` };
      const at = new Date().toISOString();
      const seed: Record<string, Any> = {
        _Job: {
          jobId: "j1",
          type: "t",
          status: "failed",
          lastError: M,
          data: { free: M },
          result: M,
          createdAt: at,
        },
        _Tenant: { tenantId: "t1", name: "T", status: "active", metadata: secret, oauth: secret },
        _License: { tenantId: "t1", app: "a", plan: "p", metadata: secret },
        _AuditLog: { actor: "a", resource: "r", timestamp: at, metadata: secret },
        ZenithWebhook: { ...secret, name: "w", secret: M, events: ["*"] },
        ZenithWebhookAttempt: { endpointId: "s1", messageId: "m1", attempt: 1, response: M },
        _IoTDevice: {
          deviceId: "d1",
          name: "n",
          type: "t",
          deviceTokenHash: M,
          metadata: { apiKey: M },
        },
        _IoTAlertRule: { name: "n", deviceId: "d1", measurement: "x", enabled: true, apiKey: M },
        _IoTAlert: { deviceId: "d1", rule: "n", status: "open", createdAt: at, apiKey: M },
        _Audience: { name: "a", query: JSON.stringify({ apiKey: M }), timesUsed: 0 },
        _PushStatus: {
          status: "failed",
          query: JSON.stringify({ apiKey: M }),
          payload: JSON.stringify({ alert: "x", token: M }),
          errorMessage: `https://u:${M}@h.test`,
          errors: [{ error: `https://u:${M}@h.test`, count: 1 }],
          createdAt: at,
        },
        _Workflow: {
          name: "w1",
          trigger: { type: "http", path: "w1" },
          tokenHash: M,
          actions: [{ type: "http", config: secret }],
          enabled: true,
        },
        _WorkflowExecution: {
          workflow: "w1",
          trigger: { type: "manual" },
          input: JSON.stringify({ free: M }),
          results: [{ action: "http", result: M, error: M, status: 500 }],
          status: "failed",
          error: M,
          createdAt: at,
        },
        _JobStatus: { jobName: "j", status: "failed", message: M, startedAt: at },
        AutomationLog: { ruleId: "s1", status: "error", error: M, createdAt: at },
        AutomationRule: { name: "r", actions: [{ type: "webhook", params: secret }] },
      };
      for (const [cls, doc] of Object.entries(seed)) {
        await db.collection(cls).insertOne({ _id: "s1" as Any, ...doc });
      }
      for (
        const path of [
          "/queue/jobs",
          "/tenants",
          "/tenants/t1",
          "/licenses",
          "/compliance/audit",
          "/zen/webhooks",
          "/zen/webhooks/s1",
          "/zen/webhooks/s1/messages/m1/attempts",
          "/zen/automation/rules",
          "/zen/automation/rules/s1",
          "/zen/automation/rules/s1/logs",
          "/iot/devices",
          "/iot/rules",
          "/iot/alerts",
          "/push_statuses",
          "/push_statuses/s1",
          "/push_audiences",
          "/push_audiences/s1",
          "/workflows",
          "/workflows/w1",
          "/workflows/w1/executions",
          "/workflows/w1/executions/s1",
          "/cloud_code/jobs/status",
          "/cloud_code/jobs/status/s1",
          "/classes/_JobStatus",
        ]
      ) {
        const full = await call(path, masterKey);
        assert(JSON.stringify(full.body).includes(M), `${path} ${JSON.stringify(full.body)}`);
        const r = await call(path);
        assertEquals([r.status, JSON.stringify(r.body).includes(M)], [200, false], path);
      }
    } finally {
      await dropApp(client, appId, app);
      await client.close();
    }
  },
});
