import { atom } from "jotai";
import { send } from "@core/api/client";
import { resourceAtom } from "@core/state/resource";
import { slugAtom } from "./location";
import { parseMetrics, type Snapshot, snapshot } from "../metrics";
import { key, list, operatorAtom, results } from "./tools";

// Pieces

export interface Piece {
  id: string;
  group: string;
  summary: string;
  required: boolean;
  enabled: boolean;
}
export const piecesAtom = list("/zen/features", (d) => results<Piece>(d));

/** Whether a piece is loaded and on. Until it is known, no. */
export const hasPieceAtom = atom((get) => {
  const on = new Set((get(piecesAtom).data ?? []).filter((p) => p.enabled).map((p) => p.id));
  return (id: string) => on.has(id);
});

// Health

export interface Health {
  ready: { status: string; checks?: Record<string, { status: string; latencyMs?: number; error?: string }> };
  version: string;
  /** Seconds. */
  uptime: number;
}
export const healthAtom = resourceAtom(async (get, signal): Promise<Health | undefined> => {
  const zenith = get(operatorAtom);
  if (!zenith) return undefined;
  const [ready, version, health] = await Promise.all([
    // Not ready is an answer too: it says which check fails.
    zenith.call<Health["ready"]>("/ready", { signal }).catch((e) => {
      if (e?.detail?.status) return e.detail as Health["ready"];
      throw e;
    }),
    zenith.call<{ version: string }>("/version", { signal }),
    zenith.call<{ uptime: number }>("/health", { signal }),
  ]);
  return { ready, version: version.version, uptime: health.uptime };
}, key);

const KEEP = 120;
const readingsByApp = atom<Record<string, readonly Snapshot[]>>({});
/** The last readings of `/metrics` of this app, oldest first. They live as long as the page. */
export const readingsAtom = atom((get) => get(readingsByApp)[get(slugAtom) ?? ""] ?? []);
export const readMetricsAtom = atom(null, async (get, set, signal?: AbortSignal) => {
  const slug = get(slugAtom);
  if (!slug) return;
  const text = await (await send(`/apps/${encodeURIComponent(slug)}/z/metrics`, { signal })).text();
  const reading = snapshot(parseMetrics(text), Date.now());
  set(readingsByApp, (all) => ({ ...all, [slug]: [...(all[slug] ?? []), reading].slice(-KEEP) }));
});

// API keys

export interface ApiKey {
  id: string;
  prefix: string;
  env: string;
  name: string;
  scopes: string[];
  createdAt: string;
  createdBy?: string;
  metadata?: { dashboardUser?: unknown };
  lastUsedAt?: string | null;
  expiresAt?: string | null;
  revokedAt?: string | null;
  rotationExpiresAt?: string | null;
  tenantId?: string;
}
export const SCOPES = [
  "data:read",
  "data:create",
  "data:write",
  "data:delete",
  "data:subscribe",
  "users:read",
  "users:write",
  "functions:invoke",
  "functions:deploy",
  "files:read",
  "files:write",
  "files:delete",
  "push:send",
  "jobs:invoke",
  "webhooks:read",
  "webhooks:write",
  "analytics:read",
  "keys:manage",
  "tenant:admin",
  "admin:read",
  "admin:write",
];
/** Zenith notes `master:<user>`, the name the dashboard's server gives it. Before, the dashboard noted it itself. */
export const creatorOf = (k: ApiKey): string =>
  typeof k.metadata?.dashboardUser === "string" && k.metadata.dashboardUser ? k.metadata.dashboardUser : (k.createdBy ?? "").replace(/^master:/, "");
export const apiKeysAtom = list("/zen/api-keys", (d) => results<ApiKey>(d));

// Outgoing webhooks

export interface Endpoint {
  objectId: string;
  name: string;
  url: string;
  events: string[];
  status: "unverified" | "active" | "paused" | "disabled";
  exhaustedCount?: number;
}
export interface Message {
  messageId: string;
  type: string;
  status: string;
  attempts: number;
  createdAt: string;
  nextAttemptAt?: string | null;
  lastStatusCode?: number;
  lastError?: string;
}
export interface Attempt {
  objectId: string;
  attempt: number;
  statusCode?: number;
  durationMs?: number;
  error?: string;
  at: string;
}
export const endpointsAtom = list("/zen/webhooks", (d) => results<Endpoint>(d));

// Automations

export interface Rule {
  objectId: string;
  name: string;
  description?: string;
  isActive: boolean;
  trigger: { event: string; className?: string; conditions?: unknown };
  actions: { type: string; params?: Record<string, unknown> }[];
  runCount: number;
  errorCount?: number;
  lastRunAt?: string;
}
export interface RuleRun {
  objectId: string;
  createdAt: string;
  status: string;
  triggerEvent?: string;
  actionsRun?: number;
  durationMs?: number;
  error?: string;
}
export const rulesAtom = list("/zen/automation/rules", (d) => results<Rule>(d));
export const ruleActionsAtom = list("/zen/automation/actions", (d) => (d as { actions?: string[] }).actions ?? []);

// Feature flags

export interface Flag {
  name: string;
  description: string;
  enabled: boolean;
  rolloutPercentage: number;
  targeting: { users?: string[]; roles?: string[]; segments?: string[]; beta?: boolean };
  clientVisible: boolean;
}
export const flagsAtom = list("/zen/flags", (d) => results<Flag>(d));

// Segments

export interface SegmentRule {
  field: string;
  op: string;
  value: unknown;
}
export interface UserSegment {
  name: string;
  description?: string;
  rules: SegmentRule[];
  refreshInterval?: number;
}
export const segmentsAtom = list("/segments", (d) => results<UserSegment>(d));

/** What is typed as a value: a number, yes or no, or anything else JSON writes; the rest is text. */
export function readValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
/** The other way: a text that would read as something else keeps its quotes. */
export const writeValue = (value: unknown): string =>
  typeof value === "string" && readValue(value) === value ? value : JSON.stringify(value) ?? "";

// Classes made while the server runs, with what it takes to draw them

export interface CustomField {
  name: string;
  type: string;
  label?: string;
  description?: string;
  required?: boolean;
  options?: { value: string; label: string; color?: string }[];
  targetClass?: string;
  currency?: string;
  maxRating?: number;
  isSystem?: boolean;
}
export interface CustomObject {
  name: string;
  namePlural: string;
  description?: string;
  fields: CustomField[];
}
export const customObjectsAtom = list("/zen/metadata/objects", (d) => (d as { objects?: CustomObject[] }).objects ?? []);
export const customTypesAtom = list("/zen/metadata/field-types", (d) => (d as { types?: string[] }).types ?? []);

// IoT devices

export interface Device {
  deviceId: string;
  name: string;
  type: string;
  lastSeen?: string;
}
/** The most `/iot/devices` gives at once. */
export const devicesAtom = list("/iot/devices?limit=1000", (d) => (d as { devices?: Device[] }).devices ?? []);

// A copy of the app

export interface Inventory {
  classes: { className: string; rows: number }[];
  excluded: { className: string; rows: number; reason: string }[];
  sensitive: string[];
}
export const backupAtom = list("/zen/backup", (d) => ({ classes: [], excluded: [], sensitive: [], ...(d as object) }) as Inventory);

// The engine

export interface QueueJob {
  jobId: string;
  type: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  nextAttemptAt?: string | null;
  lastError?: string;
  error?: string;
}
export const queueAtom = list("/queue/jobs", (d) => (d as { jobs?: QueueJob[] }).jobs ?? []);

export interface Cells {
  provider: string;
  classes: { className: string; binding: string }[];
  resident: number;
  activations: number;
  hibernations: number;
  alarms: number;
}
export const cellsAtom = list("/zen/cells", (d) => ({ resident: 0, classes: [], ...(d as object) }) as unknown as Cells);

export interface Migration {
  name: string;
  status: string;
  registered: boolean;
  /** The engine's own, which a rollback never undoes. */
  engine?: boolean;
  appliedAt?: string;
}
export const migrationsAtom = list("/zen/migrations/status", (d) => (d as { migrations?: Migration[] }).migrations ?? []);

export interface Encryption {
  provider: string | null;
  keyring: string | null;
  classes: { className: string; fields: { name: string; searchable?: boolean }[] }[];
  keys: Record<string, unknown>[];
  shredded: unknown[];
  settings: Record<string, unknown> | null;
}
export const encryptionAtom = list("/field-encryption/status", (d) => ({ classes: [], keys: [], shredded: [], ...(d as object) }) as unknown as Encryption);

export interface AuditEntry {
  objectId: string;
  actor: string;
  action: string;
  resource: string;
  resourceId?: string;
  timestamp?: string;
  createdAt?: string;
}
export const auditFilterAtom = atom<{ actor: string; resource: string }>({ actor: "", resource: "" });
export const AUDIT_ROWS = 200;
export const auditAtom = resourceAtom(async (get, signal) => {
  const zenith = get(operatorAtom);
  const { actor, resource } = get(auditFilterAtom);
  if (!zenith) return [];
  const { entries } = await zenith.call<{ entries: AuditEntry[] }>("/compliance/audit", {
    signal,
    query: { actor: actor || undefined, resource: resource || undefined, limit: AUDIT_ROWS },
  });
  return entries;
}, (get) => `${key(get)}|${JSON.stringify(get(auditFilterAtom))}`);

// Customers

export interface Tenant {
  tenantId: string;
  name: string;
  status: string;
  createdAt: string;
}
export const tenantsAtom = list("/tenants", (d) => results<Tenant>(d));

export interface MicroApp {
  id: string;
  plans?: Record<string, Record<string, number | null>>;
}
export interface License {
  objectId: string;
  tenantId: string;
  app: string;
  plan: string;
  limits?: Record<string, number | null>;
  unlimited?: boolean;
  status: "active" | "suspended" | "revoked";
  startsAt?: string;
  expiresAt?: string;
}
export const licensesAtom = list("/licenses", (d) => results<License>(d));
export const microAppsAtom = list("/licenses/apps", (d) => results<MicroApp>(d));

export interface Tally {
  ok: number;
  error: number;
  denied: number;
  billable: number;
}
export interface Usage {
  month: string;
  totals: Tally;
  byTenant: Record<string, Tally>;
  byMicroApp: Record<string, Tally>;
  byOperation: Record<string, Tally>;
  byDay: Record<string, Tally>;
}
export const usageMonthAtom = atom(new Date().toISOString().slice(0, 7));
export const usageAtom = resourceAtom(async (get, signal) => {
  const zenith = get(operatorAtom);
  const month = get(usageMonthAtom);
  return zenith ? await zenith.call<Usage>("/metering/usage", { signal, query: { month } }) : undefined;
}, (get) => `${key(get)}|${get(usageMonthAtom)}`);
