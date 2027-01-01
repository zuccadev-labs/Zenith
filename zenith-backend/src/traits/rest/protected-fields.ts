/**
 * @module @zenith/traits/rest/protected-fields
 *
 * The CLP's `protectedFields`, as Parse Server applies them: fields a caller other than the master key does not get
 * back from a read, and may not filter or sort by.
 *
 * `protectedFields` maps a key to a list of fields: `*` (everyone), `authenticated` (any signed-in user), a user's
 * objectId, `role:<name>`, `tenant:<id>` (Zenith's customer members, as in ACLs and CLPs) or `userField:<field>`
 * (the users a pointer or an array of pointers in the object names). The fields hidden from a caller are those in
 * every list whose key applies to it (the intersection): a key that applies to a caller can only show it more. A
 * `userField:` key is checked per object and narrows what the other keys hide; it never hides more. The user's own
 * `_User` row is never filtered, and the built-in fields (`objectId`, `createdAt`, `updatedAt`, `ACL`) can never be
 * protected. Pure functions, so every rule is tested on its own.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { type Caller, callerPrincipals, type Doc } from "./crud.guard.ts";

const USER_FIELD = "userField:";
const BUILT_IN = new Set(["objectId", "createdAt", "updatedAt", "ACL"]);
const KEY =
  /^(\*|authenticated|[A-Za-z0-9_-]{1,64}|role:[A-Za-z0-9_\- ]{1,128}|tenant:[A-Za-z0-9_-]{1,64})$/;
const USER_FIELD_KEY = /^userField:[A-Za-z][A-Za-z0-9_]{0,127}$/;

const invalid = (msg: string) => new ZenithError(ZenithErrorCode.INVALID_JSON, msg, 400);

const OPERATIONS = ["find", "get", "count", "create", "update", "delete", "addField"];

/** 107 unless `name` is a field that can hold users: a pointer to `_User` or an array. */
function checkUserColumn(name: unknown, fields: Doc | null, where: string): void {
  const f = typeof name === "string" && fields && Object.hasOwn(fields, name)
    ? fields[name]
    : undefined;
  const ok = typeof name === "string" && (!fields ||
    f?.type === "Array" || (f?.type === "Pointer" && f.targetClass === "_User"));
  if (!ok) {
    throw invalid(
      `'${String(name)}' is not a valid column for class level pointer permissions ${where}`,
    );
  }
}

/**
 * Checks what a CLP says about fields when a schema is saved, as Parse does (107 otherwise): `readUserFields`,
 * `writeUserFields` and the `pointerFields` of each operation must be arrays of fields that hold users, every other key
 * an operation with its grants (`true`), and `protectedFields` as {@link validateProtectedFields}. `fields`: the class's declared fields, or `null` for a server
 * class.
 */
export function validateClpFields(clp: Doc | null | undefined, fields: Doc | null): void {
  if (!clp) return;
  for (const group of ["readUserFields", "writeUserFields"]) {
    const list = clp[group];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) {
      throw invalid(
        `'${
          String(list)
        }' is not a valid value for class level permissions ${group} - must be an array`,
      );
    }
    for (const name of list) checkUserColumn(name, fields, group);
  }
  for (const [op, rule] of Object.entries(clp)) {
    if (["readUserFields", "writeUserFields", "protectedFields"].includes(op)) continue;
    // A mistyped operation, or a grant that is not one, would leave the class more open than it reads.
    if (!OPERATIONS.includes(op)) {
      throw invalid(`${op} is not a valid operation for class level permissions`);
    }
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
      throw invalid(`'${String(rule)}' is not a valid value for class level permissions ${op}`);
    }
    for (const [who, v] of Object.entries(rule as Doc)) {
      if (who !== "pointerFields" && v !== true) {
        throw invalid(
          `'${String(v)}' is not a valid value for class level permissions ${op}:${who}:${
            String(v)
          }`,
        );
      }
    }
  }
  for (const op of OPERATIONS) {
    const list = clp[op]?.pointerFields;
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      throw invalid(
        `'${String(list)}' is not a valid value for ${op}[pointerFields] - expected an array.`,
      );
    }
    for (const name of list) checkUserColumn(name, fields, op);
  }
  validateProtectedFields(clp.protectedFields, fields);
}

/**
 * Checks a CLP's `protectedFields` as Parse does when a schema is saved (107 otherwise): an object whose keys are
 * `*`, `authenticated`, a user id, `role:<name>`, `tenant:<id>` or `userField:<field>`, each with an array of field
 * names. `fields`: the class's declared fields, to refuse names it does not have (and a `userField:` that is not a
 * pointer to `_User` or an array); `null` skips those checks (server classes, whose fields are the server's).
 */
export function validateProtectedFields(pf: unknown, fields: Doc | null): void {
  if (pf === undefined || pf === null) return;
  if (typeof pf !== "object" || Array.isArray(pf)) {
    throw invalid("protectedFields must be an object.");
  }
  for (const [key, list] of Object.entries(pf as Doc)) {
    if (USER_FIELD_KEY.test(key)) {
      const name = key.slice(USER_FIELD.length);
      const f = fields?.[name];
      if (
        fields && (!f ||
          !((f.type === "Pointer" && f.targetClass === "_User") || f.type === "Array"))
      ) {
        throw invalid(
          `'${name}' is not a valid column for class level pointer permissions: it must be a pointer to _User or an array.`,
        );
      }
    } else if (!KEY.test(key)) {
      throw invalid(`'${key}' is not a valid key for class level permissions`);
    }
    if (!Array.isArray(list)) {
      throw invalid(
        `'${String(list)}' is not a valid value for protectedFields[${key}] - expected an array.`,
      );
    }
    for (const field of list) {
      if (typeof field !== "string" || !field) {
        throw invalid(`protectedFields[${key}] must list field names.`);
      }
      if (BUILT_IN.has(field)) throw invalid(`Default field '${field}' can not be protected`);
      if (fields && !Object.hasOwn(fields, field)) {
        throw invalid(`Field '${field}' in protectedFields:${key} does not exist`);
      }
    }
  }
}

/** The lists of `protectedFields`, ignoring anything malformed (a stored CLP from before the check). */
function listsOf(clp: Doc | null | undefined): Record<string, string[]> | null {
  const pf = clp?.protectedFields;
  if (!pf || typeof pf !== "object" || Array.isArray(pf)) return null;
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(pf as Doc)) {
    if (Array.isArray(v)) {
      out[k] = v.filter((x): x is string => typeof x === "string" && !BUILT_IN.has(x));
    }
  }
  return Object.keys(out).length ? out : null;
}

const intersect = (sets: string[][]): string[] =>
  sets.length ? sets.reduce((acc, s) => acc.filter((f) => s.includes(f))) : [];

/**
 * The fields of the class hidden from `caller` whatever the object (Parse's `addProtectedFields`): the intersection
 * of the lists of every key that applies to it, other than `userField:`. Empty for the master key, for a CLP
 * without `protectedFields`, and when no key applies.
 */
export function classProtectedFields(clp: Doc | null | undefined, caller: Caller): string[] {
  if (caller.master) return [];
  const lists = listsOf(clp);
  if (!lists) return [];
  const keys = new Set(callerPrincipals(caller));
  if (caller.user) keys.add("authenticated");
  const sets = Object.entries(lists)
    .filter(([k]) => !k.startsWith(USER_FIELD) && keys.has(k))
    .map(([, v]) => [...new Set(v)]);
  return intersect(sets);
}

/** Whether the value of a `userField:` names `userId` (a pointer, or an array with one). */
const names = (v: unknown, userId: string): boolean =>
  Array.isArray(v)
    ? v.some((x) => (x as Doc)?.objectId === userId)
    : !!v && typeof v === "object" && (v as Doc).objectId === userId;

/**
 * The fields of `row` hidden from `caller` (Parse's `filterSensitiveData`): the class's, narrowed by every
 * `userField:<field>` whose pointer names the caller. None in the caller's own `_User` row.
 */
export function rowProtectedFields(
  className: string,
  clp: Doc | null | undefined,
  caller: Caller,
  row: Doc,
): string[] {
  if (caller.master) return [];
  const userId = caller.user?.objectId;
  if (className === "_User" && userId && row?.objectId === userId) return [];
  let hidden = classProtectedFields(clp, caller);
  if (!hidden.length || !userId) return hidden;
  for (const [k, v] of Object.entries(listsOf(clp) ?? {})) {
    if (k.startsWith(USER_FIELD) && names(row?.[k.slice(USER_FIELD.length)], userId)) {
      hidden = hidden.filter((f) => v.includes(f));
    }
  }
  return hidden;
}

/** `row` without the fields `caller` may not see (a copy only when something is removed). */
export function hideProtectedFields(
  className: string,
  clp: Doc | null | undefined,
  caller: Caller,
  row: Doc,
): Doc {
  if (!row || typeof row !== "object") return row;
  const hidden = rowProtectedFields(className, clp, caller, row).filter((f) =>
    Object.hasOwn(row, f)
  );
  if (!hidden.length) return row;
  const out = { ...row };
  for (const f of hidden) delete out[f];
  return out;
}

/** The top-level fields a Parse `where` names, in `$or`/`$and`/`$nor` too; `a.b` names `a`. */
export function whereFields(where: unknown, out = new Set<string>(), depth = 0): Set<string> {
  if (!where || typeof where !== "object" || Array.isArray(where) || depth > 16) return out;
  for (const [k, v] of Object.entries(where as Doc)) {
    if (k === "$or" || k === "$and" || k === "$nor") {
      if (Array.isArray(v)) { for (const sub of v) whereFields(sub, out, depth + 1); }
    } else if (!k.startsWith("$")) {
      out.add(k.split(".")[0]);
    }
  }
  return out;
}

/**
 * Refuses (119, as Parse) a query of a caller other than the master key that filters or sorts `className` by a
 * field protected from it: matching on a field would tell its value even though reads leave it out. `extra`: other
 * fields the query reads values of (a `$select` key).
 */
export function checkProtectedQuery(
  className: string,
  clp: Doc | null | undefined,
  caller: Caller,
  where: unknown,
  order?: string,
  extra: string[] = [],
): void {
  const hidden = classProtectedFields(clp, caller);
  if (!hidden.length) return;
  const named = whereFields(where);
  for (const f of order ? order.split(",") : []) {
    named.add(f.trim().replace(/^-/, "").split(".")[0]);
  }
  for (const f of extra) named.add(f.split(".")[0]);
  const bad = hidden.find((f) => named.has(f));
  if (bad) {
    throw new ZenithError(
      ZenithErrorCode.OPERATION_FORBIDDEN,
      `This user is not allowed to query ${bad} on class ${className}`,
      403,
    );
  }
}
