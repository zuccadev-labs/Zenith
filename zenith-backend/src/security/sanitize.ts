/**
 * @module @zenith/security/sanitize
 *
 * Lo que sale de Zenith hacia un tercero (webhooks, Cloud Code Hooks) nunca lleva credenciales:
 * `sanitizePayload` quita, en cualquier nivel, los campos de sesión, contraseña, authData y hashes de
 * los objetos Parse. Parse Server los reenvía tal cual (y además las cabeceras del cliente); Zenith no.
 */
import { encodeBase64 } from "@std/encoding/base64";

/** Campos que nunca salen hacia un tercero, en cualquier nivel: credenciales y secretos de objetos Parse. */
const SENSITIVE_KEYS = new Set([
  "sessionToken",
  "password",
  "_hashed_password",
  "authData",
  "_auth_data",
  "tokenHash",
  "cookieHash",
  "cookiePrevHash",
  "keyHash",
  "hash",
  "secret",
  "secrets",
  "_perishable_token",
  "_email_verify_token",
]);

/** Whether {@link sanitizePayload} removes `key`: a credential field of the Parse objects. */
export const isSensitiveKey = (key: string): boolean => SENSITIVE_KEYS.has(key);

/** Copia de `data` sin los campos sensibles (objetos y listas anidados incluidos). */
export function sanitizePayload(data: unknown, depth = 0): unknown {
  if (depth > 20 || data === null || typeof data !== "object") return data;
  if (Array.isArray(data)) return data.map((v) => sanitizePayload(v, depth + 1));
  // The file of a multipart call to a function: as Parse writes bytes, not one property per byte.
  if (data instanceof Uint8Array) return { __type: "Bytes", base64: encodeBase64(data) };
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
  "accesskey",
  "authdata",
  "authorization",
  "cookie",
  "privatekey",
  "privkey",
  "credential",
  "bearer",
  "jwt",
  "mnemonic",
  "connectionstring",
  "mfa",
];

/** Keys redacted when one of their words is this: `otp`, `otpCode` and `user_otp`, not `footprint`. */
const REDACT_WORDS = ["otp", "totp"];
const wordsOf = (k: string) =>
  k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").toLowerCase()
    .split(/[^a-z]+/);

/** Keys redacted only when they are exactly one of these (`pass` alone, not `passenger`). */
const REDACT_EXACT = [
  "codeverifier",
  "otpcode",
  "totpcode",
  // The device authorization flow's codes (RFC 8628): `device_code`, `user_code`.
  "devicecode",
  "usercode",
  "pwd",
  "pass",
  "auth",
  "dsn",
  "seed",
  "pin",
  "cvv",
  "cvc",
  "cardnumber",
  "iban",
  "ssn",
];

/** `code` is an OAuth or verification code when it is text; a number under `code` is an error code and stays. */
const REDACT_WHEN_STRING = ["code"];

/** What a redacted value is replaced with. */
export const REDACTED = "[redacted]";

/** The built-in list, for the documentation and for tests. */
export const DEFAULT_REDACTED_PARAMS: {
  containing: readonly string[];
  words: readonly string[];
  exact: readonly string[];
  exactWhenString: readonly string[];
} = {
  containing: REDACT_CONTAINING,
  words: REDACT_WORDS,
  exact: REDACT_EXACT,
  exactWhenString: REDACT_WHEN_STRING,
};

const norm = (k: string) => k.toLowerCase().replace(/[-_]/g, "");

/**
 * Whether the value under `key` is redacted, by the built-in list or by `extra` (exact names, normalized). `value`,
 * when given, lets `code` through when it is not text (a Parse error code).
 */
export function isRedactedKey(
  key: string,
  extra: readonly string[] = [],
  value?: unknown,
): boolean {
  const k = norm(key);
  if (REDACT_CONTAINING.some((f) => k.includes(f)) || REDACT_EXACT.includes(k)) return true;
  if (wordsOf(key).some((w) => REDACT_WORDS.includes(w))) return true;
  if (extra.some((e) => norm(e) === k)) return true;
  return REDACT_WHEN_STRING.includes(k) && (arguments.length < 3 || typeof value === "string");
}

/** Most nodes one call visits; past it the rest is `[truncated]` (a log line never costs more than this). */
const MAX_NODES = 5_000;

const isPlain = (v: object) => {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/**
 * A copy of `value` fit for a log or a record: every sensitive key (the built-in list plus `extra`, a function's
 * `redact`), at any depth, has its value replaced by `[redacted]`. The original is never modified.
 *
 * - Plain objects and arrays are copied; an `Error` becomes `{ name, message, stack }` plus its own fields (`code`
 *   kept when it is a number), redacted.
 * - Other objects (Date, Map, Set, class instances, buffers) pass unchanged: they are not walked.
 * - A cycle shows as `[circular]`, an object seen before as `[repeated]`, and past 5000 nodes the rest is
 *   `[truncated]`: a call costs at most that, whatever it is given.
 */
export function redactParams(value: unknown, extra: readonly string[] = []): unknown {
  const seen = new WeakSet<object>();
  const path = new Set<object>();
  let nodes = 0;
  const walk = (v: unknown, depth: number): unknown => {
    if (v === null || typeof v !== "object") return v;
    if (++nodes > MAX_NODES || depth > 20) return "[truncated]";
    if (path.has(v)) return "[circular]";
    const isError = v instanceof Error;
    if (!isError && !Array.isArray(v) && !isPlain(v)) return v;
    if (seen.has(v)) return "[repeated]";
    seen.add(v);
    path.add(v);
    try {
      if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
      const out: Record<string, unknown> = {};
      if (isError) {
        out.name = v.name;
        out.message = v.message;
        if (v.stack) out.stack = v.stack;
      }
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        out[k] = isRedactedKey(k, extra, x) ? REDACTED : walk(x, depth + 1);
      }
      return out;
    } finally {
      path.delete(v);
    }
  };
  return walk(value, 0);
}

/**
 * The text values of `params` under sensitive keys (at least 4 characters), to blank out of free text that may
 * repeat them: a job's `message()`, an error message, a string passed to `request.log`.
 */
export function sensitiveValues(params: unknown, extra: readonly string[] = []): string[] {
  const found = new Set<string>();
  const seen = new WeakSet<object>();
  let nodes = 0;
  const walk = (v: unknown, sensitive: boolean, depth: number) => {
    if (typeof v === "string") {
      if (sensitive && v.length >= 4) found.add(v);
      return;
    }
    if (v === null || typeof v !== "object" || depth > 20 || ++nodes > MAX_NODES) return;
    if (seen.has(v) || (!Array.isArray(v) && !isPlain(v))) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const x of v) walk(x, sensitive, depth + 1);
      return;
    }
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      walk(x, sensitive || isRedactedKey(k, extra, x), depth + 1);
    }
  };
  walk(params, false, 0);
  // Longest first, so a value that contains another is blanked whole.
  return [...found].sort((a, b) => b.length - a.length);
}

/** `text` with every one of `values` replaced by `[redacted]`. */
export function scrubText(text: string, values: readonly string[]): string {
  let out = text;
  for (const v of values) if (out.includes(v)) out = out.split(v).join(REDACTED);
  return out;
}
