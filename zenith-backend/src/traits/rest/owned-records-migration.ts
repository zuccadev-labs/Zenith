/**
 * The data migration that gives old business records an ACL (`owned-records.ts`). Before the CRM, ERP, calendar and
 * email routes were open to users, their records were written without one; a record without an ACL is the master
 * key's only, so their owners would stop seeing them. Each piece names its classes and how to find the owner of a
 * record; the migration writes that ACL.
 *
 * - Which ones: records without an `ACL` whose owner can be found. A record without an owner is left as it is,
 *   readable only with the master key.
 * - Idempotent: a conditional update writes only where `ACL` is still missing, so a second run (or a record that got
 *   an ACL meanwhile) changes nothing.
 * - Reversible: what it wrote carries `_aclMigrated: true`; `down` removes the ACL only there.
 */
import type { ZenithMigration } from "../migration/migration.trait.ts";
import type { Acl } from "./crud.guard.ts";

const PAGE = 500;

/** The subset of the `db` layer the migration uses. */
export interface AclMigrationDb {
  find(
    cls: string,
    where?: Record<string, unknown>,
    opts?: { limit?: number; skip?: number },
  ): Promise<Record<string, any>[]>;
  read(cls: string, objectId: string): Promise<Record<string, any> | null>;
  updateIf(
    cls: string,
    objectId: string,
    conditions: Record<string, unknown>,
    data: Record<string, unknown>,
  ): Promise<unknown>;
  update(cls: string, filter: string, data: Record<string, unknown>): Promise<unknown>;
}

/** One class to migrate and the ACL of each of its records (`null`: no owner found, leave it). */
export interface AclBackfill {
  className: string;
  aclOf: (doc: Record<string, any>, db: AclMigrationDb) => Promise<Acl | null> | Acl | null;
}

/** The user id of a `_User` pointer, an id string, or Parse Server's `_p_<field>: "_User$<id>"`. */
export function userIdOf(doc: Record<string, any>, field: string): string | undefined {
  const v = doc?.[field];
  if (v && typeof v === "object" && typeof v.objectId === "string" && v.objectId) {
    return v.objectId;
  }
  if (typeof v === "string" && v) return v;
  const parse = doc?.[`_p_${field}`];
  if (typeof parse === "string" && parse.startsWith("_User$")) {
    return parse.slice("_User$".length) || undefined;
  }
  return undefined;
}

/** An ACL that lets `readWrite` read and write and `readOnly` read; `null` when it names nobody. */
export function aclFor(readWrite: (string | undefined)[], readOnly: (string | undefined)[] = []) {
  const acl: Acl = {};
  for (const id of readOnly) if (id) acl[id] = { r: true };
  for (const id of readWrite) if (id) acl[id] = { r: true, w: true };
  return Object.keys(acl).length ? acl : null;
}

/** Every document of `cls` matching `where`, read in pages before anything is written. */
async function readAll(db: AclMigrationDb, cls: string, where: Record<string, unknown> = {}) {
  const all: Record<string, any>[] = [];
  for (let skip = 0;; skip += PAGE) {
    const page = await db.find(cls, where, { limit: PAGE, skip });
    all.push(...page);
    if (page.length < PAGE) return all;
  }
}

/** Writes the ACL of every record without one. Returns how many records of each class it changed. */
export async function backfillAcl(
  db: AclMigrationDb,
  classes: readonly AclBackfill[],
): Promise<Record<string, number>> {
  const changed: Record<string, number> = {};
  for (const { className, aclOf } of classes) {
    changed[className] = 0;
    const docs = (await readAll(db, className)).filter((d) =>
      d.ACL === undefined || d.ACL === null
    );
    for (const doc of docs) {
      const acl = await aclOf(doc, db);
      if (!acl) continue;
      const won = await db.updateIf(className, doc.objectId, { ACL: null }, {
        ACL: acl,
        _aclMigrated: true,
      });
      if (won) changed[className]++;
    }
  }
  return changed;
}

/** Removes the ACL that {@link backfillAcl} wrote, and only that one. */
export async function revertAcl(
  db: AclMigrationDb,
  classes: readonly AclBackfill[],
): Promise<Record<string, number>> {
  const reverted: Record<string, number> = {};
  for (const { className } of classes) {
    const docs = await readAll(db, className, { _aclMigrated: true });
    for (const doc of docs) {
      await db.update(className, doc.objectId, {
        ACL: { __op: "Delete" },
        _aclMigrated: { __op: "Delete" },
      });
    }
    reverted[className] = docs.length;
  }
  return reverted;
}

/** A registered migration `name` that backfills the ACL of `classes()` (built anew for each run). */
export function aclBackfillMigration(
  name: string,
  label: string,
  classes: () => readonly AclBackfill[],
): ZenithMigration {
  return {
    name,
    up: async (db) => {
      const changed = await backfillAcl(db, classes());
      console.log(`[${label} migration] ACL from the owner: ${JSON.stringify(changed)}`);
    },
    down: async (db) => {
      const reverted = await revertAcl(db, classes());
      console.log(`[${label} migration] migrated ACL removed: ${JSON.stringify(reverted)}`);
    },
  };
}

/**
 * The ACL of a record that belongs to a channel (`channelId`): the one the channel's creator gets. Channels are
 * read once per `viaChannel` call (one run).
 */
export function viaChannel(channelClass: string): AclBackfill["aclOf"] {
  const cache = new Map<string, Promise<Record<string, any> | null>>();
  return async (doc, db) => {
    const id = typeof doc.channelId === "string" ? doc.channelId : "";
    if (!id) return null;
    if (!cache.has(id)) cache.set(id, db.read(channelClass, id).catch(() => null));
    const channel = await cache.get(id)!;
    return channel ? aclFor([userIdOf(channel, "createdBy")]) : null;
  };
}
