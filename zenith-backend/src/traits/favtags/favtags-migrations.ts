/**
 * Data migration of the tags: every `Tag` gets a `scope`.
 *
 * Tags had no owner and no ACL: global, or loosely tied to a workspace by `workspaceId`, and only the master key
 * reached them. Now a tag is `personal` (its `owner`), `workspace` (its `workspaceId`'s active members read it, its
 * admins manage it) or `global` (the master key's). A tag from before has no owner, so it cannot become anyone's:
 *
 * - Which ones: tags without `scope`. They become `global` (master key only, as they were), marked with
 *   `legacyScope: true`. The runtime already reads a tag without `scope` as `global`, so the migration only makes
 *   it explicit (and queryable); a server that has not run it yet exposes nothing more.
 * - Idempotent: a second run finds no tag without `scope`.
 * - Reversible: `down` removes `scope` and `legacyScope` from the tags `up` marked. Tags created afterwards keep
 *   their `scope` and `owner`; the previous version of the engine ignores both (its tag routes are master only).
 */
import type { ZenithMigration } from "../migration/migration.trait.ts";

const PAGE = 500;

/** The subset of the `db` layer the migration uses. */
export interface TagMigrationDb {
  find(
    cls: string,
    where?: Record<string, unknown>,
    opts?: { limit?: number; skip?: number },
  ): Promise<Record<string, any>[]>;
  update(cls: string, filter: Record<string, unknown>, data: Record<string, any>): Promise<unknown>;
}

/** Every tag, read in pages before anything is written. */
async function readAll(db: TagMigrationDb): Promise<Record<string, any>[]> {
  const all: Record<string, any>[] = [];
  for (let skip = 0;; skip += PAGE) {
    const page = await db.find("Tag", {}, { limit: PAGE, skip });
    all.push(...page);
    if (page.length < PAGE) return all;
  }
}

/** Marks the tags without `scope` as `global` (legacy). */
export async function scopeLegacyTags(db: TagMigrationDb): Promise<{ scoped: number }> {
  let scoped = 0;
  for (const tag of await readAll(db)) {
    if (tag.scope !== undefined && tag.scope !== null) continue;
    await db.update("Tag", { objectId: tag.objectId }, { scope: "global", legacyScope: true });
    scoped++;
  }
  return { scoped };
}

/** Undoes `scopeLegacyTags`: the tags it marked lose `scope` and `legacyScope`. */
export async function unscopeLegacyTags(db: TagMigrationDb): Promise<{ restored: number }> {
  let restored = 0;
  for (const tag of await readAll(db)) {
    if (tag.legacyScope !== true) continue;
    await db.update("Tag", { objectId: tag.objectId }, {
      scope: { __op: "Delete" },
      legacyScope: { __op: "Delete" },
    });
    restored++;
  }
  return { restored };
}

/** Registered by the favtags trait when the migration trait is composed. */
export const tagScopeMigration: ZenithMigration = {
  name: "favtags_001_tag_scope",
  up: async (db) => {
    console.log(
      `[favtags migration] legacy tags scoped: ${JSON.stringify(await scopeLegacyTags(db))}`,
    );
  },
  down: async (db) => {
    console.log(
      `[favtags migration] legacy tags unscoped: ${JSON.stringify(await unscopeLegacyTags(db))}`,
    );
  },
};
