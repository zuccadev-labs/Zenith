/**
 * @module @zenith/traits/realtime/channel-presence
 *
 * Who is in each channel, for every replica. A member lives on a lease that its replica renews: when a replica dies,
 * its members expire and the others announce that they left.
 */
import type { Collection, Db } from "mongodb";
import { databaseNow } from "../../adapters/database/mongo-support.ts";

export interface ChannelMember {
  readonly clientId: string;
  readonly userId: string | null;
  readonly joinedAt: string;
  /** What the client said about itself (`{ typing: true }`). */
  readonly state?: unknown;
}

export interface PresenceStore {
  /** Adds or replaces a member of this replica. */
  put(key: string, member: ChannelMember): Promise<void>;
  remove(key: string, clientId: string): Promise<void>;
  /** The members of every replica in those channels. */
  list(keys: string[]): Promise<Map<string, ChannelMember[]>>;
  /** Renews the leases of this replica's members; whether all `count` were still there. */
  renew(count: number): Promise<boolean>;
  /** Removes the members of this replica (shutdown). */
  clear(): Promise<void>;
}

interface PresenceDoc {
  _id: string;
  key: string;
  /** replica */
  r: string;
  /** The member as JSON: its state is the client's, whatever its keys are. */
  m: string;
  exp: Date;
}

export function mongoPresence(
  db: Db,
  opts: { leaseMs: number; replicaId?: string },
): PresenceStore {
  const r = opts.replicaId ?? crypto.randomUUID();
  const col: Collection<PresenceDoc> = db.collection<PresenceDoc>("_ChannelPresence");
  const id = (key: string, clientId: string) => `${clientId}|${key}`;
  const now = databaseNow(db);
  const lease = async () => ({ $add: [await now(), opts.leaseMs] });
  let indexes: Promise<unknown> | undefined;
  const ready = () =>
    indexes ??= Promise.all([
      col.createIndex({ key: 1 }),
      col.createIndex({ r: 1 }),
      col.createIndex({ exp: 1 }, { expireAfterSeconds: 60 }),
    ]).catch((e) => {
      indexes = undefined;
      throw e;
    });
  return {
    async put(key, member) {
      await ready();
      const m = { $literal: JSON.stringify(member) };
      await col.updateOne(
        { _id: id(key, member.clientId) },
        [{ $set: { key: { $literal: key }, r, m, exp: await lease() } }],
        { upsert: true },
      );
    },
    async remove(key, clientId) {
      await col.deleteOne({ _id: id(key, clientId) });
    },
    async list(keys) {
      const out = new Map<string, ChannelMember[]>(keys.map((k) => [k, []]));
      const docs = col.find({ key: { $in: keys }, $expr: { $gt: ["$exp", await now()] } });
      for await (const d of docs) out.get(d.key)!.push(JSON.parse(d.m));
      return out;
    },
    async renew(count) {
      const { matchedCount } = await col.updateMany({ r }, [{ $set: { exp: await lease() } }]);
      return matchedCount >= count;
    },
    async clear() {
      await col.deleteMany({ r });
    },
  };
}
