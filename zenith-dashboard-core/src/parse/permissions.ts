/** Object ACLs and class-level permissions as rows a person can edit, and back. */
import type { Acl, ClassLevelPermissions, ClpRule } from "./types";

export interface AclRow {
  /** `*`, a user's objectId, `role:<name>` or `tenant:<id>`. */
  who: string;
  read: boolean;
  write: boolean;
}

export const PRINCIPAL = /^(\*|role:[A-Za-z0-9_\- ]{1,128}|tenant:[A-Za-z0-9_-]{1,64}|[A-Za-z0-9_-]{1,64})$/;

/** Zenith stores `r` and `w` in some records and answers `read` and `write` in others. */
export const aclRows = (acl: Acl | undefined): AclRow[] =>
  Object.entries(acl ?? {}).map(([who, rule]) => ({
    who,
    read: !!(rule.read ?? rule.r),
    write: !!(rule.write ?? rule.w),
  }));

export const toAcl = (rows: readonly AclRow[]): Acl =>
  Object.fromEntries(
    rows.filter((r) => r.read || r.write).map((r) => [
      r.who,
      { ...(r.read ? { read: true } : {}), ...(r.write ? { write: true } : {}) },
    ]),
  );

export const CLP_OPERATIONS = ["get", "find", "count", "create", "update", "delete", "addField"] as const;
export type ClpOperation = (typeof CLP_OPERATIONS)[number];

/** The rule for any signed-in user, which Parse writes as an entry of its own. */
export const SIGNED_IN = "requiresAuthentication";

export interface ClpRow {
  who: string;
  allow: ReadonlySet<ClpOperation>;
}

const WRITES: ReadonlySet<ClpOperation> = new Set(["create", "update", "delete", "addField"]);

/** What `POST /schemas` stores without a CLP, everything at `*`: Zenith does not open writes to anonymous callers by it. */
const isDefault = (clp: ClassLevelPermissions) =>
  !Object.keys(clp.protectedFields ?? {}).length &&
  CLP_OPERATIONS.every((op) => {
    const rule = (clp[op] ?? {}) as ClpRule;
    return Object.keys(rule).length === 1 && rule["*"] === true;
  });

/**
 * One row per principal, public and signed-in first. An operation without a rule is open: a read, to everyone; a
 * write, to who signed in.
 */
export function clpRows(given: ClassLevelPermissions | undefined): ClpRow[] {
  const clp = given && isDefault(given) ? undefined : given;
  const rows = new Map<string, Set<ClpOperation>>([["*", new Set()], [SIGNED_IN, new Set()]]);
  for (const op of CLP_OPERATIONS) {
    const rule = clp?.[op];
    if (!rule) rows.get(WRITES.has(op) ? SIGNED_IN : "*")!.add(op);
    for (const [who, allowed] of Object.entries(rule ?? {})) {
      if (allowed !== true) continue;
      if (!rows.has(who)) rows.set(who, new Set());
      rows.get(who)!.add(op);
    }
  }
  return [...rows].map(([who, allow]) => ({ who, allow }));
}

const allowed = (rows: readonly ClpRow[], op: ClpOperation) =>
  rows.filter((r) => r.allow.has(op)).map((r) => r.who).sort().join();

/**
 * Only the operations that changed from `before`, also the ones left empty: Zenith merges them with what it has, and
 * writing the others would turn its default into permissions somebody chose.
 */
export function toClp(
  rows: readonly ClpRow[],
  protectedFields: Record<string, string[]>,
  before: readonly ClpRow[],
): ClassLevelPermissions {
  const clp: ClassLevelPermissions = {};
  for (const op of CLP_OPERATIONS) {
    if (allowed(rows, op) === allowed(before, op)) continue;
    clp[op] = Object.fromEntries(rows.filter((r) => r.allow.has(op)).map((r) => [r.who, true]));
  }
  clp.protectedFields = protectedFields;
  return clp;
}

/** Keys of `protectedFields`: the principals, `authenticated` and `userField:<field>`. */
export const PROTECTED_KEY = /^(userField:[A-Za-z][A-Za-z0-9_]{0,127}|role:[A-Za-z0-9_\- ]{1,128}|tenant:[A-Za-z0-9_-]{1,64}|\*|[A-Za-z0-9_-]{1,64})$/;
