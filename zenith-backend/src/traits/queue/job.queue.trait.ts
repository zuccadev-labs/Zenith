/**
 * Cola de trabajos duradera: cada trabajo es un registro de `_Job` en la base de datos, así que sobrevive
 * a reinicios y varias instancias se reparten el trabajo sin duplicarlo (`core/outbox.ts`).
 *
 * - **API:**
 *   - `registerWorker(tipo, fn)` registra quién procesa un tipo;
 *   - `enqueue(tipo, datos, { priority, maxAttempts, delayMs, idempotencyKey })` encola. Con la misma
 *     `idempotencyKey` devuelve el trabajo que ya existe;
 *   - `processDue()` procesa lo vencido;
 *   - `startBackground()` lo hace cada segundo.
 * - **Reintentos:** si el worker lanza, el trabajo vuelve a la cola con espera exponencial (2, 4, 8 s…,
 *   máximo 1 h, ±10 %). Al agotar `maxAttempts` queda `failed` (cola de mensajes muertos) y se puede
 *   reintentar con `retry(jobId)`.
 * - **Al menos una vez:** la instancia que lo procesa renueva su concesión (`leaseMs`, 5 min por defecto) mientras dura
 *   (`core/durable-worker.ts`); si cae, otra lo retoma cuando vence. Los workers deben ser idempotentes, y poner un tope
 *   a lo que esperan: uno que no acaba nunca ocupa un hueco para siempre, aunque no frena a los demás.
 * - **Al parar** no toma más y espera a los que están en marcha.
 * - **Tipos sin worker:** si esta instancia no tiene worker para un tipo, no reclama el trabajo y lo deja
 *   para otra que sí lo tenga.
 * - **API HTTP** (solo master key): `POST /queue/enqueue`, `GET /queue/jobs?status=` y
 *   `POST /queue/jobs/:jobId/retry`.
 */
import { describeAnswers, describeBodies, listOf, object, oneOf } from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ensureIndexes } from "../../core/gates.ts";
import { durableWorker } from "../../core/durable-worker.ts";
import { isLeased, scan } from "../../core/outbox.ts";
import { ensureRetention } from "../../core/retention.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";

export const JOB_CLASS = "_Job";

/** What the queue asks of `_Job`: the due jobs by priority (every second), one by id or by key, and the newest. */
const JOB_INDEXES: Parameters<typeof ensureIndexes>[2] = [
  [JOB_CLASS, { status: 1, type: 1, priority: -1, nextAttemptAt: 1 }],
  [JOB_CLASS, { status: 1, createdAt: -1 }],
  [JOB_CLASS, { createdAt: -1 }],
  [JOB_CLASS, { jobId: 1 }],
  [JOB_CLASS, { idempotencyKey: 1 }, {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: "string" } },
  }],
];
const MAX_BACKOFF_MS = 3_600_000;

export type JobStatus = "pending" | "running" | "completed" | "failed";

export interface Job {
  objectId: string;
  jobId: string;
  type: string;
  data: unknown;
  /** `running` no se guarda: es un trabajo pendiente con la concesión en vigor. */
  status: JobStatus;
  priority: number;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  leaseUntil: string | null;
  idempotencyKey?: string;
  lastError?: string;
  result?: unknown;
  finishedAt?: string;
  createdAt?: string;
}

export interface EnqueueOptions {
  readonly priority?: number;
  readonly maxAttempts?: number;
  readonly delayMs?: number;
  readonly idempotencyKey?: string;
}

export interface JobQueueOptions {
  readonly now?: () => number;
  readonly leaseMs?: number;
  /** Trabajos a la vez por instancia. */
  readonly concurrency?: number;
  readonly intervalMs?: number;
  readonly random?: () => number;
}

/** Quién hace un trabajo: sus datos, su id (el mismo en cada intento) y el número de intento. */
type Worker = (
  data: any,
  job: { jobId: string; attempt: number },
) => unknown | Promise<unknown>;

/** Espera antes del intento `attempt + 1` tras fallar el número `attempt` (1-based). */
export function backoffMs(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS);
  return Math.round(base + base * 0.1 * (random() * 2 - 1));
}

const iso = (ms: number) => new Date(ms).toISOString();
const bad = (msg: string) => new ZenithError(ZenithErrorCode.INVALID_JSON, msg, 400);

export function createJobQueueTrait(options: JobQueueOptions = {}): AnyTraitDescriptor {
  return createTraitDescriptor({
    name: "ZenithJobQueue",
    provides: ["queue-routes", "queue", "jobQueue"],
    consumes: ["db"],
    tags: ["uses:metric-registry"],
    state: [],
    runtimes: ["deno"],
    summary:
      "Durable job queue on _Job: survives restarts, shared by every instance without duplicates (core/outbox.ts), priorities, delays, idempotency keys, exponential retries and a dead-letter state.",
    create: (deps: Record<string, any>) => {
      const db = deps.traits["db"];
      const clock = options.now ?? Date.now;
      const random = options.random ?? Math.random;
      const leaseMs = options.leaseMs ?? 300_000;
      const concurrency = options.concurrency ?? 5;
      const workers = new Map<string, Worker>();
      const metrics = deps.traits["metric-registry"];
      const count = (job: Job, result: string, ms: number) => {
        metrics?.increment("zenith_jobs_total", { type: job.type, result });
        metrics?.histogram("zenith_job_duration_ms", ms, { type: job.type, result });
      };

      /** Estado visible: `running` si está pendiente con concesión en vigor. */
      const view = (j: Job): Job => ({
        ...j,
        status: j.status === "pending" && isLeased(j, clock()) ? "running" : j.status,
      });

      /** What a failed attempt leaves: the next one with its backoff, or the dead-letter state. */
      const failure = (job: Job, e: unknown, started: number): Partial<Job> => {
        const lastError = (e as Error)?.message ?? String(e);
        const dead = job.attempts >= job.maxAttempts;
        count(job, dead ? "failed" : "retry", clock() - started);
        if (!dead) {
          return {
            status: "pending",
            lastError,
            nextAttemptAt: iso(clock() + backoffMs(job.attempts, random)),
          };
        }
        console.warn(
          `[queue] job ${job.jobId} (${job.type}) failed after ${job.attempts} attempts: ${lastError}`,
        );
        return { status: "failed", lastError, finishedAt: iso(clock()), nextAttemptAt: null };
      };

      const worker = durableWorker<Job>({
        db,
        cls: JOB_CLASS,
        name: "queue",
        leaseMs,
        concurrency,
        pollMs: options.intervalMs,
        now: clock,
        order: "-priority,nextAttemptAt",
        // A type without a worker here waits for an instance that has one.
        where: () => workers.size ? { type: { $in: [...workers.keys()] } } : null,
        run: async (job) => {
          const started = clock();
          try {
            const result = await workers.get(job.type)!(job.data, {
              jobId: job.jobId,
              attempt: job.attempts,
            });
            count(job, "completed", clock() - started);
            return {
              status: "completed",
              result: result ?? null,
              finishedAt: iso(clock()),
              nextAttemptAt: null,
              lastError: undefined,
            };
          } catch (e) {
            return failure(job, e, started);
          }
        },
        // A result the database refuses (too large, circular) is a failed attempt.
        failed: (job, e) => failure(job, e, clock()),
      });

      /** Reclama y procesa hasta `limit` trabajos vencidos, por prioridad y después por antigüedad. */
      const processDue = async (limit = concurrency): Promise<Job[]> =>
        (await worker.take(limit)).filter((j) => j !== null).map(view);

      let gauges: ReturnType<typeof setInterval> | null = null;
      /** Backlog gauges for dashboards and alerts (every 30 s with the worker). */
      const reportBacklog = async () => {
        if (!metrics) return;
        for (const status of ["pending", "failed"]) {
          metrics.gauge("zenith_jobs", await db.count(JOB_CLASS, { status }), { status });
        }
      };

      const traitApi = {
        registerWorker: (jobType: string, handler: Worker) => {
          if (typeof jobType !== "string" || !jobType || typeof handler !== "function") {
            throw new TypeError("registerWorker(type, handler)");
          }
          workers.set(jobType, handler);
          // At 0 before the first failure: the alert compares with it (ZenithJobsDeadLettered).
          metrics?.increment("zenith_jobs_total", { type: jobType, result: "failed" }, 0);
        },

        enqueue: async (type: string, data: unknown, opts: EnqueueOptions = {}): Promise<Job> => {
          if (typeof type !== "string" || !type || type.length > 200) {
            throw bad("type: 1 to 200 characters.");
          }
          const maxAttempts = opts.maxAttempts ?? 3;
          if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
            throw bad("maxAttempts: 1 to 100.");
          }
          const delayMs = opts.delayMs ?? 0;
          if (!Number.isFinite(delayMs) || delayMs < 0) throw bad("delayMs: 0 or more.");
          if (opts.idempotencyKey !== undefined) {
            if (typeof opts.idempotencyKey !== "string" || opts.idempotencyKey.length > 200) {
              throw bad("idempotencyKey: up to 200 characters.");
            }
            const [existing] = await db.find(JOB_CLASS, { idempotencyKey: opts.idempotencyKey });
            if (existing) return view(existing);
          }
          const row = {
            jobId: crypto.randomUUID(),
            type,
            data: data ?? null,
            status: "pending",
            priority: Number.isFinite(opts.priority) ? opts.priority : 0,
            attempts: 0,
            maxAttempts,
            nextAttemptAt: iso(clock() + delayMs),
            leaseUntil: null,
            ...(opts.idempotencyKey !== undefined ? { idempotencyKey: opts.idempotencyKey } : {}),
          };
          try {
            return view(await db.create(JOB_CLASS, row));
          } catch (e) {
            // Another request with the same key was first (unique index): its job is the answer.
            if ((e as { code?: unknown }).code !== 11000 || opts.idempotencyKey === undefined) {
              throw e;
            }
            const [first] = await db.find(JOB_CLASS, { idempotencyKey: opts.idempotencyKey });
            if (!first) throw e;
            return view(first);
          }
        },

        /** Procesa el siguiente trabajo vencido; `null` si no hay ninguno. */
        processNext: async (): Promise<Job | null> => (await processDue(1))[0] ?? null,
        processDue,

        get: async (jobId: string): Promise<Job | null> => {
          const [j] = await db.find(JOB_CLASS, { jobId });
          return j ? view(j) : null;
        },

        list: async (status?: JobStatus, limit = 100): Promise<Job[]> => {
          const stored = status === "running" ? "pending" : status;
          const where = stored ? { status: stored } : {};
          const out: Job[] = [];
          if (limit <= 0) return out;
          for await (const row of scan<Job>(db, JOB_CLASS, where, "-createdAt")) {
            const job = view(row);
            if (!status || job.status === status) out.push(job);
            if (out.length >= limit) break;
          }
          return out;
        },

        /** Vuelve a encolar un trabajo fallido (cola de mensajes muertos) con sus intentos a cero. */
        retry: async (jobId: string): Promise<Job> => {
          const [j] = await db.find(JOB_CLASS, { jobId });
          if (!j) throw ZenithErrors.notFound(JOB_CLASS, jobId);
          if (j.status !== "failed") {
            throw bad(`Job ${jobId} is ${j.status}; only failed jobs can be retried.`);
          }
          return view(
            await db.update(JOB_CLASS, { objectId: j.objectId }, {
              status: "pending",
              attempts: 0,
              nextAttemptAt: iso(clock()),
              leaseUntil: null,
            }),
          );
        },

        startBackground() {
          if (gauges !== null) return;
          void ensureIndexes(db, "queue", JOB_INDEXES);
          void ensureRetention(db, "queue", JOB_CLASS, ["completed", "failed"]);
          worker.start();
          gauges = setInterval(() => void reportBacklog().catch(() => {}), 30_000);
          Deno.unrefTimer(gauges);
        },
        /** Resolves when the jobs in progress have ended. */
        stopBackground(): Promise<void> {
          if (gauges !== null) clearInterval(gauges);
          gauges = null;
          return worker.stop();
        },
        reportBacklog,
        /** Alias anterior de `startBackground`; devuelve la función para pararlo. */
        startWorker() {
          traitApi.startBackground();
          return () => traitApi.stopBackground();
        },
      };

      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      const queue_routes = [
        {
          method: "POST" as const,
          path: "/queue/enqueue",
          access: "master" as const,
          _openapi: {
            summary: "Encola un trabajo en segundo plano",
            description:
              "Cuerpo: { type, data, priority?, maxAttempts?, delayMs?, idempotencyKey? }.",
            tags: ["Queue"],
          },
          handler: async (req: Request) => {
            let b: any;
            try {
              b = await req.json();
            } catch {
              throw bad("Invalid JSON body.");
            }
            return json(
              await traitApi.enqueue(b?.type, b?.data, {
                priority: b?.priority,
                maxAttempts: b?.maxAttempts,
                delayMs: b?.delayMs,
                idempotencyKey: b?.idempotencyKey,
              }),
              201,
            );
          },
        },
        {
          method: "GET" as const,
          path: "/queue/jobs",
          readOnly: "mask-urls" as const,
          access: "master" as const,
          _openapi: {
            summary: "Lista los trabajos de la cola",
            description: "Filtro opcional ?status=pending|running|completed|failed.",
            tags: ["Queue"],
          },
          handler: async (req: Request, ctx: any) => {
            const status = new URL(req.url).searchParams.get("status") as JobStatus | null;
            if (status && !["pending", "running", "completed", "failed"].includes(status)) {
              throw bad("status: pending, running, completed or failed.");
            }
            const jobs = await traitApi.list(status ?? undefined);
            // A job may carry a copy of any record, and its error any text, with nothing to say what is secret.
            return json({
              jobs: ctx?.readOnly
                ? jobs.map(({ data: _d, result: _r, lastError: _e, ...job }) => job)
                : jobs,
            });
          },
        },
        {
          method: "POST" as const,
          path: "/queue/jobs/:jobId/retry",
          access: "master" as const,
          _openapi: {
            summary: "Vuelve a encolar un trabajo fallido",
            description: "Lo saca de la cola de fallidos (dead-letter).",
            tags: ["Queue"],
          },
          handler: async (_req: Request, ctx: any) =>
            json(await traitApi.retry(String(ctx?.params?.jobId ?? ""))),
        },
      ];

      describeBodies(queue_routes, {
        "POST /queue/enqueue": object({
          type: "string!",
          data: "any",
          priority: "integer",
          maxAttempts: "integer",
          delayMs: "integer",
          idempotencyKey: "string",
        }),
        "POST /queue/jobs/:jobId/retry": null,
      });

      const job = object({
        objectId: "string!",
        jobId: "string!",
        type: "string!",
        data: "any",
        status: oneOf(["pending", "running", "completed", "failed"]),
        priority: "number!",
        attempts: "integer!",
        maxAttempts: "integer!",
        nextAttemptAt: "date?",
        leaseUntil: "date?",
        idempotencyKey: "string",
        lastError: "string?",
        result: "any",
        finishedAt: "date",
        createdAt: "date",
        updatedAt: "date",
      }, { required: ["status"] });
      describeAnswers(queue_routes, {
        "POST /queue/enqueue": { 201: job },
        "GET /queue/jobs": object({ jobs: listOf(job) }, { required: ["jobs"] }),
        "POST /queue/jobs/:jobId/retry": job,
      });

      return { "queue-routes": queue_routes, queue: traitApi, jobQueue: traitApi };
    },
  });
}

/**
 * Durable job queue trait: jobs are `_Job` records, so they survive restarts and are shared
 * between instances without duplication; workers register per job type (`/queue/*` routes).
 *
 * @barrits-trait ZenithJobQueue
 * @barrits-summary ZenithJobQueue
 * @barrits-provides queue-routes, queue, jobQueue
 * @barrits-consumes db
 * @barrits-tags uses:metric-registry
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const JobQueueTrait: AnyTraitDescriptor = createJobQueueTrait();
