/**
 * Migration 002 — Parse values as BSON
 *
 * Until 0.2, MongoDB kept `createdAt` as an ISO string (and `updatedAt` as a string until the first update, a date
 * after it), and Parse Dates and GeoPoints as the JSON objects the client sent. Queries on dates compared strings
 * with dates and `$nearSphere` had no index to use. This migration leaves every collection as the adapter now
 * writes it (adapters/database/mongo-values.ts): timestamps and Parse Dates as BSON dates, GeoPoints as GeoJSON
 * points. Reads accept both forms, so the server answers the same before and after it runs.
 *
 * On adapters that do not store Parse values natively (ScyllaDB) it does nothing.
 *
 * @module
 */
import type { ZenithMigration } from "../traits/migration/migration.trait.ts";

export const parseValuesAsBsonMigration: ZenithMigration = {
  name: "002_parse_values_as_bson",
  up: async (db) => {
    const { collections } = await db.normalizeStoredValues();
    console.log(`[Migration 002] Parse values stored as BSON in ${collections} collection(s).`);
  },
  // Reads accept both forms: going back to strings would gain nothing.
  down: async () => {},
};
