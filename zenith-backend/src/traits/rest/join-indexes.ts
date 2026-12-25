/** The indexes of a Relation's join collection: one row per pair, and a lookup by member. */
// deno-lint-ignore no-explicit-any
export async function createJoinIndexes(db: any, join: string): Promise<void> {
  if (typeof db.createIndex !== "function") return;
  if (typeof db.supports === "function" && !db.supports("createIndex")) return;
  await db.createIndex(join, { owningId: 1, relatedId: 1 }, { unique: true });
  await db.createIndex(join, { relatedId: 1 });
}
