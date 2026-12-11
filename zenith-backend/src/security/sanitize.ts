/**
 * @module @zenith/security/sanitize
 *
 * Lo que sale de Zenith hacia un tercero (webhooks, Cloud Code Hooks) nunca lleva credenciales:
 * `sanitizePayload` quita, en cualquier nivel, los campos de sesión, contraseña, authData y hashes de
 * los objetos Parse. Parse Server los reenvía tal cual (y además las cabeceras del cliente); Zenith no.
 */

/** Campos que nunca salen hacia un tercero, en cualquier nivel: credenciales y secretos de objetos Parse. */
const SENSITIVE_KEYS = new Set([
  "sessionToken",
  "password",
  "_hashed_password",
  "authData",
  "_auth_data",
  "tokenHash",
  "keyHash",
  "hash",
  "secret",
  "secrets",
  "_perishable_token",
  "_email_verify_token",
]);

/** Copia de `data` sin los campos sensibles (objetos y listas anidados incluidos). */
export function sanitizePayload(data: unknown, depth = 0): unknown {
  if (depth > 20 || data === null || typeof data !== "object") return data;
  if (Array.isArray(data)) return data.map((v) => sanitizePayload(v, depth + 1));
  return Object.fromEntries(
    Object.entries(data as Record<string, unknown>).filter(([k]) => !SENSITIVE_KEYS.has(k)).map((
      [k, v],
    ) => [k, sanitizePayload(v, depth + 1)]),
  );
}

// ─── Function params in logs and records ─────────────────────────────────────

/**
 * Params never written to a log or a record in clear, whatever function receives them: any key that contains one
 * of these (case, `_` and `-` ignored), so `newPassword`, `client_secret` and `X-Api-Key` are caught too.
 */
const REDACT_CONTAINING = [
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "authorization",
  "cookie",
  "privatekey",
  "credential",
  "sessiontoken",
];

/** Keys redacted only when they are exactly one of these (`code` alone, not `countryCode`). */
const REDACT_EXACT = [
  "code",
  "codeverifier",
  "otp",
  "pin",
  "cvv",
  "cvc",
  "cardnumber",
  "iban",
  "ssn",
];

/** What a redacted value is replaced with. */
export const REDACTED = "[redacted]";

/** The built-in list, for the documentation and for tests: the fragments and the exact names. */
export const DEFAULT_REDACTED_PARAMS: { containing: readonly string[]; exact: readonly string[] } =
  {
    containing: REDACT_CONTAINING,
    exact: REDACT_EXACT,
  };

const norm = (k: string) => k.toLowerCase().replace(/[-_]/g, "");

/** Whether the value under `key` is redacted, by the built-in list or by `extra` (exact names, normalized). */
export function isRedactedKey(key: string, extra: readonly string[] = []): boolean {
  const k = norm(key);
  return REDACT_CONTAINING.some((f) => k.includes(f)) || REDACT_EXACT.includes(k) ||
    extra.some((e) => norm(e) === k);
}

/**
 * A copy of `value` fit for a log or a record: every sensitive key (the built-in list plus `extra`, a function's
 * `redact`), at any depth, has its value replaced by `[redacted]`. Strings, numbers and other leaves pass unchanged;
 * the original is never modified.
 */
export function redactParams(value: unknown, extra: readonly string[] = [], depth = 0): unknown {
  if (value === null || typeof value !== "object") return value;
  if (depth > 20) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactParams(v, extra, depth + 1));
  if (value instanceof Date) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = isRedactedKey(k, extra) ? REDACTED : redactParams(v, extra, depth + 1);
  }
  return out;
}
