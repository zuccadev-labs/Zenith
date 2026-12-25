/**
 * @module @zenith/core/durable-worker
 *
 * Work that survives a restart, on top of the outbox (core/outbox.ts): each record of a class is a piece of work,
 * and one replica at a time advances it. While it does, it renews its lease, and `lease.save` keeps the progress, so
 * the replica that takes over from a dead one goes on from there. Workflows and scheduled pushes run on it.
 *
 * At least once: what happened after the last `save` may happen again.
 */
import { claimDue, type OutboxRecord } from "./outbox.ts";

/** The record changed hands (or was deleted) while it was being worked on. */
export class LostLeaseError extends Error {}

/** The record being worked on, while it is ours. */
export interface Lease<T> {
  /** Keeps the progress. Throws {@link LostLeaseError} when the record is no longer ours: stop there. */
  save(patch: Partial<T>): Promise<void>;
  /** The process is shutting down: long work saves where it is and leaves the rest to another replica. */
  readonly stopping: boolean;
}

export interface DurableWorkerOptions<T extends OutboxRecord> {
  // deno-lint-ignore no-explicit-any
  db: any;
  /** The class whose records are the work. */
  cls: string;
  /** Names the piece in the log. */
  name: string;
  /** The `status` of a record with work to do. */
  statuses?: readonly string[];
  /** False while the piece is switched off: nothing is claimed. */
  enabled?: () => boolean;
  /**
   * One attempt (`record.attempts` counts it). What it returns is written with the lease released: another `status`
   * when it is over, or a new `nextAttemptAt`. If it throws, the record is taken again when its lease ends.
   */
  run: (record: T, lease: Lease<T>) => Promise<Partial<T>>;
  leaseMs?: number;
  pollMs?: number;
  concurrency?: number;
}

export function durableWorker<T extends OutboxRecord>(o: DurableWorkerOptions<T>) {
  const leaseMs = o.leaseMs ?? 60_000;
  const concurrency = o.concurrency ?? 5;
  const iso = (ms: number) => new Date(ms).toISOString();
  const active = new Set<Promise<void>>();
  let stopping = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  async function work(record: T): Promise<void> {
    let lease = record.leaseUntil ?? null;
    // One write at a time: two that expect the same lease would take the second for a lost record.
    let queue: Promise<unknown> = Promise.resolve();
    const write = (patch: Partial<T>, until: string | null): Promise<void> => {
      const next = queue.then(async () => {
        const won = await o.db.updateIf(o.cls, record.objectId, { leaseUntil: lease }, {
          ...patch,
          leaseUntil: until,
        });
        if (!won) throw new LostLeaseError(`${o.cls} ${record.objectId} changed hands`);
        lease = until;
      });
      queue = next.catch(() => {});
      return next;
    };
    const save = (patch: Partial<T>) => write(patch, iso(Date.now() + leaseMs));
    const heartbeat = setInterval(() => void save({}).catch(() => {}), leaseMs / 3);
    try {
      // Counted before running: work that brings the process down does not come back for ever.
      const attempts = (record.attempts ?? 0) + 1;
      await save({ attempts } as Partial<T>);
      const outcome = await o.run({ ...record, attempts }, {
        save,
        get stopping() {
          return stopping;
        },
      });
      clearInterval(heartbeat);
      await write(outcome, null);
    } catch (e) {
      if (!(e instanceof LostLeaseError)) {
        console.warn(`[${o.name}] ${o.cls} ${record.objectId}: ${(e as Error)?.message ?? e}`);
      }
    } finally {
      clearInterval(heartbeat);
    }
  }

  /** Claims what is due and starts it, without waiting for it to end. */
  const claim = async (where?: Record<string, unknown>): Promise<Promise<void>[]> => {
    const room = where ? 1 : concurrency - active.size;
    if (stopping || room <= 0 || o.enabled?.() === false) return [];
    const records = await claimDue<T>(o.db, o.cls, {
      now: Date.now(),
      limit: room,
      leaseMs,
      where,
      statuses: o.statuses,
    });
    return records.map((r) => {
      const p: Promise<void> = work(r).finally(() => active.delete(p));
      active.add(p);
      return p;
    });
  };

  /** Takes what is due and resolves when it has been worked on; how many. `where` narrows it (one record by id). */
  const processDue = async (where?: Record<string, unknown>): Promise<number> => {
    const started = await claim(where);
    await Promise.all(started);
    return started.length;
  };

  return {
    processDue,
    start() {
      if (timer !== null) return;
      stopping = false;
      let claiming = false;
      // Long work does not hold back the rest: a round only waits for the claims of the one before.
      timer = setInterval(async () => {
        if (claiming) return;
        claiming = true;
        try {
          await claim();
        } catch (e) {
          console.warn(`[${o.name}] ${(e as Error).message}`);
        } finally {
          claiming = false;
        }
      }, o.pollMs ?? 1000);
      Deno.unrefTimer(timer);
    },
    /** Takes no more work and waits for what is in progress; what does not finish in time is another replica's. */
    async stop() {
      stopping = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
      await Promise.all(active);
    },
  };
}
