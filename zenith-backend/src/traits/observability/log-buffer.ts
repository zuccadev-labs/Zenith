/**
 * @module @zenith/traits/observability/log-buffer
 *
 * The last entries of the log (the engine's logger and what Cloud Code writes to the console), kept in memory for
 * `GET /scriptlog`, `GET /zen/logs` and `GET /zen/logs/stream` (`zen logs`). Bounded: the oldest entry leaves when a
 * new one arrives over the capacity. One buffer per process, lost on restart; with `logs.store` the database keeps the
 * entries of every replica (log-store.ts).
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
  /** The process that wrote it, when the log is stored: one id per start of a replica. */
  host?: string;
}

/** Filters of a query. `level` is the minimum level: `warn` returns warn and error. */
export interface LogQuery {
  level?: LogLevel;
  service?: string;
  /** Only entries at or after this instant. */
  since?: Date;
  /** Only entries at or before this instant. */
  until?: Date;
  /** Only entries whose message or arguments contain this text (case ignored). */
  search?: string;
  /** Newest first (`desc`) or oldest first (`asc`). */
  order?: "asc" | "desc";
  /** Only entries with a greater `seq`. */
  afterSeq?: number;
  /** The last N matching entries (default 100). */
  limit?: number;
  /** With `order`, how many of them go before the page. */
  skip?: number;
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
    if (q.until && Date.parse(entry.timestamp) > q.until.getTime()) return false;
    if (q.search) {
      const text = `${entry.message}\n${entry.args ? JSON.stringify(entry.args) : ""}`;
      if (!text.toLowerCase().includes(q.search.toLowerCase())) return false;
    }
    if (q.afterSeq !== undefined && entry.seq <= q.afterSeq) return false;
    return true;
  }

  /**
   * `limit` matching entries: the newest ones, oldest first; with `order: "desc"` newest first, and with `"asc"` the
   * oldest ones.
   */
  query(q: LogQuery = {}): LogEntry[] {
    const limit = Math.min(Math.max(q.limit ?? 100, 1), this.#capacity);
    const out = this.#entries.filter((e) => this.matches(e, q));
    if (!q.order) return out.slice(-limit);
    if (q.order === "desc") out.reverse();
    const skip = q.skip ?? 0;
    return out.slice(skip, skip + limit);
  }

  /** How many entries match, whatever the page. */
  count(q: LogQuery = {}): number {
    return this.#entries.filter((e) => this.matches(e, q)).length;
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
  for (const name of ["since", "until"] as const) {
    const v = p.get(name);
    if (v === null) continue;
    const t = Date.parse(v);
    if (Number.isNaN(t)) return `${name}: an ISO 8601 date`;
    q[name] = new Date(t);
  }
  const search = p.get("search");
  if (search) {
    if (search.length > 200) return "search: at most 200 characters";
    q.search = search;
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

/**
 * Reads the query of Parse's `GET /scriptlog`: `level` (`info` by default), `from`, `until`, `size` or `n`, and `order`
 * (`desc` by default); `search` is Zenith's.
 */
export function parseScriptLogQuery(url: URL): LogQuery | string {
  const p = url.searchParams;
  const order = p.get("order")?.toLowerCase() || "desc";
  if (order !== "asc" && order !== "desc") return "order: asc or desc";
  const as = new URL("http://log/");
  as.searchParams.set("level", p.get("level") || "info");
  as.searchParams.set("limit", p.get("n") || p.get("size") || "100");
  const named = { from: "since", until: "until", search: "search" };
  for (const [theirs, ours] of Object.entries(named)) {
    const v = p.get(theirs);
    if (v) as.searchParams.set(ours, v);
  }
  const q = parseLogQuery(as);
  if (typeof q !== "string") return { ...q, order };
  return q.replace(/^since/, "from").replace(/^limit/, "size");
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
