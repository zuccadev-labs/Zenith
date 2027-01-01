/**
 * The `db` capability the feature traits are written against, on top of whichever adapter provides
 * `database-crud` (MongoDB, ScyllaDB, SurrealDB).
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type { ReadPreferenceMode } from "../../core/types.ts";

type Where = Record<string, unknown>;
type Doc = Record<string, any>;

export interface Crud {
  find(
    collection: string,
    query: { where?: Where; limit?: number; skip?: number; order?: string },
  ): Promise<Doc[]>;
  findOne(collection: string, query: { where?: Where }): Promise<Doc | null>;
  insert(collection: string, data: Doc): Promise<Doc>;
  update(collection: string, objectId: string, data: Doc): Promise<Doc>;
  /**
   * `update` that answers the whole object as stored, in one round trip (`null` when there is none). An adapter that
   * wraps another one must wrap this too, or leave it out: never pass it through.
   */
  updateAndRead?(collection: string, objectId: string, data: Doc): Promise<Doc | null>;
  updateIf?(
    collection: string,
    objectId: string,
    conditions: Where,
    data: Doc,
  ): Promise<Doc | null>;
  /**
   * Deletes only while `conditions` hold, in one step. Tenant-scoped writes (security/tenant-acl.ts) take an adapter
   * with it as one whose `updateIf` also applies Parse operations (MongoDB).
   */
  deleteIf?(collection: string, objectId: string, conditions: Where): Promise<boolean>;
  delete(collection: string, objectId: string): Promise<void>;
  listClasses?(): Promise<string[]>;
  /** A cheap round trip to the database (readiness). */
  ping?(): Promise<void>;
  /** The objects matching `where`, counted by the database (MongoDB). */
  count?(
    collection: string,
    where?: Where,
    opts?: { readPreference?: ReadPreferenceMode },
  ): Promise<number>;
  createIndex?(
    collection: string,
    spec: Record<string, 1 | -1 | "text" | "2dsphere">,
    options?: {
      name?: string;
      unique?: boolean;
      sparse?: boolean;
      partialFilterExpression?: Record<string, unknown>;
      /** A TTL index: documents go this many seconds after the date in the indexed field. */
      expireAfterSeconds?: number;
    },
  ): Promise<string>;
  dropIndex?(collection: string, name: string): Promise<void>;
  /** The indexes the collection really has, in the database. */
  listIndexes?(collection: string): Promise<StoredIndex[]>;
  dropClass?(collection: string): Promise<void>;
  unsetField?(collection: string, field: string): Promise<void>;
  /** Sets an object's `createdAt` and `updatedAt`, which `update` never takes from its caller. */
  setDates?(
    collection: string,
    objectId: string,
    dates: { createdAt?: string; updatedAt?: string },
  ): Promise<void>;
  distinct?(collection: string, field: string, where?: Where): Promise<unknown[]>;
  aggregate?(collection: string, pipeline: Doc[]): Promise<Doc[]>;
  /** There when `update` takes paths into an Object field, and writes only that part. */
  nestedWrites?(): true;
  /** How the database runs `find` with this query, instead of what it finds. */
  explain?(collection: string, query: Doc, verbosity: string): Promise<Doc>;
  /** Runs `fn` so that all of its writes are stored or none (MongoDB with a replica set). */
  transaction?<T>(fn: () => Promise<T>): Promise<T>;
  normalizeStoredValues?(): Promise<{ collections: number }>;
}

/** An index as the database holds it: `fields` in order, with 1, -1, "text" or "2dsphere". */
export interface StoredIndex {
  name: string;
  fields: Record<string, unknown>;
  unique: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  /** A TTL index: objects go this many seconds after the date in the field. */
  expireAfterSeconds?: number;
}

/** The adapter does not do `what`: callers that can live without it check `db.supports(what)` first. */
const unsupported = (what: string) =>
  new Error(`db.${what}: this database adapter does not support it`);

/** `{objectId}` alone addresses one object; anything else is a filter. */
const byId = (f: Where): string | null =>
  Object.keys(f).length === 1 && typeof f.objectId === "string" ? f.objectId : null;

/**
 * The trait-facing API. Filters are Parse/Mongo `where` objects.
 *
 * - `find(class, where?)`, `findOne(class, where)`, `read(class, id)` → objects or `null`
 * - `create(class, data)` → the object with `objectId`, `createdAt`, `updatedAt`
 * - `update(class, {objectId} | where, data)` → the updated object (the first one for a filter)
 * - `delete(class, {objectId} | where)`
 * - `upsert(class, where, data)`, `updateIf(class, id, conditions, data)`, `listClasses()`
 * - `count(class, where)`; with MongoDB also `createIndex`, `dropIndex`, `dropClass`, `distinct`, `aggregate`
 *   (`supports(name)` tells)
 *
 * With MongoDB, `createdAt`/`updatedAt` are stored as dates and read back as ISO strings; a Parse Date
 * (`{__type: "Date", iso}`) is stored as a date and read back as `Date` (adapters/database/mongo-values.ts). ScyllaDB
 * does the same with `timestamp` columns (adapters/database/scylla.adapter.ts).
 *
 * Updates and deletes by filter touch each match separately: they are not atomic as a group.
 */
export function createDb(crud: () => Crud) {
  const c = () => {
    const x = crud();
    if (!x) throw new Error("db: no database adapter (database-crud) is available");
    return x;
  };
  const ids = async (cls: string, f: Where) => {
    const one = byId(f);
    return one ? [one] : (await c().find(cls, { where: f })).map((d) => d.objectId as string);
  };
  const api = {
    find: (
      cls: string,
      where: Where = {},
      opts: {
        limit?: number;
        skip?: number;
        order?: string;
        textScore?: boolean;
        hint?: string | Record<string, 1 | -1>;
        readPreference?: ReadPreferenceMode;
      } = {},
    ) => c().find(cls, { where, ...opts }),
    findOne: (cls: string, where: Where) => c().findOne(cls, { where }),
    read: (cls: string, objectId: string) =>
      typeof objectId === "string" && objectId
        ? c().findOne(cls, { where: { objectId } })
        : Promise.resolve(null),
    create: async (cls: string, data: Doc) => {
      const now = new Date().toISOString();
      return await c().insert(cls, { createdAt: now, updatedAt: now, ...data });
    },
    insert: (cls: string, data: Doc) => c().insert(cls, data),
    update: async (cls: string, filter: Where | string, data: Doc) => {
      const targets = typeof filter === "string" ? [filter] : await ids(cls, filter);
      const x = c();
      if (targets.length === 1 && x.updateAndRead) {
        return await x.updateAndRead(cls, targets[0], data);
      }
      for (const id of targets) await c().update(cls, id, data);
      return targets.length ? await c().findOne(cls, { where: { objectId: targets[0] } }) : null;
    },
    updateIf: (cls: string, objectId: string, conditions: Where, data: Doc) => {
      const x = c();
      if (!x.updateIf) {
        throw new Error("db.updateIf: this database adapter has no conditional updates");
      }
      return x.updateIf(cls, objectId, conditions, data);
    },
    /** Deletes the object only if it meets `conditions`, in one atomic step; whether it did. */
    deleteIf: (cls: string, objectId: string, conditions: Where) => {
      const x = c();
      if (!x.deleteIf) {
        throw new Error("db.deleteIf: this database adapter has no conditional deletes");
      }
      return x.deleteIf(cls, objectId, conditions);
    },
    delete: async (cls: string, filter: Where | string) => {
      const targets = typeof filter === "string" ? [filter] : await ids(cls, filter);
      for (const id of targets) await c().delete(cls, id);
      return { deleted: targets.length };
    },
    upsert: async (cls: string, where: Where, data: Doc) => {
      const found = await c().findOne(cls, { where });
      if (found) {
        await c().update(cls, found.objectId, data);
        return { ...found, ...data };
      }
      return await api.create(cls, { ...where, ...data });
    },
    listClasses: async () => {
      const x = c();
      if (!x.listClasses) {
        throw new Error("db.listClasses: this database adapter cannot list classes");
      }
      return await x.listClasses();
    },
    /** Whether the adapter has `name` (count, createIndex, dropIndex, dropClass, distinct, aggregate…). */
    supports: (name: keyof Crud) => typeof (c() as any)[name] === "function",
    /** Counted by the database when the adapter can; otherwise by reading every match. */
    count: async (
      cls: string,
      where: Where = {},
      opts: { readPreference?: ReadPreferenceMode } = {},
    ) => {
      const x = c();
      return x.count ? await x.count(cls, where, opts) : (await x.find(cls, { where })).length;
    },
    createIndex: (
      cls: string,
      spec: Record<string, 1 | -1 | "text" | "2dsphere">,
      options: {
        name?: string;
        unique?: boolean;
        sparse?: boolean;
        partialFilterExpression?: Record<string, unknown>;
        /** A TTL index: documents go this many seconds after the date in the indexed field. */
        expireAfterSeconds?: number;
      } = {},
    ) => {
      const x = c();
      if (!x.createIndex) throw unsupported("createIndex");
      return x.createIndex(cls, spec, options);
    },
    dropIndex: (cls: string, name: string) => {
      const x = c();
      if (!x.dropIndex) throw unsupported("dropIndex");
      return x.dropIndex(cls, name);
    },
    listIndexes: (cls: string) => {
      const x = c();
      if (!x.listIndexes) throw unsupported("listIndexes");
      return x.listIndexes(cls);
    },
    dropClass: (cls: string) => {
      const x = c();
      if (!x.dropClass) throw unsupported("dropClass");
      return x.dropClass(cls);
    },
    unsetField: (cls: string, field: string) => {
      const x = c();
      if (!x.unsetField) throw unsupported("unsetField");
      return x.unsetField(cls, field);
    },
    setDates: (
      cls: string,
      objectId: string,
      dates: { createdAt?: string; updatedAt?: string },
    ) => {
      const x = c();
      if (!x.setDates) throw unsupported("setDates");
      return x.setDates(cls, objectId, dates);
    },
    distinct: (cls: string, field: string, where: Where = {}) => {
      const x = c();
      if (!x.distinct) throw unsupported("distinct");
      return x.distinct(cls, field, where);
    },
    explain: (cls: string, query: Doc, verbosity: string) => {
      const x = c();
      if (!x.explain) throw unsupported("explain");
      return x.explain(cls, query, verbosity);
    },
    aggregate: (cls: string, pipeline: Doc[]) => {
      const x = c();
      if (!x.aggregate) throw unsupported("aggregate");
      return x.aggregate(cls, pipeline);
    },
    transaction: <T>(fn: () => Promise<T>): Promise<T> => {
      const x = c();
      if (!x.transaction) throw unsupported("transaction");
      return x.transaction(fn);
    },
    /** Migration 002 on adapters that store Parse values natively (MongoDB); a no-op elsewhere. */
    normalizeStoredValues: async () => {
      const x = c();
      return x.normalizeStoredValues ? await x.normalizeStoredValues() : { collections: 0 };
    },
  };
  return api;
}

/**
 * @barrits-trait ZenithDb
 * @barrits-summary ZenithDb
 * @barrits-provides db
 * @barrits-consumes database-crud
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const DbTrait = createTraitDescriptor({
  name: "ZenithDb",
  provides: ["db"],
  consumes: ["database-crud"],
  state: [],
  runtimes: ["deno"],
  summary: "The db capability of the feature traits, over the configured database-crud adapter.",
  create: (deps: Record<string, any>) => ({
    db: createDb(() => deps.traits["database-crud"] as Crud),
  }),
});
