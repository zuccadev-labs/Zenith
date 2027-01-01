/**
 * One database adapter over several MongoDB databases: each call goes to the database its class lives in, and the
 * rest to the main one. It sits under field encryption, `db` and the CRUD, so CLP, ACL, tenant scope and sealed
 * fields apply to a routed class as to any other.
 *
 * A class and the join collections of its Relations (`_Join:<field>:<Class>`) live together: the MongoDB adapter
 * writes both. Whatever the CRUD resolves class by class (`include`, `$inQuery`, `$select`, `$relatedTo`) works
 * across databases; a pipeline that joins collections inside MongoDB does not, and is refused (102). A transaction
 * covers one server, so there is none here.
 */
import type { DatabaseAdapter } from "../../core/types.ts";
import type { MongoExtras } from "../../adapters/database/mongo.adapter.ts";
import { ZenithErrors } from "../../core/errors.ts";

/** The adapter each database needs: the MongoDB one, whole. */
export type RoutableAdapter = DatabaseAdapter & Omit<MongoExtras, "transaction">;

/** An extra database with the classes that live in it. */
export interface ClassDatabase {
  readonly name: string;
  readonly adapter: RoutableAdapter;
  readonly classes: readonly string[];
}

/** The name the main database has in messages; no extra database can take it. */
export const MAIN = "main";

/** A database's part of the readiness check: under the 1.5 s of `/ready`, so the log can name the one that failed. */
const PING_TIMEOUT_MS = 1000;

/** The class a collection belongs to: `_Join:<field>:<Class>` belongs to `<Class>`. */
export const ownerClass = (collection: string): string =>
  collection.startsWith("_Join:") ? collection.slice(collection.lastIndexOf(":") + 1) : collection;

type Stage = Record<string, unknown>;

const nameOf = (v: unknown): string | undefined =>
  typeof v === "string"
    ? v
    : v && typeof v === "object" && typeof (v as Stage).coll === "string"
    ? (v as { coll: string }).coll
    : undefined;

/** The collections a pipeline reads or writes besides its own, nested pipelines included. */
export function pipelineCollections(pipeline: unknown): string[] {
  const out: string[] = [];
  for (const stage of Array.isArray(pipeline) ? pipeline : []) {
    if (!stage || typeof stage !== "object") continue;
    for (const [op, arg] of Object.entries(stage as Stage)) {
      const o = (arg && typeof arg === "object" ? arg : {}) as Stage;
      const used = op === "$lookup" || op === "$graphLookup"
        ? o.from
        : op === "$unionWith" || op === "$out"
        ? arg
        : op === "$merge"
        ? (typeof arg === "string" ? arg : o.into)
        : undefined;
      const name = nameOf(used);
      if (name) out.push(name);
      if (op === "$lookup" || op === "$unionWith") out.push(...pipelineCollections(o.pipeline));
      if (op === "$facet") {
        for (const sub of Object.values(o)) out.push(...pipelineCollections(sub));
      }
    }
  }
  return out;
}

async function pingNamed(name: string, adapter: RoutableAdapter): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      adapter.ping!(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer within ${PING_TIMEOUT_MS} ms`)),
          PING_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (e) {
    throw new Error(`database "${name}": ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

/** The adapter over `main` and the `extra` databases (see the module). */
export function createRoutedAdapter(
  main: RoutableAdapter,
  extra: readonly ClassDatabase[],
): RoutableAdapter {
  const all = [{ name: MAIN, adapter: main }, ...extra];
  const homes = new Map(extra.flatMap((d) => d.classes.map((c) => [c, d] as const)));
  const homeOf = (collection: string) => homes.get(ownerClass(collection)) ?? all[0];
  const at = (collection: string) => homeOf(collection).adapter;

  return {
    connect: async () => {/* the databases piece connects them */},
    disconnect: async () => {/* the databases piece closes them */},

    find: (c, query) => at(c).find(c, query),
    findOne: (c, query) => at(c).findOne(c, query),
    insert: (c, data) => at(c).insert(c, data),
    update: (c, id, data) => at(c).update(c, id, data),
    updateAndRead: (c, id, data) => at(c).updateAndRead!(c, id, data),
    delete: (c, id) => at(c).delete(c, id),
    updateIf: (c, id, conditions, data) => at(c).updateIf!(c, id, conditions, data),
    deleteIf: (c, id, conditions) => at(c).deleteIf!(c, id, conditions),
    increment: (c, id, conditions, field, amount) =>
      at(c).increment!(c, id, conditions, field, amount),
    count: (c, where) => at(c).count(c, where),
    distinct: (c, field, where) => at(c).distinct(c, field, where),
    nestedWrites: () => true,
    explain: (c, query, verbosity) => at(c).explain(c, query, verbosity),
    createIndex: (c, spec, options) => at(c).createIndex(c, spec, options),
    dropIndex: (c, name) => at(c).dropIndex(c, name),
    listIndexes: (c) => at(c).listIndexes(c),
    dropClass: (c) => at(c).dropClass(c),
    unsetField: (c, field) => at(c).unsetField(c, field),
    setDates: (c, id, dates) => at(c).setDates(c, id, dates),

    // MongoDB joins inside one database: across two it would answer as if the other collection were empty.
    aggregate: async (c, pipeline) => {
      const home = homeOf(c);
      for (const other of pipelineCollections(pipeline)) {
        const there = homeOf(other);
        if (there !== home) {
          throw ZenithErrors.invalidQuery(
            `aggregate: ${c} and ${other} live in different databases, and a pipeline cannot join them.`,
          );
        }
      }
      return await home.adapter.aggregate(c, pipeline);
    },

    // The collections each database is the home of: an extra one may be shared with something else.
    listClasses: async () => {
      const names = await Promise.all(
        all.map(async (d) =>
          (await d.adapter.listClasses!()).filter((c) => homeOf(c).name === d.name)
        ),
      );
      return names.flat().sort();
    },

    normalizeStoredValues: async () => {
      let collections = 0;
      for (const d of all) {
        const r = await d.adapter.normalizeStoredValues((c) => homeOf(c).name === d.name);
        collections += r.collections;
      }
      return { collections };
    },

    ping: async () => {
      await Promise.all(all.map((d) => pingNamed(d.name, d.adapter)));
    },
  };
}
