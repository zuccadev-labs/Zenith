import type { Bytes, FieldType, GeoPoint, ParseDate, ParseFile, Pointer, Polygon } from "./types";

type Doc = Record<string, unknown>;
const isDoc = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

/** The Parse type of a stored value, or null for no value. */
export function typeOf(value: unknown): FieldType | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return "Array";
  switch (typeof value) {
    case "string":
      return "String";
    case "number":
      return "Number";
    case "boolean":
      return "Boolean";
  }
  const kind = (value as Doc).__type;
  // An included pointer arrives as the whole object.
  if (kind === "Object") return "Pointer";
  return typeof kind === "string" ? (kind as FieldType) : "Object";
}

/** A value on one line, as the table and the CSV show it. */
/** A value as one line of text. What says it is of a type and has not its shape is shown as it came. */
export function toText(value: unknown): string {
  try {
    const text: unknown = textOf(value);
    if (typeof text === "string") return text;
  } catch { /* Not what its `__type` says. */ }
  return JSON.stringify(value) ?? "";
}
function textOf(value: unknown): string {
  switch (typeOf(value)) {
    case null:
      return "";
    case "Pointer":
      return (value as Pointer).objectId;
    case "Date":
      return (value as ParseDate).iso;
    case "File":
      return (value as ParseFile).name;
    case "GeoPoint": {
      const { latitude, longitude } = value as GeoPoint;
      return `${latitude}, ${longitude}`;
    }
    case "Polygon":
      return (value as Polygon).coordinates.map(([lat, lng]) => `(${lat}, ${lng})`).join(" ");
    case "Bytes":
      return (value as Bytes).base64;
    case "Array":
    case "Object":
      return JSON.stringify(value);
    default:
      return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}

/** The name the server gave an upload carries a random prefix: this is the one the person knows. */
export const fileLabel = (name: string): string => name.replace(/^[0-9a-f]{32}_/, "");

export class InvalidValue extends Error {
  constructor(readonly reason: "number" | "boolean" | "date" | "json" | "array" | "object" | "geo" | "polygon" | "bytes") {
    super(reason);
  }
}

const json = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new InvalidValue("json");
  }
};

function geo(text: string): GeoPoint {
  const parts = text.split(",").map((s) => s.trim());
  const [latitude, longitude] = parts.map(Number);
  if (
    parts.length !== 2 || parts.some((p) => p === "") || !(Math.abs(latitude!) <= 90) || !(Math.abs(longitude!) <= 180)
  ) throw new InvalidValue("geo");
  return { __type: "GeoPoint", latitude: latitude!, longitude: longitude! };
}

/**
 * Reads text as a value of a field: what an editor or a CSV cell holds. `""` is no value, except for a String.
 * The inverse of {@link toText}.
 */
export function fromText(type: FieldType, text: string, targetClass?: string): unknown {
  if (type === "String") return text;
  const clean = text.trim();
  if (!clean) return null;
  switch (type) {
    case "Number": {
      const n = Number(clean);
      if (!Number.isFinite(n)) throw new InvalidValue("number");
      return n;
    }
    case "Boolean":
      if (/^(true|1|yes|sí|si)$/i.test(clean)) return true;
      if (/^(false|0|no)$/i.test(clean)) return false;
      throw new InvalidValue("boolean");
    case "Date": {
      const at = new Date(clean);
      if (Number.isNaN(at.getTime())) throw new InvalidValue("date");
      return { __type: "Date", iso: at.toISOString() };
    }
    case "Pointer":
      return { __type: "Pointer", className: targetClass, objectId: clean };
    case "File":
      return { __type: "File", name: clean };
    case "GeoPoint":
      return geo(clean);
    case "Polygon": {
      const points = [...clean.matchAll(/\(([^()]*)\)/g)].map((m) => geo(m[1]!));
      if (points.length < 3) throw new InvalidValue("polygon");
      return { __type: "Polygon", coordinates: points.map((p) => [p.latitude, p.longitude]) };
    }
    case "Bytes":
      if (clean.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new InvalidValue("bytes");
      return { __type: "Bytes", base64: clean };
    case "Array": {
      const value = json(clean);
      if (!Array.isArray(value)) throw new InvalidValue("array");
      return value;
    }
    default: {
      const value = json(clean);
      if (!isDoc(value)) throw new InvalidValue("object");
      return value;
    }
  }
}
