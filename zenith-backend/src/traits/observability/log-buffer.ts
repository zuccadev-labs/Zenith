/**
 * @module @zenith/traits/observability/log-buffer
 *
 * The last entries the engine's structured logger wrote, kept in memory for `GET /zen/logs` and
 * `GET /zen/logs/stream` (`zen logs`). Bounded: the oldest entry leaves when a new one arrives over
 * the capacity. One buffer per process; it is not shared between replicas and is lost on restart, so
 * a log platform (Loki, the cluster's collector) stays the place to keep logs.
 */

/** Log levels, from least to most severe. */
export const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = typeof LOG_LEVELS[number];

/** One entry, as `zen logs` prints it. */
export interface LogEntry {
  /** Increasing per buffer: a client that reconnects can ask for what came after the last one it saw. */
  seq: number;
  timestamp: string;
  level: LogLevel;
  message: string;
  /** The `service` binding of a child logger, when there is one. */
  service?: string;
  /** Extra arguments of the call, as JSON-safe values. */
  args?: unknown[];
}

/** Filters of a query. `level` is the minimum level: `warn` returns warn and error. */
export interface LogQuery {
  level?: LogLevel;
  service?: string;
  /** Only entries at or after this instant. */
  since?: Date;
  /** Only entries with a greater `seq`. */
  afterSeq?: number;
  /** The last N matching entries (default 100). */
  limit?: number;
}

/** Default and maximum capacity. */
export const LOG_BUFFER_CAPACITY = 1000;

function severity(level: LogLevel): number {
  return LOG_LEVELS.indexOf(level);
}

/** Whether `value` is a level name. */
export function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === "string" && (LOG_LEVELS as readonly string[]).includes(value);
}

function jsonSafe(value: unknown): unknown {
  if (value instanceof Error) return { name: value.name, message: value.message };
  try {
    return JSON.parse(JSON.stringify(value) ?? "null");
  } catch {
    return String(value);
  }
}

/** A bounded ring of log entries with live subscribers. */
export class LogBuffer {
  readonly #capacity: number;
  readonly #entries: LogEntry[] = [];
  readonly #listeners = new Set<(entry: LogEntry) => void>();
  #seq = 0;

  constructor(capacity = LOG_BUFFER_CAPACITY) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error("capacity: a positive integer");
    }
    this.#capacity = capacity;
  }

  /** Records an entry and hands it to the live subscribers. */
  push(level: LogLevel, message: unknown, args: unknown[] = [], service?: string): LogEntry {
    const entry: LogEntry = {
      seq: ++this.#seq,
      timestamp: new Date().toISOString(),
      level,
      message: typeof message === "string" ? message : JSON.stringify(jsonSafe(message)),
      ...(service ? { service } : {}),
      ...(args.length ? { args: args.map(jsonSafe) } : {}),
    };
    this.#entries.push(entry);
    if (this.#entries.length > this.#capacity) this.#entries.shift();
    for (const listener of this.#listeners) {
      try {
        listener(entry);
      } catch {
        // A subscriber that fails (a closed stream) does not stop logging.
      }
    }
    return entry;
  }

  /** Whether `entry` passes the filters of `q` (ignoring `limit`). */
  matches(entry: LogEntry, q: LogQuery): boolean {
    if (q.level && severity(entry.level) < severity(q.level)) return false;
    if (q.service && entry.service !== q.service) return false;
    if (q.since && Date.parse(entry.timestamp) < q.since.getTime()) return false;
    if (q.afterSeq !== undefined && entry.seq <= q.afterSeq) return false;
    return true;
  }

  /** The last `limit` matching entries, oldest first. */
  query(q: LogQuery = {}): LogEntry[] {
    const limit = Math.min(Math.max(q.limit ?? 100, 1), this.#capacity);
    const out = this.#entries.filter((e) => this.matches(e, q));
    return out.slice(-limit);
  }

  /** Calls `listener` with every new entry until the returned function is called. */
  subscribe(listener: (entry: LogEntry) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** How many live subscribers there are (tests and metrics). */
  get subscribers(): number {
    return this.#listeners.size;
  }
}

/**
 * Reads the filters of a `/zen/logs` request. Returns an error message for a bad value instead of
 * silently ignoring it.
 */
export function parseLogQuery(url: URL): LogQuery | string {
  const p = url.searchParams;
  const q: LogQuery = {};
  const level = p.get("level");
  if (level !== null) {
    const l = level.toLowerCase();
    if (!isLogLevel(l)) return `level: one of ${LOG_LEVELS.join(", ")}`;
    q.level = l;
  }
  const service = p.get("service");
  if (service) q.service = service;
  const since = p.get("since");
  if (since !== null) {
    const t = Date.parse(since);
    if (Number.isNaN(t)) return "since: an ISO 8601 date";
    q.since = new Date(t);
  }
  const limit = p.get("limit");
  if (limit !== null) {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > LOG_BUFFER_CAPACITY) {
      return `limit: an integer from 1 to ${LOG_BUFFER_CAPACITY}`;
    }
    q.limit = n;
  }
  return q;
}

const SSE_HEARTBEAT_MS = 15_000;

/**
 * `text/event-stream` of the buffer: first the matching backlog (`limit`, 100 by default), then
 * every new matching entry. A comment every 15 s keeps proxies from closing an idle stream. The
 * subscription ends when the client goes away or `signal` aborts.
 */
export function logStream(buffer: LogBuffer, q: LogQuery, signal?: AbortSignal): Response {
  const encoder = new TextEncoder();
  let unsubscribe = () => {};
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    unsubscribe();
    unsubscribe = () => {};
    if (heartbeat !== undefined) clearInterval(heartbeat);
    heartbeat = undefined;
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (entry: LogEntry) => {
        try {
          controller.enqueue(
            encoder.encode(`id: ${entry.seq}\ndata: ${JSON.stringify(entry)}\n\n`),
          );
        } catch {
          stop();
        }
      };
      for (const entry of buffer.query(q)) send(entry);
      const live: LogQuery = { ...q, since: undefined, limit: undefined };
      unsubscribe = buffer.subscribe((entry) => {
        if (buffer.matches(entry, live)) send(entry);
      });
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": keep-alive\n\n"));
        } catch {
          stop();
        }
      }, SSE_HEARTBEAT_MS);
      signal?.addEventListener("abort", () => {
        stop();
        try {
          controller.close();
        } catch { /* already closed */ }
      }, { once: true });
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "private, no-store, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
