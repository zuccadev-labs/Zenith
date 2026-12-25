import { atom } from "jotai";
import { isMissing, Zenith } from "@core/api/zenith";
import type { Field } from "@core/parse/types";
import { typeOf } from "@core/parse/values";
import { resourceAtom } from "@core/state/resource";
import { appAtom, canWriteAtom, slugAtom } from "./location";
import { serverFeaturesAtom, serverInfoAtom } from "./schemas";

/** The operator's own access, also while browsing as a user: these tools are about the server, not about rows. */
export const operatorAtom = atom((get) => {
  const app = get(appAtom);
  return app ? new Zenith(app.slug) : null;
});

const key = (get: <V>(a: import("jotai").Atom<V>) => V) => get(slugAtom) ?? "";
const list = <T>(route: string, pick: (data: unknown) => T) =>
  resourceAtom(async (get, signal) => {
    const zenith = get(operatorAtom);
    return pick(zenith ? await zenith.call<unknown>(route, { signal }) : []);
  }, key);
const results = <T>(data: unknown): T[] => (data as { results?: T[] }).results ?? [];

export type SectionId = "browser" | "cloud" | "logs" | "config" | "console" | "push" | "security";

/** Sections this Zenith can fill. One it cannot is not in the menu. */
export const sectionsAtom = atom((get): SectionId[] => {
  const ready = get(serverInfoAtom).data !== undefined;
  const f = get(serverFeaturesAtom);
  return [
    "browser",
    "cloud",
    // Zenith does not open its log to read-only access.
    ...(get(canWriteAtom) ? ["logs" as const] : []),
    ...(ready && f.globalConfig?.read ? ["config" as const] : []),
    "console",
    ...(ready && (f.push?.immediatePush || f.push?.pushAudiences) ? ["push" as const] : []),
    "security",
  ];
});

// Cloud Code

export interface CloudFunction {
  name: string;
  access?: "public" | "user" | "master";
  roles?: string[];
  params?: { name: string; type?: string; required?: boolean }[];
}
/** What Cloud Code registered. An engine without `/zen/cloud-code` only tells the names of the functions. */
export interface CloudListing {
  functions: CloudFunction[];
  triggers?: { type: string; className?: string }[];
  routes?: { method: string; path: string; access?: string }[];
  source?: { available: boolean; reason?: "disabled" | "compiled" | "not-found" };
}
export const cloudAtom = resourceAtom(async (get, signal): Promise<CloudListing> => {
  const zenith = get(operatorAtom);
  if (!zenith) return { functions: [] };
  const listing = await zenith.call<CloudListing>("/zen/cloud-code", { signal }).catch(async (e) => {
    if (!isMissing(e)) throw e;
    const { functions = [] } = await zenith.call<{ functions?: string[] }>("/functions", { signal });
    return { functions: functions.map((name) => ({ name })) };
  });
  return { ...listing, functions: listing.functions.toSorted((a, b) => a.name.localeCompare(b.name)) };
}, key);

export const cloudFilesAtom = list("/zen/cloud-code/files", (d) => results<{ path: string; size: number }>(d));
const chosenFileAtom = atom<string>();
/** The file being read: the one chosen, or the first. */
export const cloudFileAtom = atom((get) => {
  const files = get(cloudFilesAtom).data ?? [];
  const chosen = get(chosenFileAtom);
  return files.find((f) => f.path === chosen)?.path ?? files[0]?.path;
}, (_get, set, path: string) => set(chosenFileAtom, path));
export const cloudSourceAtom = resourceAtom((get, signal) => {
  const path = get(cloudFileAtom);
  return path
    ? get(operatorAtom)?.call<{ path: string; content: string }>("/zen/cloud-code/file", { signal, query: { path } })
    : undefined;
}, (get) => `${key(get)}|${get(cloudFileAtom)}`);

export interface Hook {
  functionName?: string;
  className?: string;
  triggerName?: string;
  url: string;
}
export const HOOK_TRIGGERS = ["beforeSave", "afterSave", "beforeDelete", "afterDelete", "beforeFind", "afterFind"];
export const hooksAtom = resourceAtom(async (get, signal) => {
  const zenith = get(operatorAtom);
  if (!zenith) return [];
  const [functions, triggers] = await Promise.all([
    zenith.call<Hook[]>("/hooks/functions", { signal }),
    zenith.call<Hook[]>("/hooks/triggers", { signal }),
  ]);
  return [...functions, ...triggers];
}, key);

export interface Schedule {
  objectId?: string;
  jobName: string;
  description?: string;
  params?: string;
  startAfter?: string;
  repeatMinutes?: number;
  daysOfWeek?: (string | number)[];
  timeOfDay?: string;
  cron?: string;
  timezone?: string;
  every?: string;
  at?: string;
  enabled?: boolean;
  source?: "api" | "code";
  schedule?: string;
  nextRunAt?: string | null;
  lastRunAt?: string | null;
  lastError?: string | null;
}
export interface JobRun {
  objectId: string;
  jobName: string;
  source?: string;
  status: string;
  params?: unknown;
  message?: string;
  startedAt?: string;
  finishedAt?: string;
}
export const schedulesAtom = list("/cloud_code/jobs", (d) => results<Schedule>(d));
export const jobNamesAtom = list("/cloud_code/jobs/data", (d) => ((d as { jobs?: string[] }).jobs ?? []).toSorted());
export const jobRunsAtom = list("/cloud_code/jobs/status?limit=100", (d) => results<JobRun>(d));

// Config

export interface ConfigParam {
  name: string;
  value: unknown;
  masterKeyOnly: boolean;
}
export const configAtom = list("/config", (d) => {
  const { params = {}, masterKeyOnly = {} } = d as {
    params?: Record<string, unknown>;
    masterKeyOnly?: Record<string, boolean>;
  };
  return Object.entries(params)
    .map(([name, value]): ConfigParam => ({ name, value, masterKeyOnly: masterKeyOnly[name] === true }))
    .sort((a, b) => a.name.localeCompare(b.name));
});
/** The type a parameter is edited with. */
export const configField = (value: unknown): Field => {
  const type = typeOf(value) ?? "String";
  return type === "Pointer" ? { type, targetClass: (value as { className: string }).className } : { type };
};

// Push

export interface PushStatus {
  objectId: string;
  status: string;
  pushTime?: string;
  title?: string;
  payload?: string;
  query?: string;
  count?: number;
  numSent?: number;
  numFailed?: number;
  errorMessage?: string | null;
}
export interface Audience {
  objectId: string;
  name: string;
  query: unknown;
  timesUsed?: number;
  lastUsed?: string;
}
export const pushesAtom = list("/push_statuses?limit=100", (d) => results<PushStatus>(d));
export const audiencesAtom = list("/push_audiences?limit=1000", (d) => results<Audience>(d));

// Logs

export type LogLevel = "debug" | "info" | "warn" | "error";
export interface LogLine {
  id: string;
  time: string;
  level: LogLevel;
  source?: string;
  message: string;
}
export const logQueryAtom = atom<{ level: LogLevel; period: "hour" | "day" | "week" | "all" }>({
  level: "info",
  period: "day",
});
const HOURS = { hour: 1, day: 24, week: 168 };

interface RawLine {
  timestamp: string;
  level: string;
  message: string;
  service?: string;
  args?: unknown[];
}
/** The log, oldest first: from Parse's `/scriptlog`, or from the engine's own route when Zenith does not have it. */
export const logsAtom = resourceAtom(async (get, signal): Promise<LogLine[]> => {
  const zenith = get(operatorAtom);
  const { level, period } = get(logQueryAtom);
  if (!zenith) return [];
  const from = period === "all" ? undefined : new Date(Date.now() - HOURS[period] * 3_600_000).toISOString();
  const parse = get(serverFeaturesAtom).logs?.level === true;
  const lines = parse
    ? (await zenith.call<RawLine[]>("/scriptlog", { signal, query: { level, from, size: 1000 } })).toReversed()
    : results<RawLine>(await zenith.call("/zen/logs", { signal, query: { level, since: from, limit: 1000 } }));
  return lines.map((l, i) => ({
    id: `${l.timestamp}-${i}`,
    time: l.timestamp,
    level: (["debug", "info", "warn", "error"].includes(l.level) ? l.level : "info") as LogLevel,
    source: l.service,
    message: l.args?.length ? `${l.message} ${l.args.map((a) => typeof a === "string" ? a : JSON.stringify(a)).join(" ")}` : l.message,
  }));
}, (get) => `${key(get)}|${JSON.stringify(get(logQueryAtom))}`);
