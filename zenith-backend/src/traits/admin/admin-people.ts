/**
 * @module @zenith/traits/admin/admin-people
 *
 * Who may do what, for the roles of `/admin` (admin.trait.ts), and the trace the operator's team leaves:
 *
 * - **What a role really gives** ({@link roleGraph}): its own permissions and the ones of the roles it is listed in,
 *   which its people hold too. Whoever manages roles is measured against all of them.
 * - **Somebody always manages the roles** ({@link someoneManages}): the last person who can is not taken out.
 * - **The audit trail** ({@link teamTrace}): with the `compliance` piece on, each change through `/admin`, and each one
 *   refused to somebody of the team, is a signed entry of `_AuditLog`. It has who, what and from which address, never
 *   the values.
 */
import { can, SUPERADMIN } from "../../security/permissions.ts";
import { type CollectionFinder, finderOfDb, usersWithRoles } from "../../security/roles.ts";
import type { AuditCheck, AuditEntry } from "../compliance/compliance.trait.ts";

type Doc = Record<string, any>;
/** The roles the `rbac` piece reads. */
const MAX_ROLES = 1000;
const MAX_LINKS = 10_000;
const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((p) => p?.objectId).filter((id) => typeof id === "string") : [];

export interface RoleGraph {
  roles: Doc[];
  /** Every permission the people of a role hold because of it; `*` if one of them is `everything`. */
  permissionsOf(role: Doc): string[];
}

/** The roles and what they pass on to each other. `everything` are the names that hold every permission. */
export async function roleGraph(db: any, everything: readonly string[]): Promise<RoleGraph> {
  const roles: Doc[] = await db.find("_Role", {}, { limit: MAX_ROLES });
  // A role is listed in the ones it takes permissions from: in the document, or in the collection of the relation.
  const above = new Map<string, Set<string>>();
  const link = (child: string, parent: string) =>
    (above.get(child) ?? above.set(child, new Set()).get(child)!).add(parent);
  for (const r of roles) for (const child of ids(r.roles)) link(child, r.objectId);
  const joined: Doc[] = await db.find("_Join:roles:_Role", {}, { limit: MAX_LINKS });
  for (const j of joined) link(String(j.relatedId), String(j.owningId));
  const byId = new Map(roles.map((r) => [r.objectId as string, r]));
  return {
    roles,
    permissionsOf: (role) => {
      const out = new Set<string>();
      const seen = new Set<string>([role.objectId]);
      for (const id of seen) {
        const r = id === role.objectId ? role : byId.get(id);
        if (r && everything.includes(r.name)) return ["*"];
        for (const p of r?.permissions ?? []) out.add(String(p));
        for (const parent of above.get(id) ?? []) seen.add(parent);
      }
      return [...out];
    },
  };
}

/** The roles somebody holds themselves, not through another role. */
export async function rolesOf(db: any, g: RoleGraph, userId: string): Promise<Doc[]> {
  const joined: Doc[] = await db.find("_Join:users:_Role", { relatedId: userId }, {
    limit: MAX_ROLES,
  });
  const direct = new Set(joined.map((j) => String(j.owningId)));
  return g.roles.filter((r) => direct.has(r.objectId) || ids(r.users).includes(userId));
}

/** Whether an account that exists manages the roles, with the role `without` or as if it were not there. */
export async function someoneManages(
  db: any,
  everything: readonly string[],
  without?: string,
): Promise<boolean> {
  const all = finderOfDb(db);
  const find: CollectionFinder = async (collection, where, limit) => {
    const found = await all(collection, where, limit);
    return collection === "_Role" ? found.filter((r) => r.objectId !== without) : found;
  };
  const names = (await find("_Role", {}, MAX_ROLES))
    .filter((r) =>
      everything.includes(String(r.name)) || can((r.permissions ?? []) as string[], "roles:manage")
    )
    .map((r) => String(r.name));
  const people = await usersWithRoles(find, names);
  return people.length > 0 &&
    (await db.find("_User", { objectId: { $in: people } }, { limit: 1 })).length > 0;
}

/** People of each role, by its id. */
export async function peopleIn(db: any, role: Doc): Promise<number> {
  return ids(role.users).length + await db.count("_Join:users:_Role", { owningId: role.objectId });
}

export type Outcome = "success" | "failure" | "denied";

/** `/admin/crm/deals/:id` is about `crm/deals`; `/admin/tenants/:tenantId/members`, about `tenants`. */
export const resourceOf = (path: string): string => {
  const [, , area, list] = path.split("/");
  return ["crm", "erp", "billing", "community"].includes(area) && list ? `${area}/${list}` : area;
};

/** Writes what somebody of the team did. A trail that cannot be written is said in the log: the change is made. */
export async function teamTrace(
  compliance: { recordAudit(e: Omit<AuditEntry, "objectId" | "timestamp">): Promise<unknown> },
  { ctx, method, path, outcome, status, made }: {
    ctx: any;
    method: string;
    /** The route, with its names: `/admin/tenants/:tenantId`. */
    path: string;
    outcome: Outcome;
    status: number;
    /** What was answered, to know what was created. */
    made?: any;
  },
): Promise<void> {
  const params: Record<string, string> = {};
  for (const [, name] of path.matchAll(/:(\w+)/g)) params[name] = String(ctx?.params?.[name] ?? "");
  const id = Object.values(params)[0] ?? made?.objectId ?? made?.tenantId ?? made?.name ??
    made?.app?.appId ?? "";
  // Who got the role, or whose license it is: only the answer says it.
  for (const name of ["userId", "tenantId"]) {
    if (typeof made?.[name] === "string") params[name] ??= made[name];
  }
  try {
    await compliance.recordAudit({
      actor: ctx.auth.userId,
      action: `${method} ${path}`,
      resource: resourceOf(path),
      resourceId: String(id),
      ...(typeof ctx.clientIp === "string" ? { ipAddress: ctx.clientIp } : {}),
      metadata: { outcome, status, ...(Object.keys(params).length ? { params } : {}) },
    });
  } catch (e) {
    console.error(`[admin] ${method} ${path} left no trace in _AuditLog: ${(e as Error).message}`);
  }
}

/** The page of the trail with what each signature says and the names of the people in it. */
export async function trail(db: any, compliance: any, filter: Doc, count: boolean) {
  const entries: AuditEntry[] = await compliance.queryAudit(filter);
  const results = [];
  for (const e of entries) {
    const check: AuditCheck = await compliance.verifyAudit(e);
    const { objectId, actor, action, resource, resourceId, timestamp, ipAddress, metadata } = e;
    results.push({
      objectId,
      actor,
      action,
      resource,
      resourceId,
      timestamp,
      ipAddress,
      metadata,
      check,
    });
  }
  const who = [
    ...new Set(entries.flatMap((e) => [
      String(e.actor),
      ...(e.resource === "users" ? [String(e.resourceId)] : []),
      ...(e.metadata?.params?.userId ? [String(e.metadata.params.userId)] : []),
    ])),
  ];
  const people: Doc[] = who.length
    ? await db.find("_User", { objectId: { $in: who } }, { limit: who.length })
    : [];
  return {
    results,
    names: Object.fromEntries(
      people.map((u) => [u.objectId, u.username ?? u.email ?? null]),
    ),
    ...(count
      ? { count: await compliance.countAudit(filter), missing: await compliance.missingAudit() }
      : {}),
  };
}

/** The names that hold everything, whatever their document says. */
export const everythingNames = (role: string): string[] => [...new Set([SUPERADMIN, role])];
