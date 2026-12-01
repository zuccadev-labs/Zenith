/**
 * Usage metering of `features.saas`: the `billing-metering` capability the server trait calls on every request of
 * a signed-in user (core/server.trait.ts).
 *
 * - **Counting:** `consumeQuota` adds to an in-memory buffer; nothing waits on the database during a request.
 * - **Aggregation:** `flush` (every 10 s by default) adds each buffered amount to one MongoDB document per app, user,
 *   metric and fixed window (`_UsageWindow`, one hour by default) with an atomic increment, so every replica adds to
 *   the same document. The document id is derived from those four values: the first write of a window inserts it,
 *   and a replica that loses that race increments instead.
 * - **Reporting:** `report` (every minute by default) sends each closed window that has unreported usage to Stripe
 *   as one billing meter event of the delta, in batches. The event `identifier` (and its Idempotency-Key) is the
 *   window id plus the total it brings the window to, so a retry after a crash, or two replicas reporting the same
 *   window, send the same event and Stripe keeps one. The window is then marked with a conditional update.
 * - **Quotas:** there is no plan per user in the engine yet, so nothing is enforced by default. `setQuotaPolicy`
 *   installs one: it returns the limit of a metric per window for a user (or nothing), and the server answers 429
 *   (code 155) once the window's usage reaches it.
 *
 * Only metrics with a Stripe meter (`meterEvents`, from `STRIPE_METER_EVENTS`) are reported; the rest are counted.
 * Usage of a user without a `_BillingCustomer` is counted and marked `skipped: "no_customer"`.
 */
import type { BillingAdapter } from "../../adapters/billing/types.ts";
import { StripeError } from "../../adapters/billing/stripe.adapter.ts";
import { sha256Hex } from "../../core/crypto.ts";

/** The MongoDB class of the usage windows (server class: master-only through /classes). */
export const USAGE_CLASS = "_UsageWindow";

/** Stripe refuses meter events older than 35 days. */
const STRIPE_MAX_AGE_MS = 35 * 24 * 3_600_000;

/** Whose usage: the app and the signed-in user. */
export interface UsageSubject {
  appId: string;
  userId: string;
}

/** The limit of `metric` per window for a subject, or `undefined`/`null` for no limit. */
export type QuotaPolicy = (
  subject: UsageSubject & { metric: string; windowMs: number },
) => number | undefined | null;

export interface MeteringOptions {
  /** Length of a window, in ms (one hour by default). */
  windowMs?: number;
  /** How often the buffer is written to MongoDB, in ms (10 s by default). */
  flushIntervalMs?: number;
  /** How often closed windows are reported to Stripe, in ms (60 s by default). */
  reportIntervalMs?: number;
  /** Windows reported per cycle (100 by default). */
  reportBatchSize?: number;
  /** Metric → Stripe meter event name. A metric not listed is counted but not reported. */
  meterEvents?: Record<string, string>;
  /** Times Stripe may reject a window (a 4xx other than 409/429) before it is given up. 5 by default. */
  maxReportAttempts?: number;
  /** The clock (tests). */
  now?: () => number;
}

/** The subset of the `db` layer the meter uses. */
export interface MeteringDb {
  find(
    cls: string,
    where?: Record<string, unknown>,
    opts?: { limit?: number; order?: string },
  ): Promise<Record<string, any>[]>;
  findOne(cls: string, where: Record<string, unknown>): Promise<Record<string, any> | null>;
  read(cls: string, objectId: string): Promise<Record<string, any> | null>;
  create(cls: string, data: Record<string, any>): Promise<unknown>;
  updateIf(
    cls: string,
    objectId: string,
    conditions: Record<string, unknown>,
    data: Record<string, any>,
  ): Promise<unknown>;
}

interface Pending extends UsageSubject {
  metric: string;
  windowStart: number;
  amount: number;
}

/** `STRIPE_METER_EVENTS="api_requests=api_calls,bandwidth_bytes=bandwidth"` → `{ api_requests: "api_calls", … }`. */
export function parseMeterEvents(value: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (value ?? "").split(",")) {
    const [metric, event] = pair.split("=").map((s) => s.trim());
    if (metric && event) out[metric] = event;
  }
  return out;
}

/** The id of a window document: 24 hex characters, a MongoDB ObjectId, derived from what identifies it. */
export async function windowId(
  s: UsageSubject,
  metric: string,
  windowStart: number,
): Promise<string> {
  return (await sha256Hex(`usage\0${s.appId}\0${s.userId}\0${metric}\0${windowStart}`)).slice(
    0,
    24,
  );
}

/**
 * Builds the meter. `adapter` returns the payments adapter when billing is configured (`null` in development
 * without Stripe: usage is still counted, nothing is reported).
 */
export function createMeter(
  db: MeteringDb,
  adapter: () => BillingAdapter | null,
  options: MeteringOptions = {},
) {
  const cfg = {
    windowMs: 3_600_000,
    flushIntervalMs: 10_000,
    reportIntervalMs: 60_000,
    reportBatchSize: 100,
    maxReportAttempts: 5,
    meterEvents: {} as Record<string, string>,
    now: () => Date.now(),
  };
  let quotaPolicy: QuotaPolicy | null = null;
  let buffer = new Map<string, Pending>();
  // The window totals this process knows (read back after each write), by window key.
  const known = new Map<string, number>();
  let flushTimer: ReturnType<typeof setInterval> | null = null;
  let reportTimer: ReturnType<typeof setInterval> | null = null;
  let flushing: Promise<unknown> = Promise.resolve();
  let reporting: Promise<unknown> = Promise.resolve();

  const configure = (o: MeteringOptions) => {
    for (const [k, v] of Object.entries(o)) if (v !== undefined) (cfg as any)[k] = v;
  };
  configure(options);

  const windowOf = (t: number) => t - (t % cfg.windowMs);
  const keyOf = (s: UsageSubject, metric: string, windowStart: number) =>
    JSON.stringify([s.appId, s.userId, metric, windowStart]);

  /** Adds `p` to its window document: increment, or insert the first time (and increment if another won). */
  const addToWindow = async (p: Pending) => {
    const id = await windowId(p, p.metric, p.windowStart);
    const inc = { count: { __op: "Increment", amount: p.amount }, unreported: true };
    if (!(await db.updateIf(USAGE_CLASS, id, {}, inc))) {
      try {
        await db.create(USAGE_CLASS, {
          objectId: id,
          appId: p.appId,
          userId: p.userId,
          metric: p.metric,
          windowMs: cfg.windowMs,
          windowStartMs: p.windowStart,
          windowEndMs: p.windowStart + cfg.windowMs,
          windowStart: new Date(p.windowStart).toISOString(),
          count: p.amount,
          reported: 0,
          reportAttempts: 0,
          unreported: true,
        });
      } catch (e) {
        // Another replica inserted it first (duplicate key): add to its document.
        if (!(await db.updateIf(USAGE_CLASS, id, {}, inc))) throw e;
      }
    }
    const doc = await db.read(USAGE_CLASS, id);
    if (typeof doc?.count === "number") {
      known.set(keyOf(p, p.metric, p.windowStart), doc.count);
    }
  };

  const api = {
    /** The metering configuration (window, intervals, Stripe meters). */
    configure,

    /** Installs the quota policy (see QuotaPolicy); `null` removes it. */
    setQuotaPolicy: (policy: QuotaPolicy | null) => {
      quotaPolicy = policy;
    },

    /**
     * Counts `amount` of `metric` for the user (in the app of `context.appId`). Synchronous in effect: it only
     * adds to the buffer, which `flush` writes.
     */
    consumeQuota: (
      userId: string,
      metric: string,
      amount: number,
      context: { appId?: string } = {},
    ): Promise<void> => {
      if (!userId || !metric || !Number.isFinite(amount) || amount <= 0) return Promise.resolve();
      const subject = { appId: context.appId ?? "default", userId };
      const windowStart = windowOf(cfg.now());
      const key = keyOf(subject, metric, windowStart);
      const p = buffer.get(key);
      if (p) p.amount += amount;
      else buffer.set(key, { ...subject, metric, windowStart, amount });
      return Promise.resolve();
    },

    /**
     * Whether the user may use more of `metric` in the current window, by the quota policy. Usage is what MongoDB
     * had at this process's last write, plus what it has not written yet: across replicas it lags by up to one
     * flush interval. Without a policy, or without a limit for this metric, it is always allowed.
     */
    checkQuota: async (appId: string, userId: string, metric: string) => {
      const limit = quotaPolicy?.({ appId, userId, metric, windowMs: cfg.windowMs });
      if (limit === undefined || limit === null) return { allowed: true, used: 0 };
      const subject = { appId, userId };
      const windowStart = windowOf(cfg.now());
      const key = keyOf(subject, metric, windowStart);
      if (!known.has(key)) {
        const doc = await db.read(USAGE_CLASS, await windowId(subject, metric, windowStart));
        known.set(key, typeof doc?.count === "number" ? doc.count : 0);
      }
      const used = known.get(key)! + (buffer.get(key)?.amount ?? 0);
      return { allowed: used < limit, used, limit };
    },

    /** Writes the buffer to MongoDB. What fails to be written goes back to the buffer. Returns how many windows. */
    flush: (): Promise<number> => {
      const run = flushing.then(async () => {
        const pending = buffer;
        buffer = new Map();
        let written = 0;
        for (const [key, p] of pending) {
          try {
            await addToWindow(p);
            written++;
          } catch (e) {
            const again = buffer.get(key);
            if (again) again.amount += p.amount;
            else buffer.set(key, p);
            console.warn(`[billing] usage flush failed: ${(e as Error).message}`);
          }
        }
        // Old windows are not needed for quotas any more.
        const current = windowOf(cfg.now());
        for (const k of known.keys()) if (JSON.parse(k)[3] < current) known.delete(k);
        return written;
      });
      flushing = run.catch(() => {});
      return run;
    },

    /**
     * Reports one batch of closed windows to Stripe. Returns how many windows it reported. A network failure or a
     * Stripe 5xx stops the batch; the windows stay unreported and go in the next one.
     */
    report: (): Promise<number> => {
      const run = reporting.then(async () => {
        const stripe = adapter();
        if (!stripe) return 0;
        const now = cfg.now();
        const due = await db.find(
          USAGE_CLASS,
          { unreported: true, windowEndMs: { $lte: now } },
          { limit: cfg.reportBatchSize, order: "windowEndMs" },
        );
        let reported = 0;
        for (const w of due) {
          const prev = Number(w.reported ?? 0);
          const total = Number(w.count ?? 0);
          const mark = async (data: Record<string, unknown>) => {
            await db.updateIf(USAGE_CLASS, w.objectId, { reported: prev }, {
              reported: total,
              reportedAt: new Date(now).toISOString(),
              ...data,
            });
            // Clear the flag only if no increment came in meanwhile (the increment sets it again).
            await db.updateIf(USAGE_CLASS, w.objectId, { count: total, reported: total }, {
              unreported: false,
            });
          };
          const event = cfg.meterEvents[w.metric];
          if (total <= prev || !event) {
            await mark(event ? {} : { skipped: "no_meter" });
            continue;
          }
          if (now - Number(w.windowEndMs) > STRIPE_MAX_AGE_MS) {
            await mark({ skipped: "too_old" });
            continue;
          }
          const customer = await db.findOne("_BillingCustomer", { userId: w.userId });
          if (!customer?.stripeCustomerId) {
            await mark({ skipped: "no_customer" });
            continue;
          }
          try {
            await stripe.reportUsage(customer.stripeCustomerId, event, total - prev, {
              timestamp: Math.floor((Number(w.windowEndMs) - 1000) / 1000),
              identifier: `zenith_usage_${w.objectId}_${total}`,
            });
          } catch (e) {
            const rejected = e instanceof StripeError && e.httpStatus >= 400 &&
              e.httpStatus < 500 && e.httpStatus !== 409 && e.httpStatus !== 429;
            if (!rejected) throw e;
            const attempts = Number(w.reportAttempts ?? 0) + 1;
            if (attempts >= cfg.maxReportAttempts) {
              await mark({ skipped: "rejected", lastError: (e as Error).message });
            } else {
              await db.updateIf(USAGE_CLASS, w.objectId, { reported: prev }, {
                reportAttempts: attempts,
                lastError: (e as Error).message,
              });
            }
            continue;
          }
          await mark({});
          reported++;
        }
        return reported;
      });
      reporting = run.catch(() => {});
      return run;
    },

    /** Starts the flush and report loops (lifecycle.ts calls it once, with the database connected). */
    startBackground() {
      if (flushTimer !== null) return;
      flushTimer = setInterval(() => void api.flush().catch(() => {}), cfg.flushIntervalMs);
      reportTimer = setInterval(
        () =>
          void api.flush().then(() => api.report()).catch((e) =>
            console.warn(`[billing] usage report failed: ${(e as Error).message}`)
          ),
        cfg.reportIntervalMs,
      );
      Deno.unrefTimer(flushTimer);
      Deno.unrefTimer(reportTimer);
    },

    /** Stops the loops and writes what is still buffered. */
    async stopBackground() {
      if (flushTimer !== null) clearInterval(flushTimer);
      if (reportTimer !== null) clearInterval(reportTimer);
      flushTimer = reportTimer = null;
      await api.flush();
    },

    /** Usage not yet written to MongoDB (tests, diagnostics). */
    pending: () => [...buffer.values()].map((p) => ({ ...p })),
  };
  return api;
}

export type Meter = ReturnType<typeof createMeter>;
