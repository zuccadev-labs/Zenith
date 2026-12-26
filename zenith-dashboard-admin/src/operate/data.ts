/** How the server is doing: its state, what it answers, what it does in the background and its log. */
import { atom } from "jotai";
import { resourceAtom } from "@core/state/resource";
import type { When } from "../format";
import { can } from "../permissions";
import { meAtom, ownerOf, permissionsAtom, zenithAtom } from "../state";
import { type Page, pageQuery, viewAtom } from "../ui/list";

export const mayOperateAtom = atom((get) => can(get(permissionsAtom), "system:manage"));
/** Whether the queue is on: without it there are only the scheduled jobs. */
export const queueOnAtom = atom((get) => get(meAtom)?.pieces?.includes("queue") ?? false);

export interface ServerState {
  status: "ready" | "unavailable";
  version: string;
  startedAt: When;
  checks: { name: string; ok: boolean; latencyMs: number; error: string | null }[];
  jobs: { waiting: number; failed: number } | null;
  /** Of the scheduled jobs, in the last 24 hours. */
  runsFailed: number;
}
export interface Figures {
  requests: number;
  refused: number;
  failed: number;
  averageMs: number | null;
}
export interface RouteFigures extends Figures {
  method: string;
  route: string;
}
export interface Traffic extends Page<RouteFigures> {
  since: When;
  total: Figures;
}
export const SYSTEM = "/admin/system";
export const serverAtom = resourceAtom<ServerState>((get, signal) => get(zenithAtom)?.call(SYSTEM, { signal }), ownerOf);
export const TRAFFIC_ORDERS = ["requests", "failed", "slow"] as const;
export const trafficViewAtom = viewAtom({ order: "requests" as typeof TRAFFIC_ORDERS[number] });
export const trafficAtom = resourceAtom<Traffic>((get, signal) => {
  const { order, page } = get(trafficViewAtom);
  return get(zenithAtom)?.call(`${SYSTEM}/traffic`, { query: { order, ...pageQuery(page) }, signal });
}, ownerOf);

export interface Schedule {
  objectId: string | null;
  job: string;
  description: string;
  source: "code" | "api";
  enabled: boolean;
  nextRunAt: When;
  lastRunAt: When;
  error: string | null;
  /** One that runs for each customer waits for its time. */
  runnable: boolean;
}
export const schedulesAtom = resourceAtom<{ results: Schedule[] }>((get, signal) =>
  get(zenithAtom)?.call(`${SYSTEM}/schedules`, { signal }), ownerOf);

export interface JobRun {
  objectId: string;
  job: string;
  status: "running" | "succeeded" | "failed";
  message: string | null;
  startedAt: When;
}
export const jobRunsViewAtom = viewAtom({ status: "" });
export const jobRunsAtom = resourceAtom<Page<JobRun>>((get, signal) => {
  const { status, page } = get(jobRunsViewAtom);
  return get(zenithAtom)?.call(`${SYSTEM}/runs`, { query: { status: status || undefined, ...pageQuery(page) }, signal });
}, ownerOf);

export const JOB_STATES = ["pending", "running", "completed", "failed"] as const;
export interface QueuedJob {
  jobId: string;
  type: string;
  status: typeof JOB_STATES[number];
  attempts: number;
  maxAttempts: number;
  error: string | null;
  nextAttemptAt: When;
  createdAt: When;
}
export const queueViewAtom = viewAtom({ status: "" });
export const queueAtom = resourceAtom<Page<QueuedJob>>((get, signal) => {
  if (!get(queueOnAtom)) return Promise.resolve({ results: [], count: 0 });
  const { status, page } = get(queueViewAtom);
  return get(zenithAtom)?.call(`${SYSTEM}/jobs`, { query: { status: status || undefined, ...pageQuery(page) }, signal });
}, ownerOf);

export const LEVELS = ["error", "warn", "info", "debug"] as const;
export type Level = typeof LEVELS[number];
export interface Line {
  id: string;
  timestamp: string;
  level: Level;
  message: string;
  service: string | null;
}
export interface Log extends Page<Line> {
  /** Of every replica, and kept. If not, the last ones of the process that answered. */
  stored: boolean;
}
export const NO_LOG_FILTERS = { q: "", level: "warn" as Level, since: "", until: "" };
export const logViewAtom = viewAtom(NO_LOG_FILTERS);
/** A day and time of whoever looks, as an instant. */
const instant = (local: string) => {
  const d = new Date(local);
  return local && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined;
};
export const logAtom = resourceAtom<Log>((get, signal) => {
  const { q, level, since, until, page } = get(logViewAtom);
  return get(zenithAtom)?.call("/admin/logs", {
    query: { search: q.trim() || undefined, level, since: instant(since), until: instant(until), ...pageQuery(page) },
    signal,
  });
}, ownerOf);
