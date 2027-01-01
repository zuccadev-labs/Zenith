/**
 * @module @zenith/core/durable-worker
 *
 * Work that survives a restart, on top of the outbox (core/outbox.ts): each record of a class is a piece of work,
 * and one replica at a time advances it. While it does, it renews its lease, and `lease.save` keeps the progress, so
 * the replica that takes over from a dead one goes on from there. Workflows, pushes, jobs and webhooks run on it.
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
  /** What this instance can work on now, as a filter of the database; null for nothing. */
  where?: () => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
  /** Order between what is due, as in `db.find`. By default, what was due first. */
  order?: string;
  /**
   * One attempt (`record.attempts` counts it). What it returns is written with the lease released: another `status`
   * when it is over, or a new `nextAttemptAt`. If it throws, the record is taken again when its lease ends.
   */
  run: (record: T, lease: Lease<T>) => Promise<Partial<T>>;
  /** What to write when `run` throws, or when what it returned cannot be stored, instead of waiting for the lease. */
  failed?: (record: T, error: unknown) => Partial<T>;
  now?: () => number;
  leaseMs?: number;
  pollMs?: number;
  concurrency?: number;
}

export function durableWorker<T extends OutboxRecord>(o: DurableWorkerOptions<T>) {
  const leaseMs = o.leaseMs ?? 60_000;
  const concurrency = o.concurrency ?? 5;
  const now = o.now ?? Date.now;
  const iso = (ms: number) => new Date(ms).toISOString();
  const active = new Set<Promise<T | null>>();
  let claiming: Promise<unknown> | null = null;
  let stopping = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  /** The record as it was left, or null when it is no longer ours or could not be written. */
  async function work(record: T): Promise<T | null> {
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
    const save = (patch: Partial<T>) => write(patch, iso(now() + leaseMs));
    const heartbeat = setInterval(() => void save({}).catch(() => {}), leaseMs / 3);
    // Counted before running: work that brings the process down does not come back for ever.
    const attempt = { ...record, attempts: (record.attempts ?? 0) + 1 };
    const end = async (outcome: Partial<T>): Promise<T> => {
      await write(outcome, null);
      return { ...attempt, ...outcome, leaseUntil: null };
    };
    try {
      await save({ attempts: attempt.attempts } as Partial<T>);
      try {
        return await end(
          await o.run(attempt, {
            save,
            get stopping() {
              return stopping;
            },
          }),
        );
      } catch (e) {
        if (!o.failed || e instanceof LostLeaseError) throw e;
        return await end(o.failed(attempt, e));
      }
    } catch (e) {
      if (!(e instanceof LostLeaseError)) {
        console.warn(`[${o.name}] ${o.cls} ${record.objectId}: ${(e as Error)?.message ?? e}`);
      }
      return null;
    } finally {
      clearInterval(heartbeat);
    }
  }

  /** Claims up to `room` records that are due and starts them, without waiting for them to end. */
  const claim = async (
    room: number,
    where?: Record<string, unknown>,
  ): Promise<Promise<T | null>[]> => {
    if (stopping || room <= 0 || o.enabled?.() === false) return [];
    const mine = o.where ? await o.where() : {};
    if (!mine) return [];
    const records = await claimDue<T>(o.db, o.cls, {
      now: now(),
      limit: room,
      leaseMs,
      where: { ...mine, ...where },
      statuses: o.statuses,
      order: o.order,
    });
    return records.map((r) => {
      const p: Promise<T | null> = work(r).finally(() => active.delete(p));
      active.add(p);
      return p;
    });
  };

  /** Takes up to `limit` records that are due and resolves when they have been worked on, with how each was left. */
  const take = async (limit: number): Promise<(T | null)[]> =>
    await Promise.all(await claim(limit));

  /** Takes what is due and resolves when it has been worked on; how many. `where` narrows it (one record by id). */
  const processDue = async (where?: Record<string, unknown>): Promise<number> => {
    const started = await claim(where ? 1 : concurrency - active.size, where);
    await Promise.all(started);
    return started.length;
  };

  /**
   * Fills the free slots, unless it is being done already. Long work does not hold back the rest: a round only waits
   * for the claims of the one before.
   */
  const poke = (): void => {
    claiming ??= claim(concurrency - active.size)
      .catch((e) => console.warn(`[${o.name}] ${(e as Error).message}`))
      .finally(() => claiming = null);
  };

  return {
    take,
    processDue,
    poke,
    start() {
      if (timer !== null) return;
      stopping = false;
      timer = setInterval(poke, o.pollMs ?? 1000);
      Deno.unrefTimer(timer);
    },
    /** Takes no more work and waits for what is in progress; what does not finish in time is another replica's. */
    async stop() {
      stopping = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
      await claiming; // what it took meanwhile is in progress too
      await Promise.all(active);
    },
  };
}
