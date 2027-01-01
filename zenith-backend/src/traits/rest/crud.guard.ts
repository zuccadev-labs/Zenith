/**
 * @module @zenith/traits/rest/crud.guard
 *
 * What a client (anything but the master key) may send to `/classes`. Pure functions, so every rule
 * is tested on its own. Ideas follow Parse Server with `allowClientClassCreation: false`, its
 * recommended production setting:
 *
 * - Class names are Parse identifiers. Classes starting with `_` (`_User`, `_Session`…) are the
 *   server's own: master key only.
 * - `where` accepts the Parse query operators on an allowlist. Anything else (`$where`, `$expr`,
 *   `$function`…) is refused: they run code on the database or read collections the ACL never sees.
 *   `$inQuery`, `$notInQuery`, `$select` and `$dontSelect` are allowed in shape only: the CRUD runs
 *   each subquery itself, with the CLP and the read ACL of its class for the same caller
 *   (`resolveSubqueries` in crud.trait.ts), and the database never sees them.
 * - Writes accept Parse field names only; `objectId`, `createdAt` and `updatedAt` belong to the
 *   server.
 * - ACLs have the Parse shape: `{"*" | <userId> | "role:<name>": {r?: true, w?: true}}`, plus `tenant:<id>`: the
 *   members of that customer (security/tenant-acl.ts).
 */
import {
  containedByOf,
  intersectsOf,
  isAllRegex,
  isRelativeTime,
  RELATIVE_OPS,
  relativeTimeOf,
  textOf,
} from "../../adapters/database/parse-values.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import type { ReadPreferenceMode } from "../../core/types.ts";
import { isTenantEntry, TENANT_ACL_PREFIX, TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import { isTenantScoped } from "../../core/cloud-schema.ts";
import { ROLE_NAME_PATTERN } from "../../security/roles.ts";

export type Doc = Record<string, any>;
export type Acl = Record<string, { r?: true; w?: true }>;

/** The caller as the CRUD sees it. `null` user: an API key without a user session, or nobody. */
export interface Caller {
  master: boolean;
  /** Master access that only reads, and never secrets (security/read-only.ts). */
  readOnly?: true;
  user: { objectId: string; roles: string[] } | null;
  /**
   * No session, no API key, no master key: a request that only names the app (Parse's public reads). It reads
   * objects whose ACL grants `*` read, and writes only where the CLP grants `*` on purpose (see clpAllows).
   */
  anonymous?: boolean;
  /**
   * The customer whose `tenant:<id>` ACL and CLP entries the caller holds: its request's customer, when it is a
   * member of it or its API key belongs to it (security/tenant-acl.ts, tenantMemberOf). Never set for an anonymous
   * caller.
   */
  tenantId?: string;
  /**
   * The customer the request runs in (as the tenant gate left it), whatever the caller's standing in it: what a
   * tenant-scoped class (`defineSchema(…, { tenantScoped: true })`) filters and checks writes by.
   */
  requestTenant?: string;
}

const fail = (code: ZenithErrorCode, msg: string, status = 400) =>
  new ZenithError(code, msg, status);

/** Parse class names; a leading `_` marks the server's own classes (`_User`, `_Session`…). */
const CLASS_NAME = /^_?[A-Za-z][A-Za-z0-9_]{0,63}$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
/** A dotted path into nested objects, as in Parse queries and `order`. */
const FIELD_PATH = /^[A-Za-z][A-Za-z0-9_]{0,127}(\.[A-Za-z0-9_]{1,128}){0,7}$/;
/** A role name as Parse accepts it: letters, digits, `_`, `-` and spaces. */
const ROLE_NAME = ROLE_NAME_PATTERN;
const SERVER_FIELDS = new Set(["objectId", "createdAt", "updatedAt"]);

export const MAX_LIMIT = 1000;
export const DEFAULT_LIMIT = 100;
export const MAX_SKIP = 100_000;
export const MAX_BATCH = 50;
const MAX_REGEX = 256;
const MAX_IN = 1000;
const MAX_DEPTH = 6;

/**
 * The collections only their piece touches: not even the master key reads or writes them as a class. They hold keys and
 * one-use codes, or what a write by hand would switch off: the checks of `/schemas`, a migration that runs once, the
 * replay guard, the rate limits. The engine's own code goes through `db`, which does not ask.
 */
const RESERVED_CLASSES = new Map([
  // It can hold the private key that signs Zen-Internal-Token (security/app-keys.ts).
  ["_GlobalConfig", "the app's parameters are in /config"],
  ["_SCHEMA", "classes are defined in /schemas"],
  // Its prompts are hidden from read-only access, and each field is checked there.
  ["_AgentDefinition", "agents are defined in /agents"],
  ...[
    ...["_AuditKey", "_AuditHead", "_TenantKey", "_TenantKeyShred", "_FieldEncryptionState"],
    ...["_FieldEncryptionSettings", "_SessionHandoff", "_DeviceAuthorization", "_AuthPurgeSync"],
    ...["_Migration", "_ZenithFeature", "_InboundDelivery", "_IdempotencyRequest", "_RateLimit"],
    ...["_FileUpload", "_FileVariant"],
    // They say where the contents and the databases of each customer are (traits/cells/data-ops.ts).
    ...["_CellObject", "_CellObjectUpload", "_CellData", "_CellCron"],
    ...["_SearchIndex", "_SearchDoc"],
    ...["_SmsUsage", "_AiConnection", "_FileConnection"],
    ...["_MediaSession", "_MediaRule", "_MediaServer", "_MediaRecording"],
  ].map((name) => [name, "only the engine uses it"] as const),
]);

/** Reserves the collection of a piece whose name the configuration chooses, as the API keys'. */
export function reserveClass(name: string, why = "only the engine uses it"): void {
  RESERVED_CLASSES.set(name, why);
}

/** Whether only the engine touches the collection `name`. */
export const isReservedClass = (name: string): boolean => RESERVED_CLASSES.has(name);

/** A class name a client may use, the master key included: a Parse identifier that the engine does not reserve. */
export function clientClassName(name: unknown): string {
  if (typeof name !== "string" || !CLASS_NAME.test(name)) {
    throw fail(ZenithErrorCode.INVALID_CLASS_NAME, `Invalid class name: ${JSON.stringify(name)}.`);
  }
  const why = RESERVED_CLASSES.get(name);
  if (why) throw fail(ZenithErrorCode.OPERATION_FORBIDDEN, `${name} is internal: ${why}.`, 403);
  return name;
}

export const isServerClass = (name: string) => name.startsWith("_");

// ─── Aggregations ────────────────────────────────────────────────────────────

/** The stages `/aggregate` runs: they read classes, and nothing of the server. */
const STAGES = new Set([
  ...["$match", "$project", "$addFields", "$set", "$unset", "$replaceRoot", "$replaceWith"],
  ...["$group", "$bucket", "$bucketAuto", "$sortByCount", "$count", "$facet", "$setWindowFields"],
  ...["$sort", "$limit", "$skip", "$sample", "$unwind", "$redact", "$densify", "$fill", "$geoNear"],
  ...["$lookup", "$graphLookup", "$unionWith", "$search", "$searchMeta", "$vectorSearch"],
]);
/** Operators that run JavaScript in the database. */
const SCRIPTS = new Set(["$function", "$accumulator", "$where"]);
/** Nested pipelines, one inside another. */
const MAX_PIPELINE_DEPTH = 5;

const isObject = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

/** Refuses the operators that run code, wherever they are. */
function refuseScripts(v: unknown): void {
  if (Array.isArray(v)) return v.forEach(refuseScripts);
  if (!isObject(v)) return;
  for (const [k, sub] of Object.entries(v)) {
    if (SCRIPTS.has(k)) throw fail(ZenithErrorCode.INVALID_QUERY, `${k} is not allowed.`);
    refuseScripts(sub);
  }
}

/**
 * Checks an aggregation of the master key, nested pipelines included: only the stages above, no code, and every class
 * it names passes {@link clientClassName}, as the class of the route does.
 */
export function checkPipeline(pipeline: unknown, depth = 0): void {
  const bad = (msg: string) => fail(ZenithErrorCode.INVALID_QUERY, msg);
  if (!Array.isArray(pipeline)) throw bad("A pipeline is a list of stages.");
  if (depth > MAX_PIPELINE_DEPTH) throw bad("Pipelines nested too deeply.");
  if (!depth) refuseScripts(pipeline);
  for (const stage of pipeline) {
    const entries = isObject(stage) ? Object.entries(stage) : [];
    if (entries.length !== 1) throw bad("Each pipeline stage has exactly one operator.");
    const [op, arg] = entries[0];
    if (!STAGES.has(op)) {
      throw bad(`The stage ${op} is not allowed: aggregate only reads the app's classes.`);
    }
    if (op === "$facet") {
      if (!isObject(arg)) throw bad("$facet takes an object of pipelines.");
      for (const sub of Object.values(arg)) checkPipeline(sub, depth + 1);
    } else if (op === "$lookup" || op === "$graphLookup") {
      // A `from` that is not a name could point at another database.
      clientClassName(isObject(arg) ? arg.from : undefined);
      if (arg.pipeline !== undefined) checkPipeline(arg.pipeline, depth + 1);
    } else if (op === "$unionWith") {
      if (isObject(arg) && Object.keys(arg).some((k) => k !== "coll" && k !== "pipeline")) {
        throw bad("$unionWith takes a class, or { coll, pipeline }.");
      }
      clientClassName(isObject(arg) ? arg.coll : arg);
      if (isObject(arg) && arg.pipeline !== undefined) checkPipeline(arg.pipeline, depth + 1);
    }
  }
}

// ─── Queries ─────────────────────────────────────────────────────────────────

const FIELD_OPS = new Set([
  "$lt",
  "$lte",
  "$gt",
  "$gte",
  "$ne",
  "$eq",
  "$in",
  "$nin",
  "$all",
  "$exists",
  "$regex",
  "$options",
]);
const GEO_OPS = new Set([
  "$nearSphere",
  "$maxDistance",
  "$maxDistanceInMiles",
  "$maxDistanceInKilometers",
  "$maxDistanceInRadians",
  "$within",
  "$geoWithin",
]);
/** Operators whose shape the adapters' own reading of them checks (adapters/database/parse-values.ts). */
const READ_BY = new Map<string, (v: unknown) => unknown>([
  ["$text", textOf],
  ["$containedBy", containedByOf],
  ["$geoIntersects", intersectsOf],
]);
const MAX_TEXT = 1000;
const LOGIC_OPS = new Set(["$or", "$and", "$nor"]);
/**
 * Parse subqueries: on a Pointer field, `{ field: { $inQuery: { className, where } } }`; on any field,
 * `{ field: { $select: { query: { className, where }, key } } }` (the `key` values of the objects it matches).
 */
export const SUBQUERY_OPS = new Set(["$inQuery", "$notInQuery", "$select", "$dontSelect"]);
const SELECT_OPS = new Set(["$select", "$dontSelect"]);

/** What a query of the Parse SDKs carries besides: which fields come back does not matter in a subquery. */
const SUBQUERY_KEYS = new Set([
  "className",
  "where",
  "limit",
  "skip",
  "order",
  "keys",
  "excludeKeys",
  "include",
]);

/** A `{ className, where, limit?, skip?, order? }` subquery as a client may send it: 102 for another shape. */
function checkSubquery(op: string, sub: unknown, shape: string, depth: number): void {
  if (!sub || typeof sub !== "object" || Array.isArray(sub)) {
    throw fail(ZenithErrorCode.INVALID_QUERY, `${op} takes ${shape}.`);
  }
  const extra = Object.keys(sub).filter((k) => !SUBQUERY_KEYS.has(k));
  if (extra.length) {
    throw fail(ZenithErrorCode.INVALID_QUERY, `${op} takes ${shape}, nothing else.`);
  }
  clientClassName((sub as Doc).className);
  clientOrder((sub as Doc).order);
  clientPaging((sub as Doc).limit, (sub as Doc).skip);
  clientWhere((sub as Doc).where, depth + 1);
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;

/** A Parse Date (`{__type: "Date", iso}`) must carry an ISO 8601 date with time and zone: otherwise 111. */
function checkTyped(v: Doc): void {
  if (v.__type !== "Date") return;
  if (typeof v.iso !== "string" || !ISO_DATE.test(v.iso) || Number.isNaN(Date.parse(v.iso))) {
    throw fail(
      ZenithErrorCode.INCORRECT_TYPE,
      'A Date is {"__type": "Date", "iso": "<ISO 8601 date and time with zone>"}.',
    );
  }
}

function checkValue(v: unknown, depth: number): void {
  if (depth > MAX_DEPTH) throw fail(ZenithErrorCode.INVALID_QUERY, "Query nested too deeply.");
  if (Array.isArray(v)) {
    if (v.length > MAX_IN) {
      throw fail(ZenithErrorCode.INVALID_QUERY, `At most ${MAX_IN} values per list.`);
    }
    for (const x of v) checkValue(x, depth + 1);
  } else if (v && typeof v === "object") {
    checkTyped(v as Doc);
    for (const [k, x] of Object.entries(v)) {
      if (k.startsWith("$")) {
        throw fail(ZenithErrorCode.INVALID_QUERY, `Operator ${k} is not allowed here.`);
      }
      checkValue(x, depth + 1);
    }
  }
}

function checkCondition(field: string, cond: unknown, depth: number): void {
  if (!FIELD_PATH.test(field) || field === "ACL" || field.startsWith("ACL.")) {
    throw fail(ZenithErrorCode.INVALID_KEY_NAME, `Invalid query key: ${JSON.stringify(field)}.`);
  }
  if (!cond || typeof cond !== "object" || Array.isArray(cond)) return checkValue(cond, depth);
  const keys = Object.keys(cond);
  if (!keys.some((k) => k.startsWith("$"))) return checkValue(cond, depth); // equality with an object (Pointer)
  for (const [op, v] of Object.entries(cond as Doc)) {
    if (GEO_OPS.has(op)) {
      const g = (v ?? {}) as Doc;
      const allowed = op === "$within"
        ? ["$box"]
        : op === "$geoWithin"
        ? ["$polygon", "$centerSphere"]
        : null;
      if (allowed) {
        if (
          typeof g !== "object" || Array.isArray(g) ||
          Object.keys(g).some((k) => !allowed.includes(k))
        ) {
          throw fail(ZenithErrorCode.INVALID_QUERY, `${op} takes ${allowed.join(" or ")}.`);
        }
        checkValue(
          Object.fromEntries(Object.entries(g).map(([k, x]) => [k.slice(1), x])),
          depth + 1,
        );
      } else checkValue(v, depth + 1);
      continue;
    }
    const readBy = READ_BY.get(op);
    if (readBy) {
      const read = readBy(v);
      if (op === "$containedBy") checkValue(v, depth + 1);
      else if (op === "$text" && (read as Doc).$search.length > MAX_TEXT) {
        throw fail(ZenithErrorCode.INVALID_QUERY, `$text: $term takes ${MAX_TEXT} characters.`);
      }
      continue;
    }
    if (SELECT_OPS.has(op)) {
      const shape = "{ query: { className, where }, key }";
      const sel = v as Doc;
      if (
        !sel || typeof sel !== "object" || Array.isArray(sel) ||
        Object.keys(sel).some((k) => k !== "query" && k !== "key") || typeof sel.key !== "string"
      ) {
        throw fail(ZenithErrorCode.INVALID_QUERY, `${op} takes ${shape}.`);
      }
      if (!FIELD_PATH.test(sel.key) || sel.key === "ACL" || sel.key.startsWith("ACL.")) {
        throw fail(
          ZenithErrorCode.INVALID_KEY_NAME,
          `Invalid ${op} key: ${JSON.stringify(sel.key)}.`,
        );
      }
      checkSubquery(op, sel.query, shape, depth);
      continue;
    }
    if (SUBQUERY_OPS.has(op)) {
      checkSubquery(op, v, "{ className, where }", depth);
      continue;
    }
    if (!FIELD_OPS.has(op)) {
      throw fail(ZenithErrorCode.INVALID_QUERY, `Operator ${op} is not allowed.`);
    }
    if (isRelativeTime(v)) {
      if (!RELATIVE_OPS.has(op) || Object.keys(v).length > 1) {
        throw fail(ZenithErrorCode.INVALID_JSON, "$relativeTime goes in $lt, $lte, $gt or $gte.");
      }
      relativeTimeOf(v);
      continue;
    }
    // containsAllStartingWith: only literal beginnings, as in Parse Server.
    if (op === "$all" && isAllRegex(v)) {
      if (v.length > MAX_IN) {
        throw fail(ZenithErrorCode.INVALID_QUERY, `At most ${MAX_IN} values per list.`);
      }
      if (v.some((x) => x.$regex.length > MAX_REGEX || !/^\^\\Q[^]*\\E$/.test(x.$regex))) {
        throw fail(
          ZenithErrorCode.INVALID_QUERY,
          "$all takes $regex only as the beginning of a text: ^\\Q…\\E.",
        );
      }
      continue;
    }
    if (op === "$regex" && (typeof v !== "string" || v.length > MAX_REGEX)) {
      throw fail(
        ZenithErrorCode.INVALID_QUERY,
        `$regex must be a string of at most ${MAX_REGEX} characters.`,
      );
    }
    if (op === "$options" && (typeof v !== "string" || !/^[imxs]{0,4}$/.test(v))) {
      throw fail(ZenithErrorCode.INVALID_QUERY, "$options accepts i, m, x and s.");
    }
    checkValue(v, depth + 1);
  }
}

/** Validates a client `where`. Returns it unchanged (a fresh object) or throws 102/105. */
export function clientWhere(where: unknown, depth = 0): Doc {
  if (where === undefined || where === null) return {};
  if (typeof where !== "object" || Array.isArray(where)) {
    throw fail(ZenithErrorCode.INVALID_QUERY, "where must be an object.");
  }
  if (depth > MAX_DEPTH) throw fail(ZenithErrorCode.INVALID_QUERY, "Query nested too deeply.");
  const out: Doc = {};
  for (const [k, v] of Object.entries(where as Doc)) {
    if (LOGIC_OPS.has(k)) {
      if (!Array.isArray(v) || v.length === 0 || v.length > 50) {
        throw fail(ZenithErrorCode.INVALID_QUERY, `${k} takes 1 to 50 subqueries.`);
      }
      out[k] = v.map((sub) => clientWhere(sub, depth + 1));
    } else if (k === "$relatedTo") {
      out[k] = relatedTo(v);
    } else if (k.startsWith("$")) {
      throw fail(ZenithErrorCode.INVALID_QUERY, `Operator ${k} is not allowed.`);
    } else {
      checkCondition(k, v, depth + 1);
      out[k] = v;
    }
  }
  return out;
}

const OBJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A Parse Pointer `{__type: "Pointer", className, objectId}` with valid names, or 106. */
export function pointerOf(v: unknown): { className: string; objectId: string } {
  const p = v as Doc;
  if (
    !p || typeof p !== "object" || Array.isArray(p) ||
    (p.__type !== "Pointer" && p.__type !== "Object") || typeof p.objectId !== "string" ||
    !OBJECT_ID.test(p.objectId) || typeof p.className !== "string" || !CLASS_NAME.test(p.className)
  ) {
    throw fail(
      ZenithErrorCode.INVALID_POINTER,
      "Expected a Pointer {__type, className, objectId}.",
    );
  }
  return { className: p.className, objectId: p.objectId };
}

/**
 * Parse `$relatedTo`: `{object: <Pointer to the owner>, key: <its Relation field>}`. The CRUD resolves it into the
 * objectIds of the relation, after checking that the caller may read the owner (crud.trait.ts).
 */
export function relatedTo(v: unknown): { object: Doc; key: string } {
  const r = v as Doc;
  if (!r || typeof r !== "object" || Array.isArray(r)) {
    throw fail(ZenithErrorCode.INVALID_QUERY, "$relatedTo takes { object, key }.");
  }
  if (Object.keys(r).some((k) => k !== "object" && k !== "key")) {
    throw fail(ZenithErrorCode.INVALID_QUERY, "$relatedTo takes only object and key.");
  }
  if (typeof r.key !== "string" || !FIELD_NAME.test(r.key)) {
    throw fail(ZenithErrorCode.INVALID_KEY_NAME, "$relatedTo.key must be a field name.");
  }
  const { className, objectId } = pointerOf(r.object);
  return { object: { __type: "Pointer", className, objectId }, key: r.key };
}

/** `order` as Parse sends it (`"-score,name"`), validated. `$score` is how well an object matches the `$text`. */
export function clientOrder(order: unknown): string | undefined {
  if (order === undefined || order === "") return undefined;
  if (typeof order !== "string") {
    throw fail(ZenithErrorCode.INVALID_QUERY, "order must be a string.");
  }
  for (const f of order.split(",")) {
    const name = f.replace(/^-/, "");
    if (name !== "$score" && (!FIELD_PATH.test(name) || name === "ACL")) {
      throw fail(ZenithErrorCode.INVALID_KEY_NAME, `Invalid order key: ${JSON.stringify(f)}.`);
    }
  }
  return order;
}

/** `max`: the most objects one answer brings; a larger `limit` is cut to it, as Parse Server does with `maxLimit`. */
export function clientPaging(
  limit: unknown,
  skip: unknown,
  max = MAX_LIMIT,
): { limit: number; skip: number } {
  const l = limit === undefined || limit === "" ? DEFAULT_LIMIT : Number(limit);
  const s = skip === undefined || skip === "" ? 0 : Number(skip);
  if (!Number.isInteger(l) || l < 0) {
    throw fail(ZenithErrorCode.INVALID_LIMIT_ERROR, "limit must be a non-negative integer.");
  }
  if (!Number.isInteger(s) || s < 0 || s > MAX_SKIP) {
    throw fail(
      ZenithErrorCode.INVALID_SKIP_ERROR,
      `skip must be an integer from 0 to ${MAX_SKIP}.`,
    );
  }
  return { limit: Math.min(l, max), skip: s };
}

/** `hint`: an index by its name, or by its fields as JSON. */
export function clientHint(hint: unknown): string | Record<string, 1 | -1> | undefined {
  if (hint === undefined || hint === "") return undefined;
  let h = hint;
  if (typeof h === "string" && h.startsWith("{")) {
    try {
      h = JSON.parse(h);
    } catch { /* refused below: no index is called so */ }
  }
  if (typeof h === "string" && !h.startsWith("{")) return h;
  if (
    h && typeof h === "object" && !Array.isArray(h) && Object.keys(h).length &&
    Object.values(h).every((v) => v === 1 || v === -1)
  ) return h as Record<string, 1 | -1>;
  throw fail(
    ZenithErrorCode.INVALID_QUERY,
    'hint is the name of an index, or its fields: {"city":1}.',
  );
}

/** `SECONDARY` falls back to the primary: without a replica, any client could leave requests waiting for one. */
const READ_PREFERENCES: Record<string, ReadPreferenceMode> = {
  PRIMARY: "primary",
  PRIMARY_PREFERRED: "primaryPreferred",
  SECONDARY: "secondaryPreferred",
  SECONDARY_PREFERRED: "secondaryPreferred",
  NEAREST: "nearest",
};

/** `readPreference`, with Parse's names in any case; 102 for another. */
export function clientReadPreference(v: unknown): ReadPreferenceMode | undefined {
  if (v === undefined || v === "") return undefined;
  const name = String(v).toUpperCase();
  if (Object.hasOwn(READ_PREFERENCES, name)) return READ_PREFERENCES[name];
  throw fail(
    ZenithErrorCode.INVALID_QUERY,
    `readPreference is one of ${Object.keys(READ_PREFERENCES).join(", ")}.`,
  );
}

const EXPLAIN = ["queryPlanner", "executionStats", "allPlansExecution"];

/** `explain`: what MongoDB tells of a query instead of running it; `true` is everything, as in Parse. */
export function clientExplain(explain: unknown): string | undefined {
  if (explain === undefined || explain === "" || explain === false || explain === "false") return;
  if (explain === true || explain === "true") return "allPlansExecution";
  if (typeof explain === "string" && EXPLAIN.includes(explain)) return explain;
  throw fail(ZenithErrorCode.INVALID_QUERY, `explain is true, or one of ${EXPLAIN.join(", ")}.`);
}

/** The paging of a list, for its OpenAPI. */
export const PAGE_PARAMS: Array<{ name: string; in: "query"; schema: Doc }> = [
  { name: "limit", in: "query", schema: { type: "integer", default: 1000 } },
  { name: "skip", in: "query", schema: { type: "integer", default: 0 } },
  { name: "count", in: "query", schema: { type: "string", enum: ["1"] } },
];

/** The condition of a text typed by a person: any of `fields` contains it, as written, in any case. */
export function textSearch(q: string | null | undefined, fields: readonly string[]): Doc {
  const text = q?.trim().slice(0, 100);
  if (!text) return {};
  const $regex = text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return { $or: fields.map((f) => ({ [f]: { $regex, $options: "i" } })) };
}

/** `include` / `keys` lists: comma-separated field names. */
export function fieldList(v: unknown): string[] {
  if (v === undefined || v === "") return [];
  if (typeof v !== "string") {
    throw fail(ZenithErrorCode.INVALID_QUERY, "Expected a comma-separated list of fields.");
  }
  const names = v.split(",").map((s) => s.trim()).filter(Boolean);
  for (const n of names) {
    if (!FIELD_NAME.test(n)) {
      throw fail(ZenithErrorCode.INVALID_KEY_NAME, `Invalid key: ${JSON.stringify(n)}.`);
    }
  }
  return names;
}

/** Paths one `include` may name. */
export const MAX_INCLUDES = 20;

/** The paths of `keys` and `excludeKeys`: fields, or fields of an included object (`author.name`). 105 otherwise. */
export function keyList(v: unknown): string[] {
  if (v === undefined || v === "") return [];
  if (typeof v !== "string") {
    throw fail(ZenithErrorCode.INVALID_QUERY, "Expected a comma-separated list of fields.");
  }
  const paths = v.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of paths) {
    if (!FIELD_PATH.test(p)) {
      throw fail(ZenithErrorCode.INVALID_KEY_NAME, `Invalid key: ${JSON.stringify(p)}.`);
    }
  }
  return paths;
}

/** The include paths that `keys` and `excludeKeys` ask for: `author.name` needs `author` (Parse does the same). */
export const includesOf = (paths: string[]): string[] =>
  paths.map((p) => p.split(".").slice(0, -1))
    .filter((parts) => parts.length && parts.every((x) => FIELD_NAME.test(x)))
    .map((parts) => parts.join("."));

/** Fields every answer has, whatever `keys` and `excludeKeys` say. */
const ALWAYS = ["objectId", "createdAt", "updatedAt"];
const TYPED = [...ALWAYS, "__type", "className"];

/** The part of `v` that `paths` (relative to it) keep, or leave out. A pointer and any other typed value stay whole. */
function pathsOf(v: unknown, paths: string[], keep: boolean): unknown {
  if (Array.isArray(v)) {
    return v.map((x) => pathsOf(x, paths, keep)).filter((x) => x !== undefined);
  }
  if (!v || typeof v !== "object") return keep ? undefined : v;
  const type = (v as Doc).__type;
  if ((type && type !== "Object") || Object.getPrototypeOf(v) !== Object.prototype) return v;
  return keep
    ? selectKeys(v as Doc, paths, type ? TYPED : [])
    : dropKeys(v as Doc, paths, type ? TYPED : []);
}

/** `paths` by their first field, with what is left of each (none: the whole field). */
function byField(paths: string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const p of paths) {
    const dot = p.indexOf(".");
    const [field, rest] = dot < 0 ? [p, ""] : [p.slice(0, dot), p.slice(dot + 1)];
    if (!out.has(field)) out.set(field, []);
    if (rest) out.get(field)!.push(rest);
  }
  return out;
}

/** Parse's `keys`: the fields named, `a.b` inside an included object or an Object field; all of them without any. */
export function selectKeys(obj: Doc, paths: string[], always: string[] = ALWAYS): Doc {
  if (!paths.length) return obj;
  const wanted = byField(paths);
  const out: Doc = {};
  for (const [k, v] of Object.entries(obj)) {
    const rest = wanted.get(k);
    if (always.includes(k)) out[k] = v;
    else if (rest) {
      const part = rest.length ? pathsOf(v, rest, true) : v;
      if (part !== undefined) out[k] = part;
    }
  }
  return out;
}

/** Parse's `excludeKeys`: everything but the fields named. */
export function dropKeys(obj: Doc, paths: string[], always: string[] = [...ALWAYS, "ACL"]): Doc {
  if (!paths.length) return obj;
  const wanted = byField(paths);
  const whole = new Set(paths);
  const out: Doc = {};
  for (const [k, v] of Object.entries(obj)) {
    const rest = wanted.get(k);
    if (!rest || always.includes(k)) out[k] = v;
    else if (!whole.has(k)) out[k] = pathsOf(v, rest, false);
  }
  return out;
}

/**
 * `include` as Parse sends it: comma-separated paths, dotted for pointers inside included objects (`post.author`).
 * A path brings its parents (`post.author` includes `post`, as in Parse). Sorted so parents come first.
 */
export function includeList(v: unknown): string[] {
  if (v === undefined || v === "") return [];
  if (typeof v !== "string") {
    throw fail(ZenithErrorCode.INVALID_QUERY, "include must be a comma-separated list of paths.");
  }
  const paths = new Set<string>();
  for (const raw of v.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (!FIELD_PATH.test(raw) || raw.split(".").some((p) => !FIELD_NAME.test(p))) {
      throw fail(ZenithErrorCode.INVALID_KEY_NAME, `Invalid include: ${JSON.stringify(raw)}.`);
    }
    const parts = raw.split(".");
    for (let i = 1; i <= parts.length; i++) paths.add(parts.slice(0, i).join("."));
  }
  if (paths.size > MAX_INCLUDES) {
    throw fail(ZenithErrorCode.INVALID_QUERY, `At most ${MAX_INCLUDES} include paths.`);
  }
  return [...paths].sort((a, b) => a.split(".").length - b.split(".").length);
}

// ─── ACL ─────────────────────────────────────────────────────────────────────

/** A Parse ACL, normalised to `true` flags only. Throws 123 if it is malformed. */
export function normalizeAcl(acl: unknown): Acl {
  if (!acl || typeof acl !== "object" || Array.isArray(acl)) {
    throw fail(ZenithErrorCode.INVALID_ACL, "ACL must be an object.");
  }
  const out: Acl = {};
  for (const [who, perm] of Object.entries(acl as Doc)) {
    const okWho = who === "*" ||
      (who.startsWith("role:")
        ? ROLE_NAME.test(who.slice(5))
        : who.startsWith(TENANT_ACL_PREFIX)
        ? isTenantEntry(who)
        : /^[A-Za-z0-9_-]{1,128}$/.test(who));
    if (!okWho || !perm || typeof perm !== "object" || Array.isArray(perm)) {
      throw fail(ZenithErrorCode.INVALID_ACL, `Invalid ACL entry: ${JSON.stringify(who)}.`);
    }
    const e: { r?: true; w?: true } = {};
    for (const [k, v] of Object.entries(perm as Doc)) {
      if ((k !== "read" && k !== "write" && k !== "r" && k !== "w") || typeof v !== "boolean") {
        throw fail(
          ZenithErrorCode.INVALID_ACL,
          `Invalid ACL permission for ${JSON.stringify(who)}.`,
        );
      }
      if (v) e[k[0] as "r" | "w"] = true;
    }
    if (e.r || e.w) out[who] = e;
  }
  return out;
}

/**
 * An ACL from Cloud Code (`Zen.DB`), read as Parse Server reads one: an entry is any key (a user id, `role:<name>`,
 * `tenant:<id>`, `*`), a permission grants only with `true` under `read`/`write` (or the stored `r`/`w`), and
 * anything else in it grants nothing. Refused (123) only what Parse refuses or cannot be stored: a non-object, the
 * SDK's `*unresolved` placeholder, and keys that are empty, start with `$` or hold a `.`.
 */
export function normalizeCloudAcl(acl: unknown): Acl {
  if (!acl || typeof acl !== "object" || Array.isArray(acl)) {
    throw fail(ZenithErrorCode.INVALID_ACL, "ACL must be an object.");
  }
  const out: Acl = {};
  for (const [who, perm] of Object.entries(acl as Doc)) {
    if (!who || who === "*unresolved" || who.startsWith("$") || who.includes(".")) {
      throw fail(ZenithErrorCode.INVALID_ACL, `Invalid ACL entry: ${JSON.stringify(who)}.`);
    }
    // Dropping it would store an object nobody, or somebody else, can read, and say nothing.
    if (perm === null || perm === undefined) continue;
    if (typeof perm !== "object" || Array.isArray(perm)) {
      throw fail(
        ZenithErrorCode.INVALID_ACL,
        `Invalid ACL permissions for ${JSON.stringify(who)}.`,
      );
    }
    const p = perm as Doc;
    const e: { r?: true; w?: true } = {};
    if (p.read === true || p.r === true) e.r = true;
    if (p.write === true || p.w === true) e.w = true;
    if (e.r || e.w) out[who] = e;
  }
  return out;
}

/**
 * The ACL a new object gets when the client sends none: its creator alone. Parse makes such objects
 * public; Zenith does not, so forgetting the ACL never publishes data.
 */
export function defaultAcl(caller: Caller): Acl {
  if (caller.user) return { [caller.user.objectId]: { r: true, w: true } };
  throw fail(ZenithErrorCode.INVALID_ACL, "An ACL is required when there is no user session.");
}

/** `tenant:<id>` of the caller's customer, when it holds one (never for an anonymous caller). */
const tenantPrincipal = (caller: Caller): string[] =>
  !caller.anonymous && typeof caller.tenantId === "string" &&
    TENANT_ID_PATTERN.test(caller.tenantId)
    ? [`${TENANT_ACL_PREFIX}${caller.tenantId}`]
    : [];

/**
 * Who `caller` is for an ACL: `*`, its objectId, `role:<name>` for each of its roles, and `tenant:<id>` of the
 * customer it acts in as a member (or as that customer's API key).
 */
export const callerPrincipals = (caller: Caller): string[] =>
  caller.user
    ? [
      "*",
      caller.user.objectId,
      ...caller.user.roles.filter((r) => ROLE_NAME.test(r)).map((r) => `role:${r}`),
      ...tenantPrincipal(caller),
    ]
    : ["*", ...tenantPrincipal(caller)];

/**
 * Does `caller` hold `perm` on an object with `acl`? No ACL means public to every signed-in user and API key, as
 * in Parse, but not to an anonymous caller: it needs the ACL to say `*`. Objects without an ACL come from the
 * master key or `Zen.DB.insert`, never from a client, and opening them to the whole internet should be a choice.
 */
export function aclAllows(acl: unknown, perm: "r" | "w", caller: Caller): boolean {
  if (caller.master) return true;
  if (acl === undefined || acl === null) return caller.anonymous !== true;
  if (typeof acl !== "object") return false;
  const a = acl as Doc;
  return callerPrincipals(caller).some((p) => a[p]?.[perm] === true);
}

/** The read-ACL condition as a query, so the database filters before paging. */
export function aclReadQuery(caller: Caller): Doc[] {
  if (caller.anonymous) return [{ "ACL.*.r": true }];
  return [
    { ACL: { $exists: false } },
    ...callerPrincipals(caller).map((p) => ({ [`ACL.${p}.r`]: true })),
  ];
}

/** `where` restricted to what `caller` may read. */
export function withReadAcl(where: Doc, caller: Caller): Doc {
  if (caller.master) return where;
  const acl = aclReadQuery(caller);
  if (!where.$or) return { ...where, $or: acl };
  const { $or, ...rest } = where;
  return { ...rest, $and: [...(where.$and ?? []), { $or }, { $or: acl }] };
}

// ─── Class-level permissions ─────────────────────────────────────────────────

export type ClpOp = "find" | "count" | "get" | "create" | "update" | "delete" | "addField";

const USER_CLASS = "_User";
const CLP_WRITES = new Set<ClpOp>(["create", "update", "delete", "addField"]);

/** Fields every object has, never "new" to its schema. */
const BUILT_IN_FIELDS = new Set(["objectId", "createdAt", "updatedAt", "ACL"]);

/**
 * The fields of a write that the class's schema does not declare: a caller who is not the master key adds them only
 * if the CLP grants `addField` (Parse Server answers 119 otherwise). Before, nothing checked it, so a user who could
 * create could store any field in a class whose `addField` was closed.
 */
export function undeclaredFields(def: Doc | null | undefined, keys: string[]): string[] {
  const known = (def?.fields ?? {}) as Doc;
  return keys.filter((k) => !BUILT_IN_FIELDS.has(k) && !Object.hasOwn(known, k));
}
const DEFAULT_CLP_OPS = ["find", "count", "get", "create", "update", "delete", "addField"];

/**
 * The CLP `POST /schemas` stores when it gets none: every operation `{"*": true}`. While `/classes` needed a session
 * it meant "any signed-in user", so it does not open writes to anonymous callers. A CLP that grants `*` a write and
 * is anything other than this exact default does.
 */
export function isImplicitDefaultClp(clp: Doc | undefined): boolean {
  if (!clp || typeof clp !== "object") return false;
  // The pointer lists cannot matter in a CLP that grants everything to `*`, so they do not make it explicit.
  const keys = Object.keys(clp).filter((k) =>
    k !== "protectedFields" && k !== "readUserFields" && k !== "writeUserFields"
  );
  if (keys.length !== DEFAULT_CLP_OPS.length || !DEFAULT_CLP_OPS.every((op) => keys.includes(op))) {
    return false;
  }
  if (clp.protectedFields && Object.keys(clp.protectedFields).length) return false;
  return DEFAULT_CLP_OPS.every((op) => {
    const r = clp[op];
    return !!r && typeof r === "object" && Object.keys(r).length === 1 && r["*"] === true;
  });
}

/**
 * What the CLP alone grants, whatever the object: a missing operation is public; otherwise `*`, the user, a role, or
 * `requiresAuthentication`. Pointer permissions are apart: see {@link clpAllows}.
 *
 * An anonymous caller (no session, no API key) writes only where the operation grants `*` explicitly, and never
 * under the implicit default (isImplicitDefaultClp): for it, a missing rule is a refusal.
 */
export function clpAllowsClass(clp: Doc | undefined, op: ClpOp, caller: Caller): boolean {
  if (caller.master) return true;
  if (caller.anonymous && CLP_WRITES.has(op)) {
    return clp?.[op]?.["*"] === true && !isImplicitDefaultClp(clp);
  }
  const rule = clp?.[op];
  if (!rule) return true;
  if (rule["*"] === true) return true;
  if (!caller.user) {
    // An API key without a user: only a `tenant:<id>` entry of its own customer names it.
    return tenantPrincipal(caller).some((p) => rule[p] === true);
  }
  if (rule.requiresAuthentication === true) return true;
  return callerPrincipals(caller).some((p) => p !== "*" && rule[p] === true);
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/**
 * Parse's pointer permissions: the fields of which one has to name the caller for it to run `op` on an object. They
 * are the operation's `pointerFields` and the class's `readUserFields` (find, get, count) or `writeUserFields`
 * (update, delete, addField). Empty when no object needs one: the operation names no fields, has no rule, or grants
 * the caller by itself (`*`, its id, a role). `requiresAuthentication` does not lift them, and `create` has none:
 * there is no object yet.
 */
export function clpPointerFields(
  clp: Doc | null | undefined,
  op: ClpOp,
  caller: Caller,
): string[] {
  const rule = clp?.[op];
  if (caller.master || op === "create" || !rule) return [];
  if (callerPrincipals(caller).some((p) => rule[p] === true)) return [];
  const group = CLP_WRITES.has(op) ? clp.writeUserFields : clp.readUserFields;
  return [...new Set([...strings(rule.pointerFields), ...strings(group)])];
}

/**
 * Whether `caller` may try `op` on the class, as Parse's `validatePermission`: the CLP grants it (clpAllowsClass), or
 * a pointer in each object decides. **`true` is not enough to touch an object:** the pointers are checked in the
 * query (readFilter) and on the row (clpRowAllows). A caller without a user may try a read and finds nothing.
 */
export function clpAllows(clp: Doc | undefined, op: ClpOp, caller: Caller): boolean {
  if (clpAllowsClass(clp, op, caller)) return true;
  if (!clpPointerFields(clp, op, caller).length) return false;
  return !!caller.user || (!CLP_WRITES.has(op) && clp?.[op]?.requiresAuthentication !== true);
}

const namesUser = (v: unknown, userId: string): boolean =>
  (Array.isArray(v) ? v : [v]).some((p) =>
    !!p && typeof p === "object" && p.className === USER_CLASS && p.objectId === userId
  );

/** Whether the CLP lets `caller` run `op` on `row`: {@link clpAllows}, and a pointer to the caller if it takes one. */
export function clpRowAllows(
  clp: Doc | null | undefined,
  op: ClpOp,
  caller: Caller,
  row: Doc,
): boolean {
  if (caller.master) return true;
  if (!clpAllows(clp ?? undefined, op, caller)) return false;
  const fields = clpPointerFields(clp, op, caller);
  if (!fields.length) return true;
  const id = caller.user?.objectId;
  return !!id && fields.some((f) => namesUser(row?.[f], id));
}

/**
 * `filter` narrowed to the objects whose pointer names the caller, when `op` takes one. `def`: the class's schema;
 * a field it does not declare as a pointer or an array names nobody.
 */
export function withPointerClp(filter: Doc, caller: Caller, def: Doc | null, op: ClpOp): Doc {
  const fields = clpPointerFields(def?.clp, op, caller);
  if (!fields.length) return filter;
  const me = { __type: "Pointer", className: USER_CLASS, objectId: caller.user?.objectId };
  const clauses = !caller.user ? [] : fields.flatMap((f): Doc[] => {
    const type = def?.fields?.[f]?.type;
    return type === "Pointer" ? [{ [f]: me }] : type === "Array" ? [{ [f]: { $all: [me] } }] : [];
  });
  const own = !clauses.length
    ? { objectId: { $in: [] } }
    : clauses.length === 1
    ? clauses[0]
    : { $or: clauses };
  return Object.keys(filter).length ? { $and: [filter, own] } : own;
}

// ─── Writes ──────────────────────────────────────────────────────────────────

function checkStored(v: unknown, depth: number): void {
  if (depth > 32) throw fail(ZenithErrorCode.INVALID_NESTED_KEY, "Object nested too deeply.");
  if (Array.isArray(v)) { for (const x of v) checkStored(x, depth + 1); }
  else if (v && typeof v === "object") {
    checkTyped(v as Doc);
    for (const [k, x] of Object.entries(v)) {
      if (k.startsWith("$") || k.includes(".")) {
        throw fail(ZenithErrorCode.INVALID_NESTED_KEY, `Invalid nested key: ${JSON.stringify(k)}.`);
      }
      checkStored(x, depth + 1);
    }
  }
}

/**
 * A whole object where a pointer goes (`{__type: "Object", className, objectId, …}`, what `include` answers) as its
 * pointer, at any depth: stored as it came, it would be a copy that nobody updates and no ACL protects.
 */
function withPointers(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withPointers);
  if (!v || typeof v !== "object" || Object.getPrototypeOf(v) !== Object.prototype) return v;
  const o = v as Doc;
  if (o.__type === "Object" && typeof o.className === "string" && typeof o.objectId === "string") {
    return { __type: "Pointer", className: o.className, objectId: o.objectId };
  }
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, withPointers(x)]));
}

/**
 * The fields of a client write, without the server's own (`objectId`, `createdAt`, `updatedAt`).
 * `ACL` is normalised (with `acl`: Cloud Code passes its own reading). Parse operations (`{__op: …}`) are kept for
 * `applyOps`. With `nested` (an update that can store it) a name may be a path into an Object field, `stats.games`.
 */
export function clientFields(
  body: unknown,
  acl: (acl: unknown) => unknown = normalizeAcl,
  nested = false,
): Doc {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw fail(ZenithErrorCode.INVALID_JSON, "The body must be a JSON object.");
  }
  const out: Doc = {};
  for (const [k, v] of Object.entries(body as Doc)) {
    if (SERVER_FIELDS.has(k)) continue;
    if (k === "ACL") {
      out.ACL = acl(v);
      continue;
    }
    const path = nested && k.includes(".") && FIELD_PATH.test(k) && !k.includes(".__") &&
      !OWNED_ROOTS.has(rootOf(k));
    if (!FIELD_NAME.test(k) && !path) {
      throw fail(ZenithErrorCode.INVALID_KEY_NAME, `Invalid field name: ${JSON.stringify(k)}.`);
    }
    checkStored(v, 0);
    out[k] = withPointers(v);
  }
  // `stats` and `stats.games` together have no order: which one is the last is not said.
  for (const k of Object.keys(out)) {
    for (let at = k.indexOf("."); at > 0; at = k.indexOf(".", at + 1)) {
      if (k.slice(0, at) in out) {
        throw fail(ZenithErrorCode.INVALID_KEY_NAME, `${k.slice(0, at)} and ${k} in one write.`);
      }
    }
  }
  return out;
}

/** The field a path goes into: `stats` of `stats.games`. */
export const rootOf = (path: string): string => path.split(".", 1)[0];
/** Fields of the server with more than one part, which no path writes into. */
const OWNED_ROOTS = new Set([...SERVER_FIELDS, "ACL", "tenantId"]);

/** The object that holds the last name of `path` in `root`, with the missing ones added; 111 if one is not an object. */
function holderOf(root: unknown, path: string[], name: string): Doc {
  let at = root as Doc;
  for (const k of [...path, undefined]) {
    if (
      !at || typeof at !== "object" || Object.getPrototypeOf(at) !== Object.prototype || at.__type
    ) {
      throw fail(ZenithErrorCode.INCORRECT_TYPE, `${name} does not go into an Object field.`);
    }
    if (k === undefined) break;
    at = Object.hasOwn(at, k) && at[k] !== null ? at[k] : (at[k] = {});
  }
  return at;
}

const isOp = (v: unknown): v is { __op: string } & Doc =>
  !!v && typeof v === "object" && typeof (v as Doc).__op === "string";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Parse field operations on an update.
 * - `store`: what goes to the database. `Increment`, `AddUnique`, `Remove` and `Delete` stay
 *   operations (the MongoDB adapter applies them atomically); `Add` becomes the new array, so two
 *   concurrent `Add`s can lose one.
 * - `result`: the values the fields end up with, for the response and the beforeSave hooks. Of a path, its whole field.
 */
export function applyOps(existing: Doc, data: Doc): { store: Doc; result: Doc } {
  const store: Doc = {};
  const result: Doc = {};
  /** What a path writes into: a copy of its field, one for all its paths. */
  const into = (name: string): [Doc, string] => {
    if (!name.includes(".")) return [result, name];
    const [root, ...path] = name.split(".");
    result[root] ??= structuredClone(existing[root] ?? {});
    return [holderOf(result[root], path.slice(0, -1), name), path.at(-1)!];
  };
  for (const [k, v] of Object.entries(data)) {
    const [holder, last] = into(k);
    const nested = holder !== result;
    if (!isOp(v)) {
      store[k] = holder[last] = v;
      continue;
    }
    const cur = nested ? (Object.hasOwn(holder, last) ? holder[last] : undefined) : existing[k];
    const objects = Array.isArray(v.objects) ? v.objects : null;
    switch (v.__op) {
      case "Increment": {
        if (typeof v.amount !== "number" || !Number.isFinite(v.amount)) {
          throw fail(ZenithErrorCode.INVALID_JSON, "Increment needs a finite number amount.");
        }
        if (cur !== undefined && cur !== null && typeof cur !== "number") {
          throw fail(ZenithErrorCode.INCORRECT_TYPE, `${k} is not a number.`);
        }
        store[k] = { __op: "Increment", amount: v.amount };
        holder[last] = (cur ?? 0) + v.amount;
        break;
      }
      case "Delete":
        store[k] = { __op: "Delete" };
        if (nested) delete holder[last];
        else result[k] = undefined;
        break;
      // Its value is for the object this write creates: one that exists keeps what it has.
      case "SetOnInsert":
        if (existing.objectId === undefined) store[k] = holder[last] = v.amount;
        break;
      case "Add":
      case "AddUnique":
      case "Remove": {
        if (!objects || objects.length > MAX_IN) {
          throw fail(
            ZenithErrorCode.INVALID_JSON,
            `${v.__op} needs an objects array of at most ${MAX_IN} items.`,
          );
        }
        checkStored(objects, 0);
        if (cur !== undefined && cur !== null && !Array.isArray(cur)) {
          throw fail(ZenithErrorCode.INCORRECT_TYPE, `${k} is not an array.`);
        }
        const arr: unknown[] = [...(cur ?? [])];
        if (v.__op === "Add") arr.push(...objects);
        else if (v.__op === "AddUnique") {
          for (const o of objects) if (!arr.some((x) => same(x, o))) arr.push(o);
        } else {for (const o of objects) {
            for (let i = arr.length - 1; i >= 0; i--) if (same(arr[i], o)) arr.splice(i, 1);
          }}
        store[k] = v.__op === "Add" ? arr : { __op: v.__op, objects };
        holder[last] = arr;
        break;
      }
      default:
        throw fail(
          ZenithErrorCode.INVALID_JSON,
          `Unsupported operation ${JSON.stringify(v.__op)} on ${k}.`,
        );
    }
  }
  return { store, result };
}

/** Fields a beforeSave trigger may not change: the server owns them. */
const SERVER_OWNED = new Set(["objectId", "createdAt", "updatedAt"]);

/**
 * What a beforeSave trigger changed on the object it was given, as entries for `store` (Parse Server
 * saves them on updates too). `given` is a copy taken before the trigger, `after` the object once it
 * returned. A changed field is stored with its new value, replacing the client's operation on it; a
 * field the trigger removed is deleted. `objectId`, `createdAt` and `updatedAt` are ignored.
 */
export function triggerChanges(given: Doc, after: Doc): Doc {
  const changes: Doc = {};
  for (const [k, v] of Object.entries(after)) {
    if (SERVER_OWNED.has(k) || same(v, given[k])) continue;
    changes[k] = v === undefined ? { __op: "Delete" } : v;
  }
  for (const k of Object.keys(given)) {
    if (!SERVER_OWNED.has(k) && !(k in after) && given[k] !== undefined) {
      changes[k] = { __op: "Delete" };
    }
  }
  return changes;
}

/** On create there is nothing to operate on: operations become their values (`Increment` → amount). */
export function opsOnCreate(data: Doc): Doc {
  const { result } = applyOps({}, data);
  return Object.fromEntries(Object.entries(result).filter(([, v]) => v !== undefined));
}

// ─── Relations ───────────────────────────────────────────────────────────────

/** Objects one AddRelation/RemoveRelation may name. */
export const MAX_RELATION_OBJECTS = 100;
const RELATION_OPS = new Set(["AddRelation", "RemoveRelation"]);

/** What a write does to one Relation field: objectIds added and removed, all of class `className`. */
export interface RelationChange {
  key: string;
  className: string;
  add: string[];
  remove: string[];
}

/** The collection that keeps the Relation `key` of `className` (Parse Server's `_Join:<key>:<className>`). */
export const joinClass = (key: string, className: string) => `_Join:${key}:${className}`;

const incorrectType = (msg: string) => fail(ZenithErrorCode.INCORRECT_TYPE, msg);

/**
 * Takes the Parse Relation operations (`AddRelation`, `RemoveRelation`, or a `Batch` of both) out of a write. Each
 * field is left as its marker `{__type: "Relation", className}`, which the object keeps so reads show the field
 * (Parse shows it from the schema). `current(key)` is the field's class so far, if any: the objects must be of it
 * (111 otherwise, as in Parse).
 */
export function relationOps(
  data: Doc,
  current: (key: string) => string | undefined = () => undefined,
): { data: Doc; relations: RelationChange[] } {
  const out: Doc = {};
  const relations: RelationChange[] = [];
  for (const [k, v] of Object.entries(data)) {
    const op = isOp(v) ? v.__op : undefined;
    if (op !== "Batch" && !RELATION_OPS.has(op ?? "")) {
      out[k] = v;
      continue;
    }
    const ops: unknown[] = op === "Batch" ? (Array.isArray(v.ops) ? v.ops : []) : [v];
    if (!ops.length || ops.length > 2 || ops.some((o) => !isOp(o) || !RELATION_OPS.has(o.__op))) {
      throw fail(
        ZenithErrorCode.INVALID_JSON,
        `Batch on ${k} takes AddRelation and RemoveRelation.`,
      );
    }
    const change: RelationChange = { key: k, className: current(k) ?? "", add: [], remove: [] };
    for (const o of ops as Doc[]) {
      if (
        !Array.isArray(o.objects) || !o.objects.length || o.objects.length > MAX_RELATION_OBJECTS
      ) {
        throw fail(
          ZenithErrorCode.INVALID_JSON,
          `${o.__op} needs 1 to ${MAX_RELATION_OBJECTS} Pointers in objects.`,
        );
      }
      for (const p of o.objects) {
        const { className, objectId } = pointerOf(p);
        if (!change.className) change.className = className;
        if (className !== change.className) {
          throw incorrectType(
            `Related object must be of class ${change.className}, but ${className} was passed in.`,
          );
        }
        (o.__op === "AddRelation" ? change.add : change.remove).push(objectId);
      }
    }
    relations.push(change);
    out[k] = { __type: "Relation", className: change.className };
  }
  return { data: out, relations };
}

/** The class a Relation field already has: its marker on the object, else its schema definition. 111 if not a Relation. */
export function relationClassOf(
  obj: Doc | null | undefined,
  schemaDef: Doc | null | undefined,
  key: string,
): string | undefined {
  const marker = obj?.[key];
  if (marker && typeof marker === "object" && marker.__type === "Relation") {
    return typeof marker.className === "string" ? marker.className : undefined;
  }
  if (marker !== undefined && marker !== null) throw incorrectType(`${key} is not a Relation.`);
  const f = schemaDef?.fields?.[key];
  if (f && f.type !== "Relation") throw incorrectType(`${key} is not a Relation.`);
  return typeof f?.targetClass === "string" ? f.targetClass : undefined;
}

// ─── Responses ───────────────────────────────────────────────────────────────

/** A value as a client gets it: a `Date` becomes `{__type: "Date", iso}`; the rest is walked. */
function encodeValue(v: unknown): unknown {
  if (v instanceof Date) return { __type: "Date", iso: v.toISOString() };
  if (Array.isArray(v)) return v.map(encodeValue);
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const out: Doc = {};
    for (const [k, x] of Object.entries(v)) out[k] = encodeValue(x);
    return out;
  }
  return v;
}

/**
 * An object as Parse answers it: `createdAt`/`updatedAt` as ISO strings, every other date as
 * `{__type: "Date", iso}` (nested ones too).
 */
export function forClient<T extends Doc | null>(obj: T): T {
  if (!obj) return obj;
  const out: Doc = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = SERVER_FIELDS.has(k) && v instanceof Date ? v.toISOString() : encodeValue(v);
  }
  return out as T;
}

// ─── Tenant-scoped classes ───────────────────────────────────────────────────

/**
 * A read filter of `className` narrowed to the request's customer when the class is tenant-scoped: a caller other
 * than the master key sees only rows whose `tenantId` is its request's customer, and none without a customer. The
 * ACL still applies on top (withReadAcl). Other classes are untouched.
 */
export function tenantScopeFilter(className: string, filter: Doc, caller: Caller): Doc {
  if (caller.master || !isTenantScoped(className)) return filter;
  const own = caller.requestTenant ? { tenantId: caller.requestTenant } : { tenantId: { $in: [] } };
  return Object.keys(filter).length ? { $and: [filter, own] } : own;
}

/** Whether a row of `className` belongs to the caller's request customer (always, outside tenant-scoped classes). */
export function tenantRowAllows(
  className: string,
  row: Doc | null | undefined,
  caller: Caller,
): boolean {
  if (caller.master || !isTenantScoped(className)) return true;
  return !!row && !!caller.requestTenant && row.tenantId === caller.requestTenant;
}

/**
 * The read filter of `className` for `caller`: its read ACL, the pointer permissions of `op` and, in a tenant-scoped
 * class, its customer. `def`: the schema `classFor` resolved (null for the master key).
 */
export const readFilter = (
  className: string,
  filter: Doc,
  caller: Caller,
  def: Doc | null,
  op: ClpOp,
): Doc =>
  tenantScopeFilter(
    className,
    withPointerClp(withReadAcl(filter, caller), caller, def, op),
    caller,
  );

/** Whether `caller` may read `row` of `className`: what {@link readFilter} asks the database, on the row. */
export const rowReadable = (
  className: string,
  row: Doc,
  caller: Caller,
  def: Doc | null,
  op: ClpOp,
): boolean =>
  aclAllows(row.ACL, "r", caller) && clpRowAllows(def?.clp, op, caller, row) &&
  tenantRowAllows(className, row, caller);
