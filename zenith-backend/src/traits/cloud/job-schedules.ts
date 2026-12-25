/**
 * Parse Server's routes for its dashboard's jobs page, over `_JobSchedule` and `_JobStatus`. All need the master key.
 *
 * - `GET /cloud_code/jobs`: every schedule, the ones Cloud Code declares included (`source: "code"`, read-only).
 * - `GET /cloud_code/jobs/data`: `{in_use, jobs}`, the jobs with a schedule and every job there is.
 * - `POST /cloud_code/jobs`, `PUT` and `DELETE /cloud_code/jobs/:objectId`: a stored schedule (`source: "api"`), with
 *   its fields under `job_schedule` as Parse sends them, or at the top.
 * - Not in Parse: `POST /cloud_code/jobs/:objectId/run` runs it now, and `GET /cloud_code/jobs/status[/:objectId]`
 *   reads the runs.
 *
 * Parse Server only stores schedules and leaves running them to another process; the engine runs these itself
 * (traits/cloud/scheduler.ts).
 */
import {
  describeAnswers,
  describeBodies,
  empty,
  listOf,
  object,
  ruled,
} from "../../core/openapi-body.ts";
import {
  type CloudSchedule,
  cronTiming,
  nextRun,
  type ScheduleTiming,
  timingSignature,
} from "../../core/cloud-schedule.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { bodyObject, type FieldRules, pickFields } from "../../core/fields.ts";
import {
  errRes,
  findPage,
  jsonObject,
  jsonRes,
  parsePage,
  queryParams,
} from "../../core/trait-utils.ts";
import { JOB_STATUS_CLASS } from "./job-status-retention.ts";
import { SCHEDULE_CLASS, type ScheduleRecord } from "./scheduler.ts";

/** What a stored schedule keeps besides the scheduler's own state. */
interface StoredFields {
  jobName: string;
  description?: string;
  /** JSON text, as Parse stores it. */
  params?: string;
  startAfter?: string;
  repeatMinutes?: number | null;
  /** Seven flags, Sunday first. */
  daysOfWeek?: number[] | null;
  timeOfDay?: string | null;
  cron?: string | null;
  timezone?: string | null;
}
type StoredSchedule = ScheduleRecord & StoredFields;

const MINUTE = 60_000;
const invalid = (why: string) => ZenithErrors.validationFailed(why);
const iso = (ms: number) => new Date(ms).toISOString();

const FIELDS: FieldRules = {
  jobName: { type: "string", max: 200 },
  description: { type: "string", max: 1000 },
  startAfter: { type: "date" },
  cron: { type: "string", max: 200, nullable: true },
  timezone: { type: "string", max: 64, nullable: true },
  timeOfDay: { type: "string", max: 32, nullable: true },
  enabled: { type: "boolean" },
};

/** `HH:MM`, or what Parse's dashboard sends (`HH:MM:SS.sssZ`), as a minute of the UTC day. */
function minuteOf(timeOfDay: string): number {
  const m = /^T?([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?Z?$/.exec(timeOfDay);
  if (!m) throw invalid(`timeOfDay: "HH:MM" in UTC, not ${JSON.stringify(timeOfDay)}.`);
  return Number(m[1]) * 60 + Number(m[2]);
}

function timingOf(f: Partial<StoredFields>): ScheduleTiming {
  if (f.cron) {
    if (f.repeatMinutes || f.daysOfWeek || f.timeOfDay) {
      throw invalid("cron goes alone: without repeatMinutes, daysOfWeek or timeOfDay.");
    }
    try {
      return cronTiming(f.cron, f.timezone ?? undefined);
    } catch (e) {
      throw invalid((e as Error).message);
    }
  }
  if (f.timezone) throw invalid("timezone goes with cron: the other fields are in UTC.");
  const weekdays = f.daysOfWeek?.flatMap((on, day) => on ? [day] : []);
  if (!f.repeatMinutes && (weekdays || f.timeOfDay)) {
    throw invalid("daysOfWeek and timeOfDay need repeatMinutes: without it the job runs once.");
  }
  return {
    kind: "parse",
    startAt: Date.parse(f.startAfter!),
    ...(f.repeatMinutes ? { everyMs: f.repeatMinutes * MINUTE } : {}),
    ...(weekdays && weekdays.length < 7 ? { weekdays } : {}),
    ...(f.timeOfDay ? { fromMinute: minuteOf(f.timeOfDay) } : {}),
  };
}

/** The schedule a stored record holds, as the scheduler runs it. */
export function storedSchedule(record: ScheduleRecord): CloudSchedule {
  const r = record as StoredSchedule;
  const timing = timingOf(r);
  return {
    name: r.name,
    job: r.jobName,
    params: r.params ? JSON.parse(r.params) : {},
    timing,
    signature: timingSignature(timing),
    spec: {},
  };
}

/** The fields a body may set, checked. A `null` clears an optional one. */
function fieldsOf(body: Record<string, unknown>): Partial<StoredFields> & { enabled?: boolean } {
  const { params, repeatMinutes, daysOfWeek, ...rest } = body.job_schedule === undefined
    ? body
    : bodyObject(body.job_schedule);
  const out: Partial<StoredFields> & { enabled?: boolean } = pickFields(rest, FIELDS);
  if (params !== undefined) {
    let value = params ?? {};
    if (typeof value === "string") {
      try {
        value = JSON.parse(value || "{}");
      } catch {
        throw invalid("params: a JSON object, or its text.");
      }
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw invalid("params: a JSON object, or its text.");
    }
    out.params = JSON.stringify(value);
    if (out.params.length > 64 * 1024) throw invalid("params: 64 KiB at most.");
  }
  if (repeatMinutes !== undefined) {
    const n = Number(repeatMinutes ?? 0);
    if (!Number.isInteger(n) || n < 0 || n > 10_080) {
      throw invalid("repeatMinutes: whole minutes, 7 days (10080) at most; 0 runs it once.");
    }
    out.repeatMinutes = n || null;
  }
  if (daysOfWeek !== undefined) {
    if (daysOfWeek === null) out.daysOfWeek = null;
    else if (!Array.isArray(daysOfWeek) || daysOfWeek.length !== 7) {
      throw invalid("daysOfWeek: seven flags (0 or 1), Sunday first.");
    } else out.daysOfWeek = daysOfWeek.map((d) => Number(d) ? 1 : 0);
  }
  return out;
}

export interface JobSchedulesDeps {
  // deno-lint-ignore no-explicit-any
  db: () => any;
  jobs: () => string[];
  declared: () => CloudSchedule[];
  /** The record of a declared schedule, created when this is the first time it is seen. */
  recordOf: (s: CloudSchedule, now: number) => Promise<ScheduleRecord | undefined>;
  startJob: (
    name: string,
    params: Record<string, unknown>,
    origin: { schedule: string; scheduleId: string },
  ) => Promise<{ jobStatusId: string } | null>;
}

/** The schedules and how to run one now: what the routes and the operator's team (`/admin/system`) share. */
export function jobSchedules(deps: JobSchedulesDeps) {
  const db = deps.db;

  /** A stored schedule as the routes answer it. */
  const view = (r: StoredSchedule) => ({
    objectId: r.objectId,
    jobName: r.jobName,
    description: r.description ?? "",
    params: r.params ?? "{}",
    ...(r.startAfter ? { startAfter: r.startAfter } : {}),
    ...(r.repeatMinutes ? { repeatMinutes: r.repeatMinutes } : {}),
    ...(r.daysOfWeek ? { daysOfWeek: r.daysOfWeek } : {}),
    ...(r.timeOfDay ? { timeOfDay: r.timeOfDay } : {}),
    ...(r.cron ? { cron: r.cron, timezone: r.timezone ?? "UTC" } : {}),
    source: "api",
    schedule: r.name,
    enabled: r.status !== "paused",
    nextRunAt: r.status === "pending" ? r.nextAttemptAt ?? null : null,
    lastRunAt: r.lastRunAt ?? null,
    lastError: r.lastError ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  });

  /** One that Cloud Code declares, with the state its record keeps. */
  const declaredView = (s: CloudSchedule, r: ScheduleRecord | undefined) => ({
    objectId: r?.objectId,
    jobName: s.job,
    description: "",
    params: JSON.stringify(s.params),
    ...s.spec,
    ...(s.tenant ? { tenant: s.tenant } : {}),
    ...(s.app ? { app: s.app } : {}),
    source: "code",
    schedule: s.name,
    enabled: true,
    nextRunAt: r?.nextAttemptAt ?? null,
    lastRunAt: r?.lastRunAt ?? null,
    lastError: r?.lastError ?? null,
    createdAt: r?.createdAt,
    updatedAt: r?.updatedAt,
  });

  const storedRows = (): Promise<StoredSchedule[]> =>
    db().find(SCHEDULE_CLASS, { source: "api" }, { order: "createdAt", limit: 1000 });

  /** Every schedule: the ones of Cloud Code first. */
  const list = async () => {
    const now = Date.now();
    const declared = await Promise.all(
      deps.declared().map(async (s) => declaredView(s, await deps.recordOf(s, now))),
    );
    return [...declared, ...(await storedRows()).map(view)];
  };

  /** Runs one now with its own params, without moving its next run. */
  const run = async (objectId: string): Promise<{ jobStatusId: string }> => {
    const row = await db().read(SCHEDULE_CLASS, objectId);
    const schedule = row?.source === "api"
      ? storedSchedule(row)
      : deps.declared().find((s) => s.name === row?.name);
    if (!schedule) throw ZenithErrors.notFound(SCHEDULE_CLASS, objectId);
    if (schedule.tenant) throw invalid("This schedule runs for customers: wait for its time.");
    const started = await deps.startJob(schedule.job, structuredClone(schedule.params), {
      schedule: schedule.name,
      scheduleId: objectId,
    });
    if (!started) throw new ZenithError(ZenithErrorCode.SCRIPT_FAILED, "Invalid job.", 400);
    return { jobStatusId: started.jobStatusId };
  };

  return { list, run, storedRows };
}

export function jobScheduleRoutes(
  deps: JobSchedulesDeps,
  { list, run: runNow, storedRows }: ReturnType<typeof jobSchedules> = jobSchedules(deps),
) {
  const db = deps.db;

  /** The stored schedule `id`, for a write: one declared in the code changes there. */
  const editable = async (id: string): Promise<StoredSchedule> => {
    const row = await db().read(SCHEDULE_CLASS, id);
    if (!row) throw ZenithErrors.notFound(SCHEDULE_CLASS, id);
    if (row.source !== "api") {
      throw ZenithErrors.forbidden("This schedule is declared in Cloud Code: change it there.");
    }
    return row;
  };

  const checkJob = (name: unknown) => {
    if (typeof name !== "string" || !deps.jobs().includes(name)) {
      throw new ZenithError(
        ZenithErrorCode.INTERNAL_SERVER_ERROR,
        "Cannot Schedule a job that is not deployed",
        400,
      );
    }
  };

  /** What the scheduler needs for these fields. Refuses a schedule that would never run. */
  const stateOf = (f: Partial<StoredFields>, enabled: boolean) => {
    const timing = timingOf(f);
    const now = Date.now();
    // Once, at a moment that has passed (Parse's dashboard sends "now"): on the next tick.
    const next = timing.kind === "parse" && !timing.everyMs
      ? Math.max(timing.startAt, now)
      : nextRun(timing, now);
    if (next === null) {
      throw invalid("The schedule never runs: check daysOfWeek and repeatMinutes.");
    }
    return {
      signature: timingSignature(timing),
      status: enabled ? "pending" : "paused",
      nextAttemptAt: iso(next),
    };
  };

  type Handler = (
    req: Request,
    params: Record<string, string>,
    readOnly: boolean,
  ) => Promise<Response> | Response;
  const route = (
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    summary: string,
    description: string,
    handler: Handler,
  ) => ({
    method,
    path,
    access: "master" as const,
    readOnly: method === "GET",
    _openapi: { summary, description, tags: ["Jobs"] },
    // deno-lint-ignore no-explicit-any
    handler: async (req: Request, ctx: any) => {
      try {
        return await handler(req, ctx?.params ?? {}, ctx?.readOnly === true);
      } catch (e) {
        return errRes(e);
      }
    },
  });

  /** A run without what the job wrote about itself: free text, which read-only access does not get. */
  // deno-lint-ignore no-explicit-any
  const quiet = ({ message: _, ...run }: any) => run;

  const SCHEDULE_BODY =
    "Cuerpo: { job_schedule: { jobName, description?, params?, startAfter?, repeatMinutes?, daysOfWeek?, timeOfDay?, cron?, timezone?, enabled? } }.";

  const routes = [
    route(
      "GET",
      "/cloud_code/jobs",
      "Lista los horarios de jobs",
      "Los guardados (source: api) y los que declara Cloud Code (source: code, de solo lectura), con su próxima ejecución y la última.",
      async () => jsonRes({ results: await list() }),
    ),
    route(
      "GET",
      "/cloud_code/jobs/data",
      "Lista los jobs desplegados y los que tienen horario",
      "Como en Parse Server: { in_use, jobs }.",
      async () =>
        jsonRes({
          in_use: [
            ...new Set([
              ...deps.declared().map((s) => s.job),
              ...(await storedRows()).map((r) => r.jobName),
            ]),
          ],
          jobs: deps.jobs(),
        }),
    ),
    route(
      "GET",
      "/cloud_code/jobs/status",
      "Lista las ejecuciones de los jobs",
      "De la más nueva a la más antigua. Filtros: jobName, status (running, succeeded, failed), source (api, schedule), schedule; limit (100, máximo 1000) y skip. Responde { results, count }.",
      async (req, _params, readOnly) => {
        const q = queryParams(new URL(req.url));
        const where: Record<string, unknown> = {};
        for (const k of ["jobName", "status", "source", "schedule"]) {
          if (typeof q[k] === "string" && q[k]) where[k] = q[k];
        }
        const { results, total } = await findPage(
          db(),
          JOB_STATUS_CLASS,
          where,
          "-startedAt",
          parsePage(q),
        );
        return jsonRes({ results: readOnly ? results.map(quiet) : results, count: total });
      },
    ),
    route(
      "GET",
      "/cloud_code/jobs/status/:objectId",
      "Lee una ejecución de un job",
      "Su _JobStatus: status, params (sin secretos), message, startedAt y finishedAt.",
      async (_req, { objectId }, readOnly) => {
        const run = await db().read(JOB_STATUS_CLASS, objectId);
        if (!run) throw ZenithErrors.notFound(JOB_STATUS_CLASS, objectId);
        return jsonRes(readOnly ? quiet(run) : run);
      },
    ),
    route(
      "POST",
      "/cloud_code/jobs",
      "Programa un job",
      `${SCHEDULE_BODY} Con cron, a esas horas (en timezone, UTC por defecto). Si no, desde startAfter (ahora por defecto): una vez, o cada repeatMinutes, solo los días de daysOfWeek (siete marcas, domingo primero) y desde la hora UTC de timeOfDay.`,
      async (req) => {
        const { enabled = true, ...fields } = fieldsOf(await jsonObject(req));
        checkJob(fields.jobName);
        fields.startAfter ??= new Date().toISOString();
        const row = await db().create(SCHEDULE_CLASS, {
          params: "{}",
          ...fields,
          ...stateOf(fields, enabled),
          // The declared ones hold a unique name; a name with a colon cannot be one of theirs.
          name: `api:${crypto.randomUUID()}`,
          job: fields.jobName,
          source: "api",
          attempts: 0,
          claims: 0,
          leaseUntil: null,
        });
        return jsonRes({ objectId: row.objectId, createdAt: row.createdAt }, 201);
      },
    ),
    route(
      "PUT",
      "/cloud_code/jobs/:objectId",
      "Cambia un horario guardado",
      `${SCHEDULE_BODY} Cambia solo los campos que llegan; null quita uno opcional y enabled: false lo pausa. Un horario de Cloud Code responde 119.`,
      async (req, { objectId }) => {
        const row = await editable(objectId);
        const { enabled = row.status !== "paused", ...changes } = fieldsOf(await jsonObject(req));
        if (changes.jobName !== undefined) checkJob(changes.jobName);
        const state = stateOf({ ...row, ...changes }, enabled);
        // The next run only moves when the timing changes, when it is switched on, or when it is asked for again.
        const same = state.signature === row.signature && changes.startAfter === undefined &&
          enabled === (row.status !== "paused");
        const saved = await db().update(SCHEDULE_CLASS, { objectId }, {
          ...changes,
          ...(same ? {} : state),
          ...(changes.jobName !== undefined ? { job: changes.jobName } : {}),
          updatedAt: new Date().toISOString(),
        });
        return jsonRes({ updatedAt: saved.updatedAt });
      },
    ),
    route(
      "DELETE",
      "/cloud_code/jobs/:objectId",
      "Borra un horario guardado",
      "La ejecución en curso, si la hay, acaba. Un horario de Cloud Code responde 119.",
      async (_req, { objectId }) => {
        await editable(objectId);
        await db().delete(SCHEDULE_CLASS, { objectId });
        return jsonRes({});
      },
    ),
    route(
      "POST",
      "/cloud_code/jobs/:objectId/run",
      "Lanza ya el job de un horario",
      "Con los params del horario, sin mover su próxima ejecución. Responde { jobStatusId }. Un horario por cliente (tenant) no se lanza así: 142.",
      async (_req, { objectId }) => jsonRes(await runNow(objectId)),
    ),
  ];

  const schedule = ruled(FIELDS, [], {
    params: "object",
    repeatMinutes: { type: ["integer", "null"], minimum: 0, maximum: 10_080 },
    daysOfWeek: {
      type: ["array", "null"],
      items: { type: "integer" },
      minItems: 7,
      maxItems: 7,
      description: "Siete marcas (0 o 1), la primera el domingo",
    },
  });
  describeBodies(routes, {
    "POST /cloud_code/jobs": object({
      job_schedule: {
        ...schedule,
        required: ["jobName"],
        description: "También valen sus campos sin envolver",
      },
    }),
    "PUT /cloud_code/jobs/:objectId": object({ job_schedule: schedule }),
    "POST /cloud_code/jobs/:objectId/run": null,
  });

  const stored = object({
    objectId: "string!",
    jobName: "string!",
    description: "string",
    params: "string Los parámetros, como texto JSON",
    startAfter: "date",
    repeatMinutes: "integer",
    daysOfWeek: "integer[]",
    timeOfDay: "string",
    cron: "string",
    timezone: "string",
    source: "string",
    schedule: "string",
    enabled: "boolean",
    nextRunAt: "date?",
    lastRunAt: "date?",
    lastError: "string?",
    createdAt: "date",
    updatedAt: "date",
  });
  const run = object({
    objectId: "string!",
    jobName: "string!",
    status: "string!",
    source: "string",
    message: "string?",
    params: "object",
    schedule: "string",
    scheduleId: "string",
    startedAt: "date",
    finishedAt: "date",
    createdAt: "date",
  }, { additionalProperties: true });
  describeAnswers(routes, {
    "GET /cloud_code/jobs": object({ results: listOf(stored) }, { required: ["results"] }),
    "POST /cloud_code/jobs": { 201: object({ objectId: "string!", createdAt: "date!" }) },
    "PUT /cloud_code/jobs/:objectId": object({ updatedAt: "date!" }),
    "DELETE /cloud_code/jobs/:objectId": empty,
    "POST /cloud_code/jobs/:objectId/run": object({ jobStatusId: "string!" }),
    "GET /cloud_code/jobs/data": object({
      in_use: "string[]! Los que tienen un horario",
      jobs: "string[]!",
    }),
    "GET /cloud_code/jobs/status": object({ results: listOf(run), count: "integer" }),
    "GET /cloud_code/jobs/status/:objectId": run,
  });
  return routes;
}
