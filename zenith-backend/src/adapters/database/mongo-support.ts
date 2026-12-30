/**
 * @module @zenith/adapters/database/mongo-support
 *
 * What a server that speaks MongoDB's protocol without being MongoDB (FerretDB on PostgreSQL, Amazon DocumentDB) does
 * differently. It is asked, not guessed from its name or version.
 */
import type { CreateCollectionOptions, Db } from "mongodb";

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

/**
 * PostgreSQL ends one of two writes that wait for each other, and undoes it: that one runs again. MongoDB never says so.
 * By time and not by count: the other one always goes on, and while a new collection gets its indexes there are many.
 */
export async function retryDeadlock<T>(fn: () => Promise<T>, forMs = 20_000): Promise<T> {
  const end = Date.now() + forMs;
  for (let i = 1;; i++) {
    try {
      return await fn();
    } catch (e) {
      if (Date.now() >= end || !/deadlock detected/i.test(String((e as Error)?.message))) throw e;
      await new Promise((r) => setTimeout(r, Math.min(i, 10) * (20 + Math.random() * 50)));
    }
  }
}
