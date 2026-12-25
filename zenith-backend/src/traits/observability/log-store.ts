/**
 * @module @zenith/traits/observability/log-store
 *
 * The log in the app's database (`logs.store` in the config), so it survives a restart and `/scriptlog` answers for
 * every replica. Entries go in small batches to `_ServerLog`, whose TTL index removes them after `ttlDays`.
 *
 * Logging never waits for the database, and a database that is down costs a bounded queue: past {@link MAX_QUEUE}
 * entries the oldest are left out, and one entry says how many.
 */
import type { LogEntry, LogLevel, LogQuery } from "./log-buffer.ts";
import { LOG_LEVELS } from "./log-buffer.ts";

/** The class of the stored log: only the server reads it, through `/scriptlog` and `/zen/logs`. */
export const LOG_CLASS = "_ServerLog";
/** Entries waiting to be written. */
export const MAX_QUEUE = 5_000;
const BATCH = 100;
const FLUSH_MS = 1_000;

// deno-lint-ignore no-explicit-any
type Db = any;
type Doc = Record<string, unknown>;

const date = (d: Date | string) => ({ __type: "Date", iso: new Date(d).toISOString() });
const isoOf = (v: unknown): string =>
  new Date(v instanceof Date ? v : (v as { iso?: string })?.iso ?? String(v)).toISOString();

export class LogStore {
  readonly #db: Db;
  readonly #ttlDays: number;
  readonly #level: number;
  readonly #host = crypto.randomUUID().slice(0, 8);
  #queue: LogEntry[] = [];
  #dropped = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #flushing: Promise<void> = Promise.resolve();
  #failing = false;

  constructor(db: Db, options: { ttlDays: number; level: LogLevel }) {
    if (!db?.supports("createIndex")) {
      throw new Error("logs.store needs a database with TTL indexes (MongoDB).");
    }
    this.#db = db;
    this.#ttlDays = options.ttlDays;
    this.#level = LOG_LEVELS.indexOf(options.level);
  }

  /** Creates the TTL index and starts writing. A changed `ttlDays` replaces the index. */
  async start(): Promise<void> {
    const spec = { at: 1 as const };
    const options = { name: "at_ttl", expireAfterSeconds: this.#ttlDays * 86_400 };
    try {
      await this.#db.createIndex(LOG_CLASS, spec, options);
    } catch (e) {
      // 85 and 86: the index is there with another expiry.
      if (![85, 86].includes((e as { code?: number }).code ?? 0)) throw e;
      await this.#db.dropIndex(LOG_CLASS, options.name);
      await this.#db.createIndex(LOG_CLASS, spec, options);
    }
    this.#timer = setInterval(() => void this.flush(), FLUSH_MS);
    Deno.unrefTimer(this.#timer as unknown as number);
  }

  /** Writes what is left and stops. */
  async stop(): Promise<void> {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.flush();
  }

  add(entry: LogEntry): void {
    if (LOG_LEVELS.indexOf(entry.level) < this.#level) return;
    this.#queue.push(entry);
    if (this.#queue.length > MAX_QUEUE) {
      this.#queue.shift();
      this.#dropped++;
    }
    if (this.#queue.length === BATCH) void this.flush();
  }

  /** Writes the queue; calls run one after another. A failure keeps the entries for the next one. */
  flush(): Promise<void> {
    return this.#flushing = this.#flushing.then(async () => {
      while (this.#queue.length) {
        const batch = this.#queue.splice(0, BATCH);
        const done = await Promise.allSettled(
          batch.map((e) => this.#db.create(LOG_CLASS, this.#row(e))),
        );
        const left = batch.filter((_, i) => done[i].status === "rejected");
        if (left.length) {
          this.#queue.unshift(...left);
          // Said once per outage, and to the console only: this very store cannot keep it.
          if (!this.#failing) {
            console.error(`[logs] ${left.length} entries could not be stored yet.`);
          }
          this.#failing = true;
          return;
        }
        this.#failing = false;
      }
      if (this.#dropped) {
        const n = this.#dropped;
        this.#dropped = 0;
        this.add({
          seq: 0,
          timestamp: new Date().toISOString(),
          level: "warn",
          message:
            `[logs] ${n} entries were left out: they came faster than the database took them.`,
        });
      }
    });
  }

  #row(e: LogEntry): Doc {
    return {
      at: date(e.timestamp),
      seq: e.seq,
      level: e.level,
      severity: LOG_LEVELS.indexOf(e.level),
      message: e.message,
      host: this.#host,
      ...(e.service ? { service: e.service } : {}),
      // As text: an argument may have keys a database refuses.
      ...(e.args ? { args: JSON.stringify(e.args) } : {}),
    };
  }

  /** What a query asks of the database. */
  #where(q: LogQuery): Doc {
    const at = {
      ...(q.since ? { $gte: date(q.since) } : {}),
      ...(q.until ? { $lte: date(q.until) } : {}),
    };
    const has = q.search &&
      { $regex: q.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    return {
      ...(Object.keys(at).length ? { at } : {}),
      ...(q.level ? { severity: { $gte: LOG_LEVELS.indexOf(q.level) } } : {}),
      ...(q.service ? { service: q.service } : {}),
      ...(has ? { $or: [{ message: has }, { args: has }] } : {}),
    };
  }

  /** How many entries of every replica match, whatever the page. */
  async count(q: LogQuery): Promise<number> {
    return await this.#db.count(LOG_CLASS, this.#where(q));
  }

  /** The matching entries of every replica, newest or oldest first. */
  async query(q: LogQuery): Promise<LogEntry[]> {
    await this.flush();
    const rows: Doc[] = await this.#db.find(LOG_CLASS, this.#where(q), {
      limit: q.limit ?? 100,
      ...(q.skip ? { skip: q.skip } : {}),
      order: q.order === "asc" ? "at,seq" : "-at,-seq",
    });
    return rows.map((r) => ({
      seq: Number(r.seq),
      timestamp: isoOf(r.at),
      level: r.level as LogLevel,
      message: String(r.message),
      host: String(r.host),
      ...(r.service ? { service: String(r.service) } : {}),
      ...(r.args ? { args: JSON.parse(String(r.args)) } : {}),
    }));
  }
}
