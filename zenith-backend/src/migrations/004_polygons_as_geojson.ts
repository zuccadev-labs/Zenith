/**
 * Migration 004 — Polygons as GeoJSON
 *
 * Until 0.11, MongoDB kept a Parse Polygon as the JSON object the client sent, which `$geoIntersects` does not see. The
 * adapter now writes it as a GeoJSON polygon (adapters/database/mongo-values.ts), and this migration turns the ones
 * already there into it. Reads accept both forms. On ScyllaDB it does nothing.
 *
 * @module
 */
import type { ZenithMigration } from "../traits/migration/migration.trait.ts";

export const polygonsAsGeoJsonMigration: ZenithMigration = {
  name: "004_polygons_as_geojson",
  up: async (db) => {
    await db.normalizeStoredValues();
  },
  // Reads accept both forms: going back would gain nothing.
  down: async () => {},
};
