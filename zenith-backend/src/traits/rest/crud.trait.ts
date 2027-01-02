/**
 * Parse Server-compatible REST CRUD: /classes/:className, /classes/:className/:objectId and /batch.
 *
 * Open to anyone who names the app (`access: "public"`, as Parse), with the checks of Parse Server in production
 * (`allowClientClassCreation: false`). A request without a session or API key is an anonymous caller: it reads
 * objects whose ACL grants `*` read and writes only where the CLP grants `*` on purpose (crud.guard.ts):
 * 1. **Class.** Only classes defined in the schema (`POST /schemas/:className` with the master key).
 *    Classes starting with `_` and the traits' internal collections are master key only.
 * 2. **Class-level permissions** (CLP) of that schema, per operation.
 * 3. **ACL** of each object. Reads filter by ACL in the database query, so paging is right; an
 *    object the caller cannot read or write answers 101 "not found", like Parse, so its existence
 *    does not leak.
 * 4. **Input** validated by `crud.guard.ts`: query operators on an allowlist, Parse field names,
 *    well-formed ACLs, bounded limit/skip/batch.
 *
 * Without an ACL, a new object belongs to its creator only (Parse would make it public).
 *
 * Two server classes are open to clients: `_Installation` (Parse `/installations`), so a device registers itself
 * with or without a session; create, get and update only, its own installation only (installations.ts). And
 * `_User`: a signed-in user reads and saves its own profile (users-self.ts).
 *
 * Reads return the files they point to with fresh signed URLs (storage.trait.ts, signFileFields).
 */
import { ownSessions } from "./own-sessions.ts";
import {
  describeAnswers,
  describeBodies,
  empty,
  free,
  jsonBody,
  listOf,
  object,
  oneOf,
  parseDate,
} from "../../core/openapi-body.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { wireJson } from "../../core/trait-utils.ts";
import { clientContext, requestInfo } from "../cloud/request-info.ts";
import { type DataOperation, dataScope, missingKeyScope } from "../../security/api-keys/scopes.ts";
import {
  aclAllows,
  applyOps,
  type Caller,
  checkPipeline,
  clientClassName,
  clientExplain,
  clientFields,
  clientHint,
  clientOrder,
  clientPaging,
  clientReadPreference,
  clientWhere,
  clpAllows,
  clpAllowsClass,
  type ClpOp,
  clpPointerFields,
  clpRowAllows,
  defaultAcl,
  type Doc,
  dropKeys,
  fieldList,
  forClient,
  includeList,
  includesOf,
  isServerClass,
  joinClass,
  keyList,
  MAX_BATCH,
  MAX_LIMIT,
  normalizeCloudAcl,
  opsOnCreate,
  readFilter,
  type RelationChange,
  relationClassOf,
  relationOps,
  rootOf,
  rowReadable,
  selectKeys,
  tenantRowAllows,
  triggerChanges,
  undeclaredFields,
  withPointerClp,
} from "./crud.guard.ts";
import { idempotencyCaller, onceRequest, requestIdOf } from "./idempotency.ts";
import {
  INSTALLATION,
  INSTALLATION_FIELDS,
  installationAcl,
  installationAllows,
  installationWrite,
} from "./installations.ts";
import { idPages } from "./id-pages.ts";
import { createJoinIndexes } from "./join-indexes.ts";
import {
  isOwnProfile,
  ownProfileWrite,
  publicProfile,
  refuseCredentials,
  USER,
} from "./users-self.ts";
import {
  checkProtectedQuery,
  classProtectedFields,
  hideProtectedFields,
  rowProtectedFields,
} from "./protected-fields.ts";
import { textFields } from "../../adapters/database/parse-values.ts";
import type { StoredIndex } from "../db/db.trait.ts";
import {
  checkReadOnlyClass,
  checkReadOnlyComparison,
  checkReadOnlyFields,
  checkReadOnlyPipeline,
  hiddenFields,
  queryKeys,
  readOnlyRefusal,
  redactSecrets,
} from "../../security/read-only.ts";
import { invalidateRoleCaches } from "../../security/roles.ts";
import {
  deleteInTenant,
  requireRequestTenant,
  stampTenant,
  TENANT_ID_PATTERN,
  tenantMemberOf,
  updateInTenant,
} from "../../security/tenant-acl.ts";
import { isTenantScoped } from "../../core/cloud-schema.ts";

/** The customer a request runs in, as the tenant gate left it (an API key's, a member's, the master's choice). */
const tenantOfRequest = (ctx: any): string | undefined =>
  typeof ctx?.tenantId === "string" && TENANT_ID_PATTERN.test(ctx.tenantId)
    ? ctx.tenantId
    : undefined;

/**
 * The caller of a CRUD operation. Internal callers pass `{ master: true }`. A request with no session, no API key
 * and no master key is `anonymous`: Parse's public reads (crud.guard.ts, aclAllows and clpAllows). A member of the
 * request's customer (or that customer's API key) also holds its `tenant:<id>` entries (security/tenant-acl.ts).
 */
export function callerOf(ctx: any): Caller {
  const master = ctx?.master === true || ctx?.masterKey === true;
  const u = ctx?.user;
  const user = u?.objectId
    ? { objectId: String(u.objectId), roles: (u.roles ?? []).map(String) }
    : null;
  const anonymous = !master && !user && !ctx?.apiKey;
  const tenantId = anonymous ? undefined : tenantMemberOf(ctx?.tenantId, ctx?.principal);
  const requestTenant = tenantOfRequest(ctx);
  return {
    master,
    ...(master && ctx?.readOnly ? { readOnly: true as const } : {}),
    user,
    ...(anonymous ? { anonymous: true } : {}),
    ...(tenantId ? { tenantId } : {}),
    ...(requestTenant ? { requestTenant } : {}),
  };
}

/**
 * The `/classes` routes are open to requests without credentials (anonymous reads); a request that did send a
 * session token which did not verify is not anonymous, it is a dead session: 209, as Parse answers, so the SDK
 * logs out instead of silently seeing public data only.
 */
export function refuseDeadSession(req: Request, ctx: any): void {
  if (ctx?.auth?.userId || ctx?.apiKey || ctx?.masterKey) return;
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (ctx?.sessionToken || bearer) throw ZenithErrors.invalidSession();
}

/**
 * A Cloud Code write (`Zen.DB`, core/cloud.ts): `tenantId` is the request's customer; `triggers: false` skips the
 * object's triggers and is for the server (useMasterKey) only.
 */
export interface CloudRun {
  tenantId?: string;
  triggers?: boolean;
}

/** How a Cloud Code write differs from a request's: whether the object's triggers run, the date it imports. */
interface CloudWrite {
  triggers: boolean;
  createdAt?: string | Date;
  /** Only an import keeps it; any other write is dated by the database. */
  updatedAt?: string;
  /** The objectId the server's Cloud Code chose (useMasterKey): kept, so a second insert is a 137. */
  objectId?: string;
  /** An import: no events and nothing to LiveQuery, unless it asked for its triggers. */
  silent?: boolean;
}

/** How `importObject` writes a row. */
export interface ImportOptions {
  /** Whether a row whose objectId exists changes that object; otherwise it is a 137. */
  overwrite?: boolean;
  /** Runs beforeSave and afterSave, emits the events and tells LiveQuery, as any other write. */
  triggers?: boolean;
  /** Checks the row and writes nothing. */
  dryRun?: boolean;
}

/** Server classes an import may write; the others hold the server's state or belong to engine-auth (`_User`). */
const IMPORTABLE_SERVER_CLASSES = new Set(["_Role", "_Installation", "_Product"]);

const isPlainObject = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

/** An imported `createdAt` or `updatedAt`, as an ISO string: from one, a Parse Date or a Date. */
function importedDate(name: string, v: unknown): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const raw = v instanceof Date ? v : isPlainObject(v) && v.__type === "Date" ? v.iso : v;
  const d = raw instanceof Date ? raw : typeof raw === "string" ? new Date(raw) : null;
  if (!d || Number.isNaN(d.getTime())) {
    throw new ZenithError(
      ZenithErrorCode.INCORRECT_TYPE,
      `${name} must be an ISO 8601 date or a Parse Date.`,
      400,
    );
  }
  return d.toISOString();
}

/** An objectId Cloud Code may choose: what Parse's ids and Mongo's ObjectIds look like. */
const CHOSEN_OBJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * An ACL from Cloud Code, read as Parse reads one (normalizeCloudAcl); `{__op: "Delete"}` stays an operation, so an
 * update removes the ACL and a create leaves it out.
 */
const cloudAcl = (acl: unknown) =>
  acl && typeof acl === "object" && (acl as Doc).__op === "Delete"
    ? { __op: "Delete" }
    : normalizeCloudAcl(acl);

/** Subqueries (`$inQuery`, `$notInQuery`, `$select`, `$dontSelect`, `$relatedTo`) per query, nested ones included. */
export const MAX_SUBQUERIES = 5;
/** Objects one subquery may match. */
export const MAX_SUBQUERY_RESULTS = 1000;
/** Each field-level subquery operator and the condition its answer becomes. */
const SUBQUERIES = [
  ["$inQuery", "$in"],
  ["$notInQuery", "$nin"],
  ["$select", "$in"],
  ["$dontSelect", "$nin"],
] as const;
/** Members of one Relation a `$relatedTo` may resolve to. */
export const MAX_RELATED = 10_000;
/** Objects one request's `include` may bring, over all its paths (distinct pointers per path). */
export const MAX_INCLUDED_OBJECTS = 2000;
/** Stages of one `/aggregate` pipeline. */
export const MAX_AGGREGATE_STAGES = 20;

/** The operations of a CLP that read-only master access never runs. */
const CRUD_WRITES = new Set<ClpOp>(["create", "update", "delete", "addField"]);

/** Objects an export reads per round. */
const EXPORT_PAGE = 500;

/** Objects `DELETE /purge/:className` reads per round. */
const PURGE_PAGE = 500;

const isPointer = (p: unknown): p is { className: string; objectId: string } =>
  !!p && typeof p === "object" && typeof (p as Doc).className === "string" &&
  typeof (p as Doc).objectId === "string" && (p as Doc).__type !== "Relation";

const forbidden = (msg: string) => new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, msg, 403);
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(wireJson(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

/**
 * The class and object one `/batch` operation names. `/classes/:className[/:objectId]` as it is; `/users/:objectId`
 * and `/roles[/:objectId]` as the router's Parse aliases resolve them (core/router.ts), so a batched operation runs
 * the same CRUD call, with the same access checks, as the route it stands for. Anything before the first
 * `classes`, `users` or `roles` segment is the mount prefix (`/parse`). Two `/users` paths are not CRUD and are
 * refused (119): sign-up (`POST /users`), which goes to engine-auth under the per-address sign-up limit a batch would
 * multiply, and `/users/me`, a route of its own that answers with the session.
 */
export function batchTarget(
  method: unknown,
  path: unknown,
): { className: string; objectId?: string } {
  const raw = String(path ?? "");
  const parts = raw.split("?")[0].split("/").filter(Boolean);
  const at = parts.findIndex((s) => s === "classes" || s === "users" || s === "roles");
  const unsupported = () => ZenithErrors.invalidQuery(`Unsupported batch path: ${raw}`);
  if (at < 0) throw unsupported();
  const rest = parts.slice(at + 1);
  if (parts[at] === "classes") {
    const [className, objectId, extra] = rest;
    if (!className || extra !== undefined) throw unsupported();
    return { className, objectId };
  }
  const [objectId, extra] = rest;
  if (extra !== undefined) throw unsupported();
  if (parts[at] === "roles") return { className: "_Role", objectId };
  if (objectId === "me") {
    throw forbidden("/users/me cannot run inside /batch: send it as a request of its own.");
  }
  if (!objectId && method === "POST") {
    throw forbidden(
      "Sign-up (POST /users) cannot run inside /batch: send it as a request of its own.",
    );
  }
  return { className: USER, objectId };
}

/**
 * @barrits-trait ZenithRestCrud
 * @barrits-summary ZenithRestCrud
 * @barrits-provides crud-routes, crud
 * @barrits-consumes cloud, db, schema
 * @barrits-tags uses:events, uses:storage, uses:user-manager
 * @barrits-state registeredCollections
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const RestCrudTrait = createTraitDescriptor({
  name: "ZenithRestCrud",
  provides: ["crud-routes", "crud"],
  consumes: ["cloud", "db", "schema"],
  tags: ["uses:events", "uses:storage", "uses:user-manager"],
  state: ["registeredCollections"],
  runtimes: ["deno"],
  summary:
    "Parse Server-compatible REST CRUD on /classes and /batch: schema-defined classes only, CLP, ACL filtering in the query, validated input.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const schema = deps.traits["schema"];
    const cloud = deps.traits["cloud"];
    let allowClientClassCreation = false;
    let allowCustomObjectId = false;
    let maxLimit = MAX_LIMIT;
    let idempotency: false | { ttlSeconds?: number } = {};

    /** The request of a trigger, without its object. One per operation: its before and after triggers share `context`. */
    const hooks = (caller: Caller, ctx?: any) => ({
      user: caller.user ?? undefined,
      master: caller.master,
      ...(caller.readOnly ? { readOnly: true } : {}),
      ip: ctx?.clientIp as string | undefined,
      installationId: ctx?.installationId as string | undefined,
      headers: ctx?.requestInfo?.headers as Record<string, string> | undefined,
      context: clientContext(ctx?.requestInfo?.context),
    });

    /** What waits for the running `/batch` transaction to be stored: nobody is told of a write that is undone. */
    const committing = new AsyncLocalStorage<{ waiting: (() => unknown)[]; done?: boolean }>();
    const onceStored = async (fn: () => unknown) => {
      const t = committing.getStore();
      // Bound: an afterSave of a write its own beforeSave made is still known as such (cloudcode.trait.ts, `once`).
      if (t && !t.done) t.waiting.push(AsyncLocalStorage.bind(fn));
      else await fn();
    };

    /** Tells LiveQuery (realtime trait) about a write. It filters per subscriber; a failure never fails the write. */
    const liveQuery = (
      op: "create" | "update" | "delete",
      className: string,
      obj: Doc,
      orig?: Doc,
    ) => {
      const lq = deps.traits["liveQuery"];
      if (typeof lq?.publish !== "function") return;
      void Promise.resolve(lq.publish(op, className, obj, orig)).catch((e: unknown) =>
        console.error("[ZenithRestCrud] LiveQuery publish failed:", e)
      );
    };

    /**
     * A write that brings fields the schema does not declare needs the CLP's `addField` (crud.guard.ts). `row`: the
     * object an update changes, whose pointers may grant it; a new object has none that can.
     */
    const mayAddFields = (
      className: string,
      def: Doc | null,
      keys: string[],
      caller: Caller,
      row?: Doc,
    ) => {
      if (!def || caller.master) return;
      const added = undeclaredFields(def, keys);
      const allowed = () =>
        row
          ? clpRowAllows(def.clp, "addField", caller, row)
          : clpAllowsClass(def.clp, "addField", caller);
      if (added.length && !allowed()) {
        throw forbidden(
          `Permission denied for action addField on class ${className}: ${
            added.slice(0, 5).join(", ")
          }.`,
        );
      }
    };

    /** Collections that were there before anybody declared them as classes: perhaps a piece's own, left as they are. */
    const undeclared = new Set<string>();
    /**
     * The first object the master key saves in a class that does not exist makes the class, as in Parse Server, but
     * closed: nobody else reads or writes it until its CLP says so.
     */
    const declareForMaster = async (className: string) => {
      if (isServerClass(className) || undeclared.has(className) || !schema.defineClass) return;
      if (await schema.resolve(className)) return;
      const existing: string[] = await db.listClasses().catch(() => [className]);
      if (existing.includes(className)) return void undeclared.add(className);
      const nobody = Object.fromEntries(
        ["find", "count", "get", "create", "update", "delete", "addField"].map((op) => [op, {}]),
      );
      await schema.defineClass(className, {}, { clp: nobody });
    };

    /** Checks that `caller` may run `op` on `className`; returns its schema (or null for the master key). */
    const classFor = async (className: string, op: ClpOp, caller: Caller, creating = false) => {
      clientClassName(className);
      if (caller.readOnly) {
        if (CRUD_WRITES.has(op)) throw readOnlyRefusal(op);
        checkReadOnlyClass(className);
        // A collection nobody declared as a class is a piece's own state.
        if (!isServerClass(className) && !await schema.resolve(className)) {
          throw forbidden(
            `Class ${className} has no schema: read-only master access cannot read it.`,
          );
        }
      }
      if (caller.master) {
        if (creating) await declareForMaster(className);
        return null;
      }
      // A device registers, reads and updates its own installation (installations.ts); the rest is master.
      if (className === INSTALLATION && (op === "create" || op === "get" || op === "update")) {
        return null;
      }
      // A signed-in user reads and saves its own profile (users-self.ts); readFor checks that it is its own.
      if (className === USER && (op === "get" || op === "update") && caller.user) return null;
      if (isServerClass(className)) {
        throw forbidden(`Class ${className} is reserved for the master key.`);
      }
      let def = await schema.resolve(className);
      if (!def && creating && allowClientClassCreation) {
        // Never adopt a collection that already exists: it may be a trait's internal data.
        const existing: string[] = await db.listClasses().catch(() => [className]);
        if (!existing.includes(className)) def = await schema.defineClass(className, {});
      }
      if (!def) {
        throw forbidden(`This user is not allowed to access non-existent class: ${className}`);
      }
      if (!clpAllows(def.clp, op, caller)) {
        // As Parse Server: without a session where the rule asks for one, 101.
        if (!caller.user && def.clp?.[op]?.requiresAuthentication === true) {
          throw new ZenithError(
            ZenithErrorCode.OBJECT_NOT_FOUND,
            "Permission denied, user needs to be authenticated.",
            404,
          );
        }
        throw forbidden(`Permission denied for action ${op} on class ${className}.`);
      }
      return def;
    };

    /**
     * The CLP of `className` whose `protectedFields` apply to `caller` (protected-fields.ts); none for the master
     * key. `def`: the schema classFor already resolved, when it did.
     */
    const clpFor = async (className: string, caller: Caller, def?: Doc | null) => {
      if (caller.master) return null;
      return ((def ?? await schema.resolve?.(className))?.clp ?? null) as Doc | null;
    };

    /**
     * `row` as `caller` may see it: without the fields the class's `protectedFields` hide from it, and without
     * secrets for read-only master access.
     */
    const shown = (
      className: string,
      clp: Doc | null,
      caller: Caller,
      row: Doc,
      hide?: ReadonlySet<string>,
    ) =>
      caller.readOnly
        ? redactSecrets(row, { hide }) as Doc
        : clp
        ? hideProtectedFields(className, clp, caller, row)
        : row;

    /** The declared fields of a class, by name. */
    const fieldsOf = async (className: string): Promise<Doc> =>
      (await schema.resolve(className))?.fields ?? {};

    /** The `sensitive` fields of a class, which read-only master access does not see; none for any other caller. */
    const hiddenOf = async (className: string, caller: Caller) =>
      caller.readOnly ? hiddenFields(className, await fieldsOf(className)) : undefined;

    /**
     * Checks a `$text`: it matches on every field of the class's text index and not only on the one it names, so all of
     * them have to be the caller's to read. Read-only master access does not make the index that is missing.
     */
    const checkText = async (className: string, where: Doc, caller: Caller) => {
      const named = textFields(where);
      if (!named.length) return;
      if (!db.supports?.("listIndexes")) throw ZenithErrors.invalidQuery("$text needs MongoDB.");
      const def = await schema.resolve(className);
      const fields: Doc = def?.fields ?? {};
      for (const f of named) {
        const type = fields[f.split(".")[0]]?.type;
        if (def && !type) {
          throw ZenithErrors.invalidQuery(`Field ${f} does not exist on class ${className}.`);
        }
        if (def && !["String", "Array", "Object"].includes(type)) {
          throw ZenithErrors.invalidQuery(`$text searches in text: ${f} is a ${type}.`);
        }
      }
      if (caller.master && !caller.readOnly) return;
      const index: StoredIndex | undefined = (await db.listIndexes(className) as StoredIndex[])
        .find((i) => Object.values(i.fields).includes("text"));
      if (caller.readOnly && !index) {
        throw ZenithErrors.invalidQuery(
          `$text: class ${className} has no text index, and read-only master access does not make one.`,
        );
      }
      const searched = index ? Object.keys(index.fields) : named;
      const clp = await clpFor(className, caller, def);
      if (searched.includes("$**")) {
        // It holds whatever text the objects have.
        if (caller.readOnly || classProtectedFields(clp, caller).length) {
          throw forbidden(`This user is not allowed to query every field on class ${className}`);
        }
      } else if (caller.readOnly) {
        checkReadOnlyFields(className, searched, fields);
        checkReadOnlyComparison(className, searched, fields);
      } else checkProtectedQuery(className, clp, caller, {}, undefined, searched);
    };

    /** The `where` of a query as `caller` may send it: only the master key with full access skips the checks. */
    const whereFor = async (
      className: string,
      where: unknown,
      caller: Caller,
      order?: string,
      extra: string[] = [],
    ): Promise<Doc> => {
      const full = caller.master && !caller.readOnly;
      const checked = full ? (where ?? {}) as Doc : clientWhere(where);
      await checkText(className, checked, caller);
      if (full) return checked;
      if (caller.readOnly) {
        checkReadOnlyFields(className, [
          ...queryKeys(checked),
          ...(order ? order.split(",") : []),
          ...extra,
        ], await fieldsOf(className));
      }
      return checked;
    };

    /**
     * Expands the `include`d pointers of `objs` that the caller may read; the others stay pointers. `includes` comes
     * from includeList: dotted paths (`post.author`) after their parents, so each level expands inside the objects
     * the previous one brought. A field may hold a pointer or an array of pointers. Each class passes its CLP `get`
     * once, its objects are read in one query per path and class with the caller's read ACL, and each object is
     * checked against its ACL again before it replaces its pointer.
     */
    const expandAll = async (objs: Doc[], includes: string[], caller: Caller) => {
      let budget = MAX_INCLUDED_OBJECTS;
      for (const path of includes) {
        const parts = path.split(".");
        const last = parts.pop()!;
        // The objects that hold the field at this level: the results, or the objects earlier paths expanded.
        let holders: Doc[] = objs;
        for (const part of parts) {
          holders = holders.flatMap((h) => {
            const v = h?.[part];
            return (Array.isArray(v) ? v : [v]).filter((x) => x?.__type === "Object");
          });
        }
        const wanted = new Map<string, Set<string>>();
        for (const h of holders) {
          const v = h?.[last];
          for (const p of Array.isArray(v) ? v : [v]) {
            if (isPointer(p) && (p as Doc).__type !== "Object") {
              if (!wanted.has(p.className)) wanted.set(p.className, new Set());
              wanted.get(p.className)!.add(p.objectId);
            }
          }
        }
        for (const ids of wanted.values()) budget -= ids.size;
        if (budget < 0) {
          throw ZenithErrors.invalidQuery(
            `include would read more than ${MAX_INCLUDED_OBJECTS} objects; lower the limit or the include paths.`,
          );
        }
        const found = new Map<string, Doc>();
        for (const [className, ids] of wanted) {
          let clp: Doc | null;
          let def: Doc | null;
          try {
            def = await classFor(className, "get", caller);
            clp = await clpFor(className, caller, def);
          } catch (_e) {
            continue; // not readable: its pointers stay
          }
          // A profile through `include`: only the caller's own, as GET /users/:id (users-self.ts).
          const self = className === USER && !caller.master;
          const rows: Doc[] = await db.find(
            className,
            self
              ? { objectId: { $in: [...ids] } }
              : readFilter(className, { objectId: { $in: [...ids] } }, caller, def, "get"),
            { limit: ids.size },
          );
          const hide = await hiddenOf(className, caller);
          for (const r of rows) {
            const readable = self
              ? isOwnProfile(r, "r", caller)
              : rowReadable(className, r, caller, def, "get");
            if (readable) {
              found.set(`${className}$${r.objectId}`, {
                ...shown(className, clp, caller, self ? publicProfile(r) : r, hide),
                __type: "Object",
                className,
              });
            }
          }
        }
        const swap = (p: unknown) =>
          isPointer(p) && (p as Doc).__type !== "Object"
            ? structuredClone(found.get(`${p.className}$${p.objectId}`)) ?? p
            : p;
        for (const h of holders) {
          if (!h || !(last in h)) continue;
          h[last] = Array.isArray(h[last]) ? h[last].map(swap) : swap(h[last]);
        }
      }
      return objs;
    };

    /** The objectIds in the Relation `key` of `owner`, if the caller may read the owner (101 otherwise). */
    const relatedIds = async (
      owner: { className: string; objectId: string },
      key: string,
      caller: Caller,
    ): Promise<string[]> => {
      const def = await classFor(owner.className, "get", caller);
      const row = await readFor(owner.className, owner.objectId, "get", caller, def);
      // A protected relation is not read through its members either.
      const clp = await clpFor(owner.className, caller, def);
      if (clp && rowProtectedFields(owner.className, clp, caller, row).includes(key)) {
        throw forbidden(`This user is not allowed to query ${key} on class ${owner.className}`);
      }
      const rows: Doc[] = await db.find(joinClass(key, owner.className), {
        owningId: owner.objectId,
      }, { limit: MAX_RELATED + 1 });
      if (rows.length > MAX_RELATED) {
        throw ZenithErrors.invalidQuery(
          `The relation ${key} has more than ${MAX_RELATED} objects; query its class with a narrower where.`,
        );
      }
      return rows.map((r) => String(r.relatedId));
    };

    /** Join collections whose indexes this process has already ensured: one row per pair, and by member. */
    const indexedJoins = new Set<string>();
    const indexJoin = async (join: string) => {
      if (indexedJoins.has(join)) return;
      await createJoinIndexes(db, join);
      indexedJoins.add(join);
    };

    /**
     * A condition on the Relation `key` of `className` by its members, as Parse has it (`equalTo("likes", user)`,
     * `$in`, `$ne`, `$nin`), as a condition on the objectId; undefined when `v` is not one. The caller can only name
     * members it may read, as with `$relatedTo`: for a user, of `_User`, itself. Any other matches nothing, whether
     * it exists or not.
     */
    const relationCondition = async (
      className: string,
      key: string,
      v: unknown,
      caller: Caller,
      budget: { left: number },
    ): Promise<Doc | undefined> => {
      if (!v || typeof v !== "object" || Array.isArray(v) || (v as Doc).__type === "Relation") {
        return undefined;
      }
      const ops: Doc = isPointer(v) ? { $eq: v } : v as Doc;
      const names = Object.keys(ops);
      const members = names.flatMap((op) => ops[op]);
      if (
        !names.length || !names.every((op) => ["$eq", "$ne", "$in", "$nin"].includes(op)) ||
        !members.every(isPointer) ||
        (await schema.resolve(className))?.fields?.[key]?.type !== "Relation"
      ) return undefined;
      const join = joinClass(key, className);
      const out: Doc[] = [];
      for (const op of names) {
        if (--budget.left < 0) {
          throw ZenithErrors.invalidQuery(`At most ${MAX_SUBQUERIES} subqueries per query.`);
        }
        const wanted = new Map<string, Set<string>>();
        for (const p of [ops[op]].flat() as Doc[]) {
          wanted.set(p.className, (wanted.get(p.className) ?? new Set()).add(String(p.objectId)));
        }
        const ids: string[] = [];
        for (const [target, some] of wanted) {
          if (caller.master) ids.push(...some);
          else if (target === USER) {
            if (caller.user && some.has(caller.user.objectId)) ids.push(caller.user.objectId);
          } else {
            const def = await classFor(target, "get", caller);
            const rows: Doc[] = await db.find(
              target,
              readFilter(target, { objectId: { $in: [...some] } }, caller, def, "get"),
              { limit: some.size },
            );
            ids.push(
              ...rows.filter((r) => rowReadable(target, r, caller, def, "get")).map((r) =>
                String(r.objectId)
              ),
            );
          }
        }
        let owners: Doc[] = [];
        if (ids.length) {
          await indexJoin(join);
          owners = await db.find(join, { relatedId: { $in: ids } }, { limit: MAX_RELATED + 1 });
        }
        if (owners.length > MAX_RELATED) {
          throw ZenithErrors.invalidQuery(
            `More than ${MAX_RELATED} objects have those members in ${key}; narrow the query.`,
          );
        }
        const found = [...new Set(owners.map((r) => String(r.owningId)))];
        out.push({ objectId: { [op === "$ne" || op === "$nin" ? "$nin" : "$in"]: found } });
      }
      return out.length === 1 ? out[0] : { $and: out };
    };

    /**
     * Checks a write's Relation changes before it is stored: every object added must exist and be readable by the
     * caller (CLP `get` and read ACL; 101 otherwise, so a write cannot probe hidden objects).
     *
     * `_User` is the exception: a client reads no profile but its own (users-self.ts), so looking the ids up would
     * tell a signed-in caller which users exist. Its ids are taken as given, as Parse does, and the answer is the
     * same whether they exist or not; a relation query still returns only the profiles the caller may read.
     */
    const checkRelations = async (relations: RelationChange[], caller: Caller) => {
      for (const r of relations) {
        if (!r.add.length) continue;
        clientClassName(r.className);
        const def = await classFor(r.className, "get", caller);
        if (r.className === USER && !caller.master) continue;
        const ids = [...new Set(r.add)];
        const rows: Doc[] = await db.find(
          r.className,
          readFilter(r.className, { objectId: { $in: ids } }, caller, def, "get"),
          { limit: ids.length },
        );
        const readable = new Set(
          rows.filter((x) => rowReadable(r.className, x, caller, def, "get")).map((x) =>
            String(x.objectId)
          ),
        );
        const missing = ids.find((id) => !readable.has(id));
        if (missing) throw ZenithErrors.notFound(r.className, missing);
      }
    };

    /** Applies checked Relation changes of `owner` (`className/objectId`) to its join collections. */
    const applyRelations = async (
      className: string,
      objectId: string,
      relations: RelationChange[],
    ) => {
      for (const r of relations) {
        const join = joinClass(r.key, className);
        await indexJoin(join);
        for (const relatedId of new Set(r.add)) {
          if (await db.findOne(join, { owningId: objectId, relatedId })) continue;
          try {
            await db.insert(join, { owningId: objectId, relatedId });
          } catch (e) {
            if ((e as { code?: number }).code !== 11000) throw e; // added meanwhile
          }
        }
        if (r.remove.length) {
          await db.delete(join, { owningId: objectId, relatedId: { $in: [...new Set(r.remove)] } });
        }
      }
    };

    /** `include`, `keys` and `excludeKeys` of a query. `*` or `includeAll`: every pointer the objects have. */
    const shape = (query: Record<string, any>) => {
      const keys = keyList(query.keys ?? query.fields);
      const exclude = keyList(query.excludeKeys);
      const named = String(query.include ?? "").split(",").map((p) => p.trim());
      const all = named.includes("*") || query.includeAll === true || query.includeAll === "true";
      const asked = [
        // A value that is not text is refused by includeList.
        ...(typeof (query.include ?? "") === "string" ? named.filter((p) => p !== "*") : []),
        ...includesOf([...keys, ...exclude]),
      ];
      if (typeof (query.include ?? "") !== "string") includeList(query.include);
      return { keys, exclude, all, includes: includeList(asked.join(",")) };
    };
    type Shape = ReturnType<typeof shape>;

    /** Expands what the query includes; its keys, with the fields `includeAll` brings (Parse adds them). */
    const include = async (rows: Doc[], q: Shape, caller: Caller): Promise<string[]> => {
      if (!q.all) {
        await expandAll(rows, q.includes, caller);
        return q.keys;
      }
      const found = [
        ...new Set(
          rows.flatMap((r) =>
            Object.keys(r).filter((k) =>
              (Array.isArray(r[k]) ? r[k] : [r[k]]).some((v: unknown) =>
                isPointer(v) && (v as Doc).__type === "Pointer"
              )
            )
          ),
        ),
      ];
      await expandAll(rows, includeList([...found, ...q.includes].join(",")), caller);
      return q.keys.length ? [...q.keys, ...found.filter((k) => !q.keys.includes(k))] : [];
    };

    /** What the client sent, Parse operations included, against the declared field types: 111 on a mismatch. */
    const checkTypes = (className: string, sent: Doc) => {
      const errors: string[] = schema.typeErrors?.(className, sent) ?? [];
      if (errors.length) {
        throw new ZenithError(ZenithErrorCode.INCORRECT_TYPE, errors.join("; "), 400);
      }
    };

    /**
     * The schema's check of a write (schema.trait.ts): the fields in `keys` (all of `data` if omitted) against their
     * declared Parse types (111), and the required fields (142). Values already stored are not checked.
     */
    const validate = (className: string, data: Doc, keys?: Iterable<string>) => {
      if (className === USER) refuseCredentials(data, keys);
      const r = schema.validate?.(className, data, keys);
      if (r && !r.valid) {
        const detail = r.errors.join("; ");
        throw r.code === ZenithErrorCode.INCORRECT_TYPE
          ? new ZenithError(ZenithErrorCode.INCORRECT_TYPE, detail, 400)
          : ZenithErrors.validationFailed(detail);
      }
    };

    /** The db trait as security/tenant-acl.ts's scoped writes call an adapter. */
    const rowWriter = () => ({
      ...(db.supports?.("deleteIf") && db.supports?.("updateIf")
        ? {
          deleteIf: (c: string, id: string, w: Doc) => db.deleteIf(c, id, w),
          updateIf: (c: string, id: string, w: Doc, d: Doc) => db.updateIf(c, id, w, d),
        }
        : {}),
      findOne: (c: string, q: { where: Doc }) => db.findOne(c, q.where),
      update: (c: string, id: string, d: Doc) => db.update(c, id, d),
      delete: (c: string, id: string) => db.delete(c, id),
    });

    /**
     * Reads `objectId` if the caller may run `op` on it (ACL, pointer permissions, customer): otherwise 101, whether
     * it exists or not. `def`: the schema `classFor` resolved for that `op` (null where no CLP applies).
     */
    const readFor = async (
      className: string,
      objectId: string,
      op: "get" | "update" | "delete",
      caller: Caller,
      def: Doc | null,
      ctx?: any,
    ) => {
      const perm = op === "get" ? "r" : "w";
      const obj = typeof objectId === "string" && objectId
        ? await db.read(className, objectId)
        : null;
      const allowed = obj &&
        (className === INSTALLATION
          ? installationAllows(obj, perm, caller, ctx?.installationId)
          : className === USER && !caller.master
          ? isOwnProfile(obj, perm, caller)
          : aclAllows(obj.ACL, perm, caller)) &&
        (def === null || clpRowAllows(def.clp, op, caller, obj)) &&
        tenantRowAllows(className, obj, caller);
      if (!allowed) {
        throw ZenithErrors.notFound(className, objectId);
      }
      return obj;
    };

    /**
     * Runs the subqueries of `where` as the caller and replaces each with a plain condition:
     * `$inQuery`/`$notInQuery` with one on the pointer's objectId (`field.objectId` `$in`/`$nin` the
     * ids it may read), `$select`/`$dontSelect` with `field` `$in`/`$nin` the `key` values of the
     * objects it may read. Each subquery passes the CLP `find` of its class and its read ACL, as a
     * find on that class would, so a subquery cannot tell whether hidden objects exist. A subquery
     * that matches more than MAX_SUBQUERY_RESULTS objects is an error rather than a cut list: a cut
     * `$nin` would let hidden objects through.
     */
    const resolveSubqueries = async (
      className: string,
      where: Doc,
      caller: Caller,
      budget = { left: MAX_SUBQUERIES },
    ): Promise<Doc> => {
      const out: Doc = {};
      const extra: Doc[] = [];
      for (const [k, v] of Object.entries(where)) {
        if ((k === "$or" || k === "$and" || k === "$nor") && Array.isArray(v)) {
          const subs: Doc[] = [];
          for (const sub of v) subs.push(await resolveSubqueries(className, sub, caller, budget));
          out[k] = subs;
          continue;
        }
        if (k === "$relatedTo") {
          // The objects in the owner's Relation: their objectIds, read once the caller may read the owner.
          if (--budget.left < 0) {
            throw ZenithErrors.invalidQuery(`At most ${MAX_SUBQUERIES} subqueries per query.`);
          }
          const r = v as Doc;
          const owner = r?.object;
          if (!isPointer(owner) || typeof r?.key !== "string") {
            throw ZenithErrors.invalidQuery("$relatedTo takes { object, key }.");
          }
          extra.push({ objectId: { $in: await relatedIds(owner, r.key, caller) } });
          continue;
        }
        if (
          v && typeof v === "object" && !Array.isArray(v) &&
          SUBQUERIES.some(([op]) => op in v)
        ) {
          const rest: Doc = { ...v };
          for (const [op] of SUBQUERIES) delete rest[op];
          if (Object.keys(rest).length) out[k] = rest;
          for (const [op, to] of SUBQUERIES) {
            const sub = (v as Doc)[op];
            if (sub === undefined) continue;
            if (--budget.left < 0) {
              throw ZenithErrors.invalidQuery(`At most ${MAX_SUBQUERIES} subqueries per query.`);
            }
            if (op === "$select" || op === "$dontSelect") {
              extra.push({ [k]: { [to]: await subqueryValues(op, sub, caller, budget) } });
              continue;
            }
            const ids = await subqueryIds(op, sub, caller, budget);
            // A Relation holds no pointer to compare with: its members are in the join collection. Before, the
            // condition was on a field that does not exist, so `$inQuery` found nothing and `$notInQuery` everything.
            const members = await relationCondition(
              className,
              k,
              {
                [to]: ids.map((objectId) => ({
                  __type: "Pointer",
                  className: sub.className,
                  objectId,
                })),
              },
              caller,
              budget,
            );
            extra.push(members ?? { [`${k}.objectId`]: { [to]: ids } });
          }
          continue;
        }
        const members = await relationCondition(className, k, v, caller, budget);
        if (members) extra.push(members);
        else out[k] = v;
      }
      if (extra.length) out.$and = [...(out.$and ?? []), ...extra];
      return out;
    };

    /** The objects of a `{ className, where }` subquery the caller may read, at most MAX_SUBQUERY_RESULTS. */
    const subqueryRows = async (
      op: string,
      sub: Doc,
      caller: Caller,
      budget: { left: number },
      selectKey?: string,
    ): Promise<Doc[]> => {
      if (!sub || typeof sub !== "object" || Array.isArray(sub)) {
        throw ZenithErrors.invalidQuery(`${op} needs a subquery { className, where }.`);
      }
      const className = sub.className;
      const order = clientOrder(sub.order);
      const paging = clientPaging(sub.limit ?? MAX_SUBQUERY_RESULTS + 1, sub.skip, Infinity);
      const def = await classFor(className, "find", caller);
      const inner = await whereFor(
        className,
        sub.where,
        caller,
        order,
        selectKey ? [selectKey] : [],
      );
      // A subquery may not match on, or collect, a field the class protects from the caller.
      checkProtectedQuery(
        className,
        await clpFor(className, caller, def),
        caller,
        inner,
        order,
        selectKey ? [selectKey] : [],
      );
      const filter = readFilter(
        className,
        await resolveSubqueries(className, inner, caller, budget),
        caller,
        def,
        "find",
      );
      const limit = Math.min(paging.limit, MAX_SUBQUERY_RESULTS + 1);
      // MongoDB reads a limit of 0 as none.
      const rows: Doc[] = limit === 0 ? [] : await db.find(className, filter, {
        limit,
        ...(paging.skip ? { skip: paging.skip } : {}),
        ...(order ? { order } : {}),
      });
      if (rows.length > MAX_SUBQUERY_RESULTS) {
        throw ZenithErrors.invalidQuery(
          `A subquery on ${className} matches more than ${MAX_SUBQUERY_RESULTS} objects; narrow its where.`,
        );
      }
      return rows.filter((r) => rowReadable(className, r, caller, def, "find"));
    };

    const subqueryIds = async (op: string, sub: Doc, caller: Caller, budget: { left: number }) =>
      (await subqueryRows(op, sub, caller, budget)).map((r) => String(r.objectId));

    /**
     * The distinct `key` values of the objects a `$select`/`$dontSelect` subquery matches for the caller, as Parse
     * collects them (a dotted key reads into nested objects); objects without the key add nothing.
     */
    const subqueryValues = async (
      op: string,
      sel: Doc,
      caller: Caller,
      budget: { left: number },
    ): Promise<unknown[]> => {
      if (
        !sel || typeof sel !== "object" || Array.isArray(sel) || typeof sel.key !== "string" ||
        !sel.key || !sel.query || typeof sel.query !== "object"
      ) {
        throw ZenithErrors.invalidQuery(`${op} takes { query: { className, where }, key }.`);
      }
      const rows = await subqueryRows(op, sel.query, caller, budget, sel.key);
      const path = sel.key.split(".");
      const values = new Map<string, unknown>();
      for (const row of rows) {
        let x: unknown = row;
        for (const part of path) {
          x = x && typeof x === "object" && Object.hasOwn(x, part) ? (x as Doc)[part] : undefined;
        }
        if (x === undefined) continue;
        // The adapter answers the timestamps as ISO strings: compared as the dates they are.
        if ((sel.key === "createdAt" || sel.key === "updatedAt") && typeof x === "string") {
          x = { __type: "Date", iso: x };
        }
        values.set(`${x instanceof Date ? "date" : typeof x}:${JSON.stringify(x)}`, x);
      }
      return [...values.values()];
    };

    /**
     * Fresh signed URLs for the files in what a read returns (storage.trait.ts, signFileFields): only for files the
     * caller may read. `ctx.fileUrlBase` is set by the routes from the request; other callers get publicServerURL.
     */
    const signFiles = async (objects: Doc[], caller: Caller, ctx: any) => {
      // A signed link opens the file by itself: read-only access gets the name, not the content.
      if (caller.readOnly) return;
      const storage = deps.traits["storage"];
      if (typeof storage?.signFileFields !== "function" || objects.length === 0) return;
      await storage.signFileFields(objects, caller, { base: ctx?.fileUrlBase, appId: ctx?.appId });
    };

    /** A write to `_Role` changes who holds which role: forget the cached role sets (security/roles.ts). */
    const rolesChanged = (className: string) => {
      if (className === "_Role") invalidateRoleCaches();
    };

    /** API keys only do what their scopes cover; batch operations go through here too. */
    const keyMayDo = (ctx: any, op: DataOperation, className: string) => {
      if (ctx?.readOnly && op !== "read") throw readOnlyRefusal(op);
      const why = missingKeyScope(ctx ?? {}, dataScope(op, className));
      if (why) throw new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, why, 403);
    };

    /**
     * A unique index refused the write (MongoDB E11000): Parse's 137, without the index name or the value the
     * driver's message carries. The installation path keeps the raw error: it retries on it.
     */
    const duplicateAs137 = (className: string) => (e: unknown): never => {
      const err = e as { code?: number; message?: string };
      if (/extract geo keys/i.test(String(err?.message ?? ""))) {
        // The field has a 2dsphere index: a polygon whose sides cross, mostly.
        throw new ZenithError(
          ZenithErrorCode.INCORRECT_TYPE,
          "A GeoPoint or Polygon of the object is not a valid shape for its 2dsphere index.",
          400,
        );
      }
      const dup = err?.code === 11000 || err?.code === 11001 ||
        /\bE11000\b/.test(String(err?.message ?? ""));
      if (dup && className !== INSTALLATION) {
        throw new ZenithError(
          ZenithErrorCode.DUPLICATE_VALUE,
          "A duplicate value for a field with unique values was provided",
          400,
        );
      }
      throw e;
    };

    /** Stores a checked new object: validation, beforeSave/afterSave, events, LiveQuery. */
    const insert = async (
      className: string,
      data: Doc,
      caller: Caller,
      ctx: any,
      relations: RelationChange[] = [],
      cw?: CloudWrite,
    ) => {
      const triggers = cw?.triggers !== false;
      const request = { ...hooks(caller, ctx), object: data };
      // The schema's defaultValue fills what the client leaves out (Parse Server), before it is validated.
      schema?.applyDefaults?.(className, data);
      validate(className, data);
      if (triggers) await cloud.runBeforeSave(className, request);
      // A trigger may write an ACL as Parse does (`read`, `write`): it is stored as any other.
      if (data.ACL !== undefined) data.ACL = cloudAcl(data.ACL);
      // A beforeSave trigger may change the object (Parse Server); the result is validated again.
      for (const k of ["objectId", "createdAt", "updatedAt"]) delete data[k];
      // Cloud Code may date what it imports (Zen.DB.insert kept a createdAt it was given); a client never.
      if (cw?.createdAt !== undefined) data.createdAt = cw.createdAt;
      if (cw?.updatedAt !== undefined) data.updatedAt = cw.updatedAt;
      // The server's Cloud Code may choose the id (Parse's allowCustomObjectId, as Zen.DB did before 0.3.17).
      if (cw?.objectId !== undefined) data.objectId = cw.objectId;
      validate(className, data);
      const created = forClient(
        await db.create(className, data).catch(duplicateAs137(className)),
      );
      if (relations.length) await applyRelations(className, created.objectId, relations);
      await onceStored(async () => {
        rolesChanged(className);
        if (triggers) await cloud.runAfterSave(className, { ...request, object: created });
        if (cw?.silent) return;
        deps.traits["events"]?.emit?.(`${className}.created`, created);
        liveQuery("create", className, created);
      });
      return created;
    };

    /** The request-shaped context of a Cloud Code write: only its customer. */
    const cloudCtx = (run: CloudRun) => ({ tenantId: run.tenantId });

    /** A Cloud Code write: its ACL read as Parse reads one, and its triggers unless the server turns them off. */
    const cloudWrite = (caller: Caller, run: CloudRun): CloudWrite => {
      if (run.triggers === false && !caller.master) {
        throw forbidden("Skipping triggers (triggers: false) needs useMasterKey.");
      }
      return { triggers: run.triggers !== false };
    };

    const checkedObjectId = (id: unknown): string => {
      if (typeof id === "string" && CHOSEN_OBJECT_ID.test(id)) return id;
      throw new ZenithError(
        ZenithErrorCode.INCORRECT_TYPE,
        "objectId: 1 to 64 letters, digits, - or _.",
        400,
      );
    };

    /**
     * The objectId Cloud Code passed to Zen.DB.insert: kept with useMasterKey (or in a job), refused (119) as a user
     * rather than dropped, so code that relies on it for idempotency does not silently create twins.
     */
    const chosenObjectId = (id: unknown, caller: Caller): { objectId?: string } => {
      if (id === undefined || id === null) return {};
      if (!caller.master) {
        throw forbidden("Choosing the objectId of a new object needs useMasterKey.");
      }
      return { objectId: checkedObjectId(id) };
    };

    /** The one a client passed, with `allowCustomObjectId`: as in Parse, it cannot leave it out. */
    const clientObjectId = (className: string, id: unknown): { objectId?: string } => {
      if (!allowCustomObjectId || className.startsWith("_")) return {};
      if (id === undefined || id === null || id === "") {
        throw new ZenithError(
          ZenithErrorCode.MISSING_OBJECT_ID,
          "objectId must not be empty, null or undefined",
          400,
        );
      }
      return { objectId: checkedObjectId(id) };
    };

    const objectChanged = (className: string) =>
      new ZenithError(
        ZenithErrorCode.OBJECT_CHANGED,
        `This ${className} changed after the version in Zen-If-Updated-At.`,
        409,
      );
    /**
     * `Zen-If-Updated-At`: the write only goes on while the object is the version the client read (650 otherwise).
     * Gives the condition for the database, so another write in between is refused too.
     */
    const whileUnchanged = (className: string, existing: Doc, ctx: any): Doc | undefined => {
      const expected = ctx?.ifUpdatedAt;
      if (expected === undefined) return undefined;
      const at = Date.parse(expected);
      if (Number.isNaN(at)) {
        throw ZenithErrors.invalidQuery("Zen-If-Updated-At must be an ISO 8601 date.");
      }
      if (Date.parse(existing.updatedAt) !== at) throw objectChanged(className);
      return { updatedAt: existing.updatedAt };
    };

    /** Creates an object: a request's (`createObject`) or Cloud Code's (`cloudCreate`, with `cw`). */
    const create = async (
      className: string,
      body: Record<string, any>,
      ctx: any,
      caller: Caller,
      cw?: CloudWrite,
    ) => {
      keyMayDo(ctx, "create", className);
      if (className === INSTALLATION && !caller.master) {
        if (cw) throw forbidden(`Cloud Code writes ${INSTALLATION} with useMasterKey only.`);
        return (await traitApi.saveInstallation(body, ctx)).object;
      }
      const checked = await classFor(className, "create", caller, true);
      const def = checked ?? await schema.resolve?.(className);
      const given = cw ? clientFields(body, cloudAcl) : clientFields(body);
      mayAddFields(className, checked, Object.keys(given), caller);
      // Before relation operations are taken out: an operation on tenantId is refused, not dropped.
      if (isTenantScoped(className)) {
        stampTenant(given, {
          create: true,
          requestTenant: tenantOfRequest(ctx),
          master: caller.master,
        });
      }
      // After the permission checks above: a refused write answers 119, whatever its types.
      checkTypes(className, given);
      const { data: fields, relations } = relationOps(
        given,
        (k) => relationClassOf(null, def, k),
      );
      // The server's Cloud Code relates what it names, as Zen.DB always did; a user only what it may read.
      if (!(cw && caller.master)) await checkRelations(relations, caller);
      const data = opsOnCreate(fields);
      if (!data.ACL && !caller.master) data.ACL = defaultAcl(caller);
      const created = await insert(
        className,
        data,
        caller,
        ctx,
        relations,
        // The id its request id gives it (idempotency.ts), so that a repeat never makes a twin.
        !cw
          ? {
            triggers: true,
            objectId: ctx?.newObjectId,
            ...clientObjectId(className, body?.objectId),
          }
          : {
            ...cw,
            ...(typeof body?.createdAt === "string" || body?.createdAt instanceof Date
              ? { createdAt: body.createdAt }
              : {}),
            ...chosenObjectId(body?.objectId, caller),
          },
      );
      return shown(className, await clpFor(className, caller, def), caller, created);
    };

    /** Updates an object: a request's (`updateObject`) or Cloud Code's (`cloudUpdate`, with `cw`). */
    const update = async (
      className: string,
      objectId: string,
      body: Record<string, any>,
      ctx: any,
      caller: Caller,
      cw?: CloudWrite,
    ) => {
      keyMayDo(ctx, "write", className);
      if (cw && !caller.master && className === INSTALLATION) {
        throw forbidden(`Cloud Code writes ${INSTALLATION} with useMasterKey only.`);
      }
      const checked = await classFor(className, "update", caller);
      const def = checked ?? await schema.resolve?.(className);
      const scoped = isTenantScoped(className) && !caller.master;
      if (scoped) requireRequestTenant(caller.requestTenant, false);
      const existing = await readFor(className, objectId, "update", caller, checked, ctx);
      const unchanged = whileUnchanged(className, existing, ctx);
      // Into an Object field, where the database writes only that part: two at once must not undo each other.
      const nested = !className.startsWith("_") && !!db.supports?.("nestedWrites");
      const sent = clientFields(body, cw ? cloudAcl : undefined, nested);
      const roots = [...new Set(Object.keys(sent).map(rootOf))];
      for (const k of Object.keys(sent)) {
        if (k.includes(".") && def?.fields?.[rootOf(k)]?.sensitive) {
          throw ZenithErrors.validationFailed(`${rootOf(k)} is encrypted: write the whole field.`);
        }
      }
      mayAddFields(className, checked, roots, caller, existing);
      if (isTenantScoped(className)) {
        stampTenant(sent, {
          create: false,
          requestTenant: tenantOfRequest(ctx),
          master: caller.master,
        });
      }
      checkTypes(className, sent);
      const extracted = relationOps(sent, (k) => relationClassOf(existing, def, k));
      let fields = extracted.data;
      if (!(cw && caller.master)) await checkRelations(extracted.relations, caller);
      // A user saving its own profile: what users-self.ts lets it change (no credentials, no server fields). Parse's
      // `authData` (`linkWith`, `_unlinkFrom`) links or unlinks providers of the caller's own account in engine-auth
      // (`engineAuth.social`, account-identities.ts): only the owner with a Parse session, and it is never stored in
      // the profile. The master key gets no linking path. The link runs last, once beforeSave, the validation and the
      // profile write succeeded: a refused write links nothing.
      let link: (() => Promise<void>) | undefined;
      if (className === USER && !caller.master) {
        const { authData, ...rest } = fields;
        fields = ownProfileWrite(rest, existing);
        if (authData !== undefined) {
          if (committing.getStore()) {
            throw forbidden(
              "authData cannot change in a transaction: engine-auth is not part of it.",
            );
          }
          const um = deps.traits["user-manager"];
          const linker = um?.linkAuthData;
          if (typeof linker !== "function") ownProfileWrite({ authData }, existing); // 119, as before
          const token = typeof ctx?.sessionToken === "string" ? ctx.sessionToken : "";
          // Everything the link needs is checked now, so a write it would refuse saves nothing.
          if (typeof um?.checkAuthData === "function") {
            await um.checkAuthData(token, objectId, authData);
          }
          link = () => linker(token, objectId, authData);
        }
      }
      if (className === INSTALLATION && !caller.master) {
        fields = installationWrite(fields, caller, false);
        for (const k of ["installationId", "deviceType"]) {
          if (fields[k] !== undefined && fields[k] !== existing[k]) {
            throw ZenithErrors.validationFailed(`${k} cannot be changed.`);
          }
        }
      }
      const { store, result } = applyOps(existing, fields);
      const merged = { ...existing, ...result };
      // Only what this write changes is checked against the field types: a value already stored is not.
      const written = Object.keys(fields).map(rootOf);
      validate(className, merged, written);
      const given = structuredClone(merged);
      const triggers = cw?.triggers !== false;
      const request = { ...hooks(caller, ctx), object: merged, original: existing };
      if (triggers) await cloud.runBeforeSave(className, request);
      // What the trigger changed is saved too (Parse Server); before, only creates kept it.
      const changed = triggerChanges(given, merged);
      if (changed.ACL !== undefined) {
        changed.ACL = cloudAcl(changed.ACL);
        if (merged.ACL !== undefined) merged.ACL = changed.ACL;
      }
      // A field the trigger wrote whole takes the place of the paths into it.
      for (const k of Object.keys(store)) {
        if (k.includes(".") && rootOf(k) in changed) delete store[k];
      }
      Object.assign(store, changed);
      validate(className, merged, [...written, ...Object.keys(changed)]);
      const conditional = !!unchanged && !!db.supports?.("updateIf") && !!db.supports?.("deleteIf");
      if (conditional) {
        const done = await db.updateIf(
          className,
          objectId,
          { ...unchanged, ...(scoped ? { tenantId: caller.requestTenant! } : {}) },
          store,
        ).catch(duplicateAs137(className));
        if (!done) throw objectChanged(className);
      } else if (scoped) {
        // Only while the row is still this customer's, in the same database operation where the adapter can.
        const done = await updateInTenant(
          rowWriter(),
          className,
          objectId,
          caller.requestTenant!,
          store,
        )
          .catch(duplicateAs137(className));
        if (!done) throw ZenithErrors.notFound(className, objectId);
      }
      const updated = forClient(
        scoped || conditional
          ? await db.read(className, objectId)
          : await db.update(className, objectId, store).catch(duplicateAs137(className)),
      );
      if (extracted.relations.length) {
        await applyRelations(className, objectId, extracted.relations);
      }
      // A refused link answers its error; the profile fields of the same write stay saved.
      if (link) await link();
      const original = forClient(existing);
      await onceStored(async () => {
        rolesChanged(className);
        if (triggers) {
          await cloud.runAfterSave(className, { ...request, object: updated, original });
        }
        if (cw?.silent) return;
        deps.traits["events"]?.emit?.(`${className}.updated`, updated);
        liveQuery("update", className, updated, original);
      });
      if (className === USER && !caller.master) return publicProfile(updated);
      // The answer to a write does not carry what the caller could not read back: a field, or the whole object.
      const readable = caller.master || className === INSTALLATION ||
        aclAllows(updated.ACL, "r", caller) &&
          clpAllows(def?.clp, "get", caller) && clpRowAllows(def?.clp, "get", caller, updated);
      if (!readable) return { objectId, updatedAt: updated.updatedAt };
      return shown(className, await clpFor(className, caller, def), caller, updated);
    };

    /** Deletes an object: a request's (`deleteObject`) or Cloud Code's (`cloudDelete`, with `cw`). */
    const remove = async (
      className: string,
      objectId: string,
      ctx: any,
      caller: Caller,
      cw?: CloudWrite,
    ) => {
      keyMayDo(ctx, "delete", className);
      const triggers = cw?.triggers !== false;
      const def = await classFor(className, "delete", caller);
      const scoped = isTenantScoped(className) && !caller.master;
      if (scoped) requireRequestTenant(caller.requestTenant, false);
      const existing = forClient(await readFor(className, objectId, "delete", caller, def));
      const unchanged = whileUnchanged(className, existing, ctx);
      const request = { ...hooks(caller, ctx), object: existing };
      if (triggers) await cloud.runBeforeDelete(className, request);
      // As in Parse, deleting a user takes the login with it. Cloud Code's own deletes come from engine-auth's (purge).
      const deleteLogin = deps.traits["user-manager"]?.deleteLogin;
      if (className === USER && caller.master && !cw && typeof deleteLogin === "function") {
        if (committing.getStore()) {
          throw forbidden(
            "A user cannot be deleted in a transaction: engine-auth is not part of it.",
          );
        }
        await deleteLogin(objectId);
      }
      if (unchanged && db.supports?.("deleteIf")) {
        const still = { ...unchanged, ...(scoped ? { tenantId: caller.requestTenant! } : {}) };
        if (!await db.deleteIf(className, objectId, still)) throw objectChanged(className);
      } else if (scoped) {
        if (!await deleteInTenant(rowWriter(), className, objectId, caller.requestTenant!)) {
          throw ZenithErrors.notFound(className, objectId);
        }
      } else {
        await db.delete(className, objectId);
      }
      await onceStored(async () => {
        rolesChanged(className);
        if (triggers) await cloud.runAfterDelete(className, { ...request, object: existing });
        deps.traits["events"]?.emit?.(`${className}.deleted`, existing);
        liveQuery("delete", className, existing);
      });
      return {};
    };

    /** The filter a `beforeFind` left. Anything that is not one stops the read: ignoring it would answer too much. */
    const triggerWhere = (className: string, query: Doc | undefined): Doc => {
      const where = query?.where ?? {};
      if (!query || typeof where !== "object" || Array.isArray(where)) {
        throw ZenithErrors.invalidRequest(
          `beforeFind ${className} left a query that is not valid.`,
        );
      }
      return where as Doc;
    };

    /** One push per phone: a reinstalled app keeps its token under a new installation, so the older rows go, as in Parse. */
    const dropSameToken = async (objectId: string, body: Doc) => {
      if (typeof body.deviceToken !== "string" || !body.deviceToken) return;
      const saved = await db.read(INSTALLATION, objectId);
      if (!saved?.deviceToken) return;
      await db.delete(INSTALLATION, {
        deviceToken: saved.deviceToken,
        objectId: { $ne: objectId },
        ...(saved.appIdentifier ? { appIdentifier: saved.appIdentifier } : {}),
      });
    };

    const traitApi: any = {
      /** `allowClientClassCreation` (default false): users may create classes that do not exist yet. */
      configure: (
        cfg: {
          allowClientClassCreation?: boolean;
          allowCustomObjectId?: boolean;
          idempotency?: false | { ttlSeconds?: number };
          maxLimit?: number;
        } = {},
      ) => {
        allowClientClassCreation = cfg.allowClientClassCreation === true;
        allowCustomObjectId = cfg.allowCustomObjectId === true;
        maxLimit = cfg.maxLimit ?? MAX_LIMIT;
        if (!Number.isInteger(maxLimit) || maxLimit <= 0) {
          throw new Error("maxLimit must be a whole number above 0.");
        }
        idempotency = cfg.idempotency ?? {};
        const ttl = idempotency && idempotency.ttlSeconds;
        if (ttl && (!Number.isInteger(ttl) || ttl <= 0)) {
          throw new Error("idempotency.ttlSeconds must be a whole number of seconds above 0.");
        }
      },

      listClass: async (className: string, query: Record<string, any>, ctx: any) => {
        keyMayDo(ctx, "read", className);
        const caller = callerOf(ctx);
        if (className === "_Session" && caller.user && !caller.master) {
          return await ownSessions(db, caller.user.objectId, query);
        }
        const wantCount = query.count === "1" || query.count === 1 || query.count === true;
        const def = await classFor(className, "find", caller);
        const clp = await clpFor(className, caller, def);
        if (wantCount) await classFor(className, "count", caller);
        let order = clientOrder(query.order);
        let where = await whereFor(className, query.where, caller, order);
        if (caller.readOnly && order) {
          checkReadOnlyComparison(
            className,
            order.split(",").filter((f) => !/^-?\$score$/.test(f)),
            await fieldsOf(className),
          );
        }
        checkProtectedQuery(className, clp, caller, where, order);
        // The master key gets what it asks for, as in Parse: a job that reads in batches takes a short one as the last.
        const max = caller.master ? Infinity : maxLimit;
        let { limit, skip } = clientPaging(query.limit, query.skip, max);
        // The master key's: through an index that leaves objects out, a client would learn which lack a hidden field.
        const hint = caller.master ? clientHint(query.hint) : undefined;
        const explain = clientExplain(query.explain);
        const readPreference = clientReadPreference(query.readPreference);
        const from = readPreference ? { readPreference } : {};
        // The plan shows the whole filter, with what the server adds to it, and how much there is behind.
        if (explain && !caller.master) throw forbidden("explain needs the master key.");
        const asked = String(query.keys ?? query.fields ?? "").split(",").map((k) => k.trim());
        const textScore = asked.includes("$score");
        const q = shape({
          ...query,
          keys: asked.map((k) => k === "$score" ? "score" : k).join(","),
        });
        const request = {
          ...hooks(caller, ctx),
          isGet: false,
          query: { where, order, limit, skip } as Doc,
        };
        await cloud.runBeforeFind(className, request);
        // The trigger's word, whether it changed the query or put another in its place.
        where = triggerWhere(className, request.query);
        order = clientOrder(request.query.order);
        ({ limit, skip } = clientPaging(request.query.limit, request.query.skip, Infinity));

        const resolved = await resolveSubqueries(className, where, caller);
        const filter = readFilter(className, resolved, caller, def, "find");
        if (explain) {
          if (!db.supports?.("explain")) {
            throw ZenithErrors.invalidRequest("explain needs MongoDB.");
          }
          const plan = { where: filter, limit, skip, order, hint };
          return { results: await db.explain(className, plan, explain) };
        }
        let results: Doc[] = limit === 0 ? [] : await db.find(className, filter, {
          limit,
          skip,
          order,
          ...(hint ? { hint } : {}),
          ...from,
          ...(textScore ? { textScore } : {}),
        });
        // Defence in depth: the filter already asked the database for all of it.
        results = results.filter((r) => rowReadable(className, r, caller, def, "find"));
        const keys = await include(results, q, caller);
        // Hidden before `keys` projects: a `userField:` needs its pointer even when `keys` leaves it out.
        const hide = await hiddenOf(className, caller);
        results = results.map((r) =>
          forClient(dropKeys(selectKeys(shown(className, clp, caller, r, hide), keys), q.exclude))
        );
        await signFiles(results, caller, ctx);

        const response: Doc = { results };
        if (wantCount) {
          // Counted by the database with the same read-ACL filter; without a count in the adapter, by reading.
          // The objects `count` lets the caller see, as in Parse: its pointers may differ from the ones of `find`.
          const counted = readFilter(className, resolved, caller, def, "count");
          response.count = typeof db.count === "function"
            ? await db.count(className, counted, from)
            : (await db.find(className, counted)).filter((r: Doc) =>
              rowReadable(className, r, caller, def, "count")
            ).length;
        }
        await cloud.runAfterFind(className, { ...request, results });
        return response;
      },

      getObject: async (
        className: string,
        objectId: string,
        query: Record<string, any>,
        ctx: any,
      ) => {
        keyMayDo(ctx, "read", className);
        const caller = callerOf(ctx);
        if (className === "_Session" && caller.user && !caller.master) {
          const { results } = await ownSessions(db, caller.user.objectId, { where: { objectId } });
          if (!results.length) throw ZenithErrors.notFound(className, objectId);
          return results[0];
        }
        const def = await classFor(className, "get", caller);
        const clp = await clpFor(className, caller, def);
        const q = shape(query);
        const request = {
          ...hooks(caller, ctx),
          objectId,
          isGet: true,
          query: { ...query, where: { objectId } } as Doc,
        };
        await cloud.runBeforeFind(className, request);
        const read = await readFor(className, objectId, "get", caller, def, ctx);
        // A trigger that narrows the query narrows a read by id too.
        const where = triggerWhere(className, request.query);
        if (Object.keys(where).length !== 1 || where.objectId !== objectId) {
          const narrowed = await resolveSubqueries(className, where, caller);
          const [match] = await db.find(className, { $and: [{ objectId }, narrowed] }, {
            limit: 1,
          });
          if (!match) throw ZenithErrors.notFound(className, objectId);
        }
        const keys = await include([read], q, caller);
        const obj = forClient(
          shown(className, clp, caller, read, await hiddenOf(className, caller)),
        );
        await cloud.runAfterFind(className, { ...request, object: obj });
        const visible = className === USER && !caller.master ? publicProfile(obj) : obj;
        const out = dropKeys(selectKeys(visible, keys), q.exclude);
        await signFiles([out], caller, ctx);
        return out;
      },

      /**
       * A device registers its installation (Parse `POST /installations`), with or without a session: creates its
       * `_Installation`, or updates the one with the same `installationId` if the caller owns it. `created` tells
       * 201 from 200. Rules in installations.ts.
       */
      saveInstallation: async (
        body: Record<string, any>,
        ctx: any,
        retried = false,
      ): Promise<{ object: Doc; created: boolean }> => {
        const caller = callerOf(ctx);
        if (caller.master) {
          return { object: await traitApi.createObject(INSTALLATION, body, ctx), created: true };
        }
        keyMayDo(ctx, "create", INSTALLATION);
        const header: string | undefined = ctx?.installationId || undefined;
        if (!caller.user && !header) {
          throw ZenithErrors.unauthorized(
            "Registering an installation without a user session needs the X-Parse-Installation-Id header.",
          );
        }
        const raw = clientFields(body);
        if (header && raw.installationId !== undefined && raw.installationId !== header) {
          throw ZenithErrors.validationFailed(
            "installationId does not match the X-Parse-Installation-Id header.",
          );
        }
        raw.installationId ??= header;
        const data = installationWrite(raw, caller, true);
        if (!data.installationId) {
          throw ZenithErrors.validationFailed("installationId is required.");
        }

        const [existing] = await db.find(INSTALLATION, { installationId: data.installationId }, {
          limit: 1,
        });
        if (existing) {
          // Someone else's device id: refused without touching it.
          if (!installationAllows(existing, "w", caller, header)) {
            throw ZenithErrors.duplicate("installationId");
          }
          const { installationId: _same, ...changes } = data;
          return {
            object: await traitApi.updateObject(INSTALLATION, existing.objectId, changes, ctx),
            created: false,
          };
        }
        if (!data.deviceType) throw ZenithErrors.validationFailed("deviceType is required.");
        try {
          const object = await insert(
            INSTALLATION,
            opsOnCreate({ ...data, ACL: installationAcl(caller) }),
            caller,
            ctx,
          );
          await dropSameToken(object.objectId, data);
          return { object, created: true };
        } catch (e) {
          // Another registration of the same device won the race (unique index on installationId, see mod.ts):
          // answer as if it had arrived second, through the update path and its ownership check.
          if ((e as { code?: number }).code !== 11000 || retried) throw e;
          return await traitApi.saveInstallation(body, ctx, true);
        }
      },

      createObject: async (className: string, body: Record<string, any>, ctx: any) => {
        const object = await create(className, body, ctx, callerOf(ctx));
        if (className === INSTALLATION) await dropSameToken(object.objectId, body);
        return object;
      },

      updateObject: async (
        className: string,
        objectId: string,
        body: Record<string, any>,
        ctx: any,
      ) => {
        const object = await update(className, objectId, body, ctx, callerOf(ctx));
        if (className === INSTALLATION) await dropSameToken(objectId, body);
        return object;
      },

      deleteObject: async (className: string, objectId: string, ctx: any) => {
        const caller = callerOf(ctx);
        // A session ends in engine-auth too: without its row alone, its tokens would go on.
        const endSession = deps.traits["user-manager"]?.endSession;
        const own = caller.user && !caller.master ? caller.user.objectId : undefined;
        if (
          className === "_Session" && (own || caller.master) && typeof endSession === "function"
        ) {
          keyMayDo(ctx, "delete", className);
          if (caller.readOnly) await classFor(className, "delete", caller);
          if (!await endSession(String(objectId), own)) {
            throw ZenithErrors.notFound(className, objectId);
          }
          return {};
        }
        return await remove(className, objectId, ctx, caller);
      },

      /**
       * Cloud Code's writes (`Zen.DB`, core/cloud.ts): the same checks, triggers, events and LiveQuery as /classes,
       * as `caller` (the request's user, or the server) instead of a request's credentials. `tenantId` is the
       * request's customer; `triggers: false` (the server only) skips the object's triggers.
       */
      cloudCreate: (className: string, body: Doc, caller: Caller, run: CloudRun = {}) =>
        create(className, body, cloudCtx(run), caller, cloudWrite(caller, run)),
      cloudUpdate: (
        className: string,
        objectId: string,
        body: Doc,
        caller: Caller,
        run: CloudRun = {},
      ) => update(className, objectId, body, cloudCtx(run), caller, cloudWrite(caller, run)),
      /**
       * Whether an import may write `className`: the master key only, a class with a schema, and of the server's own
       * the ones in IMPORTABLE_SERVER_CLASSES. Throws otherwise.
       */
      importable: async (className: string, ctx: any) => {
        if (!callerOf(ctx).master) throw forbidden("Importing needs the master key.");
        if (ctx?.readOnly) throw readOnlyRefusal("import");
        clientClassName(className);
        if (isServerClass(className) && !IMPORTABLE_SERVER_CLASSES.has(className)) {
          throw forbidden(
            className === USER
              ? "_User cannot be imported: accounts live in engine-auth (zen parse import brings them)."
              : `${className} is a server class and cannot be imported.`,
          );
        }
        if (!await schema.resolve(className) && !isServerClass(className)) {
          throw new ZenithError(
            ZenithErrorCode.INVALID_CLASS_NAME,
            `Class ${className} does not exist; create its schema before importing.`,
            400,
          );
        }
      },

      /**
       * Writes one imported row (data-transfer.ts), as Parse's import: its `objectId`, `createdAt` and `updatedAt` are
       * kept, and it passes the same checks of names, types, ACL and required fields as any write. The caller has
       * passed `importable`.
       */
      importObject: async (
        className: string,
        row: unknown,
        ctx: any,
        o: ImportOptions = {},
      ): Promise<{ objectId?: string; created: boolean }> => {
        if (!isPlainObject(row)) {
          throw new ZenithError(ZenithErrorCode.INVALID_JSON, "A row must be a JSON object.", 400);
        }
        const caller: Caller = { master: true, user: null };
        const { __type: _type, className: _class, objectId, createdAt, updatedAt, ...fields } = row;
        const { objectId: id } = chosenObjectId(objectId === "" ? undefined : objectId, caller);
        const dates = {
          createdAt: importedDate("createdAt", createdAt),
          updatedAt: importedDate("updatedAt", updatedAt),
        };
        const exists = !!id && !!await db.read(className, id);
        if (exists && !o.overwrite) {
          throw new ZenithError(
            ZenithErrorCode.DUPLICATE_VALUE,
            `An object with the objectId ${id} already exists.`,
            400,
          );
        }
        if (o.dryRun) {
          const def = await schema.resolve(className);
          const given = clientFields(fields, cloudAcl);
          checkTypes(className, given);
          const { data } = relationOps(given, (k) => relationClassOf(null, def, k));
          if (!exists) {
            const made = opsOnCreate(data);
            schema?.applyDefaults?.(className, made);
            validate(className, made);
          }
          return { ...(id ? { objectId: id } : {}), created: !exists };
        }
        const cw: CloudWrite = { triggers: o.triggers === true, silent: o.triggers !== true };
        if (!exists) {
          try {
            const made = await create(className, fields, ctx, caller, {
              ...cw,
              ...(dates.createdAt ? { createdAt: dates.createdAt } : {}),
              ...(dates.updatedAt ? { updatedAt: dates.updatedAt } : {}),
              ...(id ? { objectId: id } : {}),
            });
            if (id && made.objectId !== id) {
              // An adapter that names its own objects would turn every pointer to this one into a dead one.
              await db.delete(className, made.objectId);
              throw new ZenithError(
                ZenithErrorCode.COMMAND_UNAVAILABLE,
                "This database adapter does not keep the objectId of a new object.",
                501,
              );
            }
            return { objectId: made.objectId, created: true };
          } catch (e) {
            // Another row of the same import, or another client, made it meanwhile.
            const taken = (e as ZenithError)?.code === ZenithErrorCode.DUPLICATE_VALUE;
            if (!taken || !o.overwrite || !id || !await db.read(className, id)) throw e;
          }
        }
        await update(className, id!, fields, ctx, caller, cw);
        if ((dates.createdAt || dates.updatedAt) && db.supports?.("setDates")) {
          await db.setDates(className, id!, dates);
        }
        return { objectId: id, created: false };
      },

      /**
       * Every object of `className` that matches `query.where`, page by page in the order of their ids, for an export:
       * the master key only (read-only access gets its redacted view). No triggers run. Pages follow the last id
       * instead of skipping, so a class of any size costs the memory of one page.
       */
      exportPages: async function* (
        className: string,
        query: { where?: unknown; keys?: string },
        ctx: any,
        pageSize = EXPORT_PAGE,
      ): AsyncGenerator<Doc[]> {
        const caller = callerOf(ctx);
        if (!caller.master) throw forbidden("Exporting a whole class needs the master key.");
        const def = await classFor(className, "find", caller);
        const keys = keyList(query.keys);
        const where = await resolveSubqueries(
          className,
          await whereFor(className, query.where ?? {}, caller),
          caller,
        );
        const hide = await hiddenOf(className, caller);
        const out = (rows: Doc[]) =>
          rows.map((r) => forClient(selectKeys(shown(className, def, caller, r, hide), keys)));
        for await (const rows of idPages(db, className, where, pageSize)) yield out(rows);
      },

      cloudDelete: (className: string, objectId: string, caller: Caller, run: CloudRun = {}) =>
        remove(className, objectId, cloudCtx(run), caller, cloudWrite(caller, run)),
      /**
       * Whether `caller` may run `op` on `className/objectId`, for `Zen.DB.updateIf` and `increment`: 119 if the class
       * or its CLP refuse it, 101 if its pointer permissions do. The ACL is Zen.DB's own check.
       */
      cloudMayWrite: async (
        className: string,
        op: "update" | "delete",
        caller: Caller,
        objectId: string,
      ) => {
        if (!caller.master && (className === INSTALLATION || className === USER)) {
          throw forbidden(`Cloud Code writes ${className} with useMasterKey only.`);
        }
        const def = await classFor(className, op, caller);
        if (!def || !clpPointerFields(def.clp, op, caller).length) return;
        const row = await db.read(className, objectId);
        if (!row || !clpRowAllows(def.clp, op, caller, row)) {
          throw ZenithErrors.notFound(className, objectId);
        }
      },
      /**
       * `where` narrowed to what the pointer permissions of `op` let `caller` read, for `Zen.DB`'s reads. The rest of
       * the CLP does not limit them, as before pointer permissions existed.
       */
      cloudReadFilter: async (
        className: string,
        op: "find" | "count",
        where: Doc,
        caller: Caller,
      ): Promise<Doc> => {
        if (caller.master) return where;
        const def = await schema.resolve?.(className);
        return def ? withPointerClp(where, caller, def, op) : where;
      },
      /**
       * Parse `DELETE /purge/:className`, master key only: deletes every object of the class and keeps the class,
       * its schema and its indexes. No triggers run and LiveQuery says nothing, as in Parse. Server classes
       * (`_User`, `_Role`, `_Session`…) are refused: Zenith keeps its own state in them.
       */
      purge: async (className: string, ctx: any) => {
        if (!callerOf(ctx).master) throw forbidden("purge needs the master key.");
        if (ctx?.readOnly) throw readOnlyRefusal("purge");
        clientClassName(className);
        if (isServerClass(className)) {
          throw forbidden(`${className} is a server class and cannot be purged.`);
        }
        let deleted = 0;
        for (;;) {
          const rows = await db.find(className, {}, { limit: PURGE_PAGE });
          if (!rows.length) break;
          for (const r of rows) await db.delete(className, String(r.objectId));
          deleted += rows.length;
        }
        if (deleted) {
          console.info(`[crud] purge ${className}: ${deleted} objects deleted`);
        }
        return {};
      },

      /**
       * Parse `GET /aggregate/:className`, master key only (as in Parse Server): `distinct=<field>` with an optional
       * `where`, or `pipeline` (a JSON array of stages; `$match` takes a Parse where, `$group` names its key
       * `objectId`). Only the stages that read classes (checkPipeline). The database stops it after its time limit.
       */
      aggregate: async (className: string, query: Record<string, any>, ctx: any) => {
        const caller = callerOf(ctx);
        if (!caller.master) throw forbidden("aggregate needs the master key.");
        await classFor(className, "find", caller);
        const parse = (v: unknown, what: string) => {
          if (typeof v !== "string") return v;
          try {
            return JSON.parse(v);
          } catch (_e) {
            throw ZenithErrors.invalidQuery(`${what} is not valid JSON.`);
          }
        };
        if (query.distinct !== undefined) {
          const field = fieldList(query.distinct);
          if (field.length !== 1) throw ZenithErrors.invalidQuery("distinct takes one field.");
          const where = await whereFor(
            className,
            parse(query.where, "where") ?? {},
            caller,
            undefined,
            field,
          );
          if (caller.readOnly) {
            checkReadOnlyComparison(className, field, await fieldsOf(className));
          }
          return { results: await db.distinct(className, field[0], where) };
        }
        const raw = parse(query.pipeline, "pipeline");
        const stages: Doc[] = Array.isArray(raw)
          ? raw
          : raw && typeof raw === "object"
          ? Object.entries(raw).map(([k, v]) => ({ [k]: v }))
          : [];
        if (!stages.length || stages.length > MAX_AGGREGATE_STAGES) {
          throw ZenithErrors.invalidQuery(
            `pipeline takes 1 to ${MAX_AGGREGATE_STAGES} stages.`,
          );
        }
        const pipeline = stages.map((s) => {
          const entries = s && typeof s === "object" && !Array.isArray(s) ? Object.entries(s) : [];
          if (entries.length !== 1) {
            throw ZenithErrors.invalidQuery("Each pipeline stage has exactly one operator.");
          }
          const [k, v] = entries[0];
          const op = k.startsWith("$") ? k : `$${k}`;
          return { [op]: v };
        });
        if (caller.readOnly) {
          checkReadOnlyPipeline(className, pipeline, await fieldsOf(className));
          for (const s of pipeline) {
            if (s.$match !== undefined) await whereFor(className, s.$match, caller);
          }
        }
        checkPipeline(pipeline);
        const rows = forClient({ r: await db.aggregate(className, pipeline) }).r;
        const hide = await hiddenOf(className, caller);
        return { results: caller.readOnly ? redactSecrets(rows, { hide }) : rows };
      },

      increment: async (
        className: string,
        objectId: string,
        field: string,
        amount: number,
        ctx: any,
      ) => {
        const updated = await traitApi.updateObject(className, objectId, {
          [field]: { __op: "Increment", amount },
        }, ctx);
        return { [field]: updated?.[field] };
      },

      /**
       * Parse batch: up to 50 requests, run one by one. Paths may carry the mount prefix (`/parse/classes/…`), as the
       * Parse SDKs send them. `/users/:objectId` and `/roles[/:objectId]` resolve to `_User` and `_Role` as the
       * router's Parse aliases do, so each operation takes the same path as the route it stands for (batchTarget).
       * Sign-up and `/users/me` are refused per operation.
       *
       * `transaction: true`: all of them are stored or none, and the first refusal is the answer. What beforeSave
       * and beforeDelete write is part of it; afterSave, the events and LiveQuery wait until it is stored.
       */
      batch: async (requests: unknown, ctx: any, transaction = false) => {
        if (!Array.isArray(requests) || requests.length === 0 || requests.length > MAX_BATCH) {
          throw ZenithErrors.invalidQuery(
            `requests must be an array of 1 to ${MAX_BATCH} operations.`,
          );
        }
        const run = async (r: Doc): Promise<unknown> => {
          const { className, objectId } = batchTarget(r?.method, r?.path);
          const body = r.body ?? {};
          if (r.method === "POST" && !objectId) {
            return await traitApi.createObject(className, body, ctx);
          }
          if (r.method === "GET") {
            return objectId
              ? await traitApi.getObject(className, objectId, body, ctx)
              : await traitApi.listClass(className, body, ctx);
          }
          if (r.method === "PUT" && objectId) {
            return await traitApi.updateObject(className, objectId, body, ctx);
          }
          if (r.method === "DELETE" && objectId) {
            return await traitApi.deleteObject(className, objectId, ctx);
          }
          throw ZenithErrors.invalidQuery(`Unsupported batch operation: ${r?.method} ${r?.path}`);
        };
        if (transaction) {
          if (!db.supports?.("transaction")) {
            throw new ZenithError(
              ZenithErrorCode.COMMAND_UNAVAILABLE,
              "transaction: true needs one MongoDB database, without field encryption or class databases: " +
                "nothing was written.",
              400,
            );
          }
          // A class made on its first object is made before: undone with the rest, this process would still know it.
          if (allowClientClassCreation || callerOf(ctx).master) {
            for (const r of requests as Doc[]) {
              const { className, objectId } = batchTarget(r?.method, r?.path);
              if (r.method === "POST" && !objectId) {
                await classFor(className, "create", callerOf(ctx), true);
              }
            }
          }
          let stored: { waiting: (() => unknown)[]; done?: boolean } = { waiting: [] };
          let results: Doc[];
          try {
            results = await db.transaction(() => {
              stored = { waiting: [] }; // a run that MongoDB undid leaves nothing to tell
              return committing.run(stored, async () => {
                const out: Doc[] = [];
                for (const r of requests as Doc[]) out.push({ success: await run(r) });
                return out;
              });
            });
          } catch (e) {
            invalidateRoleCaches(); // it may have read a role that is not stored after all
            throw e;
          } finally {
            stored.done = true;
          }
          for (const fn of stored.waiting) await fn();
          return results;
        }
        const results: Doc[] = [];
        for (const r of requests as Doc[]) {
          try {
            results.push({ success: await run(r) });
          } catch (e) {
            if (!(e instanceof ZenithError)) {
              console.error("[ZenithRestCrud] batch operation failed:", e);
            }
            results.push({
              error: e instanceof ZenithError
                ? e.toJSON()
                : { code: ZenithErrorCode.INTERNAL_SERVER_ERROR, error: "Internal server error." },
            });
          }
        }
        return results;
      },
    };

    const queryOf = (req: Request) => {
      const q: Record<string, any> = {};
      new URL(req.url).searchParams.forEach((v, k) => {
        if (k !== "where") return void (q[k] = v);
        try {
          q.where = JSON.parse(v);
        } catch (_e) {
          throw ZenithErrors.invalidQuery("where is not valid JSON.");
        }
      });
      return q;
    };
    const bodyOf = async (req: Request) => {
      try {
        return await req.json();
      } catch (_e) {
        throw new ZenithError(ZenithErrorCode.INVALID_JSON, "Invalid JSON body.", 400);
      }
    };
    // ctx.params comes from the matched (and alias-rewritten) path, not from req.url.
    const p = (ctx: any) => ctx.params as { className: string; objectId: string };
    const classParam = {
      name: "className",
      in: "path",
      required: true,
      schema: { type: "string" },
    };
    const idParam = { name: "objectId", in: "path", required: true, schema: { type: "string" } };
    const objectBody = jsonBody(free("Los campos del objeto; ACL pone sus permisos"));

    const crud_routes = [
      // A device's own installation (Parse `/installations`, which the router rewrites to these paths): public,
      // because a Parse SDK registers the device before anyone signs in. Ownership is checked per object
      // (installations.ts): the device by its X-Parse-Installation-Id, or the user who created it. These come
      // before the generic routes, which match the same paths. Listing and deleting fall through to them: master.
      {
        method: "POST" as const,
        path: `/classes/${INSTALLATION}`,
        access: "public",
        _openapi: {
          summary: "Registra la instalación de este dispositivo",
          description: "Si ya existe, la actualiza.",
          requestBody: objectBody,
        },
        handler: async (req: Request, ctx: any) => {
          const { object, created } = await traitApi.saveInstallation(await bodyOf(req), ctx);
          return created
            ? json(object, 201, { location: `/classes/${INSTALLATION}/${object.objectId}` })
            : json(object);
        },
      },
      {
        method: "GET" as const,
        path: `/classes/${INSTALLATION}/:objectId`,
        readOnly: true,
        access: "public",
        _openapi: { summary: "Lee la instalación de este dispositivo", parameters: [idParam] },
        handler: async (req: Request, ctx: any) =>
          json(await traitApi.getObject(INSTALLATION, p(ctx).objectId, queryOf(req), ctx)),
      },
      {
        method: "PUT" as const,
        path: `/classes/${INSTALLATION}/:objectId`,
        access: "public",
        _openapi: {
          summary: "Actualiza la instalación de este dispositivo",
          parameters: [idParam],
          requestBody: objectBody,
        },
        handler: async (req: Request, ctx: any) =>
          json(
            await traitApi.updateObject(INSTALLATION, p(ctx).objectId, await bodyOf(req), ctx),
          ),
      },
      {
        method: "GET" as const,
        path: "/sessions",
        readOnly: false,
        access: "user" as const,
        _openapi: {
          summary: "Lista las sesiones de quien pregunta (Parse Server)",
          description:
            "Las que tiene abiertas en este Zenith, la más reciente primero, sin sessionToken: solo se guarda su hash. Con la master key, las de todos. Las de cualquier cliente de engine-auth, con el navegador y para cerrarlas, en /account/sessions.",
          tags: ["User Management"],
          parameters: ["where", "limit", "skip", "order", "count"].map((name) => ({
            name,
            in: "query",
            schema: { type: "string" },
          })),
        },
        handler: async (req: Request, ctx: any) =>
          json(await traitApi.listClass("_Session", queryOf(req), ctx)),
      },
      {
        method: "GET" as const,
        path: "/sessions/:objectId",
        readOnly: false,
        access: "user" as const,
        _openapi: {
          summary: "Lee una sesión de quien pregunta (Parse Server)",
          description:
            "Por su objectId, sin sessionToken. La de otra persona responde 101, como si no existiera. Con la master key, cualquiera.",
          tags: ["User Management"],
          parameters: [idParam],
        },
        handler: async (req: Request, ctx: any) =>
          json(await traitApi.getObject("_Session", p(ctx).objectId, queryOf(req), ctx)),
      },
      {
        method: "DELETE" as const,
        path: "/sessions/:objectId",
        access: "user" as const,
        _openapi: {
          summary: "Cierra una sesión de quien pregunta (Parse Server)",
          description:
            "Por su objectId. La cierra también en engine-auth. La de otra persona responde 101. Con la master key, cualquiera.",
          tags: ["User Management"],
          parameters: [idParam],
        },
        handler: async (_req: Request, ctx: any) =>
          json(await traitApi.deleteObject("_Session", p(ctx).objectId, ctx)),
      },
      {
        method: "GET" as const,
        path: "/classes/:className",
        readOnly: true,
        access: "public",
        scope: "per-operation" as const,
        _openapi: {
          summary: "Lista los objetos de una clase",
          parameters: [
            classParam,
            ...[
              "where",
              "limit",
              "skip",
              "order",
              "include",
              "includeAll",
              "keys",
              "excludeKeys",
              "count",
              "hint",
              "explain",
              "readPreference",
            ].map((name) => ({ name, in: "query", schema: { type: "string" } })),
          ],
        },
        handler: async (req: Request, ctx: any) =>
          json(await traitApi.listClass(p(ctx).className, queryOf(req), ctx)),
      },
      {
        method: "GET" as const,
        path: "/classes/:className/:objectId",
        readOnly: true,
        access: "public",
        scope: "per-operation" as const,
        _openapi: {
          summary: "Lee un objeto",
          parameters: [
            classParam,
            idParam,
            ...["include", "includeAll", "keys", "excludeKeys"].map((name) => ({
              name,
              in: "query",
              schema: { type: "string" },
            })),
          ],
        },
        handler: async (req: Request, ctx: any) =>
          json(await traitApi.getObject(p(ctx).className, p(ctx).objectId, queryOf(req), ctx)),
      },
      {
        method: "POST" as const,
        path: "/classes/:className",
        access: "public",
        scope: "per-operation" as const,
        _openapi: {
          summary: "Crea un objeto",
          parameters: [classParam],
          requestBody: objectBody,
        },
        handler: async (req: Request, ctx: any) => {
          const { className } = p(ctx);
          const created = await traitApi.createObject(className, await bodyOf(req), ctx);
          return json(created, 201, { location: `/classes/${className}/${created.objectId}` });
        },
      },
      {
        method: "PUT" as const,
        path: "/classes/:className/:objectId",
        access: "public",
        scope: "per-operation" as const,
        _openapi: {
          summary: "Actualiza un objeto",
          parameters: [classParam, idParam],
          requestBody: objectBody,
        },
        handler: async (req: Request, ctx: any) =>
          json(
            await traitApi.updateObject(p(ctx).className, p(ctx).objectId, await bodyOf(req), ctx),
          ),
      },
      {
        method: "DELETE" as const,
        path: "/classes/:className/:objectId",
        access: "public",
        scope: "per-operation" as const,
        _openapi: { summary: "Borra un objeto", parameters: [classParam, idParam] },
        handler: async (_req: Request, ctx: any) =>
          json(await traitApi.deleteObject(p(ctx).className, p(ctx).objectId, ctx)),
      },
      {
        method: "POST" as const,
        path: "/classes/:className/:objectId/Increment",
        access: "public",
        scope: "per-operation" as const,
        _openapi: {
          summary: "Incrementa un campo numérico de forma atómica",
          parameters: [classParam, idParam],
          requestBody: objectBody,
        },
        handler: async (req: Request, ctx: any) => {
          const entries = Object.entries(await bodyOf(req) ?? {});
          if (entries.length !== 1) {
            throw ZenithErrors.invalidQuery('Send exactly one field: {"field": amount}.');
          }
          const [field, amount] = entries[0];
          return json(
            await traitApi.increment(
              p(ctx).className,
              p(ctx).objectId,
              field,
              amount as number,
              ctx,
            ),
          );
        },
      },
      {
        method: "GET" as const,
        path: "/aggregate/:className",
        readOnly: true,
        // Master key only, as in Parse Server (no `access`).
        _openapi: {
          summary: "Agrega los objetos de una clase",
          description:
            "Pipeline de agregación o valores distintos de un campo. Solo con la master key.",
          parameters: [
            classParam,
            ...["pipeline", "distinct", "where"].map((name) => ({
              name,
              in: "query",
              schema: { type: "string" },
            })),
          ],
        },
        handler: async (req: Request, ctx: any) =>
          json(await traitApi.aggregate(p(ctx).className, queryOf(req), ctx)),
      },
      {
        method: "DELETE" as const,
        path: "/purge/:className",
        // Master key only, as in Parse Server (no `access`).
        _openapi: {
          summary: "Borra todos los objetos de una clase",
          description:
            "La clase, su esquema y sus índices se quedan. No corren triggers. Solo con la master key; las clases del servidor (`_User`, `_Role`…) no se vacían.",
          parameters: [classParam],
        },
        handler: async (_req: Request, ctx: any) =>
          json(await traitApi.purge(p(ctx).className, ctx)),
      },
      {
        method: "POST" as const,
        path: "/batch",
        // Each operation runs through the CRUD, which refuses the writes of read-only master access.
        readOnly: true,
        access: "public",
        scope: "per-operation" as const,
        _openapi: {
          summary: "Hasta 50 operaciones en una petición",
          description:
            "Cada operación se aplica por su cuenta. Con transaction: true se guardan todas o ninguna, y la respuesta es el error de la primera que falla; necesita MongoDB como replica set (108 sin él).",
        },
        handler: async (req: Request, ctx: any) => {
          const body = await bodyOf(req);
          return json(await traitApi.batch(body?.requests, ctx, body?.transaction === true));
        },
      },
    ];

    /** A write with a request id: runs it once (idempotency.ts). */
    const once = async (
      req: Request,
      ctx: any,
      requestId: string,
      r: { method: string; path: string; handler: (req: Request, ctx: any) => Promise<Response> },
      ttlSeconds?: number,
    ): Promise<Response> => {
      const { className, objectId } = p(ctx);
      const creates = r.method === "POST" && !objectId;
      let response!: Response;
      await onceRequest(
        db,
        {
          scope: JSON.stringify([
            idempotencyCaller(ctx),
            r.method,
            r.path,
            className,
            objectId ?? "",
          ]),
          requestId,
          ttlSeconds,
          ...(creates ? { stored: (id: string) => db.read(className, id) } : {}),
        },
        async (newObjectId) => {
          response = await r.handler(req, creates ? { ...ctx, newObjectId } : ctx);
          return await response.clone().json();
        },
      );
      return response;
    };

    const installation = object({
      ...Object.fromEntries(INSTALLATION_FIELDS.map((f) => [f, "string"])),
      channels: "string[]",
      badge: "integer",
      user: "object Un puntero a _User",
    });
    describeBodies(crud_routes, {
      [`POST /classes/${INSTALLATION}`]: installation,
      [`PUT /classes/${INSTALLATION}/:objectId`]: installation,
      "POST /classes/:className/:objectId/Increment": {
        type: "object",
        additionalProperties: { type: "number" },
        description: "Un solo campo, con lo que se le suma",
      },
      "POST /batch": object({
        requests: {
          type: "array",
          maxItems: MAX_BATCH,
          items: object({
            method: oneOf(["GET", "POST", "PUT", "DELETE"]),
            path: "string! /classes/Task/abc",
            body: "object",
          }, { required: ["method"] }),
        },
        transaction: "boolean Todas las operaciones o ninguna",
      }, { required: ["requests"] }),
    });

    const record = free("El objeto, con los campos de su clase", {
      objectId: "string!",
      createdAt: "date",
      updatedAt: "date",
      ACL: "object",
    });
    const device = free("El dispositivo", {
      objectId: "string!",
      installationId: "string",
      deviceType: "string",
      deviceToken: "string",
      pushType: "string",
      channels: "string[]",
      appVersion: "string",
      badge: "integer",
      user: "object Un puntero a _User",
      createdAt: "date",
      updatedAt: "date",
      ACL: "object",
    });
    const session = object({
      objectId: "string!",
      user: "object! Un puntero a _User",
      createdWith: object({ action: "string!", authProvider: "string" }),
      restricted: "boolean Limitada a una micro-app",
      expiresAt: parseDate,
      installationId: "string",
      createdAt: "date",
      updatedAt: "date",
    });
    describeAnswers(crud_routes, {
      [`POST /classes/${INSTALLATION}`]: { 201: device, 200: device },
      [`GET /classes/${INSTALLATION}/:objectId`]: device,
      [`PUT /classes/${INSTALLATION}/:objectId`]: device,
      "GET /classes/:className": object({
        results: listOf(record, "Con count=1 y limit=0 no hay ninguno"),
        count: "integer Con count=1",
      }),
      "GET /sessions": object({
        results: listOf(session),
        count: "integer Con count=1",
      }),
      "GET /sessions/:objectId": session,
      "DELETE /sessions/:objectId": empty,
      "GET /classes/:className/:objectId": record,
      "POST /classes/:className": { 201: record },
      "PUT /classes/:className/:objectId": record,
      "DELETE /classes/:className/:objectId": empty,
      "POST /classes/:className/:objectId/Increment": {
        type: "object",
        additionalProperties: { type: "number" },
        description: "El campo, con su valor nuevo",
      },
      "GET /aggregate/:className": object({ results: "array! Lo que devuelve la última etapa" }),
      "DELETE /purge/:className": empty,
      "POST /batch": listOf({
        oneOf: [
          object({ success: "object! Lo que habría respondido la operación" }),
          object({ error: object({ code: "integer!", error: "string!" }) }, {
            required: ["error"],
          }),
        ],
      }, "Uno por operación, en su orden"),
    });

    // The generic routes (/classes, /batch) are public like Parse's: a request with only the app id reaches the CRUD
    // as an anonymous caller and the ACL and CLP decide (crud.guard.ts). A dead session token is a 209, not
    // anonymous. The request's origin travels in ctx so the file URLs of the answer are absolute.
    const routes = crud_routes.map((r) =>
      r.path.includes(INSTALLATION)
        ? {
          ...r,
          handler: (req: Request, ctx: any) =>
            r.handler(req, { ...ctx, requestInfo: requestInfo(req, ctx) }),
        }
        : {
          ...r,
          handler: async (req: Request, ctx: any) => {
            refuseDeadSession(req, ctx);
            const writes = r.method !== "GET" && r.path.startsWith("/classes/");
            const own = {
              ...ctx,
              requestInfo: requestInfo(req, ctx),
              fileUrlBase: deps.traits["storage"]?.urlBase?.(req),
              ...(writes ? { ifUpdatedAt: req.headers.get("Zen-If-Updated-At") ?? undefined } : {}),
            };
            const requestId = writes && idempotency ? requestIdOf(req) : undefined;
            if (!requestId || !idempotency) return await r.handler(req, own);
            return await once(req, own, requestId, r, idempotency.ttlSeconds);
          },
        }
    );

    return {
      "crud-routes": routes,
      "crud": traitApi,
    };
  },
});
