/**
 * @module @zenith/core/fields
 *
 * Field allowlists for the business routes open to users. A route names the fields a client may write and
 * their types; anything else in the body is a 142 validation error (never stored silently), so a client cannot
 * set the server's own fields (`author`, `owner`, counters…) by sending them.
 */
import { ZenithErrors } from "./errors.ts";

export type FieldRule =
  | { type: "string"; max?: number; nullable?: boolean }
  | { type: "enum"; values: readonly string[] }
  | { type: "boolean" }
  | { type: "number"; min?: number; max?: number; integer?: boolean; nullable?: boolean }
  | { type: "date"; nullable?: boolean }
  | { type: "json"; maxBytes?: number }
  | { type: "strings"; max?: number; maxLength?: number };

export type FieldRules = Record<string, FieldRule>;

/** The body as a plain object, or 142. */
export function bodyObject(body: unknown): Record<string, any> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw ZenithErrors.validationFailed("The body must be a JSON object.");
  }
  return body as Record<string, any>;
}

/** Stored JSON: no `$` keys, no dotted keys (MongoDB operators and paths), bounded depth. */
function checkJson(name: string, v: unknown, depth = 0): void {
  if (depth > 32) throw ZenithErrors.validationFailed(`${name} is nested too deeply.`);
  if (Array.isArray(v)) {
    for (const x of v) checkJson(name, x, depth + 1);
  } else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      if (k.startsWith("$") || k.includes(".")) {
        throw ZenithErrors.validationFailed(`${name} has an invalid key: ${JSON.stringify(k)}.`);
      }
      checkJson(name, x, depth + 1);
    }
  }
}

function checkRule(name: string, v: unknown, rule: FieldRule): unknown {
  const bad = (what: string) => ZenithErrors.validationFailed(`${name} must be ${what}.`);
  switch (rule.type) {
    case "string": {
      if (v === null && rule.nullable) return null;
      const max = rule.max ?? 1000;
      if (typeof v !== "string" || v.length > max) {
        throw bad(`a string of at most ${max} characters`);
      }
      return v;
    }
    case "enum":
      if (typeof v !== "string" || !rule.values.includes(v)) {
        throw bad(`one of ${rule.values.join(", ")}`);
      }
      return v;
    case "boolean":
      if (typeof v !== "boolean") throw bad("a boolean");
      return v;
    case "number":
      if (v === null && rule.nullable) return null;
      if (
        typeof v !== "number" || !Number.isFinite(v) || (rule.integer && !Number.isInteger(v)) ||
        (rule.min !== undefined && v < rule.min) || (rule.max !== undefined && v > rule.max)
      ) throw bad("a number in range");
      return v;
    case "date":
      if (v === null && rule.nullable) return null;
      if (typeof v !== "string" || v.length > 64 || Number.isNaN(Date.parse(v))) {
        throw bad("an ISO date");
      }
      return new Date(v).toISOString();
    case "json": {
      checkJson(name, v);
      const max = rule.maxBytes ?? 256 * 1024;
      if (JSON.stringify(v ?? null).length > max) throw bad(`JSON of at most ${max} bytes`);
      return v;
    }
    case "strings": {
      const max = rule.max ?? 50;
      const len = rule.maxLength ?? 100;
      if (
        !Array.isArray(v) || v.length > max ||
        !v.every((x) => typeof x === "string" && x.length > 0 && x.length <= len)
      ) throw bad(`a list of at most ${max} strings`);
      return [...new Set(v)];
    }
  }
}

/**
 * The fields of `body` that `rules` allows, checked and normalised. A field not in `rules` is a 142 error; a
 * field set to `undefined` is skipped. `required` names fields that must be present.
 */
export function pickFields(
  body: unknown,
  rules: FieldRules,
  required: readonly string[] = [],
): Record<string, any> {
  const b = bodyObject(body);
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(b)) {
    if (v === undefined) continue;
    const rule = Object.hasOwn(rules, k) ? rules[k] : undefined;
    if (!rule) throw ZenithErrors.validationFailed(`Field ${JSON.stringify(k)} cannot be set.`);
    out[k] = checkRule(k, v, rule);
  }
  for (const k of required) {
    if (out[k] === undefined || out[k] === "") {
      throw ZenithErrors.validationFailed(`${k} is required.`);
    }
  }
  return out;
}
