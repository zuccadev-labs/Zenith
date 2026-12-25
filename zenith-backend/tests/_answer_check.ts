/**
 * Whether a real answer is what the OpenAPI document says of its route. Only the part of JSON Schema that
 * core/openapi-body.ts writes. It is stricter than a client: a field the document does not name is a fault too,
 * unless the schema says it may carry more (`additionalProperties`).
 */
import type { OpenApiSchema } from "../src/core/openapi-generator.ts";

type Refs = Record<string, OpenApiSchema>;

const typeOf = (v: unknown): string =>
  v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v;

/** What does not match, each with its place; empty when all does. */
export function mismatches(
  schema: OpenApiSchema,
  value: unknown,
  refs: Refs = {},
  at = "$",
): string[] {
  if (schema.$ref) return mismatches(refs[schema.$ref.split("/").at(-1)!], value, refs, at);
  const options = schema.oneOf ?? schema.anyOf;
  if (options) {
    const tried = options.map((s) => mismatches(s, value, refs, at));
    return tried.some((t) => !t.length) ? [] : tried.map((t, i) => `option ${i}: ${t.join("; ")}`);
  }
  const is = typeOf(value);
  const types = schema.type === undefined ? [] : [schema.type].flat();
  if (types.length && !types.some((t) => t === is || (t === "number" && is === "integer"))) {
    return [`${at}: ${is}, not ${types.join(" or ")}`];
  }
  if (is === "null") return [];
  if (schema.enum && !schema.enum.includes(value)) {
    return [`${at}: ${JSON.stringify(value)} is not one of ${schema.enum.join(", ")}`];
  }
  if (schema.format === "date-time" && Number.isNaN(Date.parse(String(value)))) {
    return [`${at}: ${JSON.stringify(value)} is not a date`];
  }
  if (Array.isArray(value)) {
    return schema.items
      ? value.flatMap((v, i) => mismatches(schema.items!, v, refs, `${at}[${i}]`))
      : [];
  }
  if (is !== "object" || (!schema.properties && !schema.additionalProperties)) return [];
  const row = value as Record<string, unknown>;
  const more = schema.additionalProperties;
  return [
    ...(schema.required ?? []).filter((k) => !(k in row)).map((k) => `${at}.${k}: missing`),
    ...Object.entries(row).flatMap(([k, v]) => {
      const own = schema.properties?.[k];
      if (own) return mismatches(own, v, refs, `${at}.${k}`);
      if (more && typeof more === "object") return mismatches(more, v, refs, `${at}.${k}`);
      return more === true ? [] : [`${at}.${k}: not in the document`];
    }),
  ];
}
