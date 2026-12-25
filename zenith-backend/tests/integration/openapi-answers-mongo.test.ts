/**
 * What /openapi.json says a route answers is what a running engine answers. Every GET without path parameters, and a
 * piece of work in each of the pieces an app writes to, over real MongoDB; each answer is checked against the document of the
 * same engine, field by field (tests/_answer_check.ts): a field missing, of another type or that the document does
 * not name fails here.
 *
 * Needs ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017.
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import type { OpenApiSchema } from "../../src/core/openapi-generator.ts";
import { createZenithApp } from "../../src/mod.ts";
import { mismatches } from "../_answer_check.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

interface Operation {
  parameters?: Array<{ in: string; required?: boolean }>;
  responses: Record<string, { content?: Record<string, { schema: OpenApiSchema }> }>;
}
type Spec = {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, OpenApiSchema> };
};

Deno.test({
  name: "openapi: a running engine answers what its document says",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `answers${Date.now()}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const features = [
      "agents",
      "apps",
      "compliance",
      "devices",
      "events",
      "gdpr",
      "iot",
      "licenses",
      "metering",
      "multiTenant",
      "timeseries",
      "vectordb",
      "workflow",
    ];
    const { handler } = await createZenithApp({
      appId,
      masterKey,
      serverURL: "http://localhost:1/parse",
      port: 1,
      databaseURI: `${MONGO}/?directConnection=true`,
      features: Object.fromEntries(features.map((f) => [f, true])),
      // deno-lint-ignore no-explicit-any
    } as any);
    // deno-lint-ignore no-explicit-any
    const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, handler as any);
    const base = `http://127.0.0.1:${server.addr.port}`;
    const headers = {
      "X-Parse-Application-Id": appId,
      "X-Parse-Master-Key": masterKey,
      "Content-Type": "application/json",
    };
    const wrong: string[] = [];
    const checked = new Set<string>();
    try {
      const spec: Spec = await (await fetch(`${base}/openapi.json`, { headers })).json();

      /** Calls a route (`/iot/devices/{deviceId}`) with its values and checks the answer; what it answered. */
      const call = async (
        method: string,
        route: string,
        { path = {}, query = "", body, mayFail = false }: {
          path?: Record<string, string>;
          query?: string;
          body?: unknown;
          mayFail?: boolean;
        } = {},
        // deno-lint-ignore no-explicit-any
      ): Promise<any> => {
        const key = `${method} ${route}`;
        const url = route.replace(/\{(\w+)\}/g, (_, p) => encodeURIComponent(path[p]));
        const res = await fetch(`${base}${url}${query}`, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await res.text();
        const type = res.headers.get("content-type") ?? "";
        const answer = type.includes("json") ? JSON.parse(text) : text;
        const answers = spec.paths[route]?.[method.toLowerCase()]?.responses ?? {};
        // The document names only some of the errors of a route; the others look the same.
        const said = answers[res.status] ?? (res.ok ? undefined : answers["400"]);
        if (!said) wrong.push(`${key}: ${res.status} is not in the document`);
        if (!res.ok && !mayFail) wrong.push(`${key}: ${res.status} ${text}`);
        const [as, content] = Object.entries(said?.content ?? {}).find(([t]) =>
          t === "*/*" || type.startsWith(t)
        ) ?? [];
        if (said?.content && !as) wrong.push(`${key}: answered ${type}`);
        else if (said && !said.content && text) wrong.push(`${key}: ${res.status} has a body`);
        else if (content && type.includes("json")) {
          wrong.push(
            ...mismatches(content.schema, answer, spec.components.schemas).map((m) =>
              `${key}: ${m}`
            ),
          );
        }
        if (res.ok) checked.add(key);
        return answer;
      };

      // One of each, so that the lists below have something in them.
      const schema = { fields: { title: { type: "String" }, due: { type: "Date" } } };
      await call("POST", "/schemas/{className}", { path: { className: "Note" }, body: schema });
      const note = await call("POST", "/classes/{className}", {
        path: { className: "Note" },
        body: { title: "a", due: { __type: "Date", iso: "2026-01-01T00:00:00.000Z" } },
      });
      await call("GET", "/classes/{className}/{objectId}", {
        path: { className: "Note", objectId: note.objectId },
      });

      const device = { path: { deviceId: "pump-1" } };
      await call("POST", "/iot/devices", {
        body: { deviceId: "pump-1", name: "Pump", type: "pump" },
      });
      const rule = await call("POST", "/iot/rules", {
        body: {
          name: "hot",
          deviceId: "pump-1",
          measurement: "temp",
          comparison: ">",
          threshold: 80,
          severity: "critical",
        },
      });
      await call("PUT", "/iot/rules/{objectId}", {
        path: { objectId: rule.objectId },
        body: { threshold: 90 },
      });
      await call("POST", "/iot/telemetry/{deviceId}", {
        ...device,
        body: { measurements: { temp: 99 } },
      });
      await call("POST", "/iot/devices/{deviceId}/token", device);

      const from = Date.parse("2026-01-01T00:00:00Z");
      await call("POST", "/timeseries/write", {
        body: { metric: "cpu", value: 1, timestamp: from, tags: { host: "a" } },
      });
      await call("POST", "/timeseries/write", {
        body: { points: [{ metric: "cpu", value: 2, timestamp: from + 1000 }] },
      });
      const range = { metric: "cpu", from, to: from + 60_000 };
      await call("POST", "/timeseries/query", { body: range });
      await call("POST", "/timeseries/query", { body: { ...range, aggregator: "avg" } });
      await call("POST", "/timeseries/query", {
        body: { ...range, aggregator: "avg", interval: "1m" },
      });

      const step = { type: "db-write", config: { className: "Note", data: { title: "w" } } };
      const name = { path: { name: "hello" } };
      await call("POST", "/workflows", {
        body: { name: "hello", trigger: { type: "http", path: "hello" }, actions: [step] },
      });
      await call("PUT", "/workflows/{name}", { ...name, body: { description: "x" } });
      const run = await call("POST", "/workflows/{name}/execute", { ...name, body: {} });
      await call("GET", "/workflows/{name}/executions", name);
      await call("GET", "/workflows/{name}/executions/{executionId}", {
        path: { name: "hello", executionId: run.objectId },
      });
      await call("DELETE", "/workflows/{name}", name);

      const auto = await call("POST", "/zen/automation/rules", {
        body: {
          name: "log",
          trigger: { event: "Note.created" },
          actions: [{ type: "create_note", params: { body: "x" } }],
        },
      });
      const path = { objectId: auto.objectId };
      await call("POST", "/zen/automation/rules/{objectId}/toggle", { path, body: {} });
      await call("GET", "/zen/automation/rules/{objectId}/logs", { path });
      await call("DELETE", "/zen/automation/rules/{objectId}", { path });

      const points = { path: { name: "docs" } };
      await call("POST", "/vectordb/collections", { body: { name: "docs", dimension: 2 } });
      await call("POST", "/vectordb/collections/{name}/upsert", {
        ...points,
        body: { id: "p1", vector: [1, 0], metadata: { a: 1 } },
      });
      await call("POST", "/vectordb/collections/{name}/search", {
        ...points,
        body: { query: [1, 0], topK: 1 },
      });
      await call("DELETE", "/vectordb/collections/{name}", points);

      await call("POST", "/agents", {
        body: { name: "helper", systemPrompt: "Help.", description: "x" },
      });
      await call("DELETE", "/agents/{name}", { path: { name: "helper" } });
      await call("POST", "/tenants", { body: { tenantId: "acme", name: "Acme" } });
      await call("GET", "/zen/search", { query: "?q=a" });
      await call("GET", "/zen/csv/export/{className}", { path: { className: "Note" } });
      await call("GET", "/zen/channels/members", { query: "?channel=room" });

      // The rest of what can be read without knowing anything else. A 4xx or a 501 asks for something this engine has
      // not (a query parameter, an integration): it only has to say it as every error does.
      for (const [route, methods] of Object.entries(spec.paths)) {
        const get = methods.get;
        if (!get || route.includes("{") || checked.has(`GET ${route}`)) continue;
        if (get.parameters?.some((p) => p.required && p.in !== "header")) continue;
        if (/\/stream$|^\/livequery$|\/backup$/.test(route)) continue; // they do not end, or are a whole copy
        await call("GET", route, { mayFail: true });
      }
      assertEquals(wrong, []);
      assert(
        checked.size > 100,
        `only ${checked.size} routes answered: ${[...checked].join(", ")}`,
      );
    } finally {
      await server.shutdown();
      const mongo = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
      await mongo.db(appId).dropDatabase();
      await mongo.close();
    }
  },
});
