/**
 * The values of the typed GraphQL schema (parse-schema.ts), as Parse Server's: Relay ids and cursors, pages, `where`
 * constraints, ACLs and fields between their GraphQL input and the REST format that the CRUD takes.
 */
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { DEFAULT_LIMIT, MAX_LIMIT } from "../rest/crud.guard.ts";

type Doc = Record<string, any>;

/** A class as the schema builder takes it: only what its GraphQL types depend on. */
export interface ParseClass {
  className: string;
  fields: Record<string, { type: string; targetClass?: string; required?: boolean }>;
  /** The caller may not use it: a pointer or a relation to it shows that it is there, without its fields. */
  closed?: true;
}

// ─── Relay ───────────────────────────────────────────────────────────────────

const toBase64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const fromBase64 = (s: string): string => {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
  } catch {
    return "";
  }
};

/** Relay's global id: `base64("Class:objectId")`. */
export const toGlobalId = (className: string, objectId: string): string =>
  toBase64(`${className}:${objectId}`);

/** The class and objectId of a global id; both empty when it is not one. */
export function fromGlobalId(id: string): { className: string; objectId: string } {
  const text = fromBase64(id);
  const at = text.indexOf(":");
  return at < 1
    ? { className: "", objectId: "" }
    : { className: text.slice(0, at), objectId: text.slice(at + 1) };
}

/** The objectId of `id` in `className`: as in Parse, an argument takes a global id of the class or a plain objectId. */
export function localId(className: string, id: string): string {
  const global = fromGlobalId(id);
  return global.className === className ? global.objectId : id;
}

const CURSOR = "arrayconnection:";
/** Relay's cursor of the object in position `offset`. */
export const toCursor = (offset: number): string => toBase64(`${CURSOR}${offset}`);
const fromCursor = (cursor: string, what: string): number => {
  const text = fromBase64(cursor);
  const offset = text.startsWith(CURSOR) ? Number(text.slice(CURSOR.length) || NaN) : NaN;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw ZenithErrors.invalidQuery(`${what} is not a valid cursor`);
  }
  return offset;
};

/** The arguments that choose a page of a connection. */
export interface PageArgs {
  skip?: number | null;
  first?: number | null;
  after?: string | null;
  last?: number | null;
  before?: string | null;
}

/**
 * The `skip` and `limit` of a page, as Parse Server's `calculateSkipAndLimit`. With `last` alone the page is counted
 * from the end, so the total has to be known first (`fromEnd`).
 */
export function pageOf(args: PageArgs): { skip: number; limit: number; fromEnd: boolean } {
  const positive = (n: number | null | undefined, what: string) => {
    if (n !== null && n !== undefined && n < 0) {
      throw ZenithErrors.invalidQuery(`${what} should be a positive number`);
    }
    return n ?? undefined;
  };
  let skip = positive(args.skip, "Skip") ?? 0;
  if (args.after) skip += fromCursor(args.after, "After") + 1;
  let limit = positive(args.first, "First");
  if (args.before) {
    const room = Math.max(0, fromCursor(args.before, "Before") - skip);
    limit = Math.min(limit ?? room, room);
  }
  let last = positive(args.last, "Last");
  let fromEnd = false;
  if (last !== undefined) {
    last = Math.min(last, MAX_LIMIT);
    if (limit === undefined) {
      limit = last;
      fromEnd = last > 0;
    } else if (last < limit) {
      skip += limit - last;
      limit = last;
    }
  }
  return { skip, limit: Math.min(limit ?? DEFAULT_LIMIT, MAX_LIMIT), fromEnd };
}

// ─── Scalars ─────────────────────────────────────────────────────────────────

const isObject = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);

/** `v` with ordinary objects: graphql-js gives the literals of a query without a prototype, which the CRUD refuses. */
export function plain(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(plain);
  if (!isObject(v) || Object.getPrototypeOf(v) !== null) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
}

/** A value that its scalar does not take: the message is for the client. */
export class ScalarError extends TypeError {}

const bad = (v: unknown, type: string) =>
  new ScalarError(`${typeof v === "string" ? v.slice(0, 100) : typeof v} is not a valid ${type}`);

/** A scalar's conversions, for GraphQLScalarType. */
export interface Scalar {
  description: string;
  parseValue: (v: unknown) => unknown;
  serialize: (v: unknown) => unknown;
}

const typed = (type: string, key: string, description: string): Scalar => ({
  description,
  parseValue: (v) => {
    if (typeof v === "string") return { __type: type, [key]: v };
    if (isObject(v) && v.__type === type && typeof v[key] === "string") return plain(v);
    throw bad(v, type);
  },
  serialize: (v) => {
    if (typeof v === "string") return v;
    if (isObject(v) && typeof v[key] === "string") return v[key];
    throw bad(v, type);
  },
});

const DATE = typed("Date", "iso", "A date and time, in ISO 8601.");

/** Parse Server's scalars. */
export const SCALARS: Record<string, Scalar> = {
  Any: { description: "Any value.", parseValue: plain, serialize: (v) => v },
  Object: {
    description: "An object.",
    parseValue: (v) => {
      if (isObject(v)) return plain(v);
      throw bad(v, "Object");
    },
    serialize: (v) => {
      if (v && typeof v === "object") return v;
      throw bad(v, "Object");
    },
  },
  Date: {
    ...DATE,
    parseValue: (v) => {
      const date = DATE.parseValue(v) as Doc;
      const at = new Date(date.iso);
      if (Number.isNaN(at.getTime())) throw bad(v, "Date");
      return { __type: "Date", iso: at.toISOString() };
    },
    serialize: (v) => v instanceof Date ? v.toISOString() : DATE.serialize(v),
  },
  Bytes: typed("Bytes", "base64", "Binary data, in base64."),
  File: typed("File", "name", "The name of a stored file."),
  Upload: {
    description: "A file of a multipart request (graphql-multipart-request-spec).",
    parseValue: (v) => {
      if (v instanceof File) return v;
      throw bad(v, "Upload");
    },
    serialize: (v) => {
      throw bad(v, "Upload output");
    },
  },
};

// ─── where ───────────────────────────────────────────────────────────────────

const OPERATORS: Record<string, string> = {
  equalTo: "$eq",
  notEqualTo: "$ne",
  lessThan: "$lt",
  lessThanOrEqualTo: "$lte",
  greaterThan: "$gt",
  greaterThanOrEqualTo: "$gte",
  in: "$in",
  notIn: "$nin",
  exists: "$exists",
  contains: "$all",
  containedBy: "$containedBy",
  matchesRegex: "$regex",
  options: "$options",
  maxDistance: "$maxDistance",
  maxDistanceInRadians: "$maxDistanceInRadians",
  maxDistanceInMiles: "$maxDistanceInMiles",
  maxDistanceInKilometers: "$maxDistanceInKilometers",
};
const LOGIC: Record<string, string> = { OR: "$or", AND: "$and", NOR: "$nor" };

const geoPoint = (p: Doc) => ({
  __type: "GeoPoint",
  latitude: p.latitude,
  longitude: p.longitude,
});

/** The classes a `where` may name, by class name. */
export type ClassMap = ReadonlyMap<string, ParseClass>;

/**
 * A typed `where` as the REST API's. It only translates: the CRUD validates the result (operators, protected fields,
 * the subqueries' own permissions). `inQueryKey` takes its `where` as an untyped object, in either format, so what
 * is not a constraint of the typed schema goes through as it came.
 */
export function restWhere(where: unknown, className: string, classes: ClassMap): Doc {
  const all: Doc[] = [];
  for (const [key, value] of Object.entries((where ?? {}) as Doc)) {
    if (value === null || value === undefined) continue;
    if (LOGIC[key] && Array.isArray(value)) {
      all.push({ [LOGIC[key]]: value.map((w) => restWhere(w, className, classes)) });
    } else if (!isObject(value) || typeof value.__type === "string") {
      all.push({ [key]: value });
    } else all.push(...constraint(key, value, className, classes));
  }
  const out: Doc = {};
  const again: Doc[] = [];
  for (const one of all) {
    const [key] = Object.keys(one);
    if (Object.hasOwn(out, key)) again.push(one);
    else Object.assign(out, one);
  }
  // Two conditions on one key (`id` and `objectId`, two constraints on the same path of an object).
  return again.length ? { $and: [out, ...again] } : out;
}

/** The conditions of one field. */
function constraint(field: string, c: Doc, className: string, classes: ClassMap): Doc[] {
  const def = classes.get(className)?.fields?.[field];
  const isId = field === "id";
  const key = isId ? "objectId" : field;
  const target = def?.targetClass;
  const ops: Doc = {};
  const apart: Doc[] = [];
  const byKey = (op: string, v: Doc) => ({ [`${key}.${v.key}`]: { [op]: v.value } });
  const pair = (v: unknown): v is Doc =>
    isObject(v) && typeof v.key === "string" && v.value !== undefined && !v.query;
  for (const [name, v] of Object.entries(c)) {
    if (v === undefined) continue;
    const op = OPERATORS[name];
    if (def?.type === "Relation" && name === "exists") {
      // A Relation has no stored value: it exists when it has any object (that the caller may read).
      ops[v ? "$inQuery" : "$notInQuery"] = {
        className: target,
        where: { objectId: { $exists: true } },
      };
    } else if (target && (name === "have" || name === "haveNot")) {
      ops[name === "have" ? "$inQuery" : "$notInQuery"] = {
        className: target,
        where: restWhere(v, target, classes),
      };
    } else if (name === "inQueryKey" || name === "notInQueryKey") {
      const from = v?.query?.className;
      ops[name === "inQueryKey" ? "$select" : "$dontSelect"] = {
        key: v?.key,
        query: { className: from, where: restWhere(v?.query?.where, String(from), classes) },
      };
    } else if (op && pair(v)) {
      apart.push(byKey(op, v));
    } else if (op && Array.isArray(v) && v.length && v.every(pair)) {
      // `in` and `notIn` of an object take pairs of key and value.
      apart.push(
        op === "$nin"
          ? { $and: v.map((x) => byKey("$ne", x)) }
          : { $or: v.map((x) => byKey("$eq", x)) },
      );
    } else if (op) {
      ops[op] = !isId
        ? v
        : Array.isArray(v)
        ? v.map((x) => typeof x === "string" ? localId(className, x) : x)
        : typeof v === "string"
        ? localId(className, v)
        : v;
    } else if (name === "nearSphere" && isObject(v)) ops.$nearSphere = geoPoint(v);
    else if (name === "within" && isObject(v?.box)) {
      ops.$within = { $box: [geoPoint(v.box.bottomLeft), geoPoint(v.box.upperRight)] };
    } else if (name === "geoWithin" && isObject(v)) {
      ops.$geoWithin = {
        ...(v.polygon ? { $polygon: v.polygon.map(geoPoint) } : {}),
        ...(v.centerSphere
          ? { $centerSphere: [geoPoint(v.centerSphere.center), v.centerSphere.distance] }
          : {}),
      };
    } else if (name === "geoIntersects" && isObject(v)) {
      ops.$geoIntersects = v.point ? { $point: geoPoint(v.point) } : {};
    } else if (name === "text" && isObject(v?.search)) {
      ops.$text = {
        $search: Object.fromEntries(Object.entries(v.search).map(([k, x]) => [`$${k}`, x])),
      };
    } else ops[name] = v;
  }
  return Object.keys(ops).length || !apart.length ? [{ [key]: ops }, ...apart] : apart;
}

// ─── Fields and ACL ──────────────────────────────────────────────────────────

/** A field's value from the CRUD, as its GraphQL type shows it. */
export function shownValue(type: string, v: any): unknown {
  if (v === null || v === undefined) return null;
  switch (type) {
    case "Polygon":
      return Array.isArray(v.coordinates)
        ? v.coordinates.map(([latitude, longitude]: number[]) => ({ latitude, longitude }))
        : null;
    case "File":
      // Parse's `url` is never null, and the CRUD gives none for a file this caller may not read.
      return typeof v === "string" ? { name: v, url: "" } : { ...v, url: v.url ?? "" };
    default:
      return v;
  }
}

/** The ACL of an object, as Parse shows it. An object without one is public, as for the REST API. */
export function shownAcl(acl: Doc | null | undefined): Doc {
  if (!acl) return { public: { read: true, write: true }, roles: null, users: null };
  const rights = (e: Doc) => ({
    read: (e?.r ?? e?.read) === true,
    write: (e?.w ?? e?.write) === true,
  });
  const users: Doc[] = [];
  const roles: Doc[] = [];
  for (const [who, entry] of Object.entries(acl)) {
    if (who === "*") continue;
    if (who.startsWith("role:")) roles.push({ roleName: who.slice(5), ...rights(entry) });
    // A customer's entry (`tenant:<id>`) is neither: Parse has no such principal.
    else if (!who.includes(":")) users.push({ userId: toGlobalId("_User", who), ...rights(entry) });
  }
  return {
    public: acl["*"] ? rights(acl["*"]) : null,
    roles: roles.length ? roles : null,
    users: users.length ? users : null,
  };
}

/** An ACLInput as the REST API takes it. */
export function restAcl(input: Doc): Doc {
  const acl: Doc = {};
  const rights = (e: Doc) => ({ read: e.read === true, write: e.write === true });
  if (input.public) acl["*"] = rights(input.public);
  for (const u of input.users ?? []) acl[localId("_User", u.userId)] = rights(u);
  for (const r of input.roles ?? []) acl[`role:${r.roleName}`] = rights(r);
  return acl;
}

/** What a mutation needs to turn its fields into a write: creating an object and storing a file. */
export interface FieldWriter {
  create(className: string, fields: Doc): Promise<{ objectId: string }>;
  upload(file: File): Promise<{ name: string; url: string }>;
}

const pointer = (className: string, objectId: string) => ({
  __type: "Pointer",
  className,
  objectId,
});

/**
 * The `fields` of a mutation as the body of a REST write. Objects to `createAndLink` or `createAndAdd` are created
 * first, one after another, by `writer`; as in Parse, they stay if the write that asked for them then fails.
 */
export async function restFields(
  fields: Doc | null | undefined,
  className: string,
  classes: ClassMap,
  writer: FieldWriter,
): Promise<Doc> {
  const out: Doc = {};
  for (const [name, v] of Object.entries(fields ?? {})) {
    if (v === undefined) continue;
    if (name === "ACL") {
      if (v) out.ACL = restAcl(v);
      continue;
    }
    if (v === null) {
      out[name] = { __op: "Delete" };
      continue;
    }
    const def = classes.get(className)?.fields?.[name];
    const target = def?.targetClass ?? "";
    switch (def?.type) {
      case "GeoPoint":
        out[name] = geoPoint(v);
        break;
      case "Polygon":
        out[name] = {
          __type: "Polygon",
          coordinates: v.map((p: Doc) => [p.latitude, p.longitude]),
        };
        break;
      case "File":
        if (v.upload) out[name] = { __type: "File", ...await writer.upload(v.upload) };
        else if (v.file?.name) out[name] = v.file;
        else {
          throw new ZenithError(ZenithErrorCode.FILE_SAVE_ERROR, "Invalid file upload.");
        }
        break;
      case "Pointer": {
        if (!classes.has(target)) {
          out[name] = v;
          break;
        }
        const given = Object.keys(v);
        if (given.length !== 1) {
          throw new ZenithError(
            ZenithErrorCode.INVALID_POINTER,
            `You need to provide link OR createAndLink on the pointer mutation of field ${name}`,
          );
        }
        if (v.createAndLink) {
          const made = await writer.create(target, v.createAndLink);
          out[name] = pointer(target, made.objectId);
        } else {
          out[name] = v.link ? pointer(target, localId(target, v.link)) : { __op: "Delete" };
        }
        break;
      }
      case "Relation": {
        if (!classes.has(target)) {
          out[name] = v;
          break;
        }
        const add = (v.add ?? []).map((id: string) => pointer(target, localId(target, id)));
        for (const one of v.createAndAdd ?? []) {
          add.push(pointer(target, (await writer.create(target, one)).objectId));
        }
        const remove = (v.remove ?? []).map((id: string) => pointer(target, localId(target, id)));
        if (!add.length && !remove.length) {
          throw new ZenithError(
            ZenithErrorCode.INVALID_POINTER,
            `You need to provide at least one operation on the relation mutation of field ${name}`,
          );
        }
        const ops = [
          ...(add.length ? [{ __op: "AddRelation", objects: add }] : []),
          ...(remove.length ? [{ __op: "RemoveRelation", objects: remove }] : []),
        ];
        out[name] = ops.length === 1 ? ops[0] : { __op: "Batch", ops };
        break;
      }
      default:
        out[name] = v;
    }
  }
  return out;
}
