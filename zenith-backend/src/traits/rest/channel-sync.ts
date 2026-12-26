/**
 * One sync at a time for each email or calendar channel, on any replica. Who syncs holds a lease on the channel's
 * record and every write of the sync's position goes through it: a replica that lost its lease (stopped for longer
 * than it lasts) cannot move the position back, and one that dies leaves the channel free once it ends.
 */
import { createHash } from "node:crypto";

type Doc = Record<string, any>;

/** How long a lease lasts without being renewed. Every saved page renews it. */
const LEASE_MS = 5 * 60_000;
/** A sync stops asking for more after this long, and says that there is `more`. */
export const SYNC_BUDGET_MS = 60_000;
/** What an adapter gets to answer everything, however slow its server is. */
export const SYNC_HARD_MS = 150_000;

/** Another replica holds the channel now. */
export class LeaseLostError extends Error {}

/** What the adapter threw, apart from what the engine did. */
export class AdapterFailure extends Error {
  constructor(readonly reason: unknown) {
    super("the adapter failed");
  }
}

export interface ChannelLease {
  /** The channel as it was when the lease was taken. */
  readonly channel: Doc;
  /** Writes on the channel and renews the lease. Throws {@link LeaseLostError} when it is not ours any more. */
  save(patch: Doc): Promise<void>;
  /** Writes `patch` and lets the channel go. Does nothing when the lease was lost. */
  release(patch?: Doc): Promise<void>;
}

/** Takes the channel for a sync, or `null` when another one is running. */
export async function leaseChannel(
  db: any,
  className: string,
  objectId: string,
  ttlMs = LEASE_MS,
): Promise<ChannelLease | null> {
  const before = await db.read(className, objectId);
  if (!before) return null;
  const held = typeof before.syncLease === "string" ? before.syncLease : null;
  if (held && Number(held.split(":")[0]) > Date.now()) return null;
  const owner = crypto.randomUUID();
  const next = () => `${Date.now() + ttlMs}:${owner}`;
  let mine = next();
  if (!await db.updateIf(className, objectId, { syncLease: held }, { syncLease: mine })) {
    return null;
  }
  // Read again: another sync may have ended between the read and the lease, and its position is the good one.
  const channel = await db.read(className, objectId);
  if (!channel) return null;
  return {
    channel,
    async save(patch) {
      const renewed = next();
      const done = await db.updateIf(className, objectId, { syncLease: mine }, {
        ...patch,
        syncLease: renewed,
      });
      if (!done) throw new LeaseLostError();
      mine = renewed;
    },
    async release(patch = {}) {
      await db.updateIf(className, objectId, { syncLease: mine }, { ...patch, syncLease: null });
    },
  };
}

/** The same objectId for the same thing of the same channel: written twice, the second one is a duplicate. */
export const stableId = (...parts: string[]): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 24);

/** Whether the database refused a write because the objectId is taken. */
export const isDuplicate = (e: unknown): boolean => {
  const err = e as { code?: unknown; message?: unknown };
  return err?.code === 11000 || /\bE11000\b/.test(String(err?.message ?? ""));
};
