/**
 * What a backup of an app holds, and how a row travels in it.
 *
 * Every class of the app goes, plus the server classes of {@link SERVER_CLASSES}. What stays out is named in the
 * inventory with its reason, so nothing is left behind in silence: a server class this list does not know is left out
 * too, because it may hold a credential.
 */
import { BSON } from "mongodb";
import { isPlain } from "../../adapters/database/parse-values.ts";
import { isReservedClass } from "../rest/crud.guard.ts";

// deno-lint-ignore no-explicit-any
export type Doc = Record<string, any>;

/** The server classes that are data of the app. */
const SERVER_CLASSES = new Set([
  // Parse's
  ...[
    "_User",
    "_Role",
    "_Installation",
    "_Product",
    "_Audience",
    "_File",
    "_Hooks",
    "_JobSchedule",
  ],
  ...["_AdUnit", "_AudienceMembership"],
  // The pieces': content, definitions and customers
  ...["_CmsType", "_CmsEntry", "_CmsVersion", "_CustomObject", "_Segment", "_FeatureFlag"],
  ...["_Workflow", "_VectorCollection", "_VectorPoint", "_App", "_AppRelease"],
  ...["_Tenant", "_TenantMember", "_License", "_PlanOverride", "_UsageDay"],
  ...["_BillingCustomer", "_BillingSubscription"],
  ...["_IoTDevice", "_IoTTelemetry", "_IoTAlertRule", "_IoTAlert", "_AgentDefinition"],
]);

const because = (reason: string, ...classes: string[]) => classes.map((c) => [c, reason] as const);
const KEYS = "keys and secrets of the server";
/** The schemas and the parameters, which a backup does hold, but not as rows. */
export const OWN_PART = "it has its own part of the backup";

/** Why each of the others stays out. Any other server class: {@link UNKNOWN}. */
const LEFT_OUT = new Map<string, string>([
  ...because(OWN_PART, "_SCHEMA", "_GlobalConfig", "_Config"),
  ...because(
    "sessions, invitations and codes: they are asked for again",
    ...["_Session", "_SessionHandoff", "_DeviceAuthorization", "_AuthPurgeSync"],
    ...["_TenantInvitation", "WorkspaceInvitation"],
  ),
  ...because(
    KEYS,
    ...["_AuditKey", "_TenantKey", "_TenantKeyShred", "_FieldEncryptionState"],
    ...["_FieldEncryptionSettings", "_MaintenanceKey", "_MediaServer", "api_keys"],
  ),
  ...because("computers enrol again: their keys do not go", "_Device", "_UpdateCommand"),
  ...because(
    "endpoints with their signing secrets, and their deliveries",
    ...["ZenithWebhook", "ZenithWebhookMessage", "ZenithWebhookAttempt"],
  ),
  ...because(
    "credentials of a mailbox or a calendar: connect them again",
    ...["EmailChannel", "CalendarChannel"],
  ),
  ...because(
    "queues, logs and counters of the running server",
    ...["_Job", "_JobStatus", "_PushStatus", "_Event", "_AppEvent", "_AutomationRun"],
    ...[
      "_WorkflowExecution",
      "_ServerLog",
      "_AuditLog",
      "_AuditHead",
      "_UsageWindow",
      "_BillingEvent",
    ],
    ...["_RateLimit", "_InboundDelivery", "_IdempotencyRequest", "_SFrameRoom", "_SmsUsage"],
    ...["_AutomationSignal", "_Channel", "_ChannelEvent", "_ChannelPresence", "_LiveQueryEvent"],
    "_NotificationEvent",
    ...["_MediaRoom", "_MediaSignal", "_MediaSession", "_MediaRule", "_MediaRecording"],
  ),
  ...because("uploads that did not finish", "_FileUpload", "_CellObjectUpload"),
  ...because(
    "the objects of the cells' R2 buckets: copy the file storage and this class with their own tools",
    "_CellObject",
  ),
  ...because(
    "which cells keep data of each customer: their databases are not in the copy",
    "_CellData",
  ),
  ...because("the last time each cron trigger of the cells fired", "_CellCron"),
  ...because("Zenith makes them again", "_FileVariant", "_SearchIndex", "_SearchDoc"),
  ...because("state of this server, not of the app", "_Migration", "_ZenithFeature"),
  ...because("a time series: back it up with the database's own tools", "_TimeSeries"),
]);
const UNKNOWN = "a server class the backup does not know";

const JOIN = /^_Join:([A-Za-z][A-Za-z0-9_]{0,127}):(_?[A-Za-z][A-Za-z0-9_]{0,63})$/;
const CLASS = /^_?[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** The Relation a collection keeps, or null if it is not one's. */
export function relationOf(collection: string): { key: string; className: string } | null {
  const m = JOIN.exec(collection);
  return m && { key: m[1], className: m[2] };
}

/** Why `collection` is not in a backup, or null when it is. */
export function leftOut(collection: string): string | null {
  const owner = relationOf(collection)?.className ?? collection;
  if (LEFT_OUT.has(owner)) return LEFT_OUT.get(owner)!;
  // The API keys, in a class the configuration names.
  if (isReservedClass(owner) && !SERVER_CLASSES.has(owner)) return KEYS;
  if (!CLASS.test(owner)) return "not a class";
  return owner.startsWith("_") && !SERVER_CLASSES.has(owner) ? UNKNOWN : null;
}

/**
 * A stored value as JSON that loses nothing: a date is Parse's `{__type: "Date"}`, and what JSON cannot say (`NaN`,
 * or a type of the database that Parse does not have) goes as MongoDB's Extended JSON under `$bson`.
 */
export function encodeValue(v: unknown): unknown {
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return { __type: "Date", iso: v.toISOString() };
  }
  if (Array.isArray(v)) return v.map((x) => x === undefined ? null : encodeValue(x));
  if (isPlain(v)) {
    return Object.fromEntries(
      Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, encodeValue(x)]),
    );
  }
  if (v === null || typeof v === "string" || typeof v === "boolean" || Number.isFinite(v)) return v;
  return { $bson: BSON.EJSON.serialize({ v }, { relaxed: false }).v };
}

/** A value of a backup as `db` takes it: Parse's own types are the database adapter's to store. */
export function decodeValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(decodeValue);
  if (!isPlain(v)) return v;
  if (Object.hasOwn(v, "$bson") && Object.keys(v).length === 1) {
    return BSON.EJSON.deserialize({ v: v.$bson } as Doc).v;
  }
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decodeValue(x)]));
}

/** An encoded row as text, the same whatever the order of its keys. */
export function canonical(v: unknown): string {
  return JSON.stringify(
    v,
    (_k, x) =>
      isPlain(x)
        ? Object.fromEntries(
          Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
        : x,
  );
}
