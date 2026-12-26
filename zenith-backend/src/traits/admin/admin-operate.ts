/**
 * @module @zenith/traits/admin/admin-operate
 *
 * How the server is doing, for whoever runs the business, by permission and without the master key:
 *
 * - **State** (`/admin/system`, `/admin/system/traffic`; `system:read`): what it depends on, and what it has answered
 *   since it started. The figures are of the process that answers: nothing here pretends to be a history.
 * - **Background work** (`/admin/system/jobs`, `/admin/system/schedules`, `/admin/system/runs`; `system:read`, and
 *   `system:manage` to try a failed job again and to run a scheduled one now). What a job carries is not told: it may
 *   be a copy of any record.
 * - **The log** (`/admin/logs`; `logs:read`): what the engine and Cloud Code write, already without credentials. It is
 *   free text and may name people, so no pattern gives that permission.
 */
import {
  describeAnswers,
  describeBodies,
  object,
  oneOf,
  results,
} from "../../core/openapi-body.ts";
import { ZenithErrors } from "../../core/errors.ts";
import { findPage } from "../../core/trait-utils.ts";
import { registerPermissions } from "../../security/permissions.ts";
import { redactSecrets } from "../../security/read-only.ts";
import { ZENITH_VERSION } from "../../version.ts";
import { JOB_STATUS_CLASS } from "../cloud/job-status-retention.ts";
import { type LogEntry, parseLogQuery } from "../observability/log-buffer.ts";
import { redactLogText } from "../observability/log-redaction.ts";
import { JOB_CLASS } from "../queue/job.queue.trait.ts";
import type { BusinessDeps } from "./admin-business.ts";

registerPermissions([
  { name: "system:read", description: "Ver el estado del servidor, su tráfico y sus trabajos" },
  {
    name: "system:manage",
    description: "Reintentar trabajos que fallaron y lanzar los programados",
  },
  {
    name: "logs:read",
    description: "Leer el registro del servidor, que puede nombrar a personas. Un patrón no lo da.",
  },
]);

type Doc = Record<string, any>;
type Deps = Pick<BusinessDeps, "traits" | "piece" | "guarded">;

const JOB_STATES = ["pending", "running", "completed", "failed"];
const RUN_STATES = ["running", "succeeded", "failed"];
const TRAFFIC_ORDER = ["requests", "failed", "slow"];

/** Free text of the server without the credentials it may repeat. */
const plain = (text: unknown, max: number): string | null =>
  text
    ? String(redactSecrets(redactLogText(String(text)), { maskUrls: true })).slice(0, max)
    : null;

const int = (v: string | null, dflt: number, max: number) => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isNaN(n) ? dflt : Math.min(Math.max(n, 0), max);
};
const pageOf = (p: URLSearchParams) => ({
  limit: int(p.get("limit"), 25, 100),
  skip: int(p.get("skip"), 0, 1_000_000),
});
/** One of `allowed`, or nothing. Anything else is a 400: it would answer another question. */
const choice = (p: URLSearchParams, name: string, allowed: readonly string[]) => {
  const v = p.get(name) || undefined;
  if (v && !allowed.includes(v)) {
    throw ZenithErrors.invalidQuery(`${name}: one of ${allowed.join(", ")}.`);
  }
  return v;
};

/** What each route has answered in this process: the slow ones, the ones that fail. */
function trafficOf(metrics: Doc) {
  const { counters, histograms } = metrics.snapshot();
  const routes = new Map<string, Doc>();
  const total = { requests: 0, refused: 0, failed: 0 };
  const at = (l: Doc) => {
    const key = `${l.method} ${l.route}`;
    let r = routes.get(key);
    if (!r) {
      r = { method: l.method, route: l.route, requests: 0, refused: 0, failed: 0, averageMs: null };
      routes.set(key, r);
    }
    return r;
  };
  for (const { name, labels, value } of counters) {
    if (name !== "http_requests_total") continue;
    const code = Number(labels.code);
    for (const r of [total, at(labels)] as Doc[]) {
      r.requests += value;
      if (code >= 500) r.failed += value;
      else if (code >= 400) r.refused += value;
    }
  }
  let ms = 0, timed = 0;
  for (const { name, labels, count, sum } of histograms) {
    if (name !== "http_request_duration_seconds" || !count) continue;
    at(labels).averageMs = Math.round(sum / count * 1000);
    ms += sum * 1000;
    timed += count;
  }
  return {
    total: { ...total, averageMs: timed ? Math.round(ms / timed) : null },
    routes: [...routes.values()],
  };
}

/** The routes of `/admin/system` and `/admin/logs`, with the checks and the trail of the rest of `/admin`. */
export function operateRoutes({ traits, piece, guarded }: Deps) {
  const db = () => traits()["db"];
  const observability = () => {
    piece("observability-routes", "observability");
    return traits()["observability"];
  };
  const queue = () => {
    piece("queue-routes", "queue");
    return traits()["queue"];
  };
  const schedules = () => {
    piece("cloudcode-routes", "cloud");
    return traits()["cloud"].schedules;
  };
  const params = (req: Request) => new URL(req.url).searchParams;
  const isLeased = (j: Doc) => j.leaseUntil && Date.parse(j.leaseUntil) > Date.now();

  const jobView = (j: Doc) => ({
    jobId: j.jobId,
    type: j.type,
    status: j.status === "pending" && isLeased(j) ? "running" : j.status,
    attempts: j.attempts ?? 0,
    maxAttempts: j.maxAttempts ?? 1,
    error: plain(j.lastError, 500),
    nextAttemptAt: j.status === "pending" ? j.nextAttemptAt ?? null : null,
    finishedAt: j.finishedAt ?? null,
    createdAt: j.createdAt,
  });
  const scheduleView = (s: Doc) => ({
    objectId: s.objectId ?? null,
    job: s.jobName,
    description: s.description ?? "",
    source: s.source,
    enabled: s.enabled,
    cron: s.cron ?? null,
    timezone: s.timezone ?? null,
    repeatMinutes: s.repeatMinutes ?? null,
    nextRunAt: s.nextRunAt ?? null,
    lastRunAt: s.lastRunAt ?? null,
    error: plain(s.lastError, 500),
    // The ones of the customers run for each of them, at their time.
    runnable: !!s.objectId && !s.tenant,
  });
  const runView = (r: Doc) => ({
    objectId: r.objectId,
    job: r.jobName,
    status: r.status,
    source: r.source ?? null,
    message: plain(r.message, 500),
    startedAt: r.startedAt ?? r.createdAt,
    finishedAt: r.finishedAt ?? null,
  });
  const logView = (e: LogEntry) => ({
    id: `${e.host ?? ""}${e.seq}`,
    timestamp: e.timestamp,
    level: e.level,
    message: plain(
      [e.message, ...(e.args ?? []).map((a) => typeof a === "string" ? a : JSON.stringify(a))]
        .join(" "),
      4000,
    ) ?? "",
    service: e.service ?? null,
  });

  const routes = [
    guarded(
      "GET",
      "/admin/system",
      "Cómo está el servidor",
      "system:read",
      async () => {
        const api = observability();
        const { status, checks } = await api.ready();
        const on = (cap: string, id: string) => {
          try {
            piece(cap, id);
            return true;
          } catch {
            return false;
          }
        };
        const day = new Date(Date.now() - 86_400_000).toISOString();
        const [waiting, failed, runsFailed] = await Promise.all([
          on("queue-routes", "queue") ? db().count(JOB_CLASS, { status: "pending" }) : null,
          on("queue-routes", "queue") ? db().count(JOB_CLASS, { status: "failed" }) : null,
          db().count(JOB_STATUS_CLASS, { status: "failed", startedAt: { $gte: day } }),
        ]);
        return {
          status,
          version: ZENITH_VERSION,
          startedAt: new Date(performance.timeOrigin).toISOString(),
          checks: Object.entries(checks as Record<string, Doc>).map(([name, c]) => ({
            name,
            ok: c.status === "ok",
            latencyMs: c.latencyMs,
            error: c.error ?? null,
          })),
          jobs: waiting === null ? null : { waiting, failed },
          runsFailed,
          logsStored: api.logsStored(),
        };
      },
      200,
      "checks: lo que necesita para trabajar (la base de datos y, si es externa, la caché), con lo que tarda. startedAt es del proceso que responde; runsFailed, los jobs que fallaron en las últimas 24 horas.",
    ),
    guarded(
      "GET",
      "/admin/system/traffic",
      "Qué ha respondido el servidor desde que arrancó",
      "system:read",
      async (req) => {
        const p = params(req);
        const order = choice(p, "order", TRAFFIC_ORDER) ?? "requests";
        const { limit, skip } = pageOf(p);
        const { total, routes } = trafficOf(observability().metrics);
        const by = order === "slow" ? "averageMs" : order;
        const found = order === "failed" ? routes.filter((r) => r.failed) : routes;
        found.sort((a, b) =>
          (b[by] ?? -1) - (a[by] ?? -1) || b.requests - a.requests ||
          `${a.route} ${a.method}`.localeCompare(`${b.route} ${b.method}`)
        );
        return {
          since: new Date(performance.timeOrigin).toISOString(),
          total,
          results: found.slice(skip, skip + limit),
          count: found.length,
        };
      },
      200,
      "En memoria y del proceso que responde: con varias réplicas, cada una tiene lo suyo. order: requests, failed (solo las que han fallado) o slow. refused son los 4xx y failed, los 5xx. La historia, con /metrics y Prometheus.",
    ),
    guarded(
      "GET",
      "/admin/system/jobs",
      "Lista los trabajos en segundo plano",
      "system:read",
      async (req) => {
        queue();
        const p = params(req);
        const status = choice(p, "status", JOB_STATES);
        // A running one is stored as pending, with a lease in force.
        const now = new Date().toISOString();
        const where = status === "running"
          ? { status: "pending", leaseUntil: { $gt: now } }
          : status === "pending"
          ? { status, $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] }
          : status
          ? { status }
          : {};
        const { results, total } = await findPage(db(), JOB_CLASS, where, "-createdAt", pageOf(p));
        return { results: results.map(jobView), count: total };
      },
      200,
      "Del más nuevo al más antiguo. status, limit y skip. Sin los datos que lleva cada uno ni lo que devolvió.",
    ),
    guarded(
      "POST",
      "/admin/system/jobs/:jobId/retry",
      "Reintenta un trabajo que falló",
      "system:manage",
      async (_req, ctx) => jobView(await queue().retry(String(ctx.params.jobId))),
      200,
      "Con sus intentos a cero. Solo uno que falló.",
    ),
    guarded(
      "GET",
      "/admin/system/schedules",
      "Lista los trabajos programados",
      "system:read",
      async () => ({ results: ((await schedules().list()) as Doc[]).map(scheduleView) }),
      200,
      "Los de Cloud Code y los guardados con la master key (1000 como mucho), sin sus parámetros.",
    ),
    guarded(
      "POST",
      "/admin/system/schedules/:objectId/run",
      "Lanza ya un trabajo programado",
      "system:manage",
      async (_req, ctx) => {
        const { jobStatusId } = await schedules().run(String(ctx.params.objectId));
        return { runId: jobStatusId };
      },
      200,
      "No mueve su próxima vez. Uno por cliente no se lanza así: 142.",
    ),
    guarded(
      "GET",
      "/admin/system/runs",
      "Lista las veces que se han ejecutado los trabajos programados",
      "system:read",
      async (req) => {
        schedules();
        const p = params(req);
        const status = choice(p, "status", RUN_STATES);
        const job = p.get("job");
        const where = { ...(status ? { status } : {}), ...(job ? { jobName: job } : {}) };
        const { results, total } = await findPage(
          db(),
          JOB_STATUS_CLASS,
          where,
          "-startedAt",
          pageOf(p),
        );
        return { results: results.map(runView), count: total };
      },
      200,
      "Los lanzados por su horario, a mano o por la API. job, status, limit y skip. Sin sus parámetros.",
    ),
    guarded(
      "GET",
      "/admin/logs",
      "Lee el registro del servidor",
      "logs:read",
      async (req) => {
        const api = observability();
        const url = new URL(req.url);
        const { limit, skip } = pageOf(url.searchParams);
        url.searchParams.delete("limit");
        const q = parseLogQuery(url);
        if (typeof q === "string") throw ZenithErrors.invalidQuery(q);
        const { results, count } = await api.pageLogs({ ...q, limit, skip });
        return { results: results.map(logView), count, stored: api.logsStored() };
      },
      200,
      "De lo más nuevo a lo más antiguo. level (el mínimo), search, since, until, limit y skip. stored: si es de todas las réplicas (logs.store); si no, son las últimas mil líneas del proceso que responde.",
    ),
  ];

  describeBodies(routes, {
    "POST /admin/system/jobs/:jobId/retry": null,
    "POST /admin/system/schedules/:objectId/run": null,
  });
  const figures = {
    requests: "integer!",
    refused: "integer!",
    failed: "integer!",
    averageMs: "integer? Lo que tarda de media",
  };
  const job = object({
    jobId: "string!",
    type: "string!",
    status: oneOf(JOB_STATES),
    attempts: "integer!",
    maxAttempts: "integer!",
    error: "string?",
    nextAttemptAt: "date?",
    finishedAt: "date?",
    createdAt: "date!",
  }, { required: ["status"] });
  const counted = { count: "integer!" };
  describeAnswers(routes, {
    "GET /admin/system": object({
      status: oneOf(["ready", "unavailable"]),
      version: "string!",
      startedAt: "date!",
      checks: {
        type: "array",
        items: object({
          name: "string!",
          ok: "boolean!",
          latencyMs: "integer!",
          error: "string?",
        }),
      },
      jobs: "object? { waiting, failed }; null con la pieza queue apagada",
      runsFailed: "integer!",
      logsStored: "boolean!",
    }, { required: ["status", "checks"] }),
    "GET /admin/system/traffic": results(
      object({ method: "string!", route: "string!", ...figures }),
      { ...counted, since: "date!", total: object(figures) },
    ),
    "GET /admin/system/jobs": results(job, counted),
    "POST /admin/system/jobs/:jobId/retry": job,
    "GET /admin/system/schedules": results(object({
      objectId: "string?",
      job: "string!",
      description: "string!",
      source: oneOf(["code", "api"]),
      enabled: "boolean!",
      cron: "string?",
      timezone: "string?",
      repeatMinutes: "integer?",
      nextRunAt: "date?",
      lastRunAt: "date?",
      error: "string?",
      runnable: "boolean!",
    }, { required: ["source"] })),
    "POST /admin/system/schedules/:objectId/run": object({ runId: "string!" }),
    "GET /admin/system/runs": results(
      object({
        objectId: "string!",
        job: "string!",
        status: oneOf(RUN_STATES),
        source: "string?",
        message: "string?",
        startedAt: "date!",
        finishedAt: "date?",
      }, { required: ["status"] }),
      counted,
    ),
    "GET /admin/logs": results(
      object({
        id: "string!",
        timestamp: "date!",
        level: oneOf(["debug", "info", "warn", "error"]),
        message: "string!",
        service: "string?",
      }, { required: ["level"] }),
      { ...counted, stored: "boolean!" },
    ),
  });
  return routes;
}
