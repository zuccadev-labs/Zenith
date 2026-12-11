/**
 * @module @zenith/adapters/database/mongo-values
 *
 * How Parse values are stored in MongoDB and read back, and how a Parse `where` becomes a MongoDB filter. Pure
 * functions, tested without a database (tests/unit/mongo-values.test.ts).
 *
 * Storage, as Parse Server stores them:
 *
 * - `createdAt` and `updatedAt`: BSON dates. They are read back as ISO strings (a stored ISO string, from before
 *   migration 002, is read back unchanged).
 * - A Parse Date (`{__type: "Date", iso}`): a BSON date. It is read back as a JavaScript `Date`; the REST CRUD
 *   answers it as `{__type: "Date", iso}`.
 * - A Parse GeoPoint (`{__type: "GeoPoint", latitude, longitude}`): a GeoJSON point
 *   (`{type: "Point", coordinates: [longitude, latitude]}`), which a `2dsphere` index can serve. It is read back as
 *   the Parse GeoPoint. A plain object with exactly `type: "Point"` and two numeric coordinates is read as a
 *   GeoPoint too.
 */
import { ObjectId } from "mongodb";

type Doc = Record<string, any>;

/** The timestamps the server owns: stored as dates, answered as ISO strings. */
export const TIMESTAMPS = new Set(["createdAt", "updatedAt"]);

/** Meters per radian on the Earth's surface (mean radius, as the Parse SDKs use: 6371 km). */
export const EARTH_RADIUS_M = 6_371_000;
const MILES_PER_RADIAN = 3958.8;
const KM_PER_RADIAN = 6371.0;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;

/** A plain JSON object (not a Date, ObjectId, Buffer, class instance…). */
export const isPlain = (v: unknown): v is Doc => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

/** The `Date` of an ISO 8601 string with a time and zone, or `null`. */
export function isoDate(v: unknown): Date | null {
  if (typeof v !== "string" || !ISO_DATE.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A Parse Date (`{__type: "Date", iso}`) with a valid ISO string. */
export const isParseDate = (v: unknown): v is { __type: "Date"; iso: string } =>
  isPlain(v) && v.__type === "Date" && isoDate(v.iso) !== null;

/** A Parse GeoPoint with numbers in range. */
export const isGeoPoint = (
  v: unknown,
): v is { __type: "GeoPoint"; latitude: number; longitude: number } =>
  isPlain(v) && v.__type === "GeoPoint" && typeof v.latitude === "number" &&
  typeof v.longitude === "number" && Math.abs(v.latitude) <= 90 && Math.abs(v.longitude) <= 180;

const isStoredPoint = (v: unknown): v is { type: "Point"; coordinates: [number, number] } =>
  isPlain(v) && v.type === "Point" && Object.keys(v).length === 2 && Array.isArray(v.coordinates) &&
  v.coordinates.length === 2 && v.coordinates.every((n: unknown) => typeof n === "number");

/** `[longitude, latitude]` of a GeoPoint, or of a `[longitude, latitude]` pair. */
function lngLat(p: unknown): [number, number] {
  if (isGeoPoint(p)) return [p.longitude, p.latitude];
  if (Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number")) {
    return [p[0], p[1]];
  }
  throw new GeoQueryError('Expected a GeoPoint ({__type: "GeoPoint", latitude, longitude}).');
}

/** A geo condition that cannot be run: the CRUD answers it as 102 (invalid query). */
export class GeoQueryError extends Error {}

/** A bare Parse Pointer: exactly `__type`, `className` and `objectId`, in any order. */
const isBarePointer = (v: Doc): boolean =>
  v.__type === "Pointer" && typeof v.className === "string" && typeof v.objectId === "string" &&
  Object.keys(v).length === 3;

const POINTER_ORDERS = [
  ["__type", "className", "objectId"],
  ["__type", "objectId", "className"],
  ["className", "__type", "objectId"],
  ["className", "objectId", "__type"],
  ["objectId", "__type", "className"],
  ["objectId", "className", "__type"],
] as const;

/**
 * A pointer in every key order. Before pointers were stored in one order (`__type`, `className`, `objectId`), Cloud
 * Code could store them in any; a query or a `Remove` matches all of them, so no stored document is stranded.
 */
export function pointerForms(v: Doc): Doc[] {
  return POINTER_ORDERS.map((order) => Object.fromEntries(order.map((k) => [k, v[k]])));
}

/** Whether `v` is a bare Parse Pointer (`__type`, `className`, `objectId` and nothing else). */
export const isPointerValue = (v: unknown): v is Doc => isPlain(v) && isBarePointer(v);

/** A query value: a bare pointer is every order of it, anything else one stored value. */
const queryForms = (v: unknown, one: (x: unknown) => unknown): unknown[] =>
  isPointerValue(v) ? pointerForms(v) : [one(v)];

/**
 * A value as MongoDB stores it: Parse Dates become dates, GeoPoints GeoJSON points, and a Pointer always has its keys
 * in the order the Parse SDKs send them (`__type`, `className`, `objectId`): MongoDB compares embedded documents
 * field by field in order, so `{objectId, className, __type}` written by Cloud Code never matched a query sent by an
 * SDK, nor the other way round. The rest is walked.
 */
export function toStored(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(toStored);
  if (!isPlain(v)) return v;
  if (v.__type === "Date") return isoDate(v.iso) ?? v;
  if (isGeoPoint(v)) return { type: "Point", coordinates: [v.longitude, v.latitude] };
  if (isBarePointer(v)) return { __type: "Pointer", className: v.className, objectId: v.objectId };
  const out: Doc = {};
  for (const [k, x] of Object.entries(v)) out[k] = toStored(x);
  return out;
}

/** A stored value as Zenith reads it: GeoJSON points become GeoPoints; dates stay `Date`. */
export function fromStored(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(fromStored);
  if (!isPlain(v)) return v;
  if (isStoredPoint(v)) {
    return { __type: "GeoPoint", latitude: v.coordinates[1], longitude: v.coordinates[0] };
  }
  const out: Doc = {};
  for (const [k, x] of Object.entries(v)) out[k] = fromStored(x);
  return out;
}

/** A top-level field as stored: the timestamps as dates (from a Date, a Parse Date or an ISO string). */
export function storedField(key: string, v: unknown): unknown {
  if (TIMESTAMPS.has(key)) {
    if (v instanceof Date) return v;
    const d = isoDate(v) ?? (isPlain(v) && v.__type === "Date" ? isoDate(v.iso) : null);
    if (d) return d;
  }
  return toStored(v);
}

/** A document to insert. */
export function toStoredDoc(doc: Doc): Doc {
  const out: Doc = {};
  for (const [k, v] of Object.entries(doc)) out[k] = storedField(k, v);
  return out;
}

/** A stored document as Zenith reads it: `_id` → `objectId`, timestamps as ISO strings. */
export function fromStoredDoc(doc: Doc | null): Doc | null {
  if (!doc) return null;
  const out: Doc = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === "_id") out.objectId = v?.toString();
    else if (TIMESTAMPS.has(k) && v instanceof Date) out[k] = v.toISOString();
    else out[k] = fromStored(v);
  }
  return out;
}

/** An objectId as the `_id` it is stored under: 24 hex characters are an ObjectId, anything else a string. */
export const toId = (id: unknown): unknown =>
  typeof id === "string" && /^[0-9a-f]{24}$/i.test(id) ? new ObjectId(id) : id;

const ID_OPS = new Set(["$eq", "$ne", "$in", "$nin"]);
const GEO_DISTANCE = [
  "$maxDistance",
  "$maxDistanceInRadians",
  "$maxDistanceInMiles",
  "$maxDistanceInKilometers",
];

/** The maximum distance of a `$nearSphere`, in radians, or `undefined` when it has none. */
function maxRadians(cond: Doc): number | undefined {
  const n = (k: string) => {
    const x = cond[k];
    if (x === undefined) return undefined;
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0) {
      throw new GeoQueryError(`${k} must be a non-negative number.`);
    }
    return x;
  };
  const r = n("$maxDistanceInRadians") ?? n("$maxDistance");
  if (r !== undefined) return r;
  const mi = n("$maxDistanceInMiles");
  if (mi !== undefined) return mi / MILES_PER_RADIAN;
  const km = n("$maxDistanceInKilometers");
  return km === undefined ? undefined : km / KM_PER_RADIAN;
}

const polygon = (ring: [number, number][]) => {
  const closed = [...ring];
  const [a, z] = [ring[0], ring[ring.length - 1]];
  if (a[0] !== z[0] || a[1] !== z[1]) closed.push(a);
  return { $geometry: { type: "Polygon", coordinates: [closed] } };
};

/**
 * One field's condition as MongoDB runs it. `count`: `countDocuments` does not take `$nearSphere`, so a near
 * query becomes `$geoWithin` a sphere of its maximum distance (the same objects, unsorted).
 */
function fieldCondition(key: string, cond: unknown, count: boolean): unknown {
  const value = (v: unknown) => key === "objectId" ? idValue(v) : storedField(key, v);
  if (isPointerValue(cond)) return { $in: pointerForms(cond) };
  if (!isPlain(cond) || !Object.keys(cond).some((k) => k.startsWith("$"))) return value(cond);
  const out: Doc = {};
  for (const [op, v] of Object.entries(cond)) {
    if (op === "$nearSphere") {
      const center = lngLat(v);
      const r = maxRadians(cond);
      if (count) {
        if (r !== undefined) out.$geoWithin = { $centerSphere: [center, r] };
        else out.$exists = true;
        continue;
      }
      out.$nearSphere = {
        $geometry: { type: "Point", coordinates: center },
        ...(r === undefined ? {} : { $maxDistance: r * EARTH_RADIUS_M }),
      };
    } else if (GEO_DISTANCE.includes(op)) {
      continue; // read with $nearSphere
    } else if (op === "$within") {
      const box = (v as Doc)?.$box;
      if (!Array.isArray(box) || box.length !== 2) {
        throw new GeoQueryError("$within takes {$box: [southwest, northeast]}.");
      }
      const [[w, s], [e, n]] = [lngLat(box[0]), lngLat(box[1])];
      if (w > e) {
        throw new GeoQueryError("$box: the southwest corner must be west of the northeast one.");
      }
      out.$geoWithin = polygon([[w, s], [e, s], [e, n], [w, n]]);
    } else if (op === "$geoWithin") {
      const g = v as Doc;
      if (Array.isArray(g?.$polygon)) {
        if (g.$polygon.length < 3) throw new GeoQueryError("$polygon needs at least 3 points.");
        out.$geoWithin = polygon(g.$polygon.map(lngLat));
      } else if (Array.isArray(g?.$centerSphere) && g.$centerSphere.length === 2) {
        const r = g.$centerSphere[1];
        if (typeof r !== "number" || !Number.isFinite(r) || r < 0) {
          throw new GeoQueryError("$centerSphere takes [center, radians].");
        }
        out.$geoWithin = { $centerSphere: [lngLat(g.$centerSphere[0]), r] };
      } else {
        throw new GeoQueryError("$geoWithin takes $polygon or $centerSphere.");
      }
    } else if (
      op === "$inQuery" || op === "$notInQuery" || op === "$select" || op === "$dontSelect"
    ) {
      // Subqueries are resolved above the adapter, by the CRUD, with the ACL and CLP of the caller
      // (resolveSubqueries in traits/rest/crud.trait.ts). Running one here would read any collection unchecked.
      throw new Error(`${op} reaches the database adapter unresolved: resolve it in the CRUD`);
    } else if (op === "$regex" || op === "$options" || op === "$exists") {
      out[op] = v;
    } else if (key === "objectId" && ID_OPS.has(op)) {
      out[op] = Array.isArray(v) ? v.map(idValue) : idValue(v);
    } else if (op === "$all" && Array.isArray(v) && v.some(isPointerValue)) {
      // Contains each of them: a pointer in any of its key orders.
      // MongoDB wants every item of such an `$all` as an `$elemMatch`.
      out.$all = v.map((x) =>
        isPointerValue(x)
          ? { $elemMatch: { $in: pointerForms(x) } }
          : { $elemMatch: { $eq: value(x) } }
      );
    } else if ((op === "$in" || op === "$nin") && Array.isArray(v)) {
      out[op] = v.flatMap((x) => queryForms(x, value));
    } else if ((op === "$eq" || op === "$ne") && isPointerValue(v)) {
      // Equal to any order of the pointer (not equal to all of them).
      out[op === "$eq" ? "$in" : "$nin"] = pointerForms(v);
    } else {
      out[op] = Array.isArray(v) ? v.map(value) : value(v);
    }
  }
  return out;
}

const idValue = (v: unknown) => toId(v);

/** A Parse `where` as a MongoDB filter: `objectId` → `_id`, Parse values as stored, geo operators as GeoJSON. */
export function mongoFilter(where: Doc | undefined, opts: { count?: boolean } = {}): Doc {
  const out: Doc = {};
  for (const [k, v] of Object.entries(where ?? {})) {
    if (k === "$or" || k === "$and" || k === "$nor") {
      out[k] = (v as Doc[]).map((w) => mongoFilter(w, opts));
    } else if (k === "$relatedTo") {
      throw new Error("$relatedTo reaches the database adapter unresolved: resolve it in the CRUD");
    } else if (k.startsWith("$")) {
      out[k] = v;
    } else {
      out[k === "objectId" ? "_id" : k] = fieldCondition(k, v, opts.count === true);
    }
  }
  return out;
}

/** The fields a filter runs `$nearSphere` on (to create their `2dsphere` index when it is missing). */
export function nearFields(where: Doc | undefined): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(where ?? {})) {
    if ((k === "$and" || k === "$or") && Array.isArray(v)) out.push(...v.flatMap(nearFields));
    else if (isPlain(v) && "$nearSphere" in v) out.push(k);
  }
  return out;
}

/** MongoDB's answer to a `$nearSphere` without a `2dsphere` index on the field. */
export const isMissingGeoIndex = (e: unknown) =>
  /unable to find index for \$geoNear|\$geoNear requires a 2d or 2dsphere index/i.test(
    String((e as Error)?.message ?? ""),
  );
