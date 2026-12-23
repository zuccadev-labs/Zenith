/**
 * Data migrations of the e-commerce plugin.
 *
 * `ecommerceOwnerIdMigration` fills `ownerId` in `Cart` and `Order` documents written before the
 * plugin compared owners by `ownerId`: it copies the id of their `user` pointer (or of Parse
 * Server's `_p_user: "_User$<id>"`). Until then only the master key reaches those carts and their
 * owners do not see those orders.
 *
 * - Idempotent: it only writes where `ownerId` is still missing, with a conditional update, so a
 *   second run (or a cart that got an owner meanwhile) changes nothing.
 * - Reversible: what it filled carries `_ownerIdMigrated: true`; `down` removes `ownerId` only there.
 *
 * In a project: `migrations/<date>_ecommerce_owner_id.ts` with
 * `export const { up, down } = ecommerceOwnerIdMigration;`, then `zen migrate run`.
 */
import type { ZenithMigration } from "../traits/migration/migration.trait.ts";

const CLASSES = ["Cart", "Order"] as const;
const PAGE = 500;

/** The subset of the `db` layer the migration uses. */
export interface MigrationDb {
  find(
    cls: string,
    where?: Record<string, unknown>,
    opts?: { limit?: number; skip?: number },
  ): Promise<Record<string, any>[]>;
  updateIf(
    cls: string,
    objectId: string,
    conditions: Record<string, unknown>,
    data: Record<string, unknown>,
  ): Promise<unknown>;
  update(cls: string, filter: string, data: Record<string, unknown>): Promise<unknown>;
}

/** The owner's id from `user` (a pointer) or from Parse Server's `_p_user`. */
export function ownerOf(doc: Record<string, any>): string | undefined {
  const pointer = doc.user;
  if (pointer && typeof pointer === "object" && typeof pointer.objectId === "string") {
    return pointer.objectId || undefined;
  }
  if (typeof pointer === "string" && pointer) return pointer;
  const parse = doc._p_user;
  if (typeof parse === "string" && parse.startsWith("_User$")) {
    return parse.slice("_User$".length) || undefined;
  }
  return undefined;
}

/** Every document of `cls`, read in pages before anything is written (the pages do not shift). */
async function readAll(db: MigrationDb, cls: string, where: Record<string, unknown> = {}) {
  const all: Record<string, any>[] = [];
  for (let skip = 0;; skip += PAGE) {
    const page = await db.find(cls, where, { limit: PAGE, skip });
    all.push(...page);
    if (page.length < PAGE) return all;
  }
}

/** Fills `ownerId`. Returns how many documents of each class it changed. */
export async function backfillOwnerId(db: MigrationDb): Promise<Record<string, number>> {
  const changed: Record<string, number> = {};
  for (const cls of CLASSES) {
    changed[cls] = 0;
    const docs = (await readAll(db, cls)).filter((d) => !d.ownerId && ownerOf(d));
    for (const doc of docs) {
      const won = await db.updateIf(cls, doc.objectId, { ownerId: null }, {
        ownerId: ownerOf(doc),
        _ownerIdMigrated: true,
      });
      if (won) changed[cls]++;
    }
  }
  return changed;
}

/** Removes the `ownerId` that {@link backfillOwnerId} filled, and only that one. */
export async function revertOwnerId(db: MigrationDb): Promise<Record<string, number>> {
  const reverted: Record<string, number> = {};
  for (const cls of CLASSES) {
    const docs = await readAll(db, cls, { _ownerIdMigrated: true });
    for (const doc of docs) {
      await db.update(cls, doc.objectId, {
        ownerId: { __op: "Delete" },
        _ownerIdMigrated: { __op: "Delete" },
      });
    }
    reverted[cls] = docs.length;
  }
  return reverted;
}

/**
 * Fills `ownerId` in `Cart` and `Order` documents from their `user` pointer; idempotent, and
 * `down` removes only what it filled. In a project:
 * `export const { up, down } = ecommerceOwnerIdMigration;`, then `zen migrate run`.
 */
export const ecommerceOwnerIdMigration: ZenithMigration = {
  name: "ecommerce_001_owner_id",
  up: async (db) => {
    const changed = await backfillOwnerId(db);
    console.log(`[Ecommerce migration] ownerId filled: ${JSON.stringify(changed)}`);
  },
  down: async (db) => {
    const reverted = await revertOwnerId(db);
    console.log(`[Ecommerce migration] ownerId removed: ${JSON.stringify(reverted)}`);
  },
};
