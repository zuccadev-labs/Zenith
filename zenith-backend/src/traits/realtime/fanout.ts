/**
 * @module @zenith/traits/realtime/fanout
 *
 * LiveQuery across replicas. Each replica delivers its own writes to its own sockets at once
 * ({@link LiveQueryServer.publish}); the fan-out carries them to the other replicas, which deliver them to theirs.
 *
 * - `local`: nothing leaves the process. One replica, or development.
 * - `mongo`: every write is appended to a capped collection (`_LiveQueryEvent`) of the app's own database, and each
 *   replica tails it with a tailable, await-data cursor. No extra infrastructure: the database every replica
 *   already shares is the bus. A capped collection keeps insertion order and drops the oldest entries itself, so
 *   it never grows past its size. Entries carry whole objects (personal data included), so each replica also
 *   deletes the ones older than `ttlMs` (10 minutes by default). MongoDB has no TTL index on a capped collection:
 *   the pruning runs here, every `pruneEveryMs`.
 *
 * Delivery is at most once per replica: an event a replica misses (the collection wrapped around while its cursor
 * was down) is not replayed, as with Parse Server over Redis pub/sub. A replica skips the entries it wrote itself.
 * On a reconnect the cursor resumes a few seconds before the last entry it saw and drops the ones it already
 * handled, so replica clocks have to agree within that window (NTP).
 */
import type { Collection, Db, ObjectId } from "mongodb";
import type { LiveQueryOp } from "./livequery.ts";

type Doc = Record<string, unknown>;

export interface LiveQueryEvent {
  op: LiveQueryOp;
  className: string;
  object: Doc;
  original?: Doc;
}

export interface LiveQueryFanout {
  readonly kind: "local" | "mongo";
  /** Deletes the expired entries now (mongo); also runs on its own every `pruneEveryMs` while started. */
  prune?(): Promise<void>;
  /** Hands a write made on this replica to the others. */
  publish(event: LiveQueryEvent): Promise<void>;
  /** Starts receiving the writes of the other replicas. */
  start(onRemote: (event: LiveQueryEvent) => Promise<void> | void): Promise<void>;
  stop(): Promise<void>;
}

export const localFanout = (): LiveQueryFanout => ({
  kind: "local",
  publish: () => Promise.resolve(),
  start: () => Promise.resolve(),
  stop: () => Promise.resolve(),
});

/**
 * A fan-out whose events are transformed on their way out and back (`encode` before they are stored, `decode` when
 * another replica reads them): the fieldEncryption piece seals the sensitive fields of the objects they carry.
 */
export function codecFanout(
  inner: LiveQueryFanout,
  codec: {
    encode: (e: LiveQueryEvent) => Promise<LiveQueryEvent>;
    decode: (e: LiveQueryEvent) => Promise<LiveQueryEvent>;
  },
): LiveQueryFanout {
  return {
    kind: inner.kind,
    ...(inner.prune ? { prune: () => inner.prune!() } : {}),
    publish: async (event) => await inner.publish(await codec.encode(event)),
    start: (onRemote) => inner.start(async (event) => await onRemote(await codec.decode(event))),
    stop: () => inner.stop(),
  };
}

export interface MongoFanoutOptions {
  /** Capped collection that carries the events. */
  collection?: string;
  /** Its size in bytes; MongoDB drops the oldest entries past it. */
  sizeBytes?: number;
  /** How far back a reconnecting cursor looks, to absorb clock skew between replicas. */
  resumeWindowMs?: number;
  /** Wait between reconnect attempts after the cursor dies. */
  retryMs?: number;
  /** This replica's id; random by default. */
  replicaId?: string;
  /** How long an entry is kept, in ms (10 minutes by default); older entries are deleted. */
  ttlMs?: number;
  /** How often this replica deletes the expired entries, in ms (a minute, or half of `ttlMs` if shorter). */
  pruneEveryMs?: number;
  log?: (message: string, error?: unknown) => void;
}

const OPS = new Set<LiveQueryOp>(["create", "update", "delete"]);
/** How long a `_LiveQueryEvent` entry is kept by default: 10 minutes. */
export const LIVEQUERY_EVENT_TTL_MS = 10 * 60_000;

/** `liveQuery.eventTtlSeconds` in ms: 10 minutes when unset; less than 30 s, or not a number, throws. */
export function liveQueryEventTtlMs(seconds?: number): number {
  if (seconds === undefined) return LIVEQUERY_EVENT_TTL_MS;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 30) {
    throw new Error(
      `liveQuery.eventTtlSeconds must be a number of seconds, at least 30, not ${seconds}.`,
    );
  }
  return Math.round(seconds * 1000);
}
const SEEN_MAX = 2048;

interface Entry {
  _id?: ObjectId;
  /** replica */
  r: string;
  op: LiveQueryOp | "init";
  c?: string;
  o?: Doc;
  p?: Doc;
  t: Date;
}

/** The fan-out over a capped collection of `db`. */
export function mongoFanout(db: Db, opts: MongoFanoutOptions = {}): LiveQueryFanout {
  const name = opts.collection ?? "_LiveQueryEvent";
  const sizeBytes = opts.sizeBytes ?? 64 * 1024 * 1024;
  const resumeWindowMs = opts.resumeWindowMs ?? 5_000;
  const retryMs = opts.retryMs ?? 500;
  const replicaId = opts.replicaId ?? crypto.randomUUID();
  const ttlMs = opts.ttlMs ?? LIVEQUERY_EVENT_TTL_MS;
  const pruneEveryMs = opts.pruneEveryMs ?? Math.min(60_000, Math.max(1, Math.floor(ttlMs / 2)));
  const log = opts.log ??
    ((m: string, e?: unknown) => console.error(`[LiveQuery fan-out] ${m}`, e ?? ""));

  let col: Collection<Entry> | undefined;
  let running = false;
  let loop: Promise<void> | undefined;
  let closeCursor: (() => Promise<void>) | undefined;
  let wake: (() => void) | undefined;
  let pruneTimer: ReturnType<typeof setInterval> | undefined;

  // Entries already handled, by id: a resumed cursor reads part of the window again.
  const seen = new Set<string>();
  const markSeen = (id: unknown) => {
    seen.add(String(id));
    if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value!);
  };

  const ensure = async (): Promise<Collection<Entry>> => {
    if (col) return col;
    const existing = await db.listCollections({ name }, { nameOnly: false }).toArray();
    if (existing.length === 0) {
      try {
        await db.createCollection(name, { capped: true, size: sizeBytes });
      } catch (e) {
        // Another replica created it first.
        if ((e as { code?: number }).code !== 48) throw e;
      }
    } else if (!(existing[0] as { options?: { capped?: boolean } }).options?.capped) {
      throw new Error(`${name} exists and is not a capped collection; LiveQuery cannot tail it.`);
    }
    const c = db.collection<Entry>(name);
    // Serves the pruning (deleteMany by `t`); the tailing cursor reads in natural order.
    await c.createIndex({ t: 1 }, { name: "t_1" });
    // A tailable cursor over an empty result dies at once: keep at least one entry.
    if (!(await c.findOne({}))) await c.insertOne({ r: replicaId, op: "init", t: new Date() });
    col = c;
    return col;
  };

  /**
   * Deletes the entries older than `ttlMs`. The newest entry is where the replicas' cursors stand, and deleting it
   * would kill them: when it has expired, a fresh `init` entry goes in first and the old ones go on the next round,
   * once the cursors have moved past it. So an entry lives at most `ttlMs` plus two rounds.
   */
  const prune = async () => {
    const c = await ensure();
    const cutoff = new Date(Date.now() - ttlMs);
    const [last] = await c.find({}, { sort: { $natural: -1 }, limit: 1 }).toArray();
    if (!last || last.t < cutoff) {
      await c.insertOne({ r: replicaId, op: "init", t: new Date() });
      return;
    }
    await c.deleteMany({ t: { $lt: cutoff } });
  };

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const id = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(id);
        resolve();
      };
    });

  /** Where a first open reads from: the newest entry, which is marked handled. */
  const position = async (): Promise<Date> => {
    const c = await ensure();
    const [last] = await c.find({}, { sort: { $natural: -1 }, limit: 1 }).toArray();
    if (last) markSeen(last._id);
    return last?.t ?? new Date();
  };

  const tail = async (
    onRemote: (event: LiveQueryEvent) => Promise<void> | void,
    since: Date,
  ) => {
    while (running) {
      try {
        const c = await ensure();
        const cursor = c.find(
          { t: { $gte: new Date(since.getTime() - (seen.size ? resumeWindowMs : 0)) } },
          { tailable: true, awaitData: true, maxAwaitTimeMS: 1_000, batchSize: 100 },
        );
        closeCursor = () => cursor.close();
        for await (const e of cursor) {
          if (!running) break;
          const id = String(e._id);
          if (seen.has(id)) continue;
          markSeen(id);
          if (e.t > since) since = e.t;
          if (e.r === replicaId || !OPS.has(e.op as LiveQueryOp) || !e.c || !e.o) continue;
          try {
            await onRemote({ op: e.op as LiveQueryOp, className: e.c, object: e.o, original: e.p });
          } catch (err) {
            log("delivering a remote event failed", err);
          }
        }
      } catch (err) {
        if (running) log("cursor lost; reconnecting", err);
      } finally {
        closeCursor = undefined;
      }
      if (running) await sleep(retryMs);
    }
  };

  return {
    kind: "mongo",
    prune,
    async publish(event) {
      const c = await ensure();
      const entry: Entry = {
        r: replicaId,
        op: event.op,
        c: event.className,
        o: event.object,
        t: new Date(),
      };
      if (event.original) entry.p = event.original;
      await c.insertOne(entry);
    },
    async start(onRemote) {
      if (running) return;
      // Before returning: what another replica writes from here on is received.
      const since = await position();
      running = true;
      loop = tail(onRemote, since);
      pruneTimer = setInterval(() => {
        prune().catch((e) => log("deleting expired entries failed", e));
      }, pruneEveryMs);
    },
    async stop() {
      running = false;
      if (pruneTimer !== undefined) clearInterval(pruneTimer);
      pruneTimer = undefined;
      wake?.();
      await closeCursor?.().catch(() => {});
      await loop;
      loop = undefined;
    },
  };
}
