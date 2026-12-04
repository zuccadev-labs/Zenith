/**
 * Helpers to read a caught value without assuming it is an Error.
 * `catch` binds `unknown`; these narrow it the same way `err.message` and
 * `err.code` read it on an Error or a ZenithError.
 */

function field(err: unknown, key: "message" | "code"): unknown {
  if (typeof err !== "object" || err === null || !(key in err)) return undefined;
  return (err as Record<string, unknown>)[key];
}

/** The `message` of a caught value, or undefined when it has none. */
export function errorMessage(err: unknown): string | undefined {
  const message = field(err, "message");
  return typeof message === "string" ? message : undefined;
}

/** The `code` of a caught value (ZenithError carries one), or undefined. */
export function errorCode(err: unknown): number | string | undefined {
  const code = field(err, "code");
  return typeof code === "number" || typeof code === "string" ? code : undefined;
}
