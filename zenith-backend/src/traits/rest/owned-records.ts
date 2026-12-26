/**
 * @module @zenith/traits/rest/owned-records
 *
 * Per-object access for the business records that pieces keep outside `/classes` (CRM, ERP, calendar and email
 * sync). A record carries a Parse `ACL`, set by the server when it is created, and optionally a `workspaceId`:
 *
 * - Read: the master key; a principal of the caller (its user id or one of its roles) with `r` in the ACL; or an
 *   active member of the record's workspace.
 * - Write: the master key; a principal with `w` in the ACL; or an active member of the record's workspace with a
 *   writer role (`admin` or `member`; a `guest` only reads).
 *
 * Unlike `/classes`, a record **without** an ACL is the master key's only: these pieces wrote their records
 * without one before they were open to users, and those records must not become public. The migrations of each
 * piece (`owned-records-migration.ts`) give the old records an ACL from their owner field.
 *
 * Reads filter in the query (`readQuery`), so paging counts only what the caller may read.
 */
import {
  checkReadOnlyQuery,
  type Fields,
  redactSecrets,
  sensitiveNames,
} from "../../security/read-only.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import {
  type Acl,
  aclReadQuery,
  type Caller,
  clientOrder,
  clientPaging,
  clientWhere,
  type Doc,
  normalizeAcl,
  SUBQUERY_OPS,
} from "./crud.guard.ts";
import { callerOf } from "./crud.trait.ts";

/**
 * The classes kept with this model (crm, erp, calendarSync, emailSync). They are closed to `/classes`, so what hangs
 * off them (notes, comments, tags, the timeline: rest/record-access.ts) is checked with {@link canRead} instead.
 */
export const OWNED_RECORD_CLASSES: ReadonlySet<string> = new Set([
  "Contact",
  "Lead",
  "Deal",
  "Account",
  "Activity",
  "ErpOrder",
  "Invoice",
  "CalendarChannel",
  "CalendarEvent",
  "CalendarSlot",
  "EmailChannel",
  "MessageThread",
  "EmailMessage",
]);

/** Workspace roles that may change the records shared to their workspace. `guest` reads only. */
export const WORKSPACE_WRITER_ROLES: readonly string[] = ["admin", "member"];

/** Who is asking, with the workspaces where it is an active member (workspaceId → role). */
export interface Access {
  caller: Caller;
  workspaces: Map<string, string>;
}

/** The workspaces where `userId` is an active member, with its role in each. */
export async function workspacesOf(db: any, userId: string): Promise<Map<string, string>> {
  const rows = await db.find("WorkspaceMember", { "user.objectId": userId, status: "active" })
    .catch(() => []);
  return new Map(rows.map((m: any) => [String(m.workspaceId), String(m.role ?? "member")]));
}

/** The access of a request: the master key or a user session (else 401). API keys never reach here. */
export async function accessOf(db: any, ctx: any): Promise<Access> {
  const caller = callerOf(ctx);
  if (caller.master) return { caller, workspaces: new Map() };
  if (!caller.user) throw ZenithErrors.unauthorized();
  return { caller, workspaces: await workspacesOf(db, caller.user.objectId) };
}

/**
 * Whether the request is the operator's team acting on everyone's records through `/admin/…`: the admin piece checked
 * its permission and lends it master rights over the records, not over the fields the server keeps.
 */
export const isTeam = (ctx: any): boolean =>
  ctx?.master === true && typeof ctx.adminUserId === "string";

/** The access of user `userId` (no roles), for server work done on its behalf (a sync of its channel). */
export async function accessOfUser(db: any, userId: string): Promise<Access> {
  return {
    caller: { master: false, user: { objectId: userId, roles: [] } },
    workspaces: await workspacesOf(db, userId),
  };
}

const aclGrants = (acl: unknown, perm: "r" | "w", caller: Caller): boolean => {
  if (!acl || typeof acl !== "object" || Array.isArray(acl) || !caller.user) return false;
  const a = acl as Doc;
  const principals = [
    caller.user.objectId,
    ...caller.user.roles.map((r) => `role:${r}`),
  ];
  return principals.some((p) => a[p]?.[perm] === true);
};

/** Whether `a` may read `doc`. A record without an ACL or workspace is the master key's. */
export function canRead(doc: Doc | null | undefined, a: Access): boolean {
  if (!doc) return false;
  if (a.caller.master) return true;
  if (aclGrants(doc.ACL, "r", a.caller)) return true;
  return typeof doc.workspaceId === "string" && a.workspaces.has(doc.workspaceId);
}

/** Whether `a` may change `doc`. */
export function canWrite(doc: Doc | null | undefined, a: Access): boolean {
  if (!doc) return false;
  if (a.caller.master) return true;
  if (aclGrants(doc.ACL, "w", a.caller)) return true;
  const role = typeof doc.workspaceId === "string" ? a.workspaces.get(doc.workspaceId) : undefined;
  return role !== undefined && WORKSPACE_WRITER_ROLES.includes(role);
}

/** `where` restricted to the records `a` may read, as a database query. */
export function readQuery(where: Doc, a: Access): Doc {
  if (a.caller.master) return where;
  const anyOf: Doc[] = aclReadQuery(a.caller).filter((c) => !("ACL" in c) && !("ACL.*.r" in c));
  if (a.workspaces.size) anyOf.push({ workspaceId: { $in: [...a.workspaces.keys()] } });
  const and = [...(Array.isArray(where.$and) ? where.$and : []), { $or: anyOf }];
  const { $and: _ignored, ...rest } = where;
  return { ...rest, $and: and };
}

/**
 * The record `cls/objectId` if `a` may read it (and change it, with `perm` `w`). A record it may not read is a
 * 404, whether it exists or not; one it reads but may not change is a 403.
 */
export async function recordFor(
  db: any,
  cls: string,
  objectId: string,
  a: Access,
  perm: "r" | "w" = "r",
): Promise<Doc> {
  const doc = typeof objectId === "string" && objectId ? await db.read(cls, objectId) : null;
  if (!doc || !canRead(doc, a)) throw ZenithErrors.notFound(cls, objectId);
  if (perm === "w" && !canWrite(doc, a)) {
    throw ZenithErrors.forbidden(`You may read this ${cls} but not change it.`);
  }
  return doc;
}

/** Whether the caller is the user that `doc[field]` (a `_User` pointer) names, or the master key. */
export function isOwner(doc: Doc, a: Access, field = "owner"): boolean {
  if (a.caller.master) return true;
  const p = doc?.[field];
  const id = typeof p === "string" ? p : p?.objectId;
  return !!a.caller.user && id === a.caller.user.objectId;
}

const invalidAcl = (msg: string) => new ZenithError(ZenithErrorCode.INVALID_ACL, msg, 400);

/**
 * The ACL of a record a user creates or changes: the owner always reads and writes it, and the user may add
 * other users and roles. `*` (every user) is refused: a business record is never public. The master key's ACL is
 * taken as it comes (normalised); without one, the owner's, or none (master key only) without an owner.
 */
export function recordAcl(a: Access, ownerId: string | null, requested?: unknown): Acl {
  if (a.caller.master) {
    if (requested !== undefined && requested !== null) return normalizeAcl(requested);
    return ownerId ? { [ownerId]: { r: true, w: true } } : {};
  }
  const acl = requested === undefined || requested === null ? {} : normalizeAcl(requested);
  if ("*" in acl) throw invalidAcl('A business record cannot be public: remove the "*" entry.');
  if (ownerId) acl[ownerId] = { r: true, w: true };
  return acl;
}

/**
 * Checks that a user may put a record in `workspaceId`: an active member with a writer role. Anything else is a
 * 404, so a user does not learn which workspaces exist.
 */
export function checkWorkspace(a: Access, workspaceId: string | null | undefined): void {
  if (a.caller.master || !workspaceId) return;
  const role = a.workspaces.get(workspaceId);
  if (role === undefined || !WORKSPACE_WRITER_ROLES.includes(role)) {
    throw ZenithErrors.notFound("Workspace", workspaceId);
  }
}

/** What read-only master access may see and ask of `className`, by its schema; undefined for any other caller. */
export interface ReadOnlyRules {
  className: string;
  fields: Fields;
}

export async function readOnlyRules(
  schema: any,
  className: string,
  ctx: any,
): Promise<ReadOnlyRules | undefined> {
  if (!ctx?.readOnly) return undefined;
  return { className, fields: (await schema?.resolve?.(className))?.fields ?? {} };
}

/** A record, or a list of them, as those rules show it. */
export const shownTo = <T>(rules: ReadOnlyRules | undefined, value: T): T =>
  rules ? redactSecrets(value, { hide: sensitiveNames(rules.fields) }) as T : value;

/**
 * `where`, `order`, `limit` and `skip` of a list request, with the `/classes` rules for client queries, and those of
 * read-only master access when `rules` come.
 */
export function listQuery(q: Record<string, any>, rules?: ReadOnlyRules): {
  where: Doc;
  order?: string;
  limit: number;
  skip: number;
} {
  let where: unknown = q.where ?? {};
  if (typeof where === "string") {
    try {
      where = JSON.parse(where);
    } catch {
      throw ZenithErrors.validationFailed("where must be JSON.");
    }
  }
  const { limit, skip } = clientPaging(q.limit, q.skip);
  const checked = clientWhere(where);
  noSubqueries(checked);
  const order = clientOrder(q.order);
  if (rules) checkReadOnlyQuery(rules.className, checked, order, rules.fields);
  return { where: checked, order, limit, skip };
}

/**
 * Subqueries (`$inQuery`, `$notInQuery`, `$select`, `$dontSelect`) are resolved by the `/classes` CRUD only, and it
 * checks what a `$text` matches on; here they would reach the database.
 */
function noSubqueries(v: unknown): void {
  if (Array.isArray(v)) return v.forEach(noSubqueries);
  if (!v || typeof v !== "object") return;
  for (const [k, x] of Object.entries(v)) {
    if (SUBQUERY_OPS.has(k) || k === "$text") {
      throw new ZenithError(ZenithErrorCode.INVALID_QUERY, `${k} is not supported here.`, 400);
    }
    noSubqueries(x);
  }
}
