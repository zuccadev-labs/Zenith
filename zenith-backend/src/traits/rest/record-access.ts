/**
 * @module @zenith/traits/rest/record-access
 *
 * May this caller read this record through `/classes`? The traits that hang data off any record
 * (`collaboration`, `timeline`) ask it before showing or writing anything attached to it, so what is attached
 * to a record is never more visible than the record. Same rules as `GET /classes/:className/:objectId`:
 *
 * 1. a Parse class name and objectId; classes starting with `_` are the server's (master key only);
 * 2. a class defined in the schema; the traits' own collections are closed (CLP for the master key only);
 * 3. the CLP `get` of that class;
 * 4. the read ACL of the object;
 * 5. in a tenant-scoped class (`defineSchema(…, { tenantScoped: true })`), the object's customer must be the
 *    request's (`caller.requestTenant`; none without one).
 *
 * The business records of crm, erp, calendarSync and emailSync are closed to `/classes` and have their own rule
 * (rest/owned-records.ts: the record's ACL or its workspace); for those classes that rule decides.
 *
 * Cloud Code `beforeFind`/`afterFind` triggers do not run: this is a permission check, not a read.
 */
import { ZenithErrors } from "../../core/errors.ts";
import { aclAllows, type Caller, clpAllows, isServerClass, tenantRowAllows } from "./crud.guard.ts";
import { canRead, OWNED_RECORD_CLASSES, workspacesOf } from "./owned-records.ts";

const CLASS_NAME = /^_?[A-Za-z][A-Za-z0-9_]{0,63}$/;
const OBJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A record reference from a client: plain strings of the right shape, or 142. */
export function recordRef(
  className: unknown,
  objectId: unknown,
): { className: string; objectId: string } {
  if (typeof className !== "string" || !CLASS_NAME.test(className)) {
    throw ZenithErrors.validationFailed("targetClassName must be a class name.");
  }
  if (typeof objectId !== "string" || !OBJECT_ID.test(objectId)) {
    throw ZenithErrors.validationFailed("targetId must be an objectId.");
  }
  return { className, objectId };
}

/** What the check needs: the db layer and the schema trait (`resolve`). */
export interface RecordAccessDeps {
  db: {
    read: (className: string, objectId: string) => Promise<any>;
    find?: (className: string, where: Record<string, unknown>) => Promise<any[]>;
  };
  schema?: { resolve?: (className: string) => Promise<any> } | null;
}

/**
 * True when `caller` may read `className/objectId` as the CRUD would let it. The master key reads everything.
 * Without the schema trait nothing is readable for anyone else (fail closed).
 */
export async function canReadRecord(
  deps: RecordAccessDeps,
  className: string,
  objectId: string,
  caller: Caller,
): Promise<boolean> {
  if (caller.master) return true;
  if (typeof className !== "string" || !CLASS_NAME.test(className)) return false;
  if (typeof objectId !== "string" || !OBJECT_ID.test(objectId)) return false;
  if (isServerClass(className)) return false;
  if (OWNED_RECORD_CLASSES.has(className)) {
    if (!caller.user) return false;
    const doc = await deps.db.read(className, objectId);
    if (!doc) return false;
    const workspaces = typeof doc.workspaceId === "string"
      ? await workspacesOf(deps.db, caller.user.objectId)
      : new Map<string, string>();
    return canRead(doc, { caller, workspaces });
  }
  if (typeof deps.schema?.resolve !== "function") return false;
  const def = await deps.schema.resolve(className);
  if (!def || !clpAllows(def.clp, "get", caller)) return false;
  const obj = await deps.db.read(className, objectId);
  return !!obj && aclAllows(obj.ACL, "r", caller) && tenantRowAllows(className, obj, caller);
}
