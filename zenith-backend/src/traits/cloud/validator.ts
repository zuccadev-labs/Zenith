/**
 * Cloud Code validators (Parse Server's `Parse.Cloud.define(name, fn, validator)`), for functions and triggers.
 *
 * Before this module, `CloudValidator` existed and the OpenAPI said it ran, but nothing applied it: a
 * `beforeSave("X", fn, { requireUser: true })` protected nothing.
 *
 * Semantics (Parse Server's `builtInTriggerValidator`):
 * - With the master key nothing is checked, unless `validateMasterKey: true`. With `skipWithMasterKey` the
 *   trigger itself does not run either (registry-triggers.ts); on a function it changes nothing, as in Parse.
 * - `requireMaster`, `requireUser`, `requireAnyUserRoles`, `requireAllUserRoles` (lists, or functions that give one)
 *   and `requireUserKeys` (a list of fields of the caller's `_User`, or rules per field).
 * - `fields`: on a function, its params; on a trigger, the object. A list of required names, or per name `required`,
 *   `type` (a name or a constructor), `default`, `options` (a list, one value or a predicate), `constant` (the
 *   original value is kept, as Parse does) and `error`.
 * - A function as the validator gets the request and refuses by throwing; it runs with the master key too.
 * - A failure throws code 142 (VALIDATION_ERROR) with "Validation failed. …".
 *
 * Who may call a function at all (`functionAccess`) is Zenith's (ADR-013): without a validator that opens it, a
 * function is master-only.
 */
import type {
  CloudFieldRule,
  CloudFunctionRequest,
  CloudRateLimit,
  CloudTriggerRequest,
  CloudValidator,
  CloudValidatorFunction,
} from "../../core/cloud.ts";
import type { RouteAccess } from "../../core/route-collection.ts";
import { sha256Hex } from "../../core/crypto.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";

/** Parse Server's VALIDATION_ERROR. */
export const VALIDATION_ERROR = 142;

/** A validator refusal: a ZenithError, so the server answers 400 with code 142 like Parse Server. */
export class CloudValidationError extends ZenithError {
  constructor(detail: string) {
    super(ZenithErrorCode.VALIDATION_ERROR, `Validation failed. ${detail}`, 400);
    this.name = "CloudValidationError";
  }
}

/**
 * What a client sees when a trigger throws (Parse Server): a ZenithError keeps its code; anything else
 * (`throw new Error("title is required")`, or a string) becomes 142 with its message. Before, it was a 500 and the
 * developer's message was lost.
 */
export function triggerFailure(e: unknown): ZenithError {
  if (e instanceof ZenithError) return e;
  const message = typeof e === "string" ? e : (e as Error)?.message || "Cloud trigger failed.";
  return new ZenithError(ZenithErrorCode.VALIDATION_ERROR, message, 400);
}

const KNOWN_KEYS = new Set([
  "requireUser",
  "requireMaster",
  "public",
  "validateMasterKey",
  "skipWithMasterKey",
  "requireAnyUserRoles",
  "requireAllUserRoles",
  "requireUserKeys",
  "validate",
  "rateLimit",
  "timeoutMs",
  "mcp",
  "redact",
  "fields",
]);
const KNOWN_RULES = new Set(["required", "type", "default", "constant", "options", "error"]);
const KNOWN_LIMITS = new Set([
  "requestCount",
  "requestTimeWindow",
  "errorResponseMessage",
  "includeMasterKey",
  "zone",
]);
const ZONES = new Set(["ip", "user", "session", "global"]);
const warned = new Set<string>();

/** A limit that cannot work stops the start: left out in silence, the function would run without one. */
function checkLimit(name: string, limit: CloudRateLimit): void {
  const whole = (n: unknown) => Number.isSafeInteger(n) && (n as number) > 0;
  if (!whole(limit?.requestCount) || !whole(limit.requestTimeWindow)) {
    throw new TypeError(
      `rateLimit of ${name}: requestCount and requestTimeWindow (ms) are whole numbers above 0.`,
    );
  }
  if (limit.zone !== undefined && !ZONES.has(limit.zone)) {
    throw new TypeError(`rateLimit of ${name}: zone is one of ${[...ZONES].join(", ")}.`);
  }
}

/**
 * A validator as it was registered for `name`, in one shape: a function becomes `{ validate }`. What nothing here
 * applies (a typo, a `timeoutMs` on a trigger, a `rateLimit` on one that cannot refuse a request of a class) is said once
 * in the log. Parse Server throws; here an app that already runs with such a key would no longer start.
 */
export function asValidator(
  name: string,
  v?: CloudValidator | CloudValidatorFunction,
  kind: "function" | "limited" | "trigger" = "trigger",
): CloudValidator | undefined {
  if (!v) return undefined;
  if (typeof v === "function") return { validate: v };
  const unknown = Object.keys(v).filter((k) =>
    !KNOWN_KEYS.has(k) || (k === "rateLimit" && kind === "trigger") ||
    (k === "timeoutMs" && kind !== "function")
  );
  if (v.rateLimit !== undefined && kind !== "trigger") {
    checkLimit(name, v.rateLimit);
    for (const k of Object.keys(v.rateLimit)) {
      if (!KNOWN_LIMITS.has(k)) unknown.push(`rateLimit.${k}`);
    }
  }
  if (
    v.timeoutMs !== undefined && kind === "function" &&
    !(Number.isSafeInteger(v.timeoutMs) && v.timeoutMs > 0 && v.timeoutMs <= 3_600_000)
  ) {
    throw new TypeError(
      `timeoutMs of ${name}: whole milliseconds above 0, 3600000 (one hour) at most.`,
    );
  }
  for (const part of ["fields", "requireUserKeys"] as const) {
    if (!v[part] || Array.isArray(v[part])) continue;
    for (const [field, rule] of Object.entries(v[part])) {
      if (!rule || typeof rule !== "object") continue;
      for (const k of Object.keys(rule)) {
        if (!KNOWN_RULES.has(k)) unknown.push(`${part}.${field}.${k}`);
      }
    }
  }
  for (const key of unknown) {
    if (warned.has(`${name}:${key}`)) continue;
    warned.add(`${name}:${key}`);
    console.warn(
      `[Cloud] The validator of ${name} has ${key}, which Zenith does not know: it is NOT applied.`,
    );
  }
  return v;
}

const isList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0;

/**
 * Who may call a function: `master` by default (fail closed); `user` with `requireUser` or a role requirement;
 * `public` only when the validator says `public: true`. A validator with only `fields` keeps the function
 * master-only: opening it is a decision, not a side effect. So do `requireUserKeys`, roles given by a function and a
 * validator that is a function: add `requireUser` (or `public`).
 */
export function functionAccess(v?: CloudValidator): RouteAccess {
  if (!v || v.requireMaster) return "master";
  if (v.requireUser || isList(v.requireAnyUserRoles) || isList(v.requireAllUserRoles)) {
    return "user";
  }
  return v.public ? "public" : "master";
}

/** The caller as validators see it. `apiKey`: the request came with an API key and no user. */
export interface ValidatedCaller {
  master: boolean;
  user?: { objectId: string; roles?: readonly string[] };
  apiKey?: boolean;
  /** The caller's `_User` as stored, for `requireUserKeys`. */
  profile?: () => Promise<Record<string, unknown> | null>;
  /** Counts this call in the `rateLimit` of the function or trigger, and throws past it. */
  count?: (limit: CloudRateLimit) => Promise<void>;
}

/** What `rateLimit` counts with: the `ratelimit` trait of the app. */
export interface CallLimiter {
  limit(key: string, max: number, windowMs: number): Promise<{ allowed: boolean }>;
}

/** Counts a call of `name` (`fn:<function>`, `trigger:<trigger>`) for its caller, and throws 155 past `limit`. */
export async function countCall(
  limiter: CallLimiter | undefined,
  name: string,
  limit: CloudRateLimit,
  caller: { ip?: string; userId?: string; sessionToken?: unknown },
): Promise<void> {
  const { zone = "ip" } = limit, { ip, userId, sessionToken } = caller;
  const who = zone === "global"
    ? "all"
    : zone === "user" && userId
    ? `user:${userId}`
    : zone === "session" && sessionToken
    ? `session:${await sha256Hex(String(sessionToken))}`
    : `ip:${ip ?? "unknown"}`;
  if (!limiter?.limit) throw ZenithErrors.internal("rate limiter unavailable");
  const { allowed } = await limiter.limit(
    `${name}:${who}`,
    limit.requestCount,
    limit.requestTimeWindow,
  );
  if (!allowed) throw ZenithErrors.rateLimited(limit.errorResponseMessage);
}

const typeOf = (v: unknown) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);

/** An ISO 8601 date with its time: how the Zenith SDK sends a JavaScript `Date`. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const isDate = (v: unknown) =>
  v instanceof Date || (v as { __type?: unknown })?.__type === "Date" ||
  (typeof v === "string" && ISO_DATE.test(v) && !Number.isNaN(Date.parse(v)));

/** A rule's `type`: Parse gives a constructor (`String`), Zenith also takes its name. */
const typeName = (t: string | { name: string }) =>
  (typeof t === "string" ? t : t.name).toLowerCase();

/** `options`: one of the listed values, the only value, or a predicate that throws or answers false to refuse. */
async function checkOptions(key: string, rule: CloudFieldRule, value: unknown): Promise<void> {
  const { options } = rule;
  if (typeof options !== "function") {
    const list: unknown[] = Array.isArray(options) ? options : [options];
    if (list.includes(value)) return;
    throw new CloudValidationError(rule.error ?? `Invalid option for ${key}.`);
  }
  let ok: unknown;
  try {
    ok = await options(value);
  } catch (e) {
    throw new CloudValidationError(
      rule.error ?? (e as Error)?.message ?? (e ? String(e) : `Invalid option for ${key}.`),
    );
  }
  // As Parse: a predicate that returns nothing accepts.
  if (!ok && ok !== undefined && ok !== null) {
    throw new CloudValidationError(rule.error ?? `Invalid option for ${key}.`);
  }
}

const missing = (key: string, error?: string) =>
  new CloudValidationError(error ?? `Please specify data for ${key}.`);

/** The `fields` of a validator on `data`. `original`: on a trigger, the stored object, or `null` for a new one. */
async function checkFields(
  fields: NonNullable<CloudValidator["fields"]>,
  data: Record<string, unknown>,
  original?: Record<string, unknown> | null,
): Promise<void> {
  if (Array.isArray(fields)) {
    for (const key of fields) if ((data[key] ?? null) === null) throw missing(key);
    return;
  }
  for (const [key, opt] of Object.entries(fields)) {
    if (typeof opt === "string") {
      if ((data[opt] ?? null) === null) throw missing(opt);
      continue;
    }
    if (!opt || typeof opt !== "object") continue;
    if (opt.constant && original) {
      if (!Object.hasOwn(original, key)) delete data[key];
      else if (data[key] !== original[key]) data[key] = original[key];
    }
    if (
      opt.default !== undefined &&
      ((data[key] ?? null) === null || (opt.constant && original === null))
    ) {
      data[key] = typeof opt.default === "function"
        ? (opt.default as () => unknown)()
        : opt.default;
    }
    const value = data[key];
    if (value === undefined || value === null) {
      if (opt.required) throw missing(key, opt.error);
      continue;
    }
    if (opt.type) {
      const type = typeName(opt.type);
      if (type === "date" ? !isDate(value) : typeOf(value) !== type) {
        throw new CloudValidationError(opt.error ?? `Invalid type for ${key}. Expected: ${type}`);
      }
    }
    if (opt.options !== undefined) await checkOptions(key, opt, value);
  }
}

/** `requireUserKeys`: what the caller's own `_User` has to hold. */
async function checkUserKeys(
  keys: NonNullable<CloudValidator["requireUserKeys"]>,
  caller: ValidatedCaller,
): Promise<void> {
  const profile = caller.user && await caller.profile?.();
  if (!profile) throw new CloudValidationError("Please login to continue.");
  if (Array.isArray(keys)) {
    for (const key of keys) {
      if ((profile[key] ?? null) === null) {
        throw new CloudValidationError(`Please set data for ${key} on your account.`);
      }
    }
    return;
  }
  for (const [key, rule] of Object.entries(keys)) {
    // A user without the field does not have one of the options.
    if (rule?.options !== undefined) await checkOptions(key, rule, profile[key]);
  }
  await checkFields(keys, { ...profile });
}

/**
 * Checks `caller` and `data` against `v`. `data` is changed in place: defaults are set and, on a trigger (`original`:
 * the stored object, `null` for a new one), constant fields go back to their original value. `request` is what a
 * function validator gets. Throws CloudValidationError.
 */
export async function checkValidator(
  v: CloudValidator | undefined,
  caller: ValidatedCaller,
  data: Record<string, unknown>,
  original?: Record<string, unknown> | null,
  request?: unknown,
): Promise<void> {
  if (!v) return;
  if (!caller.master || v.validateMasterKey) await checkAccess(v, caller);
  // After the access, so that a refused caller learns nothing; before the params, so that guessing them counts.
  if (v.rateLimit && (!caller.master || v.rateLimit.includeMasterKey)) {
    await caller.count?.(v.rateLimit);
  }
  if (!caller.master || v.validateMasterKey) {
    if (v.requireUserKeys) await checkUserKeys(v.requireUserKeys, caller);
    if (v.fields) await checkFields(v.fields, data, original);
  }
  if (!v.validate) return;
  try {
    await v.validate(request as CloudFunctionRequest & CloudTriggerRequest);
  } catch (e) {
    throw triggerFailure(e ?? "Validation failed.");
  }
}

async function checkAccess(v: CloudValidator, caller: ValidatedCaller): Promise<void> {
  if (v.requireMaster && !caller.master) {
    throw new CloudValidationError("Master key is required to complete this request.");
  }
  if (
    (v.requireUser || v.requireAnyUserRoles || v.requireAllUserRoles || v.requireUserKeys) &&
    !caller.user
  ) {
    // An API key stands for a service, not a user: it passes `requireUser` (Zenith; Parse has no API keys) but
    // never a requirement on the roles or the profile of a user.
    if (
      !(caller.apiKey && v.requireUser && !v.requireAnyUserRoles && !v.requireAllUserRoles &&
        !v.requireUserKeys)
    ) {
      throw new CloudValidationError("Please login to continue.");
    }
  }
  const roles = new Set((caller.user?.roles ?? []).map(String));
  const listed = async (r: CloudValidator["requireAnyUserRoles"]) =>
    typeof r === "function" ? await r() : r;
  const any = await listed(v.requireAnyUserRoles);
  if (v.requireAnyUserRoles && !any?.some((r) => roles.has(r))) {
    throw new CloudValidationError("User does not match the required roles.");
  }
  const all = await listed(v.requireAllUserRoles);
  if (v.requireAllUserRoles && !all?.every((r) => roles.has(r))) {
    throw new CloudValidationError("User does not match all the required roles.");
  }
}
