/**
 * The MongoDB LiveQuery fan-out keeps its events (whole objects, personal data included) only for a few minutes:
 * `_LiveQueryEvent` is capped, MongoDB has no TTL index there, so the fan-out deletes the expired entries itself.
 * The real collection is covered by tests/integration/livequery-fanout.test.ts.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  LIVEQUERY_EVENT_TTL_MS,
  liveQueryEventTtlMs,
  mongoFanout,
} from "../../src/traits/realtime/fanout.ts";

type Entry = { _id: number; r: string; op: string; t: Date; o?: Record<string, unknown> };

/** A capped collection in memory: natural order is insertion order. */
function fakeDb() {
  const entries: Entry[] = [];
  const indexes: Array<[Record<string, unknown>, Record<string, unknown>]> = [];
  let created = false;
  let seq = 0;
  const collection = {
    createIndex: (spec: Record<string, unknown>, opts: Record<string, unknown>) => {
      indexes.push([spec, opts]);
      return Promise.resolve("t_1");
    },
    findOne: () => Promise.resolve(entries[0] ?? null),
    insertOne: (e: Omit<Entry, "_id">) => {
      entries.push({ ...e, _id: ++seq });
      return Promise.resolve({ insertedId: seq });
    },
    find: (_f: unknown, opts: { sort?: Record<string, number>; limit?: number }) => ({
      toArray: () =>
        Promise.resolve(
          opts?.sort?.$natural === -1
            ? entries.slice(-1 * (opts.limit ?? entries.length)).reverse()
            : [
              ...entries,
            ],
        ),
    }),
    deleteMany: (f: { t: { $lt: Date } }) => {
      const keep = entries.filter((e) => !(e.t < f.t.$lt));
      const deletedCount = entries.length - keep.length;
      entries.splice(0, entries.length, ...keep);
      return Promise.resolve({ deletedCount });
    },
  };
  const db = {
    listCollections: () => ({
      toArray: () => Promise.resolve(created ? [{ options: { capped: true } }] : []),
    }),
    createCollection: () => {
      created = true;
      return Promise.resolve();
    },
    collection: () => collection,
  };
  return { db: db as any, entries, indexes };
}

Deno.test("fan-out: _LiveQueryEvent gets an index on t and its expired entries are deleted", async () => {
  const { db, entries, indexes } = fakeDb();
  const fanout = mongoFanout(db, { ttlMs: 60_000, log: () => {} });
  await fanout.publish({ op: "create", className: "_User", object: { email: "a@b.c" } });
  assertEquals(indexes, [[{ t: 1 }, { name: "t_1" }]]);
  assert(entries.every((e) => e.t instanceof Date), "t is a Date, as a time filter needs");

  // Everything is old: the newest entry is where the cursors stand, so a fresh one goes in first.
  for (const e of entries) e.t = new Date(Date.now() - 120_000);
  await fanout.prune!();
  assertEquals(entries.length, 3);
  assertEquals(entries.at(-1)!.op, "init");
  // Next round: the expired entries go, the fresh one stays.
  await fanout.prune!();
  assertEquals(entries.map((e) => e.op), ["init"]);
  assert(!entries.some((e) => e.o), "no object with personal data is left");

  // Recent entries stay.
  await fanout.publish({ op: "update", className: "Note", object: { n: 1 } });
  await fanout.prune!();
  assertEquals(entries.map((e) => e.op), ["init", "update"]);
});

Deno.test("fan-out: liveQuery.eventTtlSeconds, 10 minutes by default and at least 30 s", () => {
  assertEquals(LIVEQUERY_EVENT_TTL_MS, 600_000);
  assertEquals(liveQueryEventTtlMs(undefined), 600_000);
  assertEquals(liveQueryEventTtlMs(120), 120_000);
  assertThrows(() => liveQueryEventTtlMs(5));
  assertThrows(() => liveQueryEventTtlMs(Number.NaN));
  assertThrows(() => liveQueryEventTtlMs("600" as unknown as number));
});
