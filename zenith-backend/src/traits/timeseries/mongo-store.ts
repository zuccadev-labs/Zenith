/**
 * @module @zenith/traits/timeseries/mongo-store
 *
 * Series in a MongoDB time-series collection (`_TimeSeries`) of the app's own database: every replica reads the same
 * points and they survive a restart. MongoDB groups the points of a series and compresses them by itself.
 */
import type { Collection, Db } from "mongodb";
import { makesCollections, retryDeadlock } from "../../adapters/database/mongo-support.ts";
import type { SeriesPoint, SeriesRange, TimeSeriesStore } from "./store.ts";

interface PointDoc {
  t: Date;
  s: { metric: string; tags: Record<string, string> };
  v: number;
}

const COLLECTION = "_TimeSeries";
const RETENTION = "retention";
const DAY_SECONDS = 86_400;

/** Creates the collection, or applies `retentionDays` to the one there is. */
export async function mongoTimeSeriesStore(
  db: Db,
  opts: { retentionDays?: number } = {},
): Promise<TimeSeriesStore> {
  const expire = opts.retentionDays ? opts.retentionDays * DAY_SECONDS : undefined;
  const existing = () =>
    db.listCollections({ name: COLLECTION }, { nameOnly: false }).toArray()
      .then(([c]) => c as { type?: string; options?: { expireAfterSeconds?: number } } | undefined);
  const timeseries = { timeField: "t", metaField: "s", granularity: "seconds" };
  const col: Collection<PointDoc> = db.collection<PointDoc>(COLLECTION);
  let current = await existing();
  let refused: unknown;
  if (!current) {
    await db.createCollection(COLLECTION, {
      timeseries,
      ...(expire ? { expireAfterSeconds: expire } : {}),
    }).catch((e) => {
      // Another replica created it first.
      if ((e as { code?: number }).code !== 48) refused = e;
    });
    current = await existing();
  }
  if (current?.type === "timeseries") {
    if (current.options?.expireAfterSeconds !== expire) {
      await db.command({ collMod: COLLECTION, expireAfterSeconds: expire ?? "off" });
    }
  } else if (await makesCollections(db, { timeseries }, (c) => c.type === "timeseries")) {
    throw refused ?? new Error(`${COLLECTION} exists and is not a time-series collection.`);
  } else {
    // A server without them (FerretDB, DocumentDB): an ordinary collection, not compressed, whose TTL index deletes.
    const old = (await col.indexes().catch(() => [])).find((i) => i.name === RETENTION);
    if (old && old.expireAfterSeconds !== expire) await col.dropIndex(RETENTION).catch(() => {});
    if (expire) {
      await retryDeadlock(() =>
        col.createIndex({ t: 1 }, { name: RETENTION, expireAfterSeconds: expire })
      );
    }
  }
  await retryDeadlock(() => col.createIndex({ "s.metric": 1, t: 1 }));

  const match = (r: SeriesRange) => ({
    "s.metric": r.metric,
    ...Object.fromEntries(Object.entries(r.tags).map(([k, v]) => [`s.tags.${k}`, v])),
    t: { $gte: new Date(r.from), $lte: new Date(r.to) },
  });

  return {
    kind: "mongo",
    async write(points) {
      await col.insertMany(
        points.map((p: SeriesPoint) => ({
          t: new Date(p.timestamp),
          s: { metric: p.metric, tags: p.tags },
          v: p.value,
        })),
        { ordered: false },
      );
    },
    async read(range, limit) {
      const docs = await col.find(match(range), { sort: { t: 1 }, limit }).toArray();
      return docs.map((d) => ({ timestamp: d.t.getTime(), value: d.v, tags: d.s.tags }));
    },
    async aggregate(range, fn, intervalMs) {
      const ms = { $toLong: "$t" };
      const rows = await col.aggregate([
        { $match: match(range) },
        {
          $group: {
            _id: intervalMs ? { $subtract: [ms, { $mod: [ms, intervalMs] }] } : null,
            value: fn === "count" ? { $sum: 1 } : { [`$${fn}`]: "$v" },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ], { allowDiskUse: true }).toArray();
      return rows.map((r) => ({
        start: r._id === null ? range.from : Number(r._id),
        value: Number(r.value),
        count: Number(r.count),
      }));
    },
    async metrics() {
      const rows = await col.aggregate([
        { $group: { _id: "$s.metric" } },
        { $sort: { _id: 1 } },
      ]).toArray();
      return rows.map((r) => String(r._id));
    },
  };
}
