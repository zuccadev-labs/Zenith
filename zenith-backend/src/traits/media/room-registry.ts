/**
 * @module @zenith/traits/media/room-registry
 *
 * Who is in each media room, and the way a signal reaches a member connected to another replica.
 *
 * - `local`: in this process. One replica, or development.
 * - `mongo`: one document per room (`_MediaRoom`) that every change rewrites in one atomic step, so replicas agree on
 *   the members, on their order and on the size limit; and a bus (`_MediaSignal`, the capped collection of
 *   realtime/fanout.ts) for what has to reach the others. A member lives on a lease that its replica renews: when a
 *   replica dies, its members leave after `leaseMs`.
 *
 * `seq` orders the entries to a room. It decides who is told about whom, and whether a late message is stale.
 */
import type { Collection, Db, Document } from "mongodb";
import { databaseNow } from "../../adapters/database/mongo-support.ts";
import { type LiveQueryFanout, mongoFanout } from "../realtime/fanout.ts";

export interface RoomEntry {
  participantId: string;
  /** The connection: a user who joins again keeps the id and changes this. */
  conn: string;
  username?: string;
  seq: number;
}

export interface RoomState {
  /** The last entry number given in the room. */
  seq: number;
  members: RoomEntry[];
  /** Members whose lease ran out, removed by this very call: the caller announces them. */
  gone: RoomEntry[];
}

export type RoomMessage =
  | { k: "joined"; room: string; entry: RoomEntry }
  | { k: "left"; room: string; participantId: string; seq: number }
  | { k: "signal"; room: string; to: string; payload: Record<string, unknown> }
  /** Whoever has that connection closes it. */
  | { k: "evict"; room: string; conn: string; code: number; reason: string };

export interface MediaRoomRegistry {
  readonly kind: "local" | "mongo";
  /** Enters the room, replacing the same participant; null when it is full. */
  join(room: string, who: Omit<RoomEntry, "seq">, max: number): Promise<RoomState | null>;
  /** Removes that connection; whether it was still there. */
  leave(room: string, conn: string): Promise<boolean>;
  /** Renews the leases of this replica's connections and returns the room, or null if it no longer exists. */
  renew?(room: string, conns: string[]): Promise<RoomState | null>;
  readonly renewEveryMs?: number;
  publish(message: RoomMessage): Promise<void>;
  start(onRemote: (message: RoomMessage) => void): Promise<void>;
  stop(): Promise<void>;
}

export function localRoomRegistry(): MediaRoomRegistry {
  const rooms = new Map<string, { seq: number; members: RoomEntry[] }>();
  return {
    kind: "local",
    join: (id, who, max) => {
      const room = rooms.get(id) ?? { seq: 0, members: [] };
      const others = room.members.filter((m) => m.participantId !== who.participantId);
      if (others.length >= max) return Promise.resolve(null);
      room.members = [...others, { ...who, seq: ++room.seq }];
      rooms.set(id, room);
      return Promise.resolve({ seq: room.seq, members: [...room.members], gone: [] });
    },
    leave: (id, conn) => {
      const room = rooms.get(id);
      const before = room?.members.length ?? 0;
      if (room) room.members = room.members.filter((m) => m.conn !== conn);
      if (room?.members.length === 0) rooms.delete(id);
      return Promise.resolve((room?.members.length ?? 0) < before);
    },
    publish: () => Promise.resolve(),
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
  };
}

export interface MongoRoomRegistryOptions {
  /** How long a member stays without its replica renewing it. */
  leaseMs?: number;
  replicaId?: string;
  /** The bus; by default a capped collection of 16 MiB whose entries are deleted after a minute. */
  bus?: LiveQueryFanout;
  log?: (message: string, error?: unknown) => void;
}

interface RoomDoc extends Document {
  _id: string;
  seq: number;
  members: Array<RoomEntry & { exp: Date }>;
  gone?: Array<RoomEntry & { exp: Date }>;
}

const DUPLICATE_KEY = 11000;

export function mongoRoomRegistry(db: Db, opts: MongoRoomRegistryOptions = {}): MediaRoomRegistry {
  const leaseMs = opts.leaseMs ?? 45_000;
  // Signals carry network addresses (ICE candidates): they are deleted as soon as they stop being useful.
  const bus = opts.bus ?? mongoFanout(db, {
    collection: "_MediaSignal",
    sizeBytes: 16 * 1024 * 1024,
    ttlMs: 60_000,
    replicaId: opts.replicaId,
    log: opts.log,
  });
  const rooms: Collection<RoomDoc> = db.collection<RoomDoc>("_MediaRoom");
  const now = databaseNow(db);
  const members = { $ifNull: ["$members", []] };
  const where = (input: unknown, cond: unknown) => ({ $filter: { input, as: "m", cond } });
  const times = async () => {
    const at = await now();
    return {
      at,
      lease: { $add: [at, leaseMs] },
      alive: { $gt: ["$$m.exp", at] },
      expired: { $lte: ["$$m.exp", at] },
    };
  };

  const entry = ({ participantId, conn, username, seq }: RoomEntry): RoomEntry => ({
    participantId,
    conn,
    ...(username ? { username } : {}),
    seq,
  });
  const state = (doc: RoomDoc): RoomState => ({
    seq: doc.seq,
    members: doc.members.map(entry),
    gone: (doc.gone ?? []).map(entry),
  });

  return {
    kind: "mongo",
    renewEveryMs: Math.floor(leaseMs / 3),
    async join(room, who, max) {
      const { at, lease, alive, expired } = await times();
      // `$literal`: the name is the user's text, and in a pipeline "$x" would be read as a field.
      const mine = {
        $mergeObjects: [{ $literal: entry({ ...who, seq: 0 }) }, { seq: "$seq", exp: lease }],
      };
      const notMe = { $ne: ["$$m.participantId", { $literal: who.participantId }] };
      const pipeline = [
        {
          $set: {
            seq: { $add: [{ $ifNull: ["$seq", 0] }, 1] },
            gone: where(members, { $and: [notMe, expired] }),
            members: where(members, { $and: [notMe, alive] }),
            touched: at,
          },
        },
        {
          $set: {
            members: {
              $cond: [{ $lt: [{ $size: "$members" }, max] }, {
                $concatArrays: ["$members", [mine]],
              }, "$members"],
            },
          },
        },
      ];
      const run = () =>
        rooms.findOneAndUpdate({ _id: room }, pipeline, { returnDocument: "after" });
      let doc = await run();
      // Not an upsert: on FerretDB (PostgreSQL), two first members at once would overwrite each other. Again when the
      // room is gone by then: its last member left in between.
      for (let i = 0; !doc && i < 5; i++) {
        await rooms.insertOne({ _id: room, seq: 0, members: [], touched: new Date() }).catch(
          (e) => {
            if ((e as { code?: number }).code !== DUPLICATE_KEY) throw e;
          },
        );
        doc = await run();
      }
      return doc?.members.some((m) => m.conn === who.conn) ? state(doc) : null;
    },
    async leave(room, conn) {
      const doc = await rooms.findOneAndUpdate(
        { _id: room, "members.conn": conn },
        { $pull: { members: { conn } } } as Document,
        { returnDocument: "after" },
      );
      if (doc && doc.members.length === 0) {
        await rooms.deleteOne({ _id: room, members: { $size: 0 } });
      }
      return doc !== null;
    },
    async renew(room, conns) {
      const { at, lease, alive, expired } = await times();
      const doc = await rooms.findOneAndUpdate({ _id: room }, [
        {
          $set: {
            members: {
              $map: {
                input: members,
                as: "m",
                in: {
                  $cond: [
                    { $in: ["$$m.conn", { $literal: conns }] },
                    { $mergeObjects: ["$$m", { exp: lease }] },
                    "$$m",
                  ],
                },
              },
            },
            touched: at,
          },
        },
        { $set: { gone: where("$members", expired), members: where("$members", alive) } },
      ], { returnDocument: "after" });
      return doc ? state(doc) : null;
    },
    // As text: a signal is the client's JSON, whose keys are nobody's business here.
    publish: (message) =>
      bus.publish({
        op: "create",
        className: "_MediaSignal",
        object: { m: JSON.stringify(message) },
      }),
    async start(onRemote) {
      // A room abandoned by every replica at once goes by itself.
      await rooms.createIndex({ touched: 1 }, { name: "touched_1", expireAfterSeconds: 3600 });
      await bus.start((e) => onRemote(JSON.parse(String(e.object.m)) as RoomMessage));
    },
    stop: () => bus.stop(),
  };
}
