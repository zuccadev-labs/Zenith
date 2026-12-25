/**
 * The search indexes: a copy of some classes in OpenSearch (text) or in `vectordb` (meaning), kept up to date from the
 * database. One replica at a time (core/durable-worker.ts) walks each class by `updatedAt`, so every write counts,
 * whatever made it, and a restart goes on from where it was. An object that did not change is not sent again.
 *
 * The indexes only propose objects: the search reads them again through the CRUD, as the caller. So a stale index never
 * shows a deleted object or one the caller may not read. Deleted objects leave the index when the CRUD says so, and at
 * the latest in the daily pass over the whole class.
 */
import { durableWorker, type Lease } from "../../core/durable-worker.ts";
import { ensureIndexes } from "../../core/gates.ts";
import type { OutboxRecord } from "../../core/outbox.ts";
import { sha256Hex } from "../../core/crypto.ts";

/** An object as the engines get it. */
export interface IndexDoc {
  id: string;
  /** The searchable fields with a text. */
  fields: Record<string, string>;
  /** Its Parse ACL; without one, public. */
  acl: unknown;
  /** Its customer, in a class with one per object. */
  tenant: string | null;
}

/** Where an index lives. */
export interface IndexEngine {
  /** Gets the index ready for `fields`; called before the first document and when the fields change. */
  prepare(cls: string, fields: string[]): Promise<void>;
  /** Stores the documents, replacing those there; answers the ids it could not store, and throws if it stored none. */
  put(cls: string, docs: IndexDoc[]): Promise<Array<{ id: string; error: string }>>;
  remove(cls: string, ids: string[]): Promise<void>;
  /** Deletes the whole index. */
  drop(cls: string): Promise<void>;
}

interface IndexState extends OutboxRecord {
  /** `<engine>:<Class>`. */
  name: string;
  /** The walk goes on after this object. */
  cursorAt: string | null;
  cursorId: string | null;
  /** The last pass over the whole class. */
  sweptAt: string | null;
  /** Someone asked to start again from nothing. */
  rebuild?: boolean;
  indexedAt?: string | null;
}

const STATE_CLASS = "_SearchIndex";
/** One row per indexed object: what was sent, and what to take out when the object is gone. */
const DOC_CLASS = "_SearchDoc";
const PAGE = 100;
/** Pages per turn: the lease is renewed after each. */
const PAGES = 50;
/** Objects this recent are looked at again: another replica's clock, or a write still on its way. */
const OVERLAP_MS = 30_000;
const SWEEP_MS = 24 * 3_600_000;

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export interface SearchIndexerOptions {
  // deno-lint-ignore no-explicit-any
  db: any;
  engines: Record<string, { engine: IndexEngine; classes: readonly string[] }>;
  /** The searchable fields of a class, without the protected and encrypted ones. */
  fieldsOf(cls: string): Promise<string[]>;
  enabled?: () => boolean;
  pollMs?: number;
}

export function searchIndexer({ db, engines, fieldsOf, enabled, pollMs }: SearchIndexerOptions) {
  const indexes = Object.entries(engines).flatMap(([kind, { engine, classes }]) =>
    classes.map((cls) => ({ name: `${kind}:${cls}`, cls, engine }))
  );
  const byName = new Map(indexes.map((i) => [i.name, i]));

  const forget = async (name: string, ids: string[]) => {
    const { cls, engine } = byName.get(name)!;
    await engine.remove(cls, ids);
    for (const doc of ids) await db.delete(DOC_CLASS, { index: name, doc });
  };

  /** Sends to the engine what changed in `rows`. */
  async function put(name: string, fields: string[], signature: string, rows: Row[]) {
    const { cls, engine } = byName.get(name)!;
    const known = new Map<string, Row>(
      (await db.find(DOC_CLASS, { index: name, doc: { $in: rows.map((r) => r.objectId) } }, {
        limit: rows.length,
      })).map((d: Row) => [d.doc, d]),
    );
    const docs: IndexDoc[] = [];
    const marks = new Map<string, { at: string; hash: string }>();
    for (const row of rows) {
      const at = `${row.updatedAt} ${signature}`;
      const before = known.get(row.objectId);
      if (before?.at === at) continue;
      const doc: IndexDoc = {
        id: row.objectId,
        fields: Object.fromEntries(
          fields.filter((f) => typeof row[f] === "string" && row[f].trim()).map((f) => [f, row[f]]),
        ),
        acl: row.ACL ?? null,
        tenant: typeof row.tenantId === "string" ? row.tenantId : null,
      };
      const mark = { at, hash: await sha256Hex(JSON.stringify(doc)) };
      if (before?.hash === mark.hash) {
        await db.update(DOC_CLASS, before.objectId, { at });
        continue;
      }
      // Before the engine has it: a stop in between must not leave a copy nobody would delete.
      if (!before) await db.create(DOC_CLASS, { index: name, doc: row.objectId, at: "", hash: "" });
      marks.set(row.objectId, mark);
      docs.push(doc);
    }
    if (!docs.length) return;
    const failed = new Map((await engine.put(cls, docs)).map((f) => [f.id, f.error]));
    for (const [id, error] of failed) console.warn(`[search] ${name} ${id} not indexed: ${error}`);
    for (const [doc, mark] of marks) {
      if (!failed.has(doc)) await db.update(DOC_CLASS, { index: name, doc }, mark);
    }
  }

  /** Takes out of the index the objects that no longer exist. */
  async function sweep(name: string, renew: () => Promise<void>) {
    const { cls } = byName.get(name)!;
    for (let after = "";;) {
      const docs: Row[] = await db.find(DOC_CLASS, { index: name, doc: { $gt: after } }, {
        order: "doc",
        limit: 500,
      });
      if (!docs.length) return;
      const ids = docs.map((d) => d.doc as string);
      const alive = new Set(
        (await db.find(cls, { objectId: { $in: ids } }, { limit: ids.length, keys: ["objectId"] }))
          .map((r: Row) => r.objectId),
      );
      const gone = ids.filter((id) => !alive.has(id));
      if (gone.length) await forget(name, gone);
      after = ids.at(-1)!;
      await renew();
    }
  }

  async function run(state: IndexState, lease: Lease<IndexState>): Promise<Partial<IndexState>> {
    const later = (ms: number) => new Date(Date.now() + ms).toISOString();
    const index = byName.get(state.name);
    // An index this server does not have in its configuration; another one may.
    if (!index) return { attempts: 0, nextAttemptAt: later(60_000) };
    const { cls, engine } = index;
    const fields = await fieldsOf(cls);
    if (!fields.length) {
      if (!warned.has(cls)) {
        console.warn(`[search] ${cls} has no String field in its schema: nothing to index yet.`);
      }
      warned.add(cls);
      return { attempts: 0, nextAttemptAt: later(10_000) };
    }
    const signature = (await sha256Hex(JSON.stringify(fields))).slice(0, 8);
    let { cursorAt, cursorId, sweptAt } = state;
    if (state.rebuild) {
      await engine.drop(cls);
      while ((await db.delete(DOC_CLASS, { index: state.name })).deleted) await lease.save({});
      [cursorAt, cursorId, sweptAt] = [null, null, null];
      await lease.save({ rebuild: false, cursorAt, cursorId, sweptAt });
    }
    if (prepared.get(state.name) !== signature || !cursorAt) {
      await engine.prepare(cls, fields);
      // New fields: every object is looked at again, and only those whose text changed are sent.
      const restart = prepared.has(state.name);
      prepared.set(state.name, signature);
      if (restart) [cursorAt, cursorId] = [null, null];
    }
    if (!sweptAt || Date.parse(sweptAt) < Date.now() - SWEEP_MS) {
      await sweep(state.name, () => lease.save({}));
      [sweptAt, cursorAt, cursorId] = [later(0), null, null];
      await lease.save({ sweptAt, cursorAt, cursorId });
    }
    for (let i = 0; i < PAGES; i++) {
      const where = cursorAt
        ? {
          $or: [{ updatedAt: { $gt: cursorAt } }, {
            updatedAt: cursorAt,
            objectId: { $gt: cursorId },
          }],
        }
        : {};
      const rows: Row[] = await db.find(cls, where, { order: "updatedAt,objectId", limit: PAGE });
      await put(state.name, fields, signature, rows);
      const last = rows.at(-1);
      if (last) [cursorAt, cursorId] = [last.updatedAt, last.objectId];
      const horizon = later(-OVERLAP_MS);
      const kept: Partial<IndexState> = cursorAt && cursorAt > horizon
        ? { cursorAt: horizon, cursorId: "" }
        : { cursorAt, cursorId };
      if (rows.length < PAGE) {
        return { ...kept, attempts: 0, indexedAt: later(0), nextAttemptAt: later(1000) };
      }
      await lease.save(kept);
    }
    return { attempts: 0, nextAttemptAt: later(0) };
  }
  /** The fields each index was made ready for, in this process. */
  const prepared = new Map<string, string>();
  const warned = new Set<string>();

  const worker = durableWorker<IndexState>({
    db,
    cls: STATE_CLASS,
    name: "search",
    statuses: ["active"],
    enabled,
    pollMs,
    run,
  });

  return {
    async start() {
      if (!indexes.length) return;
      await ensureIndexes(db, "search", [
        [STATE_CLASS, { name: 1 }, { unique: true }],
        [DOC_CLASS, { index: 1, doc: 1 }, { unique: true }],
        ...indexes.map((i): [string, Record<string, 1>] => [i.cls, { updatedAt: 1, _id: 1 }]),
      ]);
      for (const { name } of indexes) {
        if (await db.findOne(STATE_CLASS, { name })) continue;
        try {
          await db.create(STATE_CLASS, {
            name,
            status: "active",
            attempts: 0,
            nextAttemptAt: new Date().toISOString(),
            leaseUntil: null,
            cursorAt: null,
            cursorId: null,
            sweptAt: null,
          });
        } catch (e) {
          if (!await db.findOne(STATE_CLASS, { name })) throw e; // another replica created it first
        }
      }
      worker.start();
    },
    stop: () => worker.stop(),
    /** Does what is due now; for tests. */
    processDue: () => worker.processDue(),

    /** Takes one object out of every index of its class. */
    async removed(cls: string, id: string) {
      for (const i of indexes) if (i.cls === cls) await forget(i.name, [id]);
    },
    /** Looks for deleted objects now instead of in the daily pass. */
    async sweepSoon() {
      for (const { name } of indexes) {
        await db.update(STATE_CLASS, { name }, {
          sweptAt: null,
          nextAttemptAt: new Date().toISOString(),
        });
      }
    },
    /** Starts an index again from nothing (after changing the embedding model, for example). */
    async rebuild(cls?: string): Promise<string[]> {
      const names = indexes.filter((i) => !cls || i.cls === cls).map((i) => i.name);
      for (const name of names) {
        await db.update(STATE_CLASS, { name }, {
          rebuild: true,
          nextAttemptAt: new Date().toISOString(),
        });
      }
      return names;
    },
    /** Each index: how many objects it holds and when it last caught up with the database. */
    status: () =>
      Promise.all(indexes.map(async ({ name, cls }) => {
        const s = await db.findOne(STATE_CLASS, { name });
        return {
          name,
          className: cls,
          objects: await db.count(DOC_CLASS, { index: name }),
          upToDateAt: s?.indexedAt ?? null,
          rebuilding: s?.rebuild === true,
        };
      })),
  };
}
