/**
 * Migration 003 — No stored passwords
 *
 * Until 0.9.1, a write to `_User` with the master key kept the `password` it was given in the profile, as it came.
 * Nothing ever read it: accounts and their passwords are in engine-auth. Such writes are refused now
 * (traits/rest/users-self.ts), and this migration deletes the ones already there.
 *
 * @module
 */
import type { ZenithMigration } from "../traits/migration/migration.trait.ts";

export const noStoredPasswordsMigration: ZenithMigration = {
  name: "003_no_stored_passwords",
  up: async (db) => {
    if (db.supports("unsetField")) return await db.unsetField("_User", "password");
    for (let last = "";;) {
      const rows = await db.find("_User", last ? { objectId: { $gt: last } } : {}, {
        order: "objectId",
        limit: 500,
      });
      for (const { objectId, password } of rows) {
        if (password !== undefined && password !== null) {
          await db.update("_User", objectId, { password: null });
        }
      }
      if (rows.length < 500) return;
      last = rows[rows.length - 1].objectId;
    }
  },
  // What it deletes must not come back.
  down: async () => {},
};
