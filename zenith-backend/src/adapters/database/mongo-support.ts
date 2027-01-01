/**
 * @module @zenith/adapters/database/mongo-support
 *
 * What a server that speaks MongoDB's protocol without being MongoDB (FerretDB on PostgreSQL, Amazon DocumentDB) does
 * differently. It is asked, not guessed from its name or version.
 */
import type { CreateCollectionOptions, Db } from "mongodb";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";

/** The driver's errors that say nothing of the operation: there is no server to ask. */
const AWAY =
  /^Mongo(ServerSelection|Network|NetworkTimeout|PoolCleared|PoolClearedOnNetwork|WaitQueueTimeout|NotConnected|TopologyClosed)Error$/;
/** What a server answers while it stops, or while the replica set has no primary. */
const AWAY_CODES = new Set([91, 189, 10107, 11600, 11602, 13435, 13436]);
let warnedAt = 0;

/** Throws `e`, or a 503 (100) in its place when the database cannot be reached. Logged once every 10 s. */
export function rethrow(e: unknown): never {
  const { name, code, message } = e as { name?: string; code?: unknown; message?: string };
  if (!AWAY.test(name ?? "") && !(name === "MongoServerError" && AWAY_CODES.has(Number(code)))) {
    throw e;
  }
  if (Date.now() - warnedAt > 10_000) {
    warnedAt = Date.now();
    console.error(`[mongo] the database does not answer: ${name}: ${message}`);
  }
  throw Object.assign(
    new ZenithError(
      ZenithErrorCode.CONNECTION_FAILED,
      "The database does not answer right now. Try again.",
      503,
    ),
    { cause: e },
  );
}

/** Whether the server makes collections of this kind: some ignore the option, others refuse it. */
export async function makesCollections(
  db: Db,
  options: CreateCollectionOptions,
  isKind: (c: { type?: string; options?: { capped?: boolean } }) => boolean,
): Promise<boolean> {
  const name = `_zenith_probe_${crypto.randomUUID()}`;
  try {
    await db.createCollection(name, options);
    const [made] = await db.listCollections({ name }, { nameOnly: false }).toArray();
    return !!made && isKind(made as Parameters<typeof isKind>[0]);
  } catch (e) {
    // Only a refusal of the option says it cannot. A lost connection (no code) or a missing right (13) says nothing.
    const code = (e as { code?: unknown }).code;
    if (typeof code !== "number" || code === 13) throw e;
    return false;
  } finally {
    await db.collection(name).drop().catch(() => {});
  }
}

/** The calls of this process that the database has not answered. */
const unanswered = new Set<Promise<unknown>>();
/** The last write that ran again: the next one waits for it. */
let turn: Promise<unknown> = Promise.resolve();

/**
 * PostgreSQL ends one of the writes that wait for each other, and undoes it: that one runs again. MongoDB never says so.
 * PostgreSQL frees one a second, and one that returns before the others are out takes the place of the one freed: the knot
 * never ends. So it comes back when this process has none in it, one at a time, and later each time for the other replicas.
 *
 * A `findOneAndUpdate` that a unique index refuses comes from FerretDB in PostgreSQL's words, without MongoDB's 11000:
 * it gets that code here, or a repeated value would be a failure of the server.
 */
export async function retryDeadlock<T>(fn: () => Promise<T>, forMs = 30_000): Promise<T> {
  const call = () => {
    const answer = fn();
    unanswered.add(answer);
    return answer.finally(() => unanswered.delete(answer));
  };
  let run = call;
  let end: number | undefined;
  for (let wait = 500;; wait = Math.min(wait * 2, 4000)) {
    try {
      return await run();
    } catch (e) {
      if (/violates (exclusion|unique) constraint/i.test(String((e as Error)?.message))) {
        throw Object.assign(e as Error, { code: 11000 });
      }
      if (!/deadlock detected/i.test(String((e as Error)?.message))) throw e;
      await Promise.allSettled(unanswered);
      end ??= Date.now() + forMs;
      const pause = wait * (0.5 + Math.random());
      if (Date.now() + pause > end) throw e;
      await new Promise((r) => setTimeout(r, pause));
      run = () => {
        const mine = turn.then(call);
        turn = mine.catch(() => {});
        return mine;
      };
    }
  }
}

/**
 * The time to write in an update pipeline or compare with: the database's own clock, the same for every replica. FerretDB
 * refuses `$$NOW` in the update of one document, so there it is this process's clock: replicas must have the right time.
 */
export function databaseNow(db: Db): () => Promise<"$$NOW" | Date> {
  let own: Promise<boolean> | undefined;
  return async () => {
    own ??= db.command({ buildInfo: 1 }).then((info) => !info.ferretdb, (e) => {
      own = undefined;
      throw e;
    });
    return await own ? "$$NOW" : new Date();
  };
}
