/**
 * @module @zenith/core/openapi-body
 *
 * The request bodies and the answers of the routes, for the OpenAPI document. {@linkcode describeBodies} and
 * {@linkcode describeAnswers} are called next to the routes they describe. A route that reads a body has an entry in
 * the first, and one that reads none has `null`; a unit test fails when a POST, PUT or PATCH route has neither. A
 * route that checks its body with `pickFields` (fields.ts) takes its schema from the same rules with
 * {@linkcode ruled}, so the document and the check cannot differ.
 */
import type { FieldRule, FieldRules } from "./fields.ts";
import type { OpenApiSchema, RouteOpenApiMeta } from "./openapi-generator.ts";

/**
 * A field: a type name with `?` when it may be null, `!` when it is required and a description after a space
 * (`"string?! El correo"`), or a JSON Schema. Types: `string`, `integer`, `number`, `boolean`, `object`, `array`,
 * `date`, `any`, and a list of them (`string[]`).
 */
export type BodyField = string | OpenApiSchema;
type Fields = Record<string, BodyField>;

const TYPES: Record<string, OpenApiSchema> = {
  string: { type: "string" },
  integer: { type: "integer" },
  number: { type: "number" },
  boolean: { type: "boolean" },
  object: { type: "object" },
  array: { type: "array", items: {} },
  date: { type: "string", format: "date-time" },
  any: {},
};

function fieldOf(field: BodyField): { schema: OpenApiSchema; required: boolean } {
  if (typeof field !== "string") return { schema: field, required: false };
  const m = /^([a-z]+)(\[\])?(\?)?(!)?(?: (.+))?$/s.exec(field);
  if (!m || !Object.hasOwn(TYPES, m[1])) throw new Error(`openapi-body: ${field}: not a field.`);
  const one = { ...TYPES[m[1]] };
  const schema: OpenApiSchema = m[2] ? { type: "array", items: one } : one;
  return {
    schema: { ...nullable(schema, !!m[3]), ...(m[5] ? { description: m[5] } : {}) },
    required: !!m[4],
  };
}

/** An object with these fields. `extra` adds what the schema of an object may carry besides them. */
export function object(fields: Fields, extra: OpenApiSchema = {}): OpenApiSchema {
  const entries = Object.entries(fields).map(([k, f]) => [k, fieldOf(f)] as const);
  const required = [
    ...entries.filter(([, f]) => f.required).map(([k]) => k),
    ...(extra.required ?? []),
  ];
  return {
    type: "object",
    properties: Object.fromEntries(entries.map(([k, f]) => [k, f.schema])),
    ...extra,
    ...(required.length ? { required } : {}),
  };
}

/** One of these values. */
export const oneOf = (values: readonly string[], description?: string): OpenApiSchema => ({
  type: "string",
  enum: [...values],
  ...(description ? { description } : {}),
});

/** A list of these. */
export const listOf = (items: OpenApiSchema, description?: string): OpenApiSchema => ({
  type: "array",
  items,
  ...(description ? { description } : {}),
});

/** An object whose fields the caller chooses: a record, the input of a function. */
export const free = (description: string, fields: Fields = {}): OpenApiSchema =>
  object(fields, { additionalProperties: true, description });

/** An object whose keys are names or ids, and every value one of these. */
export const mapOf = (value: OpenApiSchema, description: string): OpenApiSchema => ({
  type: "object",
  additionalProperties: value,
  description,
});

const nullable = (s: OpenApiSchema, yes?: boolean): OpenApiSchema =>
  yes ? { ...s, type: [s.type as "string", "null"] } : s;

/** What `pickFields` accepts for a rule. */
function ruleSchema(rule: FieldRule): OpenApiSchema {
  switch (rule.type) {
    case "string":
      return nullable({ type: "string", maxLength: rule.max ?? 1000 }, rule.nullable);
    case "enum":
      return oneOf(rule.values);
    case "boolean":
      return { type: "boolean" };
    case "number":
      return nullable({
        type: rule.integer ? "integer" : "number",
        ...(rule.min !== undefined ? { minimum: rule.min } : {}),
        ...(rule.max !== undefined ? { maximum: rule.max } : {}),
      }, rule.nullable);
    case "date":
      return nullable({ type: "string", format: "date-time" }, rule.nullable);
    case "json":
      return { description: "JSON" };
    case "strings":
      return {
        type: "array",
        maxItems: rule.max ?? 50,
        items: { type: "string", maxLength: rule.maxLength ?? 100 },
      };
  }
}

/** The object `pickFields(body, rules, required)` accepts, plus the fields the handler takes out before (`more`). */
export function ruled(
  rules: FieldRules,
  required: readonly string[] = [],
  more: Fields = {},
): OpenApiSchema {
  const schema = object(more, { additionalProperties: false, required: [...required] });
  return {
    ...schema,
    properties: {
      ...Object.fromEntries(Object.entries(rules).map(([k, r]) => [k, ruleSchema(r)])),
      ...schema.properties,
    },
  };
}

/** The fields of a class as an engine class declares them; `required: false` for a body that changes only some. */
export function classFields(
  fields: Record<string, { type: string; required?: boolean; targetClass?: string }>,
  required = true,
): Record<string, BodyField> {
  const kinds: Record<string, string> = { Pointer: "object", Relation: "object", File: "object" };
  return Object.fromEntries(
    Object.entries(fields).map(([k, f]) => [
      k,
      `${kinds[f.type] ?? f.type.toLowerCase()}${required && f.required ? "!" : ""}` +
      (f.targetClass ? ` Un puntero a ${f.targetClass}` : ""),
    ]),
  );
}

/**
 * An object of an engine class as a route answers it: the fields the class declares, that may be absent or null, and
 * the ones every object has. It may carry more, as any object of a class.
 */
export function stored(
  fields: Record<string, string | { type: string; targetClass?: string }>,
  more: Fields = {},
): OpenApiSchema {
  const kinds: Record<string, string> = { Pointer: "object", Relation: "object", File: "object" };
  return object({
    objectId: "string!",
    ...Object.fromEntries(
      Object.entries(fields).map(([k, f]) => {
        const { type, targetClass } = typeof f === "string" ? { type: f, targetClass: "" } : f;
        return [
          k,
          `${kinds[type] ?? type.toLowerCase()}?` +
          (targetClass ? ` Un puntero a ${targetClass}` : ""),
        ];
      }),
    ),
    createdAt: "date",
    updatedAt: "date",
    ACL: "object",
    ...more,
  }, { additionalProperties: true });
}

/** A file sent as `multipart/form-data`, in `file`. */
export const fileForm = () => ({
  required: true,
  content: {
    "multipart/form-data": {
      schema: object({ file: { type: "string", format: "binary" } }, { required: ["file"] }),
    },
  },
});

/** A body: the schema of its JSON, or its content by media type. `null`: the route reads none. */
export type RouteBody =
  | OpenApiSchema
  | { content: Record<string, { schema: OpenApiSchema }>; required?: boolean }
  | null;

type Route = { method: string; path: string; _openapi?: RouteOpenApiMeta };

/** The `requestBody` of a schema: required when one of its fields is. */
export function jsonBody(schema: OpenApiSchema): NonNullable<RouteOpenApiMeta["requestBody"]> {
  return {
    ...(schema.required?.length ? { required: true } : {}),
    content: { "application/json": { schema } },
  };
}

/**
 * Gives each route its body, by `"METHOD /path"`, and returns the routes. It throws for an entry without a route:
 * a renamed path would otherwise lose its body in silence.
 */
export function describeBodies<R extends { method: string; path: string }>(
  routes: R[],
  bodies: Record<string, RouteBody>,
): R[] {
  for (const [key, body] of Object.entries(bodies)) {
    const route = routes.find((r) => `${r.method} ${r.path}` === key) as Route | undefined;
    if (!route) throw new Error(`openapi-body: no route ${key}.`);
    route._openapi = {
      ...route._openapi,
      requestBody: body === null || "content" in body ? body : jsonBody(body),
    };
  }
  return routes;
}

/** An answer by media type, for what is not JSON. */
export const content = (type: string, schema: OpenApiSchema = { type: "string" }) => ({
  content: { [type]: { schema } },
});

/** `{}`, as Parse answers when there is nothing to say. */
export const empty: OpenApiSchema = object({}, { description: "Vacío" });

/** `{ results: [...] }`, as every list answers. */
export const results = (item: OpenApiSchema, more: Fields = {}): OpenApiSchema =>
  object({ results: listOf(item), ...more }, { required: ["results"] });

type Answer = OpenApiSchema | { content: Record<string, { schema: OpenApiSchema }> } | null;

/** A date in Parse's form: `{"__type": "Date", "iso": …}`. */
export const parseDate: OpenApiSchema = object({ __type: "string!", iso: "date!" });

/**
 * What a route answers when it works: the schema of its 200, or each status with its own (`{ 201: thing }`); `null`
 * is an answer without content. Its errors are the engine's, the same in every route; one whose body is the route's
 * own (a readiness report with 503) is declared here with its status.
 */
export type RouteAnswer = Answer | { [status: number]: Answer };

const ANSWER_NAMES: Record<string, string> = {
  "200": "OK",
  "201": "Created",
  "202": "Accepted",
  "204": "No Content",
  "206": "Partial Content",
  "304": "Not Modified",
  "403": "Forbidden",
  "405": "Method Not Allowed",
  "500": "Internal Server Error",
  "503": "Service Unavailable",
};

/** The error of a route that never works: it is there to say why not. */
export const refused: OpenApiSchema = { $ref: "#/components/schemas/ZenithError" };

/** Gives each route its answers, by `"METHOD /path"`, as {@linkcode describeBodies} does with the bodies. */
export function describeAnswers<R extends { method: string; path: string }>(
  routes: R[],
  answers: Record<string, RouteAnswer>,
): R[] {
  for (const [key, answer] of Object.entries(answers)) {
    const route = routes.find((r) => `${r.method} ${r.path}` === key) as Route | undefined;
    if (!route) throw new Error(`openapi-body: no route ${key}.`);
    const byStatus = answer === null
      ? { 204: null }
      : Object.keys(answer).every((k) => /^\d{3}$/.test(k))
      ? answer as Record<string, Answer>
      : { 200: answer as Answer };
    route._openapi = {
      ...route._openapi,
      answers: Object.fromEntries(
        Object.entries(byStatus).map(([status, a]) => [status, {
          description: ANSWER_NAMES[status] ?? "OK",
          ...(a === null
            ? {}
            : "content" in a
            ? { content: a.content as Record<string, { schema: OpenApiSchema }> }
            : { content: { "application/json": { schema: a as OpenApiSchema } } }),
        }]),
      ),
    };
  }
  return routes;
}
