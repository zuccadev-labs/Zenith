/**
 * Runs the triggers registered with `Zen.Cloud.*` (the global registry of core/cloud.ts), with their validators.
 *
 * The registry existed, but nothing read it: `Zen.Cloud.beforeSave`, `beforeLogin`, `beforeSaveFile`… never ran.
 * The traits that own each moment call this (cloud code for classes and files, engine-auth for login and logout).
 * It works the same in `zen dev` and in a compiled app: no copying at load time.
 */
import { _cloudCodeRegistry, type CloudValidator, functionLog, ZenDB } from "../../core/cloud.ts";
import { type CallLimiter, checkValidator, countCall, type ValidatedCaller } from "./validator.ts";

// deno-lint-ignore no-explicit-any
export type TriggerRequest = Record<string, any>;

/** Triggers whose validator checks `fields` on `request.object` (on an update, with `request.original`). */
const SAVES = new Set(["beforeSave", "beforeSaveFile"]);
/** Triggers whose validator reads `fields` of `request.object` and changes nothing: the object is what it is. */
const READS = new Set(["afterSave", "beforeDelete", "afterDelete", "beforeLogin", "afterLogin"]);

/** The stored `_User` of the app the request is for: what `requireUserKeys` reads. */
export const profileOf = (userId: string): Promise<Record<string, unknown> | null> =>
  ZenDB.getAdapter().findOne("_User", { where: { objectId: userId } });

/** The caller as validators see it, from a trigger request (`user` with `roles`, `master`). */
export function callerOfRequest(r: TriggerRequest): ValidatedCaller {
  const id = r.user?.objectId ? String(r.user.objectId) : undefined;
  return {
    master: r.master === true,
    ...(id
      ? {
        user: { objectId: id, roles: (r.user.roles ?? []).map(String) },
        profile: () => profileOf(id),
      }
      : {}),
  };
}

/**
 * Applies a trigger's validator. Throws CloudValidationError. Its `rateLimit` counts under `name`, and only what a
 * client asked for: a read or write of Cloud Code has no address. The request does not carry the session token (Cloud
 * Code would see it), so `session` counts by user.
 */
export async function validateTrigger(
  v: CloudValidator | undefined,
  category: string,
  r: TriggerRequest,
  name = category,
  limiter?: CallLimiter,
): Promise<void> {
  if (!v) return;
  const caller = callerOfRequest(r), ip = r.ip as string | undefined;
  if (ip) {
    caller.count = (limit) =>
      countCall(
        limiter,
        `trigger:${name}`,
        limit.zone === "session" ? { ...limit, zone: "user" } : limit,
        { ip, userId: caller.user?.objectId },
      );
  }
  const object = r.object && typeof r.object === "object" ? r.object : undefined;
  if (object && SAVES.has(category)) {
    await checkValidator(v, caller, object, r.original ?? null, r);
  } else if (object && READS.has(category)) {
    await checkValidator(v, caller, { ...object }, undefined, r);
  } else {
    await checkValidator({ ...v, fields: undefined }, caller, {}, undefined, r);
  }
}

/** `skipWithMasterKey`: the trigger does not run for the master key (after its validator, as in Parse Server). */
export const skipsTrigger = (v: CloudValidator | undefined, r: TriggerRequest): boolean =>
  v?.skipWithMasterKey === true && r.master === true;

/**
 * Runs the registry's trigger for `category` and `key` (a class name, `_User`, `_Session`, `_File`…), if there is
 * one. Returns whether it ran and what it returned. Errors propagate: the caller decides whether they block.
 */
export async function runRegistryTrigger(
  category: string,
  key: string,
  r: TriggerRequest,
  limiter?: CallLimiter,
): Promise<{ ran: boolean; out?: unknown }> {
  const entry = _cloudCodeRegistry.getTrigger(category as never, key);
  if (!entry) return { ran: false };
  // Copied with its getters unread: a file trigger's `data` may refuse to be read (storage.trait.ts).
  const request = Object.defineProperties({
    className: key,
    context: r.context ?? {},
    log: functionLog(`${category}:${key}`),
  }, Object.getOwnPropertyDescriptors(r)) as TriggerRequest;
  await validateTrigger(entry.validator, category, request, `${category}:${key}`, limiter);
  if (skipsTrigger(entry.validator, request)) return { ran: false };
  // deno-lint-ignore no-explicit-any
  const out = await (entry.handler as any)(request);
  // A handler may put another object in its place instead of adding to it (Parse merges it back).
  if (r.context && request.context !== r.context) Object.assign(r.context, request.context);
  return { ran: true, out };
}
