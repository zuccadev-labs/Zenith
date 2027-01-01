/**
 * MongoDB adapter for Zenith — Document database integration.
 *
 * Values are stored as Parse Server stores them (mongo-values.ts): `createdAt`/`updatedAt` and Parse Dates as BSON
 * dates, GeoPoints as GeoJSON points that a `2dsphere` index serves. Reads give `createdAt`/`updatedAt` as ISO
 * strings, other dates as `Date`, and GeoPoints as `{__type: "GeoPoint"}`.
 */
import type { StoredIndex } from "../../traits/db/db.trait.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type {
  DatabaseAdapter,
  ReadPreferenceMode,
  ZenithObject,
  ZenithQuery,
} from "../../core/types.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { type ClientSession, type Db, MongoError, ObjectId } from "mongodb";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  fromAggregate,
  fromStored,
  fromStoredDoc,
  geoNearStage,
  GeoQueryError,
  isMissingGeoIndex,
  isNearRefusal,
  isPointerValue,
  mongoFilter,
  nearFields,
  ONE_TEXT,
  pointerForms,
  storedField,
  TIMESTAMPS,
  toId,
  toStored,
  toStoredDoc,
} from "./mongo-values.ts";
import { rethrow, retryDeadlock } from "./mongo-support.ts";
import { orderFields, type RelationWrite, relationWrite, textFields } from "./parse-values.ts";

/** What the MongoDB adapter adds to DatabaseAdapter: counts, indexes, class drops, aggregates, migration 002. */
export interface MongoExtras {
  /** Objects of `collection` matching `where`, counted by the database. */
  count(collection: string, where?: Record<string, unknown>): Promise<number>;
  createIndex(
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
  dropIndex(collection: string, name: string): Promise<void>;
  /** The indexes the collection really has, `_id_` included; none if it does not exist. */
  listIndexes(collection: string): Promise<StoredIndex[]>;
  /** Drops the collection, if it exists. */
  dropClass(collection: string): Promise<void>;
  /** Removes `field` from every object of `collection`. */
  unsetField(collection: string, field: string): Promise<void>;
  /** Sets an object's own dates, which `update` never takes from its caller (an import that keeps them). */
  setDates(
    collection: string,
    objectId: string,
    dates: { createdAt?: string; updatedAt?: string },
  ): Promise<void>;
  distinct(collection: string, field: string, where?: Record<string, unknown>): Promise<unknown[]>;
  aggregate(collection: string, pipeline: Record<string, unknown>[]): Promise<ZenithObject[]>;
  /** Its updates write one part of an Object field (`stats.games`) and leave the rest as it is. */
  nestedWrites(): true;
  /** MongoDB's plan for a `find`: `queryPlanner`, `executionStats` or `allPlansExecution`. */
  explain(
    collection: string,
    query: ZenithQuery,
    verbosity: string,
  ): Promise<Record<string, unknown>>;
  /**
   * Runs `fn` in one MongoDB transaction: every call of this adapter made inside it is stored, or none. `fn` runs
   * again when another write got in the way, up to {@link MAX_TRANSACTION_RUNS} times. 108 without a replica set.
   */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  /** Migrations 002 and 004, on the collections `only` accepts (all by default): see normalizeStoredValues. */
  normalizeStoredValues(
    only?: (collection: string) => boolean,
  ): Promise<{ collections: number }>;
}

/** How well an object matches the `$text`: `score` in its answer (`keys=$score`), and an order (`$score`), as in Parse. */
const TEXT_SCORE = { $meta: "textScore" } as const;

/** Whether MongoDB refused a `$text`: where it stands in the query, or its language. */
const isTextRefusal = (e: unknown): boolean => {
  const { code, message } = e as { code?: number; message?: string };
  return code === 291 || (code === 2 && /\btext\b/i.test(message ?? "")) ||
    // CommandNotSupported, from a server that is not MongoDB.
    (code === 115 && /\$(case|diacritic)Sensitive/.test(message ?? ""));
};

/** How many times a transaction runs while other writes get in its way (Parse Server's retries). */
export const MAX_TRANSACTION_RUNS = 6;
/** An index made inside a transaction waits for the locks the transaction itself may hold: not for longer than this. */
const TRANSACTION_INDEX_MS = 5000;

/** The transaction the running code belongs to. */
interface Transaction {
  session: ClientSession;
  /** A session runs one operation at a time: each one waits for the one before. */
  last: Promise<unknown>;
  /** MongoDB undid the transaction because of another write, whatever the code above made of the error. */
  conflict?: unknown;
  /** Code nobody waited for may outlive it: its operations go on without the transaction. */
  ended?: boolean;
}

/** Default server-side time limit of a read, in ms. */
export const DEFAULT_MONGO_MAX_TIME_MS = 15_000;

/** `ZENITH_MONGO_MAX_TIME_MS` (a positive integer), else 15 s. */
export function mongoMaxTimeMS(): number {
  let raw: string | undefined;
  try {
    raw = Deno.env.get("ZENITH_MONGO_MAX_TIME_MS");
  } catch (_e) { /* no env permission: the default */ }
  const n = Number(raw);
  return raw && Number.isInteger(n) && n > 0 ? n : DEFAULT_MONGO_MAX_TIME_MS;
}

/**
 * Creates a pure MongoDB adapter implementing the standard DatabaseAdapter interface.
 * Handles Parse-compatible queries, geo queries, atomic operators (Increment, Add, AddUnique, Remove, Delete)
 * and Parse value storage — decoupled from Barrits and the Zenith pipeline. Subqueries (`$inQuery`, `$relatedTo`)
 * are resolved above it, by the CRUD, with the caller's permissions.
 *
 * @param db - Connected MongoDB Db instance
 * @returns DatabaseAdapter — standard CRUD interface consumed by the Zenith pipeline
 */
export function createMongoAdapter(
  db: Db,
  opts: { maxTimeMS?: number } = {},
): DatabaseAdapter & MongoExtras {
  // Every read (find, findOne, count, distinct, aggregate) stops on the server after this long.
  const maxTimeMS = opts.maxTimeMS ?? mongoMaxTimeMS();
  const running = new AsyncLocalStorage<Transaction>();
  const inTransaction = () => {
    const t = running.getStore();
    return t && !t.ended ? t : undefined;
  };
  /** Runs one driver call, in the transaction of the running code if there is one. */
  const op = <T>(fn: (s: { session?: ClientSession }) => Promise<T>): Promise<T> => {
    const t = inTransaction();
    if (!t) return retryDeadlock(() => fn({})).catch(rethrow);
    const run = t.last.then(() => fn({ session: t.session }));
    t.last = run.catch((e) => {
      if (e instanceof MongoError && e.hasErrorLabel("TransientTransactionError")) t.conflict ??= e;
    });
    return run;
  };
  /** A transaction reads from the primary, whatever the query asks. */
  const readFrom = (
    readPreference: ReadPreferenceMode | undefined,
    s: { session?: ClientSession },
  ) => readPreference && !s.session ? { readPreference } : {};
  /** The fields of each unique index made through this adapter, by collection. */
  const uniques = new Map<string, string[][]>();
  const turns = new Map<string, Promise<unknown>>();
  /**
   * Inserts with the same value in a unique index go one after another, the rest at once. MongoDB answers the second one
   * right away; PostgreSQL makes them wait for each other, and fifty at once held every connection for 40 seconds.
   */
  const inTurn = <T>(
    collection: string,
    doc: Record<string, unknown>,
    fn: () => Promise<T>,
  ): Promise<T> => {
    const keys = (uniques.get(collection) ?? []).flatMap((fields) => {
      const values = fields.map((f) =>
        // deno-lint-ignore no-explicit-any
        f.split(".").reduce((v: any, k) => v?.[k], doc)
      );
      return values.some((v) => v !== undefined)
        ? [JSON.stringify([collection, fields, values])]
        : [];
    });
    if (!keys.length || inTransaction()) return fn();
    const mine = Promise.all(keys.map((k) => turns.get(k))).then(fn);
    const done = mine.then(() => {}, () => {}).then(() => {
      for (const k of keys) if (turns.get(k) === done) turns.delete(k);
    });
    for (const k of keys) turns.set(k, done);
    return mine;
  };
  const indexLimit = () => inTransaction() ? { maxTimeMS: TRANSACTION_INDEX_MS } : {};
  let replicated: Promise<boolean> | undefined;
  const isReplicated = () =>
    replicated ??= db.command({ hello: 1 }).then(
      (h) => !!h.setName || h.msg === "isdbgrid",
      (e) => {
        replicated = undefined;
        rethrow(e);
      },
    );
  /** Relation changes of an update, in `_Join:<key>:<collection>` (owningId, relatedId), as Parse Server keeps them. */
  const writeRelations = async (
    collection: string,
    objectId: string,
    relations: RelationWrite[],
  ) => {
    for (const r of relations) {
      const join = db.collection(`_Join:${r.key}:${collection}`);
      for (const relatedId of new Set(r.add)) {
        await op((s) =>
          join.updateOne(
            { owningId: objectId, relatedId },
            { $setOnInsert: { owningId: objectId, relatedId } },
            { upsert: true, ...s },
          )
        );
      }
      if (r.remove.length) {
        await op((s) =>
          join.deleteMany({ owningId: objectId, relatedId: { $in: [...new Set(r.remove)] } }, s)
        );
      }
    }
  };

  /**
   * After an `AddUnique` of pointers: the same pointers stored in another key order (before pointers had one order)
   * are taken out, so the field keeps one copy, in the SDKs' order. `$addToSet` and `$pull` cannot touch one field in
   * the same update, hence a second one.
   */
  const legacyPulls = (data: Partial<ZenithObject>): Record<string, unknown> | null => {
    const pull: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(data as Record<string, any>)) {
      if (val?.__op !== "AddUnique" || !Array.isArray(val.objects)) continue;
      const others = val.objects.filter(isPointerValue).flatMap((p: any) =>
        pointerForms(p).slice(1)
      );
      if (others.length) pull[key] = { $in: others };
    }
    return Object.keys(pull).length ? { $pull: pull } : null;
  };

  const buildUpdatePayload = (data: Partial<ZenithObject>, relations?: RelationWrite[]) => {
    const $set: Record<string, any> = {};
    const $inc: Record<string, any> = {};
    const $push: Record<string, any> = {};
    const $addToSet: Record<string, any> = {};
    const $pullAll: Record<string, any> = {};
    const $unset: Record<string, any> = {};

    for (const key of Object.keys(data)) {
      if (
        key === "objectId" || key === "_id" || key === "createdAt" || key === "updatedAt" ||
        key === "className"
      ) continue;

      const val = (data as Record<string, any>)[key];
      if (val && typeof val === "object" && val.__op) {
        switch (val.__op) {
          case "Increment":
            $inc[key] = val.amount;
            break;
          case "Add":
            $push[key] = { $each: toStored(val.objects) };
            break;
          case "AddUnique":
            $addToSet[key] = { $each: toStored(val.objects) };
            break;
          case "Remove":
            // Every key order of a pointer: one stored before pointers had a single order is removed too.
            $pullAll[key] = (Array.isArray(val.objects) ? val.objects : []).flatMap((o: unknown) =>
              isPointerValue(o) ? pointerForms(o) : [toStored(o)]
            );
            break;
          case "Delete":
            $unset[key] = "";
            break;
          case "AddRelation":
          case "RemoveRelation":
          case "Batch": {
            // A trait writing through `db` (the CRUD checks and applies its own before this): the same storage.
            const change = relationWrite(key, val)!;
            relations?.push(change);
            $set[key] = { __type: "Relation", className: change.className };
            break;
          }
          default:
            throw new Error(`MongoDB adapter: unsupported operation ${val.__op} on ${key}`);
        }
      } else {
        $set[key] = storedField(key, val);
      }
    }

    // The adapter owns updatedAt: the time of this write, whatever the caller sent.
    const updatePayload: Record<string, any> = { $set: { ...$set, updatedAt: new Date() } };
    if (Object.keys($inc).length > 0) updatePayload.$inc = $inc;
    if (Object.keys($push).length > 0) updatePayload.$push = $push;
    if (Object.keys($addToSet).length > 0) updatePayload.$addToSet = $addToSet;
    if (Object.keys($pullAll).length > 0) updatePayload.$pullAll = $pullAll;
    if (Object.keys($unset).length > 0) updatePayload.$unset = $unset;
    return updatePayload;
  };

  const sortOf = (order?: string) => {
    if (!order) return undefined;
    return Object.fromEntries(
      orderFields(order).map(([name, dir]) =>
        name === "$score" ? ["score", TEXT_SCORE] : [name === "objectId" ? "_id" : name, dir]
      ),
    ) as Record<string, 1 | -1 | typeof TEXT_SCORE>;
  };

  /** Makes the text index of `field`, or waits for the one that another request is making. */
  const makeTextIndex = (collection: string, field: string) =>
    db.collection(collection)
      .createIndex({ [field]: "text" }, { name: `${field}_text`, ...indexLimit() }).catch((e) => {
        // The collection has one already, of other fields.
        if (![85, 86].includes((e as { code?: number }).code ?? 0)) throw e;
      });

  /**
   * The text index `field` is searched with. A collection has one: it is made for the first field that is searched, as
   * in Parse Server, and a search on a field it does not hold is refused, where Parse Server answers with what matches
   * in the others.
   */
  const coverText = async (collection: string, field: string) => {
    const col = db.collection(collection);
    const indexed = async () => {
      const all = await col.indexes().catch((e) => {
        if ((e as { code?: number }).code === 26) return []; // NamespaceNotFound
        throw e;
      });
      return all.find((i) => i.weights)?.weights as Record<string, number> | undefined;
    };
    let fields = await indexed();
    if (!fields) {
      await makeTextIndex(collection, field);
      fields = await indexed() ?? {};
    }
    if (!(field in fields) && !("$**" in fields)) {
      throw ZenithErrors.invalidQuery(
        `The text index of ${collection} is on ${
          Object.keys(fields).join(", ")
        }, not on ${field}: ` +
          `declare one with all the fields to search.`,
      );
    }
  };

  /**
   * Runs `fn` with the indexes the operators of `where` need: a `$nearSphere` without its `2dsphere` index creates it
   * and runs once more (Parse Server), and a `$text` has its text index before it runs.
   */
  const withIndexes = async <T>(
    collection: string,
    where: Record<string, unknown> | undefined,
    fn: () => Promise<T>,
  ) => {
    const texts = textFields(where);
    if (texts.length > 1) throw ZenithErrors.invalidQuery(ONE_TEXT);
    if (texts.length) await coverText(collection, texts[0]);
    try {
      return await timed(fn).catch(async (e) => {
        // An index still being built is listed already, and cannot be used yet (IndexNotFound).
        if (!texts.length || (e as { code?: number }).code !== 27) throw e;
        await makeTextIndex(collection, texts[0]);
        return await timed(fn);
      });
    } catch (e) {
      if (texts.length && isTextRefusal(e)) {
        throw ZenithErrors.invalidQuery(
          /^unsupported language/i.test((e as Error).message)
            ? "$text: MongoDB does not know that $language."
            : (e as { code?: number }).code === 115
            ? "$text: this database has no $caseSensitive nor $diacriticSensitive."
            : "$text goes at the top of the query or in an $and: not in a $nor, with $nearSphere, nor in an $or with " +
              "a field that has no index.",
        );
      }
      const fields = nearFields(where);
      if (!fields.length || !isMissingGeoIndex(e)) throw e;
      for (const f of fields) {
        await retryDeadlock(() =>
          db.collection(collection).createIndex({ [f]: "2dsphere" }, indexLimit())
        );
      }
      return await timed(fn);
    }
  };

  /** A read that ran past maxTimeMS answers 124 (Parse's TIMEOUT), not a 500; one whose `hint` is no index, 102. */
  const timed = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (/\bhint\b/i.test(String((e as Error)?.message)) && (e as { code?: number }).code === 2) {
        throw ZenithErrors.invalidQuery("hint names no index of this class.");
      }
      if ((e as { code?: number }).code === 50) {
        throw new ZenithError(
          ZenithErrorCode.TIMEOUT,
          `The query ran longer than ${maxTimeMS} ms; narrow it or add an index.`,
          504,
        );
      }
      throw e;
    }
  };

  /** The filter of a Parse `where`; a malformed geo condition is a 102. */
  const filterOf = (where: Record<string, unknown> | undefined, count = false) => {
    try {
      return mongoFilter(where, { count });
    } catch (e) {
      if (e instanceof GeoQueryError) throw ZenithErrors.invalidQuery(e.message);
      throw e;
    }
  };

  return {
    connect: async () => {/* Manejado por el inyector padre */},
    disconnect: async () => {/* Manejado por el inyector padre */},

    find: async (collection: string, query: ZenithQuery): Promise<ZenithObject[]> => {
      const filter = filterOf(query.where);
      const order = orderFields(query.order);
      if (
        (query.textScore || order.some(([f]) => f === "$score")) && !textFields(query.where).length
      ) {
        throw ZenithErrors.invalidQuery("$score needs a $text in the query.");
      }
      return await withIndexes(collection, query.where, async () => {
        const docs = await op((s) => {
          let cursor = db.collection(collection).find(filter, {
            maxTimeMS,
            ...(query.textScore ? { projection: { score: TEXT_SCORE } } : {}),
            ...(query.hint ? { hint: query.hint } : {}),
            ...readFrom(query.readPreference, s),
            ...s,
          });
          if (query.limit) cursor = cursor.limit(query.limit);
          if (query.skip) cursor = cursor.skip(query.skip);
          const sort = sortOf(query.order);
          if (sort) cursor = cursor.sort(sort);
          return cursor.toArray().catch((e) => {
            const near = isNearRefusal(e) && geoNearStage(filter);
            if (!near) throw e;
            return db.collection(collection).aggregate([
              { $geoNear: near },
              { $project: { __distance: 0 } },
              ...(sort ? [{ $sort: sort }] : []),
              ...(query.skip ? [{ $skip: query.skip }] : []),
              ...(query.limit ? [{ $limit: query.limit }] : []),
            ], { maxTimeMS, ...readFrom(query.readPreference, s), ...s }).toArray();
          });
        });
        // FerretDB may give a document twice when it reads more than one batch without an order or a limit.
        const once = query.limit || query.order || docs.length <= 101
          ? docs
          : [...new Map(docs.map((d) => [String(d._id), d])).values()];
        return once.map((d) => fromStoredDoc(d)) as unknown as ZenithObject[];
      });
    },

    findOne: async (collection: string, query: ZenithQuery): Promise<ZenithObject | null> => {
      const filter = filterOf(query.where);
      const doc = await withIndexes(
        collection,
        query.where,
        () => op((s) => db.collection(collection).findOne(filter, { maxTimeMS, ...s })),
      );
      return fromStoredDoc(doc) as unknown as ZenithObject | null;
    },

    count: async (
      collection: string,
      where: Record<string, unknown> = {},
      opts: Pick<ZenithQuery, "readPreference"> = {},
    ): Promise<number> => {
      const filter = filterOf(where, true);
      return await withIndexes(
        collection,
        where,
        () =>
          op((s) =>
            db.collection(collection).countDocuments(filter, {
              maxTimeMS,
              ...readFrom(opts.readPreference, s),
              ...s,
            })
          ),
      );
    },

    insert: async (collection: string, data: ZenithObject): Promise<ZenithObject> => {
      // A caller-chosen objectId (Parse `allowCustomObjectId`) becomes the primary key, so a
      // duplicate fails on the unique _id instead of creating a twin.
      const { objectId, ...rest } = data as ZenithObject & { objectId?: string };
      const stored = toStoredDoc(rest);
      const doc = objectId ? { _id: toId(objectId), ...stored } : stored;
      const result = await inTurn(
        collection,
        doc,
        () => op((s) => db.collection(collection).insertOne(doc as Record<string, unknown>, s)),
      );
      return { ...data, objectId: result.insertedId.toString() };
    },

    update: async (
      collection: string,
      objectId: string,
      data: Partial<ZenithObject>,
    ): Promise<ZenithObject> => {
      const relations: RelationWrite[] = [];
      const r = await op((s) =>
        db.collection(collection).updateOne(
          { _id: toId(objectId) as ObjectId },
          buildUpdatePayload(data, relations),
          s,
        )
      );
      if (r.matchedCount) await writeRelations(collection, objectId, relations);
      const pull = r.matchedCount ? legacyPulls(data) : null;
      if (pull) {
        await op((s) =>
          db.collection(collection).updateOne({ _id: toId(objectId) as ObjectId }, pull, s)
        );
      }
      // Parse returns the updated fields; the db layer reads the object back when it needs it.
      return { objectId, ...data } as ZenithObject;
    },

    updateAndRead: async (
      collection: string,
      objectId: string,
      data: Partial<ZenithObject>,
    ): Promise<ZenithObject | null> => {
      const relations: RelationWrite[] = [];
      const doc = await op((s) =>
        db.collection(collection).findOneAndUpdate(
          { _id: toId(objectId) as ObjectId },
          buildUpdatePayload(data, relations),
          { returnDocument: "after", ...s },
        )
      );
      if (!doc) return null;
      await writeRelations(collection, objectId, relations);
      const pull = legacyPulls(data);
      const last = pull
        ? await op((s) =>
          db.collection(collection).findOneAndUpdate(
            { _id: toId(objectId) as ObjectId },
            pull,
            { returnDocument: "after", ...s },
          )
        )
        : doc;
      return fromStoredDoc(last) as unknown as ZenithObject | null;
    },

    updateIf: async (
      collection: string,
      objectId: string,
      conditions: Record<string, unknown>,
      data: Partial<ZenithObject>,
    ): Promise<ZenithObject | null> => {
      const relations: RelationWrite[] = [];
      const result = await op((s) =>
        db.collection(collection).updateOne(
          { ...filterOf(conditions), _id: toId(objectId) as ObjectId },
          buildUpdatePayload(data, relations),
          s,
        )
      );
      if (result.matchedCount === 0) return null;
      await writeRelations(collection, objectId, relations);
      const pull = legacyPulls(data);
      if (pull) {
        await op((s) =>
          db.collection(collection).updateOne({ _id: toId(objectId) as ObjectId }, pull, s)
        );
      }
      return { objectId, ...data } as ZenithObject;
    },

    /**
     * Adds `amount` to `field` in one `findOneAndUpdate` (`$inc`), only while `conditions` hold, and answers the value
     * the database stored: two concurrent increments never see the same result. `null` when nothing matched.
     */
    increment: async (
      collection: string,
      objectId: string,
      conditions: Record<string, unknown>,
      field: string,
      amount: number,
    ): Promise<number | null> => {
      const doc = await op((s) =>
        db.collection(collection).findOneAndUpdate(
          { ...filterOf(conditions), _id: toId(objectId) as ObjectId },
          { $inc: { [field]: amount }, $set: { updatedAt: new Date() } },
          { returnDocument: "after", projection: { [field]: 1 }, ...s },
        )
      );
      return doc ? Number((doc as Record<string, unknown>)[field]) : null;
    },

    deleteIf: async (
      collection: string,
      objectId: string,
      conditions: Record<string, unknown>,
    ): Promise<boolean> => {
      const r = await op((s) =>
        db.collection(collection).deleteOne({
          ...filterOf(conditions),
          _id: toId(objectId) as ObjectId,
        }, s)
      );
      return r.deletedCount === 1;
    },

    ping: async (): Promise<void> => {
      await db.command({ ping: 1 });
    },

    listClasses: async (): Promise<string[]> =>
      (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) =>
        !n.startsWith("system.")
      ).sort(),

    delete: async (collection: string, objectId: string): Promise<void> => {
      await op((s) => db.collection(collection).deleteOne({ _id: toId(objectId) as ObjectId }, s));
    },

    createIndex: async (collection, spec, options = {}) => {
      if (options.unique) {
        const fields = Object.keys(spec);
        const known = uniques.get(collection) ?? [];
        if (!known.some((k) => k.join() === fields.join())) {
          uniques.set(collection, [...known, fields]);
        }
      }
      return await retryDeadlock(() =>
        db.collection(collection).createIndex(spec, { ...options, ...indexLimit() })
      );
    },

    dropIndex: async (collection, name) => {
      await db.collection(collection).dropIndex(name);
    },

    dropClass: async (collection) => {
      const exists = await db.listCollections({ name: collection }, { nameOnly: true }).hasNext();
      if (exists) await db.collection(collection).drop();
    },

    unsetField: async (collection, field) => {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field) || field === "objectId") {
        throw new Error(`invalid field: ${field}`);
      }
      await op((s) =>
        db.collection(collection).updateMany({ [field]: { $exists: true } }, {
          $unset: { [field]: "" },
        }, s)
      );
    },

    listIndexes: async (collection) => {
      const found = await timed(() => db.collection(collection).indexes()).catch((e) => {
        if ((e as { code?: number }).code === 26) return []; // NamespaceNotFound
        throw e;
      });
      return found.map((i) => ({
        name: String(i.name),
        // A text index keeps its fields in `weights`; `key` holds the driver's own names.
        fields: i.weights
          ? Object.fromEntries(Object.keys(i.weights).map((f) => [f, "text"]))
          : Object.fromEntries(
            Object.entries(i.key).map(([f, kind]) => [f === "_id" ? "objectId" : f, kind]),
          ),
        unique: i.unique === true || i.name === "_id_",
        ...(i.sparse ? { sparse: true } : {}),
        ...(i.partialFilterExpression
          ? { partialFilterExpression: i.partialFilterExpression as Record<string, unknown> }
          : {}),
        ...(i.expireAfterSeconds !== undefined
          ? { expireAfterSeconds: Number(i.expireAfterSeconds) }
          : {}),
      }));
    },

    setDates: async (collection, objectId, dates) => {
      const $set = Object.fromEntries(
        (["createdAt", "updatedAt"] as const).filter((k) => dates[k] !== undefined)
          .map((k) => [k, storedField(k, dates[k])]),
      );
      if (!Object.keys($set).length) return;
      await op((s) => db.collection(collection).updateOne(filterOf({ objectId }), { $set }, s));
    },

    distinct: async (collection, field, where = {}) => {
      const filter = filterOf(where);
      const values = await withIndexes(
        collection,
        where,
        () =>
          op((s) =>
            db.collection(collection).distinct(field === "objectId" ? "_id" : field, filter, {
              maxTimeMS,
              ...s,
            })
          ),
      );
      return values.map((v) =>
        v instanceof ObjectId
          ? v.toString()
          : v instanceof Date && TIMESTAMPS.has(field)
          ? v.toISOString()
          : fromStored(v)
      );
    },

    nestedWrites: () => true,

    explain: async (collection, query, verbosity) => {
      const sort = sortOf(query.order);
      return await withIndexes(
        collection,
        query.where,
        () =>
          op((s) =>
            db.collection(collection).find(filterOf(query.where), {
              maxTimeMS,
              ...(query.hint ? { hint: query.hint } : {}),
              ...(query.limit ? { limit: query.limit } : {}),
              ...(query.skip ? { skip: query.skip } : {}),
              ...(sort ? { sort } : {}),
              ...s,
            }).explain(verbosity)
          ),
      ) as Record<string, unknown>;
    },

    // Parse stages: `$match` takes a Parse where, `$group` names its key `objectId` (stored as `_id`).
    aggregate: async (collection, pipeline) => {
      const stages = pipeline.map((stage) => {
        const [[op, arg]] = Object.entries(stage);
        if (op === "$match") return { $match: filterOf(arg as Record<string, unknown>) };
        if (op === "$group" && arg && typeof arg === "object" && "objectId" in arg) {
          const { objectId, ...rest } = arg as Record<string, unknown>;
          return { $group: { _id: objectId, ...rest } };
        }
        if (op === "$sort" && arg && typeof arg === "object") {
          return {
            $sort: Object.fromEntries(
              Object.entries(arg).map(([f, d]) => [f === "objectId" ? "_id" : f, d]),
            ),
          };
        }
        return { [op]: arg };
      });
      return (await withIndexes(
        collection,
        pipeline[0]?.$match as Record<string, unknown> | undefined,
        () => op((s) => db.collection(collection).aggregate(stages, { maxTimeMS, ...s }).toArray()),
      )).map((d) => fromAggregate(d) as ZenithObject);
    },

    transaction: async <T>(fn: () => Promise<T>): Promise<T> => {
      if (inTransaction()) return await fn();
      if (!await isReplicated()) {
        throw new ZenithError(
          ZenithErrorCode.COMMAND_UNAVAILABLE,
          "Transactions need MongoDB as a replica set, and this server is a standalone one: nothing was written.",
          400,
        );
      }
      let runs = 0;
      return await db.client.withSession((session) =>
        session.withTransaction(async () => {
          runs++;
          const t: Transaction = { session, last: Promise.resolve() };
          try {
            const out = await running.run(t, fn);
            await t.last;
            if (t.conflict) throw t.conflict;
            return out;
          } catch (e) {
            // The driver runs it again on a conflict: here with a limit, and also when Cloud Code hid the error.
            if (!t.conflict) throw e;
            if (runs < MAX_TRANSACTION_RUNS) throw t.conflict;
            throw new ZenithError(
              ZenithErrorCode.OBJECT_CHANGED,
              "Other writes kept changing the same objects: nothing was written. Try again.",
              409,
            );
          } finally {
            t.ended = true;
          }
        })
      ).catch(rethrow);
    },

    normalizeStoredValues: (only) => normalizeStoredValues(db, only),
  };
}

/**
 * Migrations 002 (`002_parse_values_as_bson`) and 004 (`004_polygons_as_geojson`): in every collection,
 * `createdAt`/`updatedAt` stored as ISO strings become dates, and top-level fields stored as `{__type: "Date"}`,
 * `{__type: "GeoPoint"}` or `{__type: "Polygon"}` objects become dates, GeoJSON points and polygons (the storage of
 * mongo-values.ts). A string that is not a date stays as it is. Idempotent. `only` leaves out the collections it
 * refuses.
 */
export async function normalizeStoredValues(
  db: Db,
  only: (collection: string) => boolean = () => true,
): Promise<{ collections: number }> {
  // Not the views nor the time-series collections: MongoDB refuses these updates on them, and they never held strings.
  const names = (await db.listCollections({ type: "collection" }, { nameOnly: true }).toArray())
    .map((c) => c.name).filter((n) => !n.startsWith("system.") && only(n));
  for (const name of names) {
    const col = db.collection(name);
    for (const ts of TIMESTAMPS) {
      await col.updateMany({ [ts]: { $type: "string" } }, [{
        $set: { [ts]: { $convert: { input: `$${ts}`, to: "date", onError: `$${ts}` } } },
      }]);
    }
    // Which top-level fields hold Parse Dates or GeoPoints as plain objects, read inside the database.
    const typed = await col.aggregate([
      { $project: { kv: { $objectToArray: "$$ROOT" } } },
      { $unwind: "$kv" },
      { $match: { "kv.v.__type": { $in: ["Date", "GeoPoint", "Polygon"] } } },
      { $group: { _id: { k: "$kv.k", t: "$kv.v.__type" } } },
    ]).toArray() as unknown as Array<{ _id: { k: string; t: string } }>;
    for (const { _id: { k, t } } of typed) {
      if (k.startsWith("$") || k.includes(".")) continue;
      if (t === "Polygon") {
        // One by one: one that is not a polygon stays as it is.
        const plain = { [`${k}.__type`]: "Polygon", [`${k}.type`]: { $exists: false } };
        for await (const doc of col.find(plain, { projection: { [k]: 1 } })) {
          const value = toStored(doc[k]) as { type?: string };
          if (value.type === "Polygon") {
            await col.updateOne({ _id: doc._id, ...plain }, { $set: { [k]: value } });
          }
        }
        continue;
      }
      const value = t === "Date"
        ? { $convert: { input: `$${k}.iso`, to: "date", onError: `$${k}` } }
        : {
          type: "Point",
          coordinates: [{ $toDouble: `$${k}.longitude` }, { $toDouble: `$${k}.latitude` }],
        };
      // Through a temporary field: an object literal in $set would merge into the old object, not replace it.
      const tmp = "__zenithMigration002";
      await col.updateMany({ [`${k}.__type`]: t }, [
        { $set: { [tmp]: value } },
        { $set: { [k]: `$${tmp}` } },
        { $unset: tmp },
      ]);
    }
    // An AddRelation that a trait wrote through `db` before the adapter understood it (the CRM's Deal.contacts) was
    // stored as the operation itself: its members go to the join collection, the field becomes the Relation.
    const ops = await col.aggregate([
      { $project: { kv: { $objectToArray: "$$ROOT" } } },
      { $unwind: "$kv" },
      { $match: { "kv.v.__op": "AddRelation" } },
      { $project: { k: "$kv.k", objects: "$kv.v.objects" } },
    ]).toArray();
    for (const o of ops as Array<{ _id: unknown; k: string; objects?: any[] }>) {
      if (o.k.startsWith("$") || o.k.includes(".")) continue;
      const objects = Array.isArray(o.objects) ? o.objects : [];
      const className = String(objects.find((p) => p?.className)?.className ?? "");
      const owningId = String(o._id);
      for (const p of objects) {
        if (typeof p?.objectId !== "string") continue;
        await db.collection(`_Join:${o.k}:${name}`).updateOne(
          { owningId, relatedId: p.objectId },
          { $setOnInsert: { owningId, relatedId: p.objectId } },
          { upsert: true },
        );
      }
      await col.updateOne({ _id: o._id as ObjectId }, {
        $set: { [o.k]: { __type: "Relation", className } },
      });
    }
  }
  return { collections: names.length };
}

/**
 * TRAIT BARRITS: Inyector del plugin en el ecosistema Zenith
 *
 * @barrits-trait ZenithDatabaseMongo
 * @barrits-summary ZenithDatabaseMongo
 * @barrits-provides database-crud, injectMongoPlugin
 * @barrits-consumes
 * @barrits-state mongo_plugin
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const DatabaseMongoTrait = createTraitDescriptor({
  name: "ZenithDatabaseMongo",
  provides: ["database-crud", "injectMongoPlugin"],
  consumes: [],
  state: ["mongo_plugin"],
  runtimes: ["deno"],
  create: (_deps: Record<string, unknown>) => {
    let adapter: (DatabaseAdapter & Partial<MongoExtras>) | null = null;
    return {
      /**
       * El pipeline inyecta el adaptador puro previamente configurado
       */
      injectMongoPlugin: (plugin: DatabaseAdapter & Partial<MongoExtras>) => {
        adapter = plugin;
        console.log("[MongoTrait] MongoDB Plugin Injected");
      },
      // Exponemos la interfaz estándar bajo la llave "database-crud"
      "database-crud": {
        find: (col: string, q: ZenithQuery) => adapter!.find(col, q),
        findOne: (col: string, q: ZenithQuery) => adapter!.findOne(col, q),
        insert: (col: string, data: ZenithObject) => adapter!.insert(col, data),
        update: (col: string, id: string, data: Partial<ZenithObject>) =>
          adapter!.update(col, id, data),
        updateAndRead: (col: string, id: string, data: Partial<ZenithObject>) =>
          adapter!.updateAndRead!(col, id, data),
        delete: (col: string, id: string) => adapter!.delete(col, id),
        // Compare-and-set: the update applies only if `conditions` still hold (leases, optimistic locks).
        updateIf: (
          col: string,
          id: string,
          conditions: Record<string, unknown>,
          data: Partial<ZenithObject>,
        ) => adapter!.updateIf!(col, id, conditions, data),
        deleteIf: (col: string, id: string, conditions: Record<string, unknown>) =>
          adapter!.deleteIf!(col, id, conditions),
        // Atomic `$inc` that answers the stored value (Zen.DB.increment).
        increment: (
          col: string,
          id: string,
          conditions: Record<string, unknown>,
          field: string,
          amount: number,
        ) => adapter!.increment!(col, id, conditions, field, amount),
        listClasses: () => adapter!.listClasses!(),
        ping: () => adapter!.ping!(),
        count: (col: string, where?: Record<string, unknown>) => adapter!.count!(col, where),
        createIndex: (
          col: string,
          spec: Record<string, 1 | -1 | "text" | "2dsphere">,
          options?: {
            name?: string;
            unique?: boolean;
            sparse?: boolean;
            partialFilterExpression?: Record<string, unknown>;
            /** A TTL index: documents go this many seconds after the date in the indexed field. */
            expireAfterSeconds?: number;
          },
        ) => adapter!.createIndex!(col, spec, options),
        dropIndex: (col: string, name: string) => adapter!.dropIndex!(col, name),
        listIndexes: (col: string) => adapter!.listIndexes!(col),
        dropClass: (col: string) => adapter!.dropClass!(col),
        unsetField: (col: string, field: string) => adapter!.unsetField!(col, field),
        setDates: (col: string, id: string, dates: { createdAt?: string; updatedAt?: string }) =>
          adapter!.setDates!(col, id, dates),
        distinct: (col: string, field: string, where?: Record<string, unknown>) =>
          adapter!.distinct!(col, field, where),
        nestedWrites: () => adapter!.nestedWrites!(),
        explain: (col: string, q: ZenithQuery, verbosity: string) =>
          adapter!.explain!(col, q, verbosity),
        aggregate: (col: string, pipeline: Record<string, unknown>[]) =>
          adapter!.aggregate!(col, pipeline),
        // A getter: field encryption and the class databases have none, and `supports` has to see it.
        get transaction() {
          return adapter?.transaction;
        },
        normalizeStoredValues: () => adapter!.normalizeStoredValues!(),
      },
    };
  },
});
