/**
 * @module @zenith/adapters/database/parse-values
 *
 * Parse values every database adapter reads the same way, whatever it stores them as: Dates, GeoPoints, the geo
 * conditions of a query and the Relation operations of a write. Pure functions, no database. The MongoDB adapter
 * (mongo-values.ts) and the ScyllaDB adapter (scylla.adapter.ts) build their storage on them.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";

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

const isLatLng = (p: unknown): p is [number, number] =>
  Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number") &&
  Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180;

/** A Parse Polygon: `coordinates` are `[latitude, longitude]` points in range, three different ones at least. */
export const isPolygon = (
  v: unknown,
): v is { __type: "Polygon"; coordinates: [number, number][] } =>
  isPlain(v) && v.__type === "Polygon" && Array.isArray(v.coordinates) &&
  v.coordinates.every(isLatLng) && new Set(v.coordinates.map(String)).size >= 3;

/** A malformed value of an operator, with the code and the words of Parse Server. */
const badValue = (message: string) => new ZenithError(ZenithErrorCode.INVALID_JSON, message, 400);

/** The list of a `$containedBy`. */
export function containedByOf(v: unknown): unknown[] {
  if (!Array.isArray(v)) throw badValue("bad $containedBy: should be an array");
  return v;
}

const UNIT_MS: Record<string, number> = {};
for (
  const [names, ms] of [
    [["year", "years", "yr", "yrs"], 31_536_000_000],
    [["week", "weeks", "wk", "wks"], 604_800_000],
    [["day", "days", "d"], 86_400_000],
    [["hour", "hours", "hr", "hrs", "h"], 3_600_000],
    [["minute", "minutes", "min", "mins", "m"], 60_000],
    [["second", "seconds", "sec", "secs", "s"], 1000],
  ] as const
) for (const n of names) UNIT_MS[n] = ms;
/** The operators that take a `$relativeTime`, as in Parse Server. */
export const RELATIVE_OPS = new Set(["$lt", "$lte", "$gt", "$gte"]);

/** Whether `v` is a `{$relativeTime: "3 days ago"}`. */
export const isRelativeTime = (v: unknown): v is { $relativeTime: unknown } =>
  isPlain(v) && "$relativeTime" in v;

/** The moment a `$relativeTime` names: `now`, `in 2 weeks`, `1 day 3 hours ago`. */
export function relativeTimeOf(v: { $relativeTime: unknown }, nowMs = Date.now()): Date {
  const text = typeof v.$relativeTime === "string" ? v.$relativeTime.trim().toLowerCase() : "";
  if (text === "now") return new Date(nowMs);
  const words = text.length > 200 ? [] : text.split(/\s+/);
  const future = words[0] === "in", past = words.at(-1) === "ago";
  if (future) words.shift();
  if (past) words.pop();
  const steps = words.map((w, i) => i % 2 ? UNIT_MS[w] : /^\d{1,9}$/.test(w) ? Number(w) : NaN);
  let ms = 0;
  for (let i = 0; i < steps.length; i += 2) ms += steps[i] * steps[i + 1];
  const at = new Date(nowMs + (past ? -ms : ms));
  if (future === past || !words.length || Number.isNaN(at.getTime())) {
    throw badValue('bad $relativeTime: "now", "in 2 weeks" or "1 day 3 hours ago"');
  }
  return at;
}

/** Whether every value of an `$all` is a `{$regex}`: what `containsAllStartingWith` sends. */
export const isAllRegex = (v: unknown): v is { $regex: string }[] =>
  Array.isArray(v) && v.length > 0 &&
  v.every((x) => isPlain(x) && Object.keys(x).join() === "$regex" && typeof x.$regex === "string");

/** The point of a `$geoIntersects: {$point}`, as `[longitude, latitude]`. */
export function intersectsOf(v: unknown): [number, number] {
  const point = isPlain(v) ? v.$point : undefined;
  if (!isGeoPoint(point)) throw badValue("bad $geoIntersect value; $point should be GeoPoint");
  return [point.longitude, point.latitude];
}

/** A `$text` as MongoDB takes it. */
export function textOf(v: unknown): {
  $search: string;
  $language?: string;
  $caseSensitive?: boolean;
  $diacriticSensitive?: boolean;
} {
  const search = isPlain(v) ? v.$search : undefined;
  if (!isPlain(search)) throw badValue("bad $text: $search, should be object");
  const { $term, $language, $caseSensitive, $diacriticSensitive } = search;
  if (!$term || typeof $term !== "string") throw badValue("bad $text: $term, should be string");
  if ($language && typeof $language !== "string") {
    throw badValue("bad $text: $language, should be string");
  }
  for (const [name, flag] of Object.entries({ $caseSensitive, $diacriticSensitive })) {
    if (flag && typeof flag !== "boolean") throw badValue(`bad $text: ${name}, should be boolean`);
  }
  return {
    $search: $term,
    ...($language ? { $language } : {}),
    ...($caseSensitive ? { $caseSensitive } : {}),
    ...($diacriticSensitive ? { $diacriticSensitive } : {}),
  };
}

/** The fields a `where` runs a `$text` on, at any depth. */
export function textFields(where: unknown): string[] {
  return Object.entries(isPlain(where) ? where : {}).flatMap(([k, v]) =>
    k === "$and" || k === "$or" || k === "$nor"
      ? Array.isArray(v) ? v.flatMap(textFields) : []
      : isPlain(v) && "$text" in v
      ? [k]
      : []
  );
}

/** A geo condition that cannot be run: the CRUD answers it as 102 (invalid query). */
export class GeoQueryError extends Error {}

/** `[longitude, latitude]` of a GeoPoint, or of a `[longitude, latitude]` pair. */
export function lngLat(p: unknown): [number, number] {
  if (isGeoPoint(p)) return [p.longitude, p.latitude];
  if (Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number")) {
    return [p[0], p[1]];
  }
  throw new GeoQueryError('Expected a GeoPoint ({__type: "GeoPoint", latitude, longitude}).');
}

/** The distance operators that go with `$nearSphere`. */
export const GEO_DISTANCE = [
  "$maxDistance",
  "$maxDistanceInRadians",
  "$maxDistanceInMiles",
  "$maxDistanceInKilometers",
];

/** The maximum distance of a `$nearSphere`, in radians, or `undefined` when it has none. */
export function maxRadians(cond: Doc): number | undefined {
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

/** The corners of a `$within: {$box: [southwest, northeast]}`, as `[[w, s], [e, n]]`. */
export function boxOf(v: unknown): [[number, number], [number, number]] {
  const box = (v as Doc)?.$box;
  if (!Array.isArray(box) || box.length !== 2) {
    throw new GeoQueryError("$within takes {$box: [southwest, northeast]}.");
  }
  const [sw, ne] = [lngLat(box[0]), lngLat(box[1])];
  if (sw[0] > ne[0]) {
    throw new GeoQueryError("$box: the southwest corner must be west of the northeast one.");
  }
  return [sw, ne];
}

/** A `$geoWithin`: its `$polygon` ring (`[lng, lat]` points) or its `$centerSphere` (center and radians). */
export function geoWithinOf(
  v: unknown,
): { polygon: [number, number][] } | { center: [number, number]; radians: number } {
  const g = v as Doc;
  if (Array.isArray(g?.$polygon)) {
    if (g.$polygon.length < 3) throw new GeoQueryError("$polygon needs at least 3 points.");
    return { polygon: g.$polygon.map(lngLat) };
  }
  if (Array.isArray(g?.$centerSphere) && g.$centerSphere.length === 2) {
    const r = g.$centerSphere[1];
    if (typeof r !== "number" || !Number.isFinite(r) || r < 0) {
      throw new GeoQueryError("$centerSphere takes [center, radians].");
    }
    return { center: lngLat(g.$centerSphere[0]), radians: r };
  }
  throw new GeoQueryError("$geoWithin takes $polygon or $centerSphere.");
}

const RAD = Math.PI / 180;

/** The great-circle distance between two `[lng, lat]` points, in radians (haversine). */
export function sphereRadians(a: [number, number], b: [number, number]): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLng = (b[0] - a[0]) * RAD;
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Whether `[lng, lat]` is inside a ring of `[lng, lat]` points (even-odd rule, on the plane of the coordinates). */
export function inRing(p: [number, number], ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** The latitudes a point `radians` away from `center` can have. */
const latitudesAround = (center: [number, number], radians: number): [number, number] => {
  const deg = radians / RAD;
  return [Math.max(-90, center[1] - deg), Math.min(90, center[1] + deg)];
};

/**
 * One field's geo condition, checked in memory: for a database without geo queries. `lat` is the band of latitudes
 * any match lies in (a prefilter the database can run); `distance`, for a `$nearSphere`, sorts the matches.
 */
export interface GeoCondition {
  test(point: [number, number]): boolean;
  lat?: [number, number];
  distance?: (point: [number, number]) => number;
}

/**
 * The geo part of one field's condition (`$nearSphere` with its distance, `$within: {$box}`, `$geoWithin:
 * {$polygon | $centerSphere}`) as an in-memory check, or `null` when it has none. A malformed one throws
 * GeoQueryError. A `$box` is a range of latitudes and longitudes; a `$polygon` is checked on the plane of the
 * coordinates; distances are great-circle ones, on a sphere of 6371 km.
 */
export function geoCondition(cond: unknown): GeoCondition | null {
  if (!isPlain(cond)) return null;
  const checks: GeoCondition[] = [];
  for (const [op, v] of Object.entries(cond)) {
    if (op === "$nearSphere") {
      const center = lngLat(v);
      const r = maxRadians(cond);
      const distance = (p: [number, number]) => sphereRadians(center, p);
      checks.push({
        test: (p) => r === undefined || distance(p) <= r,
        lat: r === undefined ? undefined : latitudesAround(center, r),
        distance,
      });
    } else if (op === "$within") {
      const [[w, s], [e, n]] = boxOf(v);
      checks.push({ test: ([x, y]) => x >= w && x <= e && y >= s && y <= n, lat: [s, n] });
    } else if (op === "$geoWithin") {
      const g = geoWithinOf(v);
      if ("polygon" in g) {
        const lats = g.polygon.map((p) => p[1]);
        checks.push({
          test: (p) => inRing(p, g.polygon),
          lat: [Math.min(...lats), Math.max(...lats)],
        });
      } else {
        checks.push({
          test: (p) => sphereRadians(g.center, p) <= g.radians,
          lat: latitudesAround(g.center, g.radians),
        });
      }
    }
  }
  if (!checks.length) return null;
  const bands = checks.map((c) => c.lat).filter((b): b is [number, number] => !!b);
  return {
    test: (p) => checks.every((c) => c.test(p)),
    lat: bands.length
      ? [Math.max(...bands.map((b) => b[0])), Math.min(...bands.map((b) => b[1]))]
      : undefined,
    distance: checks.find((c) => c.distance)?.distance,
  };
}

/** Whether a field's condition is a geo one (it is answered by geoCondition, not by the database's operators). */
export const isGeoOperator = (op: string) =>
  op === "$nearSphere" || op === "$within" || op === "$geoWithin" || GEO_DISTANCE.includes(op);

/** The Relation changes of one field of a write, kept in `_Join:<key>:<class>` (owningId, relatedId). */
export interface RelationWrite {
  key: string;
  className: string;
  add: string[];
  remove: string[];
}

/**
 * A field's `AddRelation`, `RemoveRelation` or `Batch` of both, as the members to add and remove, or `null` when
 * the value is not one. For a trait writing through `db`: the CRUD checks and applies its own before the adapter.
 */
export function relationWrite(key: string, val: unknown): RelationWrite | null {
  const op = isPlain(val) ? val.__op : undefined;
  if (op !== "AddRelation" && op !== "RemoveRelation" && op !== "Batch") return null;
  const ops: any[] = op === "Batch" ? ((val as Doc).ops ?? []) : [val];
  const change: RelationWrite = { key, className: "", add: [], remove: [] };
  for (const o of ops) {
    for (const p of o?.objects ?? []) {
      if (typeof p?.objectId !== "string") continue;
      change.className ||= String(p.className ?? "");
      (o.__op === "AddRelation" ? change.add : change.remove).push(p.objectId);
    }
  }
  return change;
}

/** The fields of a Parse `order` (`"-score,name"`), in order, with 1 (ascending) or -1 (a leading `-`). */
export function orderFields(order?: string): Array<[string, 1 | -1]> {
  const fields = new Map<string, 1 | -1>();
  for (const f of order ? order.split(",") : []) {
    fields.set(f.replace(/^-/, ""), f.startsWith("-") ? -1 : 1);
  }
  return [...fields];
}

/** What an empty array sorts by: below null, as in MongoDB. */
const EMPTY = Symbol("empty array");

/** MongoDB's order between types: empty array, null or missing, number, string, object, array, boolean, date. */
function typeRank(v: unknown): number {
  if (v === EMPTY) return 0;
  if (v === undefined || v === null) return 1;
  if (typeof v === "number" || typeof v === "bigint") return 2;
  if (typeof v === "string") return 3;
  if (Array.isArray(v)) return 5;
  if (typeof v === "boolean") return 7;
  if (v instanceof Date) return 8;
  return 4;
}

/** Strings by code point, as MongoDB compares their UTF-8 bytes (`<` compares UTF-16 units). */
function compareStrings(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    let [x, y] = [a.charCodeAt(i), b.charCodeAt(i)];
    if (x === y) continue;
    // Surrogates (code points past U+FFFF) go after the units U+E000 to U+FFFF.
    if (x >= 0xd800 && y >= 0xd800) {
      x += x >= 0xe000 ? -0x800 : 0x2000;
      y += y >= 0xe000 ? -0x800 : 0x2000;
    }
    return x - y;
  }
  return a.length - b.length;
}

/** Two values in MongoDB's (BSON) comparison order. */
function compareValues(a: unknown, b: unknown): number {
  const rank = typeRank(a);
  const other = typeRank(b);
  if (rank !== other) return rank - other;
  switch (rank) {
    case 0:
    case 1:
      return 0;
    case 2: {
      const [x, y] = [a as number, b as number];
      if (x < y) return -1;
      if (x > y) return 1;
      return Number(Number.isNaN(y)) - Number(Number.isNaN(x)); // NaN is below every number
    }
    case 3:
      return compareStrings(a as string, b as string);
    case 7:
      return Number(a) - Number(b);
    case 8:
      return (a as Date).getTime() - (b as Date).getTime();
  }
  // Objects and nested arrays: field by field (type, name, value), then the shorter one first.
  const [x, y] = [Object.entries(a as Doc), Object.entries(b as Doc)];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = typeRank(x[i][1]) - typeRank(y[i][1]) || compareStrings(x[i][0], y[i][0]) ||
      compareValues(x[i][1], y[i][1]);
    if (d) return d;
  }
  return x.length - y.length;
}

/** The values a field (`a`, `a.b`) sorts by: an array sorts by its elements. */
function sortValues(v: unknown, path: string[]): unknown[] {
  if (!path.length) return !Array.isArray(v) ? [v] : v.length ? v : [EMPTY];
  if (Array.isArray(v) && v.length) {
    return v.flatMap((x) => isPlain(x) ? sortValues(x, path) : [undefined]);
  }
  return isPlain(v) ? sortValues(v[path[0]], path.slice(1)) : [undefined];
}

/**
 * Compares two objects by the fields of an `order` (orderFields) as MongoDB sorts them: a missing or null field goes
 * before any value (after it with `-`), values of different types by type, dates by time, strings by code point (case
 * matters), and an array by its lowest element (its highest with `-`; an empty one below null).
 */
export function compareByOrder(fields: Array<[string, 1 | -1]>): (a: Doc, b: Doc) => number {
  const keys = fields.map(([name, dir]) => ({ path: name.split("."), dir }));
  const keyOf = (o: Doc, { path, dir }: { path: string[]; dir: 1 | -1 }) =>
    sortValues(o, path).reduce((best, v) => compareValues(v, best) * dir < 0 ? v : best);
  return (a, b) => {
    for (const k of keys) {
      const d = compareValues(keyOf(a, k), keyOf(b, k));
      if (d) return d * k.dir;
    }
    return 0;
  };
}
