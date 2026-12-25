/**
 * @module @zenith/traits/observability/log-redaction
 *
 * What a log entry loses before it is kept: values under a sensitive name (security/sanitize.ts), the server's own
 * secrets wherever they appear, and text with the shape of a credential.
 */
import { isRedactedKey, REDACTED, redactParams, scrubText } from "../../security/sanitize.ts";

/** Longest message, and longest JSON of its arguments, one entry keeps. */
export const MAX_LOG_TEXT = 8_000;

const SHAPES: readonly [RegExp, string][] = [
  // Credentials of a URL: scheme://user:password@host.
  [/(\b[a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@"']{1,512}@/gi, `$1${REDACTED}@`],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`],
  // A JWT, and a session token as Parse and Zenith write it.
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, REDACTED],
  [/\br:[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, REDACTED],
];
/** `name=value`, `name: value` and `"name":"value"`; the name decides. */
const PAIR =
  /(["']?)([A-Za-z][A-Za-z0-9_-]{1,40})\1(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&"'(){}\[\]]+)/g;

/** `text` without credentials; `known`: values that are secret whatever surrounds them. */
export function redactLogText(text: string, known: readonly string[] = []): string {
  let out = scrubText(text, known);
  for (const [shape, by] of SHAPES) out = out.replace(shape, by);
  return out.replace(
    PAIR,
    (all, quote, name, sep, value) =>
      isRedactedKey(name) && name.toLowerCase() !== "code" &&
        !/^\[|^(true|false|null|undefined|\d{1,6})$/.test(value)
        ? `${quote}${name}${quote}${sep}${REDACTED}`
        : all,
  );
}

/** `text` redacted and cut. Only what may be kept is looked at, so a huge line costs no more than a long one. */
const kept = (text: string, known: readonly string[]): string => {
  const clean = redactLogText(text.slice(0, MAX_LOG_TEXT + 1_000), known);
  return text.length > MAX_LOG_TEXT ? `${clean.slice(0, MAX_LOG_TEXT)}…` : clean;
};

/** A log argument as it may be kept: JSON-safe, redacted by name and in every text, and bounded. */
export function redactLogValue(value: unknown, known: readonly string[] = []): unknown {
  if (typeof value === "string") return kept(value, known);
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  let json: string | undefined;
  try {
    json = JSON.stringify(redactParams(value));
  } catch { /* not JSON: its text below */ }
  if (json === undefined) return kept(String(value), known);
  if (json.length > MAX_LOG_TEXT) return kept(json, known);
  const walk = (v: unknown): unknown =>
    typeof v === "string"
      ? redactLogText(v, known)
      : Array.isArray(v)
      ? v.map(walk)
      : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
      : v;
  return walk(JSON.parse(json));
}

/** The secret values of this process: those of the environment under a sensitive name, and `extra`. */
export function processSecrets(extra: readonly (string | undefined)[] = []): string[] {
  const found = new Set(extra.filter((v): v is string => typeof v === "string" && v.length >= 8));
  try {
    for (const [name, value] of Object.entries(Deno.env.toObject())) {
      if (value.length >= 8 && isRedactedKey(name)) found.add(value);
    }
  } catch {
    /* no permission to read the environment: nothing of it can be logged by accident either */
  }
  return [...found].sort((a, b) => b.length - a.length);
}
