/**
 * @module @zenith/security/rate-limit-store
 *
 * Where the request limits count: the per-IP limit of the pipeline (core/pipeline.ts) and the per-key limit of the
 * API keys (security/api-keys/middleware.ts). Both count hits in fixed windows (one counter per key and window).
 *
 * - `memory`: this process only. One replica, or development. With N replicas the real limit is N times the
 *   configured one.
 * - `mongo`: one document per key and window in a collection of the app's own database (`_RateLimit`), counted
 *   with an atomic `$inc` upsert and removed by a TTL index once its window is over. Every replica shares the count.
 *
 * Fail open: a limiter must not take the API down. When MongoDB errors or does not answer in time, the count goes
 * to this process's memory for that request and a warning is logged (at most once a minute) until it answers again.
 * While it is down the limit is per replica, as with `memory`.
 *
 * A fixed window lets up to twice the limit through around a window boundary. That is accepted: the limits are
 * there against abuse and brute force, not to meter.
 */
import type { Collection, Db } from "mongodb";

export type RateLimitStoreKind = "memory" | "mongo";

export interface RateLimitStore {
  readonly kind: RateLimitStoreKind;
  /** Counts one hit for `key` in the current window of `windowMs`, and returns the count after it. */
  hit(key: string, windowMs: number, now?: number): Promise<number>;
  /** The count of `key` in the current window, without counting. */
  peek(key: string, windowMs: number, now?: number): Promise<number>;
  /** Forgets every window of `key`. */
  reset(key: string): Promise<void>;
}

const windowStart = (now: number, windowMs: number) => now - (now % windowMs);

/** The count in this process's memory. */
export function memoryRateLimitStore(): RateLimitStore {
  const windows = new Map<string, { start: number; windowMs: number; n: number }>();
  let swept = 0;
  const sweep = (now: number) => {
    if (now - swept < 60_000) return;
    swept = now;
    for (const [k, w] of windows) if (w.start + w.windowMs <= now) windows.delete(k);
  };
  const slot = (key: string, windowMs: number) => `${key}|${windowMs}`;
  return {
    kind: "memory",
    hit(key, windowMs, now = Date.now()) {
      sweep(now);
      const start = windowStart(now, windowMs);
      const id = slot(key, windowMs);
      let w = windows.get(id);
      if (!w || w.start !== start) {
        w = { start, windowMs, n: 0 };
        windows.set(id, w);
      }
      w.n++;
      return Promise.resolve(w.n);
    },
    peek(key, windowMs, now = Date.now()) {
      const w = windows.get(slot(key, windowMs));
      return Promise.resolve(w && w.start === windowStart(now, windowMs) ? w.n : 0);
    },
    reset(key) {
      for (const id of windows.keys()) if (id.startsWith(`${key}|`)) windows.delete(id);
      return Promise.resolve();
    },
  };
}

interface Bucket {
  _id: string;
  /** The key, to reset all its windows. */
  k: string;
  n: number;
  /** When the TTL index removes the document: the end of its window, plus a minute of slack. */
  expiresAt: Date;
}

export interface MongoRateLimitStoreOptions {
  /** Collection of the app's database; `_RateLimit` by default. */
  collection?: string;
}

/** The count shared by every replica, in a collection of `db`. */
export function mongoRateLimitStore(
  db: Db,
  opts: MongoRateLimitStoreOptions = {},
): RateLimitStore {
  const col: Collection<Bucket> = db.collection<Bucket>(opts.collection ?? "_RateLimit");
  let indexed: Promise<unknown> | null = null;
  const ensureIndex = () =>
    indexed ??= col.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch((e) => {
      indexed = null;
      throw e;
    });
  const idOf = (key: string, windowMs: number, start: number) => `${key}|${windowMs}|${start}`;

  return {
    kind: "mongo",
    async hit(key, windowMs, now = Date.now()) {
      await ensureIndex();
      const start = windowStart(now, windowMs);
      const _id = idOf(key, windowMs, start);
      const inc = () =>
        col.findOneAndUpdate(
          { _id },
          {
            $inc: { n: 1 },
            $setOnInsert: { k: key, expiresAt: new Date(start + windowMs + 60_000) },
          },
          { upsert: true, returnDocument: "after" },
        );
      let doc: Bucket | null;
      try {
        doc = await inc();
      } catch (e) {
        // Two replicas inserting the same window at once: one upsert loses with a duplicate key; the
        // document exists now, so the retry increments it.
        if ((e as { code?: number })?.code !== 11000) throw e;
        doc = await inc();
      }
      return doc?.n ?? 1;
    },
    async peek(key, windowMs, now = Date.now()) {
      const doc = await col.findOne({ _id: idOf(key, windowMs, windowStart(now, windowMs)) });
      return doc?.n ?? 0;
    },
    async reset(key) {
      await col.deleteMany({ k: key });
    },
  };
}

export interface FallbackOptions {
  /** How long to wait for the primary store before counting in memory; 1 s by default. */
  timeoutMs?: number;
  log?: (message: string) => void;
}

/**
 * `primary`, or `fallback` (memory) for each call the primary fails or does not answer within `timeoutMs`.
 * Fail open: the request is counted, never refused, because the store is down.
 */
export function withMemoryFallback(
  primary: RateLimitStore,
  fallback: RateLimitStore = memoryRateLimitStore(),
  opts: FallbackOptions = {},
): RateLimitStore {
  const timeoutMs = opts.timeoutMs ?? 1_000;
  const log = opts.log ?? ((m: string) => console.warn(m));
  let warnedAt = 0;
  const run = async <T>(op: (s: RateLimitStore) => Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        op(primary),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`no answer in ${timeoutMs} ms`)),
            timeoutMs,
          );
        }),
      ]);
    } catch (e) {
      const now = Date.now();
      if (now - warnedAt >= 60_000) {
        warnedAt = now;
        log(
          `[RateLimit] the ${primary.kind} store failed (${
            (e as Error)?.message ?? e
          }): counting in this process's memory until it answers again.`,
        );
      }
      return await op(fallback);
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    kind: primary.kind,
    hit: (key, windowMs, now) => run((s) => s.hit(key, windowMs, now)),
    peek: (key, windowMs, now) => run((s) => s.peek(key, windowMs, now)),
    reset: (key) => run((s) => s.reset(key)),
  };
}

/**
 * The store to use: `ZENITH_RATE_LIMIT_STORE`, else `rateLimit.store`, else `mongo` in production mode and
 * `memory` otherwise.
 */
export function rateLimitStoreKind(
  configured: string | undefined,
  production: boolean,
  fromEnv: string | undefined = Deno.env.get("ZENITH_RATE_LIMIT_STORE"),
): RateLimitStoreKind {
  const kind = fromEnv || configured || (production ? "mongo" : "memory");
  if (kind !== "memory" && kind !== "mongo") {
    throw new Error(`The rate limit store must be "memory" or "mongo", not "${kind}".`);
  }
  return kind;
}

/** Requests a minute from one address when nothing says otherwise. */
export const DEFAULT_REQUESTS_PER_MINUTE = 100;

/** The per-address limit: `ZENITH_RATE_LIMIT_PER_MINUTE`, else `rateLimit.requestsPerMinute`, else 100. */
export function requestsPerMinute(
  configured: number | undefined,
  fromEnv: string | undefined = Deno.env.get("ZENITH_RATE_LIMIT_PER_MINUTE"),
): number {
  const n = fromEnv ? Number(fromEnv) : configured ?? DEFAULT_REQUESTS_PER_MINUTE;
  if (!Number.isInteger(n) || n < 1 || n > 1_000_000) {
    throw new Error(
      `rateLimit.requestsPerMinute must be an integer from 1 to 1000000, not "${fromEnv || n}".`,
    );
  }
  return n;
}
