/**
 * @module @zenith/security/read-only
 *
 * Read-only master access: a `Zen-Internal-Token` with `readonly: true`, or the app's `readOnlyMasterKey` (Parse).
 * The request is master (`ctx.masterKey`) and also `ctx.readOnly`, which only takes away:
 *
 * - **Routes.** Denied by default (403, code 119): a route is served only if it declares `readOnly`, whatever its method
 *   and access. It may when it writes nothing, asks the database nothing raw from the request and answers no secret by
 *   another name. A test fails when a `GET` of the engine declares nothing, so each new one is decided.
 * - **Answers.** Values under a secret's name ({@link isSecretField}) leave as `[redacted]`, in every JSON answer; so do
 *   every header value, the credentials inside a URL, and the fields a class declares `sensitive`. An answer that is not
 *   JSON is refused unless the route says `"as-is"`. File links are not signed.
 * - **Queries.** `/classes`, CRM and ERP refuse to filter, sort or select by those fields (matching on a value would
 *   tell it), the database operators a `where` does not document, and the engine's own classes
 *   ({@link checkReadOnlyClass}). A value that may be an object can be returned, and is then redacted, but never
 *   compared, sorted or turned into text.
 *
 * What it does not cover: a secret written in a text field whose name says nothing (`notes`) is shown, and a `where` can
 * match on it. Mark such a field `sensitive`.
 */
import { traitClassOwner } from "../core/cloud-schema.ts";
import { ZenithError, ZenithErrorCode } from "../core/errors.ts";
import { isRedactedKey, REDACTED } from "./sanitize.ts";

/**
 * What a route says about read-only master access: `true` serves it, `false` refuses it. `"mask-urls"` serves it with
 * only the origin of every `url`; `"as-is"` serves its answer untouched: it is a file, a page or a stream that holds
 * no secrets, or names of fields and not values.
 */
export type RouteReadOnly = boolean | "mask-urls" | "as-is";

/** The classes starting with `_` a read-only principal reads: Parse's. Any other is the engine's own state. */
const READABLE_SERVER_CLASSES = new Set([
  "_User",
  "_Role",
  "_Session",
  "_Installation",
  "_Product",
  "_Audience",
  "_JobStatus",
  "_JobSchedule",
  "_PushStatus",
]);

/**
 * The classes of the pieces it reads: records of the business, not state or credentials of the engine. A class a
 * piece adds is closed until it is listed here.
 */
export const READABLE_PIECE_CLASSES: ReadonlySet<string> = new Set([
  ...["Contact", "Lead", "Deal", "Account", "Pipeline", "Campaign", "Activity", "CRM_Insight"],
  ...[
    "Product",
    "ErpStockMovement",
    "Supplier",
    "Warehouse",
    "Inventory",
    "ErpOrder",
    "Invoice",
    "Payment",
    "ErpSeries",
    "Employee",
  ],
  ...[
    "BlogPost",
    "ForumCategory",
    "ForumCategoryMember",
    "ForumThread",
    "ForumReply",
    "PremiumGrant",
  ],
  ...[
    "ContentVote",
    "Note",
    "Task",
    "Comment",
    "Attachment",
    "WorkspaceMember",
    "WorkspaceInvitation",
  ],
  ...["ZenithView", "ZenithViewFilter", "ZenithViewSort", "ZenithViewField"],
  ...["CalendarChannel", "CalendarEvent", "CalendarSlot", "Notification"],
  ...["EmailChannel", "MessageThread", "EmailMessage", "Favorite", "Tag", "TagAssignment"],
]);

/**
 * Classes closed by name: those of pieces that keep them without a schema (URLs, headers and sessions live there), and
 * `ERP_Audit`, whose copies of other records do not say which of their fields are sensitive.
 */
const CLOSED_PIECE_CLASSES = new Set([
  "AutomationRule",
  "AutomationLog",
  "ADKSession",
  "ERP_Audit",
]);

/** Names of credentials the logs' list ({@link isRedactedKey}) does not have. `installationId` opens an installation. */
const SECRET_CONTAINING = ["accesskey", "signingkey", "encryptionkey"];
const SECRET_EXACT = new Set([
  "hash",
  "keyhash",
  "codehash",
  "sessionhash",
  "recoverycodes",
  "installationid",
]);

/**
 * Whether a field of this name holds a secret a read-only principal does not see (case, `_` and `-` ignored). `value`,
 * when given, lets a numeric `code` through: it is an error's.
 */
export function isSecretField(name: string, ...value: [unknown?]): boolean {
  const k = name.toLowerCase().replace(/[-_]/g, "");
  return (value.length ? isRedactedKey(name, [], value[0]) : isRedactedKey(name)) ||
    k.startsWith("authdata") || SECRET_EXACT.has(k) || SECRET_CONTAINING.some((s) => k.includes(s));
}

/** The fields a class declares `sensitive: true`, whether or not they are encrypted yet. */
export const sensitiveNames = (fields: Fields): Set<string> =>
  new Set(Object.keys(fields).filter((f) => fields[f]?.sensitive === true));

/** What the CRUD hides of a class whatever it holds: its `sensitive` fields, and what a job of the app wrote. */
export function hiddenFields(className: string, fields: Fields): Set<string> {
  const out = sensitiveNames(fields);
  if (className === "_JobStatus") out.add("message");
  return out;
}

/** Whether every value under this name is hidden, numbers included: the headers of a request or an endpoint. */
const isHeaders = (name: string): boolean => /headers$/i.test(name);

/** Only the origin of a URL: a credential may travel in its user, its query, its fragment or its path. */
export function maskUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.origin === "null") return REDACTED;
    return u.href === `${u.origin}/` ? url : `${u.origin}/${REDACTED}`;
  } catch {
    return REDACTED;
  }
}

/** The credentials of a URL, alone or inside a text: its user and password, and the values of a secret's parameter. */
// A password may hold a `/` nobody escaped: with a `:` before it, everything up to the last `@` goes.
const URL_USER =
  /(\b[a-z][a-z0-9+.-]{0,20}:\/\/)(?:[^\s/:"'<>]{0,256}:[^\s"'<>]{1,512}|[^\s/"'<>]{1,512})@/gi;
const URL_PARAM = /([?&#;]([^=&\s#?"'<>]{1,64})=)[^&\s#"'<>]+/g;
const isSecretParam = (name: string) =>
  /^(sig|key|.*signature)$/i.test(name) || isSecretField(name);

function maskCredentials(text: string): string {
  if (!text.includes("://") && !text.includes("?")) return text;
  return text.replace(URL_USER, `$1${REDACTED}@`)
    .replace(URL_PARAM, (all, start, name) => isSecretParam(name) ? `${start}${REDACTED}` : all);
}

/**
 * A copy of `value` without secrets: under a secret's name, text (and any text inside an object or list) becomes
 * `[redacted]`; numbers, booleans and nulls stay, so `tokenCount: 3` does, except under `headers`. A `Date` is kept.
 * JSON kept as text (the `params` of a job) is redacted inside, and so are the credentials of a URL. `hide`: names of
 * the first level hidden whatever they hold, as the `sensitive` fields of a record are.
 */
export function redactSecrets(
  value: unknown,
  opts: { maskUrls?: boolean; hide?: ReadonlySet<string> } = {},
): unknown {
  const { hide } = opts;
  if (hide?.size && Array.isArray(value)) return value.map((v) => redactSecrets(v, opts));
  const shown = hide?.size && isDoc(value) && !(value instanceof Date)
    ? Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        // By the first part: an aggregation may answer a dotted name.
        hide.has(k.split(".")[0]) && v !== null && v !== undefined ? REDACTED : v,
      ]),
    )
    : value;
  return redact(shown, opts.maskUrls === true, "");
}

/** Text that is a JSON object or list, without the secrets inside it; any other text as it is. */
function redactJsonText(text: string, maskUrls: boolean): string {
  if (!/^\s*[[{]/.test(text)) return maskCredentials(text);
  try {
    const parsed = JSON.parse(text);
    const shown = JSON.stringify(redact(parsed, maskUrls, ""));
    return shown === JSON.stringify(parsed) ? text : shown;
  } catch {
    return maskCredentials(text);
  }
}

/** `under`: what the name above says of the text here: a secret, something in headers, or a URL. */
function redact(
  value: unknown,
  maskUrls: boolean,
  under: "" | "secret" | "headers" | "url",
): unknown {
  if (typeof value === "string") {
    return under === "url" ? maskUrl(value) : under ? REDACTED : redactJsonText(value, maskUrls);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return under === "headers" ? REDACTED : value;
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, maskUrls, under));
  if (!value || typeof value !== "object" || value instanceof Date) return value;
  const out: Record<string, unknown> = {};
  // `{ name: "apiKey", value: "…" }`: the name is beside the value.
  const named = value as Record<string, unknown>;
  const label = named.sensitive === true ||
    [named.name, named.key, named.field].some((n) => typeof n === "string" && isSecretField(n));
  for (const [k, v] of Object.entries(value)) {
    const here = under === "headers" || isHeaders(k)
      ? "headers"
      : under === "secret" || (isSecretField(k, v) && !(k === "code" && isErrorCode(v, named))) ||
          (label && /^(default)?value$/i.test(k))
      ? "secret"
      : under === "url" || (maskUrls && /ur[li]s?$/i.test(k))
      ? "url"
      : "";
    out[k] = redact(v, maskUrls, here);
  }
  return out;
}

/** The codes of a system error that has no underscore. */
const ERRNO =
  /^(EACCES|EADDRINUSE|EAI_AGAIN|ECONNABORTED|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ENOENT|ENOTFOUND|EPIPE|ETIMEDOUT)$/;

/**
 * Whether the text `code` of a record is an error's: beside a message, with the shape only errors have
 * (`ECONNREFUSED`, `EVENT_NOT_FOUND`). Any other text under `code` may be one to sign in with, and stays hidden.
 */
const isErrorCode = (code: unknown, beside: Record<string, unknown>): boolean =>
  typeof code === "string" &&
  (typeof beside.message === "string" || typeof beside.error === "string") &&
  (ERRNO.test(code) || /^[A-Z]{2,}(_[A-Z]{2,})+$/.test(code));

const refused = (msg: string) => new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, msg, 403);

/** The refusal of a write by a read-only principal, worded as Parse Server's. */
export const readOnlyRefusal = (what: string): ZenithError =>
  refused(`read-only masterKey isn't allowed to perform the ${what} operation.`);

/** Whether the router serves this route to a read-only principal: only if it declares it. */
export const readOnlyServes = (declared: RouteReadOnly | undefined): boolean =>
  declared !== undefined && declared !== false;

/**
 * The answer of a route as a read-only principal gets it: JSON without secrets. Anything else that carries content (a
 * file, a stream, a redirection) is refused, since nothing in it can be redacted, unless the route says `"as-is"`.
 */
export async function readOnlyResponse(
  res: Response,
  declared: RouteReadOnly | undefined,
): Promise<Response> {
  if (declared === "as-is") return res;
  if (!/^application\/json\b/i.test(res.headers.get("content-type") ?? "")) {
    if (!res.body && !res.headers.has("location")) return res;
    await res.body?.cancel();
    return refused("This answer is not available to read-only master access.").toResponse();
  }
  const text = await res.text();
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  if (!text) return new Response(null, { status: res.status, headers });
  const body = redactSecrets(JSON.parse(text), { maskUrls: declared === "mask-urls" });
  return new Response(JSON.stringify(body), { status: res.status, headers });
}

/**
 * Refuses the engine's own classes (119): the server's (`_Hooks`, `_TenantKey`…), and those of a piece that are not in
 * {@link READABLE_PIECE_CLASSES}, such as `ZenithWebhook`. Their pieces have routes that leave the secrets out. The
 * CRUD asks this of every class it reads, so `/classes`, `/batch`, `/aggregate`, GraphQL, the exports, searches,
 * `include` and subqueries all follow it.
 */
export function checkReadOnlyClass(className: string): void {
  const closed = className.startsWith("_")
    ? !READABLE_SERVER_CLASSES.has(className)
    : !READABLE_PIECE_CLASSES.has(className) &&
      (/^Zenith[A-Z]/.test(className) || CLOSED_PIECE_CLASSES.has(className) ||
        traitClassOwner(className) !== undefined);
  if (closed) {
    throw refused(`Class ${className} is not readable with read-only master access.`);
  }
}

/** Fields of the engine that keep JSON as text: shown redacted, but a query could match what is inside. */
const OPAQUE_FIELDS: Record<string, readonly string[]> = {
  _JobStatus: ["params", "message"],
  _JobSchedule: ["params"],
  _Audience: ["query"],
  _PushStatus: ["query", "payload"],
};

/** Refuses (119) names of fields, dotted paths included, that are or go through a secret or a `sensitive` field. */
export function checkReadOnlyFields(
  className: string,
  paths: Iterable<string>,
  fields: Fields,
): void {
  const hidden = sensitiveNames(fields);
  for (const path of paths) {
    const parts = path.trim().replace(/^-/, "").split(".");
    const bad = parts.find((n) =>
      isSecretField(n) || isHeaders(n) || OPAQUE_FIELDS[className]?.includes(n)
    ) ?? parts.find((n, i) =>
      i === 0 && hidden.has(n)
    );
    if (bad) {
      throw refused(`Read-only master access cannot query ${bad} on class ${className}.`);
    }
  }
}

/** The checks of a query of a list: the fields its `where` and `order` name, and what `order` compares. */
export function checkReadOnlyQuery(
  className: string,
  where: unknown,
  order: string | undefined,
  fields: Fields,
): void {
  const by = order ? order.split(",").map((f) => f.trim()) : [];
  checkReadOnlyFields(className, [...queryKeys(where), ...by], fields);
  checkReadOnlyComparison(className, by, fields);
}

/** Every key a `where` names at any depth, operators aside. */
export function queryKeys(where: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(where)) { for (const v of where) queryKeys(v, out); }
  else if (where && typeof where === "object") {
    for (const [k, v] of Object.entries(where)) {
      if (!k.startsWith("$")) out.add(k);
      queryKeys(v, out);
    }
  }
  return out;
}

/** The declared fields of a class, by name. */
export type Fields = Record<string, { type?: string; sensitive?: boolean } | undefined>;

/** Declared types whose values hold no secret inside: text, numbers, dates and Parse's own references. */
const PLAIN_TYPES = new Set([
  "String",
  "Number",
  "Boolean",
  "Date",
  "Pointer",
  "Relation",
  "File",
  "GeoPoint",
  "Polygon",
  "Bytes",
  "ACL",
]);
const PLAIN_FIELDS = ["objectId", "_id", "createdAt", "updatedAt", "ACL"];

/** The fields of a class that cannot be an object or a list with secrets inside. */
const plainFields = (fields: Fields): Set<string> =>
  new Set([
    ...PLAIN_FIELDS,
    ...Object.keys(fields).filter((f) => PLAIN_TYPES.has(fields[f]?.type ?? "")),
  ]);

const mayHide = (className: string, what: string) =>
  refused(
    `Read-only master access cannot compare or convert ${what} on class ${className}: only a field declared with a ` +
      `plain type (not Object or Array) can be.`,
  );

/**
 * Refuses (119) to sort by, or list the distinct values of, a field that may be an object: its secrets would decide
 * the order.
 */
export function checkReadOnlyComparison(
  className: string,
  paths: Iterable<string>,
  fields: Fields,
): void {
  const plain = plainFields(fields);
  for (const path of paths) {
    const name = path.replace(/^-/, "");
    if (!plain.has(name.split(".")[0])) throw mayHide(className, name);
  }
}

/** Expressions over plain values. Their arguments are checked, and what they give is plain. */
const PLAIN_EXPRESSIONS = new Set([
  ...[
    "$add",
    "$subtract",
    "$multiply",
    "$divide",
    "$mod",
    "$abs",
    "$ceil",
    "$floor",
    "$round",
    "$trunc",
  ],
  ...["$eq", "$ne", "$gt", "$gte", "$lt", "$lte", "$cmp", "$and", "$or", "$not", "$in"],
  // None that gives a changed text ($substrCP, $split, $trim, $concat, $toLower…): JSON kept as text would no longer
  // be redacted inside.
  "$strLenCP",
  ...["$toString", "$toInt", "$toLong", "$toDouble", "$toDecimal", "$toBool", "$toDate"],
  ...["$year", "$month", "$dayOfMonth", "$dayOfWeek", "$dayOfYear", "$hour", "$minute", "$second"],
  ...["$week", "$isoWeek", "$isoWeekYear", "$dateToString", "$dateTrunc", "$dateDiff", "$dateAdd"],
  ...["$dateSubtract", "$sum", "$avg", "$min", "$max"],
]);
/** Expressions that tell how many there are or what kind of value it is, which a redacted answer shows anyway. */
const SHAPE_EXPRESSIONS = new Set(["$size", "$isArray", "$type"]);
/** What `$group` may accumulate: a number out of anything, any value as it is, or a comparison of plain ones. */
const NUMBER_ACCUMULATORS = new Set(["$sum", "$avg", "$stdDevPop", "$stdDevSamp", "$count"]);
const VALUE_ACCUMULATORS = new Set(["$first", "$last", "$push"]);
const PLAIN_ACCUMULATORS = new Set(["$min", "$max", "$addToSet"]);

const isDoc = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Refuses (119) an aggregation a read-only principal may not run. Everything is an allowlist: stages that only read
 * this class, and expressions that cannot take a secret out from under its name, where the answer's redaction finds it.
 *
 * A value that may be an object (a field that `fields` declares as one, or does not declare, or a path inside it) can
 * only be passed on whole, so it is redacted with its names. To compare, convert or group by it is refused. What is
 * known to be plain is followed from stage to stage, as fields are renamed and computed.
 */
export function checkReadOnlyPipeline(
  className: string,
  pipeline: readonly Record<string, unknown>[],
  fields: Fields = {},
): void {
  let plain = plainFields(fields);
  const cannot = (what: string) => refused(`Read-only master access cannot use ${what}.`);
  const names = (...paths: string[]) => checkReadOnlyFields(className, paths, fields);

  /** Checks an expression; whether what it gives is plain. */
  const expr = (v: unknown): boolean => {
    if (typeof v === "string") {
      if (v === "$$NOW" || v === "$$REMOVE" || !v.startsWith("$")) return true;
      // $$ROOT and $$CURRENT are the whole object, and any other variable is defined by a refused expression.
      if (v.startsWith("$$")) throw cannot(v);
      names(v.slice(1));
      return plain.has(v.slice(1).split(".")[0]);
    }
    if (Array.isArray(v)) return v.map(expr).every(Boolean);
    if (!isDoc(v) || v instanceof Date) return true;
    const keys = Object.keys(v);
    const op = keys.find((k) => k.startsWith("$"));
    if (!op) {
      // An object: in a stage it may merge into the field that is there, so it is not known to be plain.
      names(...keys);
      keys.forEach((k) => expr(v[k]));
      return false;
    }
    if (keys.length !== 1) throw cannot(`several operators in one expression (${keys.join(", ")})`);
    const arg = v[op];
    if (op === "$literal") {
      names(...queryKeys(arg));
      return true;
    }
    if (SHAPE_EXPRESSIONS.has(op)) {
      expr(arg);
      return true;
    }
    if (op === "$cond") {
      const [test, yes, no] = Array.isArray(arg)
        ? arg
        : isDoc(arg)
        ? [arg.if, arg.then, arg.else]
        : [];
      needPlain(test, op);
      const a = expr(yes);
      return expr(no) && a;
    }
    if (op === "$ifNull") return expr(arg);
    if (!PLAIN_EXPRESSIONS.has(op)) throw cannot(op);
    // Named arguments ({ date, format }) are looked at one by one.
    (isDoc(arg) && !Object.keys(arg).some((k) => k.startsWith("$"))
      ? Object.values(arg)
      : Array.isArray(arg)
      ? arg
      : [arg]).forEach((a) => needPlain(a, op));
    return true;
  };
  const needPlain = (v: unknown, op: string): void => {
    if (!expr(v)) {
      throw mayHide(className, `${typeof v === "string" ? v.slice(1) : "an object"} (${op})`);
    }
  };
  /** The fields a stage computes, by name; the plain ones become the known ones. */
  const accumulate = (spec: Record<string, unknown>): string[] =>
    Object.entries(spec).filter(([name, acc]) => {
      names(name);
      const op = isDoc(acc) ? Object.keys(acc) : [];
      const arg = isDoc(acc) ? acc[op[0]] : undefined;
      if (op.length === 1 && NUMBER_ACCUMULATORS.has(op[0])) {
        expr(arg);
        return true;
      }
      if (op.length === 1 && VALUE_ACCUMULATORS.has(op[0])) return expr(arg);
      if (op.length === 1 && PLAIN_ACCUMULATORS.has(op[0])) {
        needPlain(arg, op[0]);
        return true;
      }
      throw cannot(op.join(", ") || `${name} without an accumulator`);
    }).map(([name]) => name);
  const doc = (v: unknown, op: string): Record<string, unknown> => {
    if (!isDoc(v)) throw cannot(`${op} without an object`);
    return v;
  };

  const stages: Record<string, (arg: unknown, op: string) => void> = {
    // The CRUD checks a `$match` as the `where` it is.
    $match: (arg) => names(...queryKeys(arg)),
    $limit: () => {},
    $skip: () => {},
    $sample: () => {},
    $unset: () => {},
    $sort: (arg, op) => {
      for (const path of Object.keys(doc(arg, op))) needPlain(`$${path}`, op);
    },
    $count: (arg) => {
      names(String(arg));
      plain = new Set([String(arg)]);
    },
    $unwind: (arg, op) => {
      const path = String(typeof arg === "string" ? arg : doc(arg, op).path);
      expr(path);
      const index = isDoc(arg) ? arg.includeArrayIndex : undefined;
      if (index !== undefined) {
        names(String(index));
        plain.add(String(index));
      }
    },
    $group: (arg, op) => {
      const { _id, objectId, ...rest } = doc(arg, op);
      for (const id of [_id, objectId]) {
        // A key made of several plain values, `{ year, status }`, is compared value by value.
        if (isDoc(id) && !Object.keys(id).some((k) => k.startsWith("$"))) {
          names(...Object.keys(id));
          Object.values(id).forEach((v) => needPlain(v, op));
        } else needPlain(id, op);
      }
      plain = new Set(["_id", "objectId", ...accumulate(rest)]);
    },
    $sortByCount: (arg, op) => {
      needPlain(arg, op);
      plain = new Set(["_id", "objectId", "count"]);
    },
    $bucket: (arg, op) => {
      const o = doc(arg, op);
      needPlain(o.groupBy, op);
      names(...queryKeys([o.boundaries, o.default]));
      plain = new Set(["_id", "objectId", ...accumulate(doc(o.output ?? {}, op)), "count"]);
    },
    $bucketAuto: (arg, op) => stages.$bucket(arg, op),
    $project: (arg, op) => compute(doc(arg, op), true),
    $addFields: (arg, op) => compute(doc(arg, op), false),
    $set: (arg, op) => compute(doc(arg, op), false),
    $replaceRoot: (arg, op) => {
      expr(doc(arg, op).newRoot);
      plain = new Set();
    },
    $replaceWith: (arg) => {
      expr(arg);
      plain = new Set();
    },
  };
  const compute = (spec: Record<string, unknown>, project: boolean): void => {
    const next = new Set(plain);
    for (const [name, v] of Object.entries(spec)) {
      names(name);
      // In a `$project`, a number or a boolean keeps the field or leaves it out.
      if (project && (typeof v === "number" || typeof v === "boolean")) continue;
      if (expr(v) && !name.includes(".")) next.add(name);
      else next.delete(name.split(".")[0]);
    }
    plain = next;
  };

  for (const stage of pipeline) {
    for (const [op, arg] of Object.entries(stage)) {
      if (!Object.hasOwn(stages, op)) throw cannot(`the ${op} stage`);
      stages[op](arg, op);
    }
  }
}
