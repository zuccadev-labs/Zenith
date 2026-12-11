/**
 * How Parse values are stored in MongoDB and how a Parse `where` becomes a MongoDB filter (mongo-values.ts), and
 * how the CRUD answers dates (forClient). No database: the integration test runs the same against MongoDB.
 */
import { assert, assertEquals, assertInstanceOf, assertThrows } from "@std/assert";
import { ObjectId } from "mongodb";
import {
  EARTH_RADIUS_M,
  fromStoredDoc,
  GeoQueryError,
  mongoFilter,
  nearFields,
  toStoredDoc,
} from "../../src/adapters/database/mongo-values.ts";
import { forClient } from "../../src/traits/rest/crud.guard.ts";

const ISO = "2026-03-01T10:00:00.000Z";
const point = { __type: "GeoPoint", latitude: 40.4, longitude: -3.7 };

Deno.test("stored values: timestamps and Parse Dates as dates, GeoPoints as GeoJSON", () => {
  const stored = toStoredDoc({
    createdAt: ISO,
    updatedAt: ISO,
    due: { __type: "Date", iso: ISO },
    place: point,
    list: [{ __type: "Date", iso: ISO }],
    nested: { at: { __type: "Date", iso: ISO } },
    note: ISO, // a plain string stays a string: only timestamps are parsed
    bad: { __type: "Date", iso: "yesterday" },
  });
  assertInstanceOf(stored.createdAt, Date);
  assertInstanceOf(stored.updatedAt, Date);
  assertInstanceOf(stored.due, Date);
  assertInstanceOf(stored.list[0], Date);
  assertInstanceOf(stored.nested.at, Date);
  assertEquals(stored.place, { type: "Point", coordinates: [-3.7, 40.4] });
  assertEquals(stored.note, ISO);
  assertEquals(stored.bad, { __type: "Date", iso: "yesterday" });
});

Deno.test("read back: timestamps as ISO strings, other dates as Date, GeoJSON as GeoPoint", () => {
  const id = new ObjectId();
  const doc = fromStoredDoc({
    _id: id,
    createdAt: new Date(ISO),
    updatedAt: ISO, // stored as a string before migration 002: read unchanged
    due: new Date(ISO),
    place: { type: "Point", coordinates: [-3.7, 40.4] },
    shape: { type: "Point", coordinates: [1, 2], extra: true }, // not exactly a point: left alone
  })!;
  assertEquals(doc.objectId, id.toString());
  assertEquals(doc.createdAt, ISO);
  assertEquals(doc.updatedAt, ISO);
  assertInstanceOf(doc.due, Date);
  assertEquals(doc.place, point);
  assertEquals(doc.shape.extra, true);
});

Deno.test("the CRUD answers dates as Parse: timestamps as strings, the rest as {__type: Date}", () => {
  const out = forClient({
    objectId: "a",
    createdAt: new Date(ISO),
    due: new Date(ISO),
    nested: [{ at: new Date(ISO) }],
  });
  assertEquals(out, {
    objectId: "a",
    createdAt: ISO,
    due: { __type: "Date", iso: ISO },
    nested: [{ at: { __type: "Date", iso: ISO } }],
  });
});

Deno.test("filters: Parse Dates in constraints, timestamps as dates, objectId as _id", () => {
  const id = "65a1b2c3d4e5f60718293a4b";
  const f = mongoFilter({
    due: { $lt: { __type: "Date", iso: ISO }, $in: [{ __type: "Date", iso: ISO }] },
    createdAt: { $gte: ISO },
    objectId: { $in: [id, "custom-id"] },
    $or: [{ updatedAt: { __type: "Date", iso: ISO } }, { objectId: id }],
  });
  assertInstanceOf(f.due.$lt, Date);
  assertInstanceOf(f.due.$in[0], Date);
  assertInstanceOf(f.createdAt.$gte, Date);
  assertInstanceOf(f._id.$in[0], ObjectId);
  assertEquals(f._id.$in[1], "custom-id");
  assertInstanceOf(f.$or[0].updatedAt, Date);
  assertInstanceOf(f.$or[1]._id, ObjectId);
  assert(!("objectId" in f));
});

Deno.test("filters: $nearSphere with a distance in meters; without one, no $maxDistance", () => {
  const f = mongoFilter({ place: { $nearSphere: point, $maxDistanceInKilometers: 10 } });
  assertEquals(f.place.$nearSphere.$geometry, { type: "Point", coordinates: [-3.7, 40.4] });
  assert(Math.abs(f.place.$nearSphere.$maxDistance - (10 / 6371) * EARTH_RADIUS_M) < 1e-6);
  const g = mongoFilter({ place: { $nearSphere: point } });
  assertEquals(Object.keys(g.place.$nearSphere), ["$geometry"]);
  assertEquals(nearFields({ $and: [{ place: { $nearSphere: point } }] }), ["place"]);
});

Deno.test("filters: a count turns $nearSphere into $geoWithin a sphere (countDocuments refuses $near)", () => {
  const f = mongoFilter(
    { place: { $nearSphere: point, $maxDistanceInRadians: 0.1 } },
    { count: true },
  );
  assertEquals(f.place, { $geoWithin: { $centerSphere: [[-3.7, 40.4], 0.1] } });
});

Deno.test("filters: $within $box and $geoWithin as GeoJSON polygons (a 2dsphere index serves them)", () => {
  const sw = { __type: "GeoPoint", latitude: 40, longitude: -4 };
  const ne = { __type: "GeoPoint", latitude: 41, longitude: -3 };
  const f = mongoFilter({ place: { $within: { $box: [sw, ne] } } });
  assertEquals(f.place.$geoWithin.$geometry.coordinates[0], [
    [-4, 40],
    [-3, 40],
    [-3, 41],
    [-4, 41],
    [-4, 40],
  ]);
  const poly = mongoFilter({ place: { $geoWithin: { $polygon: [sw, ne, point] } } });
  assertEquals(poly.place.$geoWithin.$geometry.type, "Polygon");
  const sphere = mongoFilter({ place: { $geoWithin: { $centerSphere: [point, 0.01] } } });
  assertEquals(sphere.place.$geoWithin.$centerSphere, [[-3.7, 40.4], 0.01]);
  assertThrows(() => mongoFilter({ place: { $nearSphere: { latitude: 1 } } }), GeoQueryError);
  assertThrows(() => mongoFilter({ place: { $within: { $box: [ne, sw] } } }), GeoQueryError);
});

Deno.test("filters: subqueries and $relatedTo never reach MongoDB unresolved", () => {
  assertThrows(() => mongoFilter({ post: { $inQuery: { className: "Post", where: {} } } }));
  assertThrows(() => mongoFilter({ $relatedTo: { object: {}, key: "likes" } }));
});

Deno.test("mongoFilter: a pointer matches every key order it may have been stored in", () => {
  const p = { __type: "Pointer", className: "_User", objectId: "u1" };
  const f = mongoFilter({ owner: p, other: { $in: [p, "x"] }, third: { $ne: p } });
  assertEquals((f.owner as any).$in.length, 6);
  assert(
    (f.owner as any).$in.some((v: any) => Object.keys(v).join() === "objectId,className,__type"),
  );
  assertEquals((f.other as any).$in.length, 7);
  assertEquals((f.third as any).$nin.length, 6);
});

Deno.test("mongoFilter: $all of pointers matches each pointer in any key order", () => {
  const p = { __type: "Pointer", className: "_User", objectId: "u1" };
  const q = { __type: "Pointer", className: "_User", objectId: "u2" };
  const f = mongoFilter({ watchers: { $all: [p, q] } }) as any;
  assertEquals(f.watchers.$all.length, 2);
  for (const item of f.watchers.$all) assertEquals(item.$elemMatch.$in.length, 6);
  assert(
    f.watchers.$all[0].$elemMatch.$in.some((v: any) =>
      Object.keys(v).join() === "objectId,className,__type" && v.objectId === "u1"
    ),
  );
  // Without pointers, $all stays as it was.
  assertEquals((mongoFilter({ tags: { $all: ["a", "b"] } }) as any).tags.$all, ["a", "b"]);
});
