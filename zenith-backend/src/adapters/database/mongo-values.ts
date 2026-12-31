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
 * - A Parse Polygon (`{__type: "Polygon", coordinates: [[latitude, longitude], …]}`): a GeoJSON polygon of one ring,
 *   closed, that is read back closed. It keeps its `__type`, so that the GeoJSON an app stores as an object of its own
 *   is not taken for one.
 */
import { ObjectId } from "mongodb";
import {
  boxOf,
  containedByOf,
  EARTH_RADIUS_M,
  GEO_DISTANCE,
  GeoQueryError,
  geoWithinOf,
  intersectsOf,
  isAllRegex,
  isGeoPoint,
  isoDate,
  isPlain,
  isPolygon,
  isRelativeTime,
  lngLat,
  maxRadians,
  RELATIVE_OPS,
  relativeTimeOf,
  textOf,
  TIMESTAMPS,
} from "./parse-values.ts";

export {
  EARTH_RADIUS_M,
  GeoQueryError,
  isGeoPoint,
  isoDate,
  isParseDate,
  isPlain,
  TIMESTAMPS,
} from "./parse-values.ts";

type Doc = Record<string, any>;

const isStoredPoint = (v: unknown): v is { type: "Point"; coordinates: [number, number] } =>
  isPlain(v) && v.type === "Point" && Object.keys(v).length === 2 && Array.isArray(v.coordinates) &&
  v.coordinates.length === 2 && v.coordinates.every((n: unknown) => typeof n === "number");

const isStoredPolygon = (v: Doc): v is { coordinates: [[number, number][]] } =>
  v.__type === "Polygon" && v.type === "Polygon" && Array.isArray(v.coordinates?.[0]);

/** The ring, ending where it starts. */
const closed = (ring: [number, number][]): [number, number][] => {
  const [a, z] = [ring[0], ring[ring.length - 1]];
  return a[0] === z[0] && a[1] === z[1] ? ring : [...ring, a];
};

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
  if (isPolygon(v)) {
    return {
      __type: "Polygon",
      type: "Polygon",
      coordinates: [closed(v.coordinates).map(([lat, lng]) => [lng, lat])],
    };
  }
  if (isBarePointer(v)) return { __type: "Pointer", className: v.className, objectId: v.objectId };
  const out: Doc = {};
  for (const [k, x] of Object.entries(v)) out[k] = toStored(x);
  return out;
}

/** A stored value as Zenith reads it: GeoJSON points become GeoPoints, polygons Polygons; dates stay `Date`. */
export function fromStored(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(fromStored);
  if (!isPlain(v)) return v;
  if (isStoredPoint(v)) {
    return { __type: "GeoPoint", latitude: v.coordinates[1], longitude: v.coordinates[0] };
  }
  if (isStoredPolygon(v)) {
    return { __type: "Polygon", coordinates: v.coordinates[0].map(([lng, lat]) => [lat, lng]) };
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

/**
 * A row of an aggregation. Its `_id` may be what `$group` grouped by, given as Parse Server gives it: the id of a
 * pointer, and any other value as it is.
 */
export function fromAggregate(row: Doc): Doc {
  const out = fromStoredDoc(row)!;
  if (!("_id" in row)) return out;
  const id = row._id;
  out.objectId = id instanceof ObjectId
    ? id.toString()
    : isPointerValue(id)
    ? id.objectId
    : id === undefined
    ? null
    : fromStored(id);
  return out;
}

/** An objectId as the `_id` it is stored under: 24 hex characters are an ObjectId, anything else a string. */
export const toId = (id: unknown): unknown =>
  typeof id === "string" && /^[0-9a-f]{24}$/i.test(id) ? new ObjectId(id) : id;

const ID_OPS = new Set(["$eq", "$ne", "$in", "$nin"]);
const polygon = (ring: [number, number][]) => ({
  $geometry: { type: "Polygon", coordinates: [closed(ring)] },
});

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
      const [[w, s], [e, n]] = boxOf(v);
      out.$geoWithin = polygon([[w, s], [e, s], [e, n], [w, n]]);
    } else if (op === "$geoWithin") {
      const g = geoWithinOf(v);
      out.$geoWithin = "polygon" in g
        ? polygon(g.polygon)
        : { $centerSphere: [g.center, g.radians] };
    } else if (op === "$geoIntersects") {
      out.$geoIntersects = { $geometry: { type: "Point", coordinates: intersectsOf(v) } };
    } else if (op === "$containedBy") {
      // No value outside the list. As in Parse Server, it also holds for a field that is missing or is not an array.
      const list = containedByOf(v).flatMap((x) => queryForms(x, value));
      out.$not = { $elemMatch: { $nin: list } };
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
    } else if (RELATIVE_OPS.has(op) && isRelativeTime(v)) {
      out[op] = relativeTimeOf(v);
    } else if (op === "$all" && isAllRegex(v)) {
      out.$all = v.map((x) => ({ $elemMatch: { $regex: x.$regex } }));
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

export const ONE_TEXT = "A query takes one $text at most.";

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
    } else if (isPlain(v) && "$text" in v) {
      // MongoDB has one `$text` per query, that names no field: it searches the text index of the collection.
      if (out.$text) throw new GeoQueryError(ONE_TEXT);
      const { $text, ...rest } = v;
      out.$text = textOf($text);
      if (Object.keys(rest).length) Object.assign(out, mongoFilter({ [k]: rest }, opts));
    } else {
      out[k === "objectId" ? "_id" : k] = fieldCondition(k, v, opts.count === true);
    }
  }
  return out;
}

/** The server is not MongoDB and refuses a `$nearSphere` next to an `$or`, such as the one of an ACL. */
export const isNearRefusal = (e: unknown) =>
  /geo \$near must be top-level/i.test(String((e as Error)?.message ?? ""));

/** A filter with a `$nearSphere` as the `$geoNear` stage that finds the same, in the same order. */
export function geoNearStage(filter: Doc): Doc | undefined {
  let field = "";
  let near: Doc | undefined;
  const without = (f: Doc): Doc =>
    Object.fromEntries(
      Object.entries(f).flatMap(([k, v]) => {
        if (k === "$and") {
          const and = (v as Doc[]).map(without).filter((c) => Object.keys(c).length);
          return and.length ? [[k, and]] : [];
        }
        if (near || !isPlain(v) || !("$nearSphere" in v)) return [[k, v]];
        const { $nearSphere, ...rest } = v;
        field = k;
        near = $nearSphere as Doc;
        return Object.keys(rest).length ? [[k, rest]] : [];
      }),
    );
  const query = without(filter);
  if (!near) return undefined;
  return {
    near: near.$geometry,
    key: field,
    spherical: true,
    distanceField: "__distance",
    query,
    ...("$maxDistance" in near ? { maxDistance: near.$maxDistance } : {}),
  };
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
