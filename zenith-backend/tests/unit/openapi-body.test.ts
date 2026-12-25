/**
 * Every POST, PUT and PATCH route says what it reads: a body whose fields are described, or `null` when it reads
 * none (openapi-body.ts). A new route without either fails here, not in someone's generated client. The same for what a
 * route answers, except in the pieces of `UNANSWERED`.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { selectTraits } from "../../src/mod.ts";
import { composeZenith } from "../../src/core/compose.ts";
import { generateOpenApiSchema } from "../../src/core/openapi.ts";
import { describeAnswers, describeBodies, object, ruled } from "../../src/core/openapi-body.ts";
import { type FieldRules, pickFields } from "../../src/core/fields.ts";
import type { OpenApiSchema, RouteOpenApiMeta } from "../../src/core/openapi-generator.ts";
import { collectTraitRoutes } from "../../src/core/route-collection.ts";
import { apiKeyRouteSpecs } from "../../src/security/api-keys/routes.ts";
import type { ZenithConfig } from "../../src/core/types.ts";
import { FEATURE_CATALOG } from "../../src/traits/catalog.ts";

type Route = { method: string; path: string; _openapi?: RouteOpenApiMeta };

/** Whether a schema tells a caller nothing: no fields, no alternatives and no words. */
const vague = (s: OpenApiSchema): boolean =>
  !s.$ref && !s.oneOf && !s.anyOf && !s.allOf && !s.description && !s.items &&
  !(s.properties && Object.keys(s.properties).length) &&
  (s.type === undefined || s.type === "object" || s.type === "array");

const engine = composeZenith(selectTraits({
  appId: "bodies",
  masterKey: "x".repeat(64),
  databaseURI: "mongodb://127.0.0.1:1/bodies",
  topology: ["http", "runner", "ai", "graphql", "grpc"],
  // Every piece of the catalog, the ones off by default too.
  features: Object.fromEntries(FEATURE_CATALOG.map((f) => [f.feature ?? f.id, true])),
} as unknown as ZenithConfig)).traits as Record<string, unknown>;
const routes = [
  ...collectTraitRoutes(engine).map((r) => r.route as unknown as Route),
  ...apiKeyRouteSpecs() as unknown as Route[],
];

Deno.test("openapi: every route that writes describes its body, or says it reads none", () => {
  const byKey = new Map(routes.map((r) => [`${r.method} ${r.path}`, r._openapi]));
  const writes = routes.filter((r) => /^(POST|PUT|PATCH)$/.test(r.method));
  assert(writes.length > 200, `only ${writes.length} routes write: a piece is missing here`);
  const silent = writes.filter((r) => {
    const own = r._openapi?.requestBody;
    const body = own === undefined ? byKey.get(r._openapi?.sameAs ?? "")?.requestBody : own;
    if (body === null) return false;
    const content = Object.values(body?.content ?? {});
    return !content.length || content.some((c) => vague(c.schema));
  }).map((r) => `${r.method} ${r.path}`);
  assertEquals(
    silent,
    [],
    "describe their body with describeBodies (core/openapi-body.ts), or null when they read none",
  );
});

/** What still answers without saying what: take a line out when it is described; do not add one. */
const UNANSWERED =
  /^\/(cache|crypto|billing|e2ee|metering|health|ready|metrics|version|scriptlog|queue|ratelimit|runner|field-encryption|compliance|events|segments|gdpr|sframe|shell|timeseries|iot|cdn|admin|mcp|graphql|vectordb|ai|agents|workflows|workflow-hooks|\.well-known|t\/:tenantId\/mcp|zen\/(logs|cells|features|metadata|timeline|cloud-code|cdn|channels|csv|agents|automation|search))(\/|\.|$)/;

Deno.test("openapi: every route says what it answers, but the ones known not to", () => {
  const byKey = new Map(routes.map((r) => [`${r.method} ${r.path}`, r._openapi]));
  const silent = routes.filter((r) => {
    if (r._openapi?.responses) return false; // the ones of a WebSocket
    const own = r._openapi?.answers ?? byKey.get(r._openapi?.sameAs ?? "")?.answers;
    return !own || !Object.keys(own).length ||
      Object.values(own).some((a) => Object.values(a.content ?? {}).some((c) => vague(c.schema)));
  }).map((r) => `${r.method} ${r.path}`);
  assertEquals(
    silent.filter((k) => !UNANSWERED.test(k.split(" ")[1])),
    ["GET /login"], // always an error: a password does not travel in a URL
    "describe their answers with describeAnswers (core/openapi-body.ts)",
  );
});

Deno.test("openapi: answers by status, without content, and none invented", () => {
  const [made, gone] = describeAnswers([{ method: "POST", path: "/a" }, {
    method: "DELETE",
    path: "/a",
  }], {
    "POST /a": { 201: object({ id: "string!", note: "string?" }) },
    "DELETE /a": null,
  }) as Route[];
  assertEquals(made._openapi?.answers, {
    "201": {
      description: "Created",
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: { id: { type: "string" }, note: { type: ["string", "null"] } },
            required: ["id"],
          },
        },
      },
    },
  });
  assertEquals(gone._openapi?.answers, { "204": { description: "No Content" } });
  const spec = generateOpenApiSchema(engine) as {
    paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
  };
  const codes = (path: string, method: string) =>
    Object.keys(spec.paths[path][method].responses).filter((c) => c.startsWith("2"));
  assertEquals(codes("/t/{tenantId}/members", "post"), ["201", "202"]);
  assertEquals(codes("/admin/tenants", "post"), ["201"]);
  assertEquals(codes("/health", "get"), ["2XX"]);
});

Deno.test("openapi: a route run under another path has that route's body", () => {
  const spec = generateOpenApiSchema(engine) as {
    paths: Record<string, Record<string, { requestBody?: unknown; "x-zenith-no-body"?: true }>>;
  };
  const body = spec.paths["/tenants"].post.requestBody;
  assertEquals(spec.paths["/admin/tenants"].post.requestBody, body);
  assertEquals((body as { required?: boolean }).required, true);
  // Reading no body is said, not left out like a body nobody described.
  assertEquals("requestBody" in spec.paths["/logout"].post, false);
  assertEquals(spec.paths["/logout"].post["x-zenith-no-body"], true);
});

Deno.test("openapi body: the schema of the rules pickFields checks", () => {
  const rules: FieldRules = {
    title: { type: "string", max: 5 },
    note: { type: "string", nullable: true },
    size: { type: "number", integer: true, min: 1 },
    kind: { type: "enum", values: ["a", "b"] },
  };
  assertEquals(ruled(rules, ["title"], { parentId: "string!" }), {
    type: "object",
    additionalProperties: false,
    properties: {
      title: { type: "string", maxLength: 5 },
      note: { type: ["string", "null"], maxLength: 1000 },
      size: { type: "integer", minimum: 1 },
      kind: { type: "string", enum: ["a", "b"] },
      parentId: { type: "string" },
    },
    required: ["parentId", "title"],
  });
  // What the document calls required and closed is what the check refuses.
  assertThrows(() => pickFields({ note: null }, rules, ["title"]));
  assertThrows(() => pickFields({ title: "x", other: 1 }, rules, ["title"]));
});

Deno.test("openapi body: a mistake in a description is an error, not a silent gap", () => {
  const make = () => [{ method: "POST", path: "/a" }];
  assertThrows(() => describeBodies(make(), { "POST /b": null }), Error, "no route POST /b");
  assertThrows(() => describeAnswers(make(), { "GET /a": null }), Error, "no route GET /a");
  assertThrows(() => object({ a: "strin!" }), Error, "not a field");
});
