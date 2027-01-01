/**
 * Parse Server-compatible schema management: add/update/delete columns, set CLP (class-level permissions), validate objects against schema, system class protection.
 */
import { isSecretField, redactSecrets } from "../../security/read-only.ts";
import { REDACTED } from "../../security/sanitize.ts";
import type { StoredIndex } from "../db/db.trait.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import {
  claimTraitClass,
  type CloudSchemaField,
  type CloudSchemaOptions,
  definedSchemaNames,
  getSchema as codeSchemaFields,
  getSchemaOptions,
} from "../../core/cloud-schema.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { isPolygon } from "../../adapters/database/parse-values.ts";
import { sensitiveOptionError } from "../fieldencryption/field-crypto.ts";
import { clientClassName, isImplicitDefaultClp } from "../rest/crud.guard.ts";
import { validateClpFields } from "../rest/protected-fields.ts";
import { describeAnswers, empty, listOf, object } from "../../core/openapi-body.ts";

/** Nobody but the master key: the CLP of a class Cloud Code defines without `options.clp`. */
const CLOSED_CLP = {
  find: {},
  count: {},
  get: {},
  create: {},
  update: {},
  delete: {},
  addField: {},
  protectedFields: {},
};

const INDEX_NAME = /^[A-Za-z0-9_]{1,64}$/;
const INDEX_FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,127}(\.[A-Za-z0-9_]{1,128}){0,7}$/;
const INDEX_KINDS = new Set<unknown>([1, -1, "text", "2dsphere"]);

const schemaError = (code: ZenithErrorCode, msg: string, status = 400) =>
  new ZenithError(code, msg, status);

/**
 * Parse `indexes` (`{name: {field: 1 | -1 | "text" | "2dsphere"}}`), validated. A `{__op: "Delete"}` value (PUT)
 * drops the index of that name. 105/102 for anything else.
 */
export function indexSpecs(
  indexes: unknown,
): Array<{ name: string; spec: Record<string, any> | null }> {
  if (indexes === undefined || indexes === null) return [];
  if (typeof indexes !== "object" || Array.isArray(indexes)) {
    throw schemaError(ZenithErrorCode.INVALID_QUERY, "indexes must be an object.");
  }
  const out: Array<{ name: string; spec: Record<string, any> | null }> = [];
  for (const [name, spec] of Object.entries(indexes as Record<string, any>)) {
    if (!INDEX_NAME.test(name) || name === "_id_") {
      throw schemaError(
        ZenithErrorCode.INVALID_KEY_NAME,
        `Invalid index name: ${JSON.stringify(name)}.`,
      );
    }
    if (spec?.__op === "Delete") {
      out.push({ name, spec: null });
      continue;
    }
    const entries = spec && typeof spec === "object" && !Array.isArray(spec)
      ? Object.entries(spec)
      : [];
    if (!entries.length || entries.length > 8) {
      throw schemaError(ZenithErrorCode.INVALID_QUERY, `Index ${name} needs 1 to 8 fields.`);
    }
    for (const [field, kind] of entries) {
      if (!INDEX_FIELD.test(field) || !INDEX_KINDS.has(kind)) {
        throw schemaError(
          ZenithErrorCode.INVALID_QUERY,
          `Index ${name}: ${field} must be 1, -1, "text" or "2dsphere".`,
        );
      }
    }
    // objectId is stored as _id.
    out.push({
      name,
      spec: Object.fromEntries(entries.map(([f, k]) => [f === "objectId" ? "_id" : f, k])),
    });
  }
  return out;
}

// ─── Field types ─────────────────────────────────────────────────────────────

/** Fields the server owns or checks on its own (normalizeAcl): never checked against the schema. */
const SERVER_FIELDS = new Set(["objectId", "createdAt", "updatedAt", "ACL"]);

/**
 * Relation fields that Zenith also keeps as arrays of Pointers: `_Role.users` and `_Role.roles` take
 * `{"__op": "AddUnique", "objects": [pointer]}` or an array (security/roles.ts reads both forms), so an Array there is
 * not a mismatch.
 */
const ARRAY_RELATIONS: Record<string, Set<string>> = { _Role: new Set(["users", "roles"]) };

/** The field types Parse knows. A field declared with any other type is not checked. */
export const PARSE_FIELD_TYPES = new Set([
  "String",
  "Number",
  "Boolean",
  "Date",
  "Object",
  "Array",
  "Pointer",
  "Relation",
  "GeoPoint",
  "Polygon",
  "File",
  "Bytes",
  "ACL",
]);

/** A Parse type, with the class of a Pointer or Relation when it has one. */
export interface ParseType {
  type: string;
  targetClass?: string;
}

const incorrectType = (msg: string) => new ZenithError(ZenithErrorCode.INCORRECT_TYPE, msg, 400);

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/**
 * The Parse type of a value being written, as Parse Server's SchemaController reads it (`getType`), or `null` when
 * it says nothing about the type: `null`, `undefined` and `{__op: "Delete"}`. A typed value (`{__type}`) without
 * its parts, or an unknown `__type` or `__op`, throws 111.
 */
export function parseTypeOf(v: unknown): ParseType | null {
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case "string":
      return { type: "String" };
    case "number":
      return { type: "Number" };
    case "boolean":
      return { type: "Boolean" };
    case "object":
      break;
    default:
      throw incorrectType(`Bad value of type ${typeof v}.`);
  }
  if (v instanceof Date) return { type: "Date" };
  if (Array.isArray(v)) return { type: "Array" };
  const o = v as Record<string, any>;
  if (typeof o.__type === "string") {
    switch (o.__type) {
      case "Pointer":
        if (str(o.className) && str(o.objectId)) {
          return { type: "Pointer", targetClass: o.className };
        }
        break;
      case "Relation":
        if (typeof o.className === "string") {
          return o.className
            ? { type: "Relation", targetClass: o.className }
            : { type: "Relation" };
        }
        break;
      case "File":
        if (str(o.name)) return { type: "File" };
        break;
      case "Date":
        if (typeof o.iso === "string") return { type: "Date" };
        break;
      case "GeoPoint":
        if (typeof o.latitude === "number" && typeof o.longitude === "number") {
          return { type: "GeoPoint" };
        }
        break;
      case "Bytes":
        if (typeof o.base64 === "string") return { type: "Bytes" };
        break;
      case "Polygon":
        if (isPolygon(o)) return { type: "Polygon" };
        break;
    }
    throw incorrectType(`This is not a valid ${o.__type}`);
  }
  if (typeof o.__op === "string") {
    switch (o.__op) {
      case "Increment":
        return { type: "Number" };
      case "Delete":
        return null;
      case "Add":
      case "AddUnique":
      case "Remove":
        return { type: "Array" };
      case "AddRelation":
      case "RemoveRelation": {
        const first = Array.isArray(o.objects) ? o.objects[0] : undefined;
        return str(first?.className)
          ? { type: "Relation", targetClass: first.className }
          : { type: "Relation" };
      }
      case "Batch":
        return Array.isArray(o.ops) && o.ops.length ? parseTypeOf(o.ops[0]) : null;
    }
    throw incorrectType(`unexpected op: ${o.__op}`);
  }
  return { type: "Object" };
}

/** A Parse type as Parse Server's messages write it: `*Class` for a Pointer, `relation<Class>` for a Relation. */
export function parseTypeName(t: ParseType): string {
  if (t.type === "Pointer") return `*${t.targetClass ?? ""}`;
  if (t.type === "Relation") return `relation<${t.targetClass ?? ""}>`;
  return t.type;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;

/** An ISO 8601 date with time and zone, as the Zenith SDK sends a JavaScript `Date`. */
const isIsoDate = (v: unknown) =>
  typeof v === "string" && ISO_DATE.test(v) && !Number.isNaN(Date.parse(v));

/**
 * Parse Server's message when `value` (written to `className.fieldName`) does not fit the field's declared type
 * `def`, or `null` when it fits or the field is not checked (undeclared, or a type Parse does not know). An ACL
 * field takes a plain object. A Pointer or Relation of another class than `targetClass` does not fit. Unlike Parse, a
 * Date field also takes an ISO 8601 string with time and zone: the Zenith SDK sends a JavaScript `Date` that way.
 */
export function schemaMismatch(
  className: string,
  fieldName: string,
  def: { type?: unknown; targetClass?: unknown } | undefined,
  value: unknown,
): string | null {
  if (!def || typeof def.type !== "string" || !PARSE_FIELD_TYPES.has(def.type)) return null;
  const got = parseTypeOf(value);
  if (!got) return null;
  const expected: ParseType = {
    type: def.type,
    ...(typeof def.targetClass === "string" && def.targetClass
      ? { targetClass: def.targetClass }
      : {}),
  };
  let fits: boolean;
  if (expected.type === "ACL") fits = got.type === "Object";
  else if (expected.type === "Date" && got.type === "String") fits = isIsoDate(value);
  else {
    fits = got.type === expected.type &&
      (!expected.targetClass || !got.targetClass || got.targetClass === expected.targetClass);
  }
  return fits
    ? null
    : `schema mismatch for ${className}.${fieldName}; expected ${parseTypeName(expected)} but got ${
      parseTypeName(got)
    }`;
}

/** An index a class declares in code (`Zen.Cloud.defineSchema(…, { indexes })`). */
export interface CodeIndex {
  name: string;
  spec: Record<string, any>;
  unique: boolean;
  /** Leaves out the objects without the indexed fields (a unique index then ignores them). */
  sparse?: boolean;
  /** Indexes (and makes unique) only the objects that match this filter. */
  partialFilterExpression?: Record<string, unknown>;
}

const PARTIAL_OPS = new Set(["$exists", "$eq", "$gt", "$gte", "$lt", "$lte", "$type"]);
const scalar = (v: unknown) =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";

/** A `partialFilterExpression` MongoDB accepts: fields to a value, or to `$exists: true`, `$eq`, `$gt`… */
function partialFilter(className: string, name: string, f: unknown): Record<string, unknown> {
  const bad = () =>
    schemaError(
      ZenithErrorCode.INVALID_QUERY,
      `${className}: index ${name}: partialFilterExpression maps fields to a value or to ` +
        `{ $exists: true | $eq | $gt | $gte | $lt | $lte | $type }.`,
    );
  if (!f || typeof f !== "object" || Array.isArray(f) || !Object.keys(f).length) throw bad();
  for (const [field, cond] of Object.entries(f as Record<string, unknown>)) {
    if (!INDEX_FIELD.test(field)) throw bad();
    if (scalar(cond)) continue;
    if (!cond || typeof cond !== "object" || Array.isArray(cond)) throw bad();
    const ops = Object.entries(cond as Record<string, unknown>);
    if (!ops.length) throw bad();
    for (const [op, v] of ops) {
      if (!PARTIAL_OPS.has(op) || !scalar(v) || (op === "$exists" && v !== true)) throw bad();
    }
  }
  return structuredClone(f as Record<string, unknown>);
}

/**
 * The `indexes` of `Zen.Cloud.defineSchema`, validated: Parse's form (`{ name: { field: 1 } }`) or
 * `{ name: { fields: { field: 1, other: -1 }, unique: true } }` for a unique one. Up to 8 fields each (compound
 * indexes keep the order given). Dropping (`{__op: "Delete"}`) is for `/schemas`, not for code. 105/102 otherwise.
 */
export function codeIndexSpecs(className: string, indexes: unknown): CodeIndex[] {
  if (indexes === undefined || indexes === null) return [];
  if (typeof indexes !== "object" || Array.isArray(indexes)) {
    throw schemaError(ZenithErrorCode.INVALID_QUERY, `${className}: indexes must be an object.`);
  }
  const out: CodeIndex[] = [];
  for (const [name, decl] of Object.entries(indexes as Record<string, any>)) {
    const extended = decl && typeof decl === "object" && !Array.isArray(decl) &&
      decl.fields && typeof decl.fields === "object" && !Array.isArray(decl.fields);
    if (extended) {
      const allowed = ["fields", "unique", "sparse", "partialFilterExpression"];
      const extra = Object.keys(decl).filter((k) => !allowed.includes(k));
      if (
        extra.length || (decl.unique !== undefined && typeof decl.unique !== "boolean") ||
        (decl.sparse !== undefined && typeof decl.sparse !== "boolean") ||
        (decl.sparse === true && decl.partialFilterExpression !== undefined)
      ) {
        throw schemaError(
          ZenithErrorCode.INVALID_QUERY,
          `${className}: index ${name} takes { fields, unique?, sparse? | partialFilterExpression? }.`,
        );
      }
    }
    if (!extended && decl?.__op !== undefined) {
      throw schemaError(
        ZenithErrorCode.INVALID_QUERY,
        `${className}: index ${name}: indexes declared in code cannot be dropped from code.`,
      );
    }
    const [one] = indexSpecs({ [name]: extended ? decl.fields : decl });
    const unique = !!extended && decl.unique === true;
    if (unique && Object.values(one.spec!).some((k) => k === "text" || k === "2dsphere")) {
      throw schemaError(
        ZenithErrorCode.INVALID_QUERY,
        `${className}: index ${name}: a unique index takes 1 or -1 fields only.`,
      );
    }
    out.push({
      name,
      spec: one.spec!,
      unique,
      ...(extended && decl.sparse === true ? { sparse: true } : {}),
      ...(extended && decl.partialFilterExpression !== undefined
        ? { partialFilterExpression: partialFilter(className, name, decl.partialFilterExpression) }
        : {}),
    });
  }
  return out;
}

/** The indexes of a code-defined class as Parse shows them in `/schemas`: `{ name: { field: 1 } }`. */
function wireIndexes(className: string, indexes: unknown): Record<string, unknown> {
  try {
    return Object.fromEntries(codeIndexSpecs(className, indexes).map((i) => [i.name, i.spec]));
  } catch (_e) {
    return {};
  }
}

/** A schema record as Parse answers it: `classLevelPermissions` (and `clp`, Zenith's older name, too). */
export function parseSchema(schema: any): any {
  if (!schema) return schema;
  return { ...schema, classLevelPermissions: schema.clp ?? {} };
}

/** A schema as `ctx` may see it: read-only master access does not learn the default value of a secret. */
function shownSchema(schema: any, ctx: any): any {
  const out = parseSchema(schema);
  if (!ctx?.readOnly) return out;
  return {
    ...out,
    fields: Object.fromEntries(
      Object.entries<any>(out.fields ?? {}).map(([name, def]) => [
        name,
        def?.defaultValue === undefined ? def : {
          ...def,
          defaultValue: def.sensitive === true || isSecretField(name)
            ? REDACTED
            : redactSecrets(def.defaultValue),
        },
      ]),
    ),
  };
}

/** A class an engine trait defines with `defineTraitSchema`: its fields, options and owner. */
interface TraitClass {
  trait: string;
  fields: Record<string, CloudSchemaField>;
  options: CloudSchemaOptions;
}

/** A class defined in code, as a schema record: closed to everyone but the master key unless `clp` opens it. */
function codeRecord(
  className: string,
  fields: Record<string, CloudSchemaField>,
  options: CloudSchemaOptions,
  definedBy: string,
): any {
  const { clp, indexes } = options;
  return {
    className,
    fields: {
      objectId: { type: "String" },
      createdAt: { type: "Date" },
      updatedAt: { type: "Date" },
      ACL: { type: "ACL" },
      ...structuredClone(fields),
    },
    clp: { ...CLOSED_CLP, ...(clp ?? {}) },
    indexes: wireIndexes(className, indexes),
    definedBy,
  };
}

/**
 * @barrits-trait ZenithSchemaManagement
 * @barrits-summary ZenithSchemaManagement
 * @barrits-provides schema-routes, schema, schemaValidator
 * @barrits-consumes db
 * @barrits-state schemas, systemClasses
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const SchemaManagementTrait = createTraitDescriptor({
  name: "ZenithSchemaManagement",
  provides: ["schema-routes", "schema", "schemaValidator"],
  consumes: ["db"],
  state: ["schemas", "systemClasses"],
  runtimes: ["deno"],
  summary:
    "Parse Server-compatible schema management: add/update/delete columns, set CLP (class-level permissions), validate objects against schema, system class protection.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    // Definitions live in _SCHEMA; every instance re-reads them at most every 30 s.
    const SCHEMA_TTL_MS = 30_000;
    const loaded = new Map<string, { at: number; schema: any }>();
    /** Changes this instance has made to its classes. */
    let revision = 0;
    const changed = (className: string) => {
      loaded.delete(className);
      revision++;
    };
    /**
     * The class to change, read again from _SCHEMA: another instance may have changed it since this one cached it, and
     * writing the cached copy would undo that (a class it closed would open again).
     */
    const toChange = async (className: string): Promise<any> => {
      loaded.delete(className);
      await traitApi.resolve(className);
      return traitApi.own(className);
    };
    /** Stores only the parts of `schema` that changed; all of it the first time (a class defined in code). */
    const store = async (className: string, schema: any, ...parts: string[]) => {
      schema.updatedAt = new Date().toISOString();
      const patch = schema.objectId
        ? Object.fromEntries([...parts, "updatedAt"].map((k) => [k, schema[k]]))
        : schema;
      await db.upsert("_SCHEMA", { className }, patch);
      changed(className);
    };
    /** The definitions stored in _SCHEMA, by class. */
    const storedSchemas = async (): Promise<Map<string, any>> => {
      const stored = new Map<string, any>();
      for (let skip = 0;; skip += 1000) {
        const page: any[] = await db.find("_SCHEMA", {}, {
          limit: 1000,
          skip,
          sort: { objectId: 1 },
        });
        for (const s of page) if (s?.className) stored.set(s.className, s);
        if (page.length < 1000) return stored;
      }
    };
    // The classes the engine registers, as it does.
    const registered = new Map<string, any>();
    // The classes the engine's traits of this composition define (defineTraitSchema).
    const traitClasses = new Map<string, TraitClass>();

    /**
     * A class defined in code, as a schema record: with `Zen.Cloud.defineSchema()` (core/cloud-schema.ts,
     * `definedBy: "cloud"`) or by a trait (`definedBy: "trait:<name>"`). Neither is stored in _SCHEMA, and a
     * definition stored there (POST /schemas/:className) takes precedence.
     */
    const codeSchema = (className: string): any => {
      const fields = codeSchemaFields(className);
      if (fields) return codeRecord(className, fields, getSchemaOptions(className) ?? {}, "cloud");
      const owned = traitClasses.get(className);
      return owned
        ? codeRecord(className, owned.fields, owned.options, `trait:${owned.trait}`)
        : undefined;
    };

    /** Whether `className` has objects with `field` set (a field that changes sensitivity must not). */
    const populated = async (className: string, field: string) =>
      (await db.count(className, { [field]: { $exists: true } }).catch(() => 0)) > 0;

    /**
     * The `sensitive` and `searchable` options of a schema change (fieldEncryption): well formed, only with the
     * piece on, and never turning a populated field to or from encrypted in one step (that would leave plaintext
     * and ciphertext mixed). `changes` maps each field to its new definition, or null when it is removed.
     */
    const checkSensitive = async (className: string, changes: Record<string, any>) => {
      const forbidden = (msg: string) => schemaError(ZenithErrorCode.OPERATION_FORBIDDEN, msg, 403);
      const old: Record<string, any> = (await traitApi.resolve(className))?.fields ?? {};
      for (const [field, def] of Object.entries(changes)) {
        const before = Object.hasOwn(old, field) ? old[field] : undefined;
        if (def) {
          const err = sensitiveOptionError(className, field, def);
          if (err) throw schemaError(ZenithErrorCode.INCORRECT_TYPE, err);
        }
        const now = def?.sensitive === true;
        const was = before?.sensitive === true;
        if (now && !deps.traits["field-encryption"]) {
          throw forbidden(
            `${className}.${field}: sensitive fields need the fieldEncryption piece.`,
          );
        }
        const toEncrypted = now &&
          (!was || (def.searchable === true && before?.searchable !== true));
        if (toEncrypted && await populated(className, field)) {
          throw forbidden(
            `${className}.${field} already has values: encrypt them with \`zen fields encrypt ${className} ${field}\`` +
              `${def.searchable === true ? " --searchable" : ""} instead of changing the schema.`,
          );
        }
        if (was && !now && await populated(className, field)) {
          throw forbidden(
            `${className}.${field} holds encrypted values: it stays sensitive while the class has values in it.`,
          );
        }
      }
    };

    const traitApi: any = {
      schemas: new Map<string, any>(),
      systemClasses: [
        "_User",
        "_Role",
        "_Session",
        "_Installation",
        "_Product",
        "_Audience",
        "_AudienceMembership",
        "_AdUnit",
        "_group",
        "_IdempotencyRequest",
        "_JobStatus",
        "_JobSchedule",
      ],

      /**
       * Registers a class that the trait `trait` keeps its data in. It appears in `/schemas` with
       * `definedBy: "trait:<trait>"`, and the CRUD and LiveQuery know it: closed to everyone but the master key
       * unless `options.clp` opens it (the trait's own routes read and write it with `db`, not through
       * `/classes`). A class that another trait, Cloud Code or a plugin already defines throws
       * SchemaConflictError, which stops the boot.
       */
      defineTraitSchema: (
        trait: string,
        className: string,
        fields: Record<string, CloudSchemaField>,
        options: CloudSchemaOptions = {},
      ) => {
        if (!trait || typeof trait !== "string") {
          throw new Error(`defineTraitSchema("${className}"): the trait name is required`);
        }
        if (traitApi.systemClasses.includes(className) || className.startsWith("_")) {
          throw new Error(`defineTraitSchema: ${className} is a system class`);
        }
        claimTraitClass(trait, className);
        traitClasses.set(className, { trait, fields, options: options ?? {} });
        changed(className);
      },

      registerSystemClass: (className: string, fields: Record<string, any>) => {
        const schema = {
          className,
          fields,
          systemClass: true,
          createdAt: new Date().toISOString(),
        };
        // A copy: changing the class writes into the one in `schemas`.
        registered.set(className, structuredClone(schema));
        traitApi.schemas.set(className, schema);
      },

      defineClass: async (
        className: string,
        fields: Record<string, any>,
        options: { clp?: any; indexes?: any } = {},
      ) => {
        if (traitApi.systemClasses.includes(className)) {
          throw Object.assign(new Error(`cannot redefine system class: ${className}`), {
            status: 403,
          });
        }
        const previous = (await traitApi.resolve(className))?.fields ?? {};
        await checkSensitive(className, {
          ...Object.fromEntries(Object.keys(previous).map((f) => [f, null])),
          ...fields,
        });
        const schemaRecord = {
          className,
          fields: {
            objectId: { type: "String" },
            createdAt: { type: "Date" },
            updatedAt: { type: "Date" },
            ACL: { type: "ACL" },
            ...fields,
          },
          clp: options.clp ||
            {
              find: { "*": true },
              count: { "*": true },
              get: { "*": true },
              create: { "*": true },
              update: { "*": true },
              delete: { "*": true },
              addField: { "*": true },
              protectedFields: {},
            },
          indexes: {} as Record<string, any>,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        validateClpFields(options.clp, schemaRecord.fields);
        const specs = indexSpecs(options.indexes);
        schemaRecord.indexes = Object.fromEntries(
          specs.filter((s) => s.spec).map((s) => [s.name, s.spec]),
        );
        traitApi.schemas.set(className, schemaRecord);
        await db.upsert("_SCHEMA", { className }, schemaRecord);
        changed(className);
        await traitApi.applyIndexes(className, specs, schemaRecord.fields);
        return schemaRecord;
      },

      /**
       * Creates (or drops) the declared indexes in the database, plus a `2dsphere` index on each GeoPoint field (the
       * one `$nearSphere` needs). On a database adapter without indexes (ScyllaDB) they are only recorded.
       */
      applyIndexes: async (
        className: string,
        specs: Array<{ name: string; spec: Record<string, any> | null }>,
        fields: Record<string, any> = {},
      ) => {
        if (typeof db.supports === "function" && !db.supports("createIndex")) return;
        if (typeof db.createIndex !== "function") return;
        // The same index under another name serves as well: one declared on a GeoPoint is also made below, unnamed.
        const create = (spec: Record<string, any>, options?: { name: string }) =>
          db.createIndex(className, spec, options).catch((e: any) => {
            if (e?.code !== 85 || !/different name/i.test(e.message)) throw e;
          });
        for (const { name, spec } of specs) {
          if (spec) await create(spec, { name });
          else await db.dropIndex(className, name).catch(() => {/* already gone */});
        }
        for (const [field, def] of Object.entries<any>(fields)) {
          if (def?.type === "GeoPoint") await create({ [field]: "2dsphere" });
        }
      },

      /**
       * Creates the indexes that classes defined with `Zen.Cloud.defineSchema` declare, once Cloud Code has loaded
       * (mod.ts, at boot). Idempotent: an index that already exists with the same fields and name is left alone. A
       * failure (an index of that name with other fields, a database without indexes) is logged and the boot goes
       * on, except for a `unique` index, which the code relies on: then it throws and the boot stops. A malformed
       * declaration throws too. Returns the names created or confirmed, as `Class.name`.
       */
      ensureCodeIndexes: async (
        warn: (m: string) => void = console.warn,
      ): Promise<string[]> => {
        const done: string[] = [];
        const canIndex = typeof db?.createIndex === "function" &&
          (typeof db.supports !== "function" || db.supports("createIndex"));
        for (const className of definedSchemaNames()) {
          const indexes = codeIndexSpecs(className, getSchemaOptions(className)?.indexes);
          const hasTenant = !!codeSchemaFields(className)?.tenantId;
          for (const { name, spec, unique, sparse, partialFilterExpression } of indexes) {
            if (unique && hasTenant && !("tenantId" in spec)) {
              // Unique across every customer: one customer's value blocks another's, and the 137 tells them so.
              warn(
                `[schema] ${className}: the unique index ${name} does not include tenantId; values are unique ` +
                  `across all customers. Put tenantId first unless that is meant.`,
              );
            }
            if (!canIndex) {
              if (unique) {
                throw new Error(
                  `[schema] ${className}: the unique index ${name} cannot be created: this database adapter ` +
                    `has no indexes, so uniqueness would not be enforced.`,
                );
              }
              warn(
                `[schema] ${className}: index ${name} not created (the database has no indexes).`,
              );
              continue;
            }
            try {
              await db.createIndex(className, spec, {
                name,
                ...(unique ? { unique: true } : {}),
                ...(sparse ? { sparse: true } : {}),
                ...(partialFilterExpression ? { partialFilterExpression } : {}),
              });
              done.push(`${className}.${name}`);
            } catch (e) {
              const why = (e as Error)?.message ?? String(e);
              if (unique) {
                throw new Error(
                  `[schema] ${className}: the unique index ${name} could not be created: ${why}. Remove the ` +
                    `duplicates (or the conflicting index) before starting.`,
                );
              }
              warn(`[schema] ${className}: index ${name} not created: ${why}`);
            }
          }
        }
        return done;
      },

      /**
       * The indexes the engine's own queries need: the roles of a user (each session), its installations, and those
       * the traits declare (`defineTraitClasses`). None is unique, so none can fail over the data that is there.
       */
      startBackground: async (): Promise<void> => {
        const specs: Array<[string, Record<string, 1 | -1>]> = [
          ["_Role", { "users.objectId": 1 }],
          ["_Role", { "roles.objectId": 1 }],
          ["_Role", { name: 1 }],
          ["_Join:users:_Role", { relatedId: 1 }],
          ["_Join:roles:_Role", { relatedId: 1 }],
          ["_Installation", { "user.objectId": 1 }],
          ["_Installation", { channels: 1 }],
        ];
        for (const [className, { options }] of traitClasses) {
          for (const { spec } of codeIndexSpecs(className, options.indexes)) {
            specs.push([className, spec as Record<string, 1 | -1>]);
          }
        }
        await ensureIndexes(db, "schema", specs);
      },

      /**
       * Parse `DELETE /schemas/:className`: only an empty class (255 otherwise); removes its definition from _SCHEMA
       * and drops its collection. System classes and classes defined in code cannot be deleted.
       */
      deleteClass: async (className: string) => {
        if (traitApi.systemClasses.includes(className) || className.startsWith("_")) {
          throw schemaError(
            ZenithErrorCode.OPERATION_FORBIDDEN,
            `Cannot delete system class ${className}.`,
            403,
          );
        }
        const stored = await db.findOne("_SCHEMA", { className });
        if (!stored && codeSchema(className)) {
          throw schemaError(
            ZenithErrorCode.OPERATION_FORBIDDEN,
            `${className} is defined in code; remove it there.`,
            403,
          );
        }
        const n = await db.count(className, {});
        if (n > 0) {
          throw schemaError(
            ZenithErrorCode.CLASS_NOT_EMPTY,
            `Class ${className} is not empty, contains ${n} objects, cannot drop schema.`,
          );
        }
        if (stored) await db.delete("_SCHEMA", { className });
        traitApi.schemas.delete(className);
        changed(className);
        if (typeof db.supports !== "function" || db.supports("dropClass")) {
          await db.dropClass?.(className);
          // The join collections of its Relations (Parse Server drops them too).
          const all: string[] = await db.listClasses().catch(() => []);
          for (const c of all) {
            if (c.startsWith("_Join:") && c.endsWith(`:${className}`)) await db.dropClass?.(c);
          }
        }
        return {};
      },

      addColumn: async (
        className: string,
        fieldName: string,
        fieldType: string,
        options: { defaultValue?: any; required?: boolean } = {},
      ) => {
        // The check may read the class again from the database: the copy to change is the one it leaves.
        await checkSensitive(className, { [fieldName]: { type: fieldType, ...options } });
        const schema = await toChange(className);
        if (!schema) throw new Error(`class not found: ${className}`);
        schema.fields[fieldName] = { type: fieldType, ...options };
        await store(className, schema, "fields");
        return schema;
      },

      deleteColumn: async (className: string, fieldName: string) => {
        await checkSensitive(className, { [fieldName]: null });
        const schema = await toChange(className);
        if (!schema) throw new Error(`class not found: ${className}`);
        delete schema.fields[fieldName];
        await store(className, schema, "fields");
        return schema;
      },

      /**
       * Sets options of a declared field without the checks of `addColumn`: for the fieldEncryption migration, which
       * marks a populated field sensitive while it encrypts its values.
       */
      setFieldOptions: async (
        className: string,
        fieldName: string,
        patch: Record<string, unknown>,
      ) => {
        const schema = await toChange(className);
        if (!schema?.fields?.[fieldName]) {
          throw new Error(`field not found: ${className}.${fieldName}`);
        }
        schema.fields[fieldName] = { ...schema.fields[fieldName], ...patch };
        await store(className, schema, "fields");
        return schema;
      },

      /**
       * The `sensitive` options of the classes defined in code (Zen.Cloud.defineSchema, defineTraitSchema), checked at
       * boot: a malformed one, or one without the fieldEncryption piece, stops it. Returns `Class.field` of each.
       */
      checkCodeSensitive: (): string[] => {
        const out: string[] = [];
        for (const c of new Set([...definedSchemaNames(), ...traitClasses.keys()])) {
          for (const [field, def] of Object.entries<any>(codeSchema(c)?.fields ?? {})) {
            const err = sensitiveOptionError(c, field, def);
            if (err) throw new Error(`[schema] ${err}`);
            if (def?.sensitive === true) out.push(`${c}.${field}`);
          }
        }
        if (out.length && !deps.traits["field-encryption"]) {
          throw new Error(
            `[schema] ${out.join(", ")} ${
              out.length === 1 ? "is" : "are"
            } sensitive: turn on the fieldEncryption ` +
              `piece (features.fieldEncryption) or the values would be stored in plaintext.`,
          );
        }
        return out;
      },

      /** `adding`: fields the same request adds, which the CLP may already name. */
      setCLP: async (className: string, clp: any, adding: Record<string, any> = {}) => {
        const schema = await toChange(className);
        if (!schema) throw new Error(`class not found: ${className}`);
        // As Parse: keys and field names it knows; a server class's fields are the server's, not all declared.
        const added = Object.fromEntries(
          Object.entries(adding).filter(([, f]) =>
            f && typeof f === "object" && f.__op !== "Delete"
          ),
        );
        validateClpFields(
          clp,
          className.startsWith("_") ? null : { ...(schema.fields ?? {}), ...added },
        );
        // The implicit default (every operation `{"*": true}`) means "any signed-in user" and never opens writes to
        // anonymous callers (crud.guard.ts, clpAllows). Merging a change into it would leave its write rules behind as
        // explicit `*` grants, so restricting reads would open anonymous writes: the new CLP replaces it instead.
        const base = isImplicitDefaultClp(schema.clp) ? {} : schema.clp;
        schema.clp = { ...base, ...clp };
        const ops = Object.keys(clp).filter((k) => k !== "protectedFields");
        if (className.startsWith("_") && ops.length) {
          console.warn(
            `[schema] ${className}: ${
              ops.join(", ")
            } stored, but not applied. Zenith decides who may reach its own ` +
              `classes (a person, their own user; the rest, the master key); only protectedFields counts there.`,
          );
        }
        await store(className, schema, "clp");
        return schema;
      },

      /**
       * Checks a write against the class schema, as Parse Server does. Every field in `keys` (all of `data` if
       * omitted) that the schema declares with a Parse type must hold a value of that type (or `null`): otherwise
       * `code` is 111 (INCORRECT_TYPE) with Parse's "schema mismatch" message. A required field missing from `data`
       * makes `code` 142. Fields the schema does not declare, or declares with a type Parse does not know, are not
       * checked. `data` may hold resolved values or Parse operations (`__op`).
       */
      validate: (className: string, data: Record<string, any>, keys?: Iterable<string>) => {
        const schema = traitApi.getSchema(className);
        if (!schema) return { valid: true, errors: [] };
        const fields: Record<string, any> = schema.fields ?? {};
        const typeErrors: string[] = traitApi.typeErrors(className, data, keys);
        if (typeErrors.length) {
          return { valid: false, errors: typeErrors, code: ZenithErrorCode.INCORRECT_TYPE };
        }
        const errors: string[] = [];
        for (const [fieldName, fieldDef] of Object.entries<any>(fields)) {
          if (SERVER_FIELDS.has(fieldName)) continue;
          if (fieldDef?.required && data[fieldName] === undefined) {
            errors.push(`${fieldName} is required`);
          }
        }
        return errors.length
          ? { valid: false, errors, code: ZenithErrorCode.VALIDATION_ERROR }
          : { valid: true, errors };
      },

      /**
       * Parse Server's "schema mismatch" messages for the fields in `keys` (all of `data` if omitted) whose value,
       * or Parse operation, does not fit the type the schema declares. Undeclared fields and types Parse does not
       * know are not checked; a malformed typed value or an unknown operation throws 111.
       */
      typeErrors: (className: string, data: Record<string, any>, keys?: Iterable<string>) => {
        const fields: Record<string, any> = traitApi.getSchema(className)?.fields ?? {};
        const errors: string[] = [];
        for (const fieldName of keys ?? Object.keys(data)) {
          if (SERVER_FIELDS.has(fieldName)) continue;
          const def = Object.hasOwn(fields, fieldName) ? fields[fieldName] : undefined;
          if (
            ARRAY_RELATIONS[className]?.has(fieldName) &&
            parseTypeOf(data[fieldName])?.type === "Array"
          ) continue;
          const mismatch = schemaMismatch(className, fieldName, def, data[fieldName]);
          if (mismatch) errors.push(mismatch);
        }
        return errors;
      },

      getSchema: (className: string) => traitApi.schemas.get(className) ?? codeSchema(className),

      /** The definition of `className` (this instance's, else the one in _SCHEMA), or `null`. */
      resolve: async (className: string) => {
        const hit = loaded.get(className);
        if (hit && Date.now() - hit.at < SCHEMA_TTL_MS) return hit.schema;
        const stored = await db.findOne("_SCHEMA", { className });
        const schema = stored ?? traitApi.schemas.get(className) ?? codeSchema(className) ?? null;
        if (stored) traitApi.schemas.set(className, stored);
        loaded.set(className, { at: Date.now(), schema });
        return schema;
      },

      /**
       * This instance's classes, plus the ones Cloud Code (Zen.Cloud.defineSchema) and the traits
       * (defineTraitSchema) define and it does not.
       */
      listSchemas: () => [
        ...traitApi.schemas.values(),
        ...[...new Set([...definedSchemaNames(), ...traitClasses.keys()])]
          .filter((c) => !traitApi.schemas.has(c))
          .map((c) => codeSchema(c)),
      ],

      /** Counts the changes this instance has made to its classes: what is built from them is stale when it moves. */
      revision: () => revision,

      /**
       * The classes as they are now, as `loadSchemas` answers them plus the ones the engine registers, without
       * touching what this instance has loaded: it may run at any time, also while a class is being changed.
       */
      readSchemas: async (): Promise<any[]> => {
        const stored = await storedSchemas();
        const out = new Map<string, any>(registered);
        for (const c of [...definedSchemaNames(), ...traitClasses.keys()]) {
          out.set(c, codeSchema(c));
        }
        for (const [className, s] of stored) out.set(className, s);
        return [...out.values()];
      },

      /**
       * Every class, read from _SCHEMA: also those another instance, or a previous run of this one, defined. A class
       * dropped elsewhere is forgotten here.
       */
      loadSchemas: async (): Promise<any[]> => {
        const known = new Set<string>(traitApi.schemas.keys());
        const stored = await storedSchemas();
        const at = Date.now();
        for (const [className, schema] of stored) {
          traitApi.schemas.set(className, schema);
          loaded.set(className, { at, schema });
        }
        // Only what was here before the read: a class defined meanwhile stays.
        for (const className of known) {
          if (stored.has(className)) continue;
          loaded.delete(className);
          // A class the engine registers (`_User`…) is in no database until somebody changes it.
          if (registered.has(className)) {
            traitApi.schemas.set(className, structuredClone(registered.get(className)));
          } else traitApi.schemas.delete(className);
        }
        return traitApi.listSchemas().filter((s: any) =>
          stored.has(s.className) || !registered.has(s.className)
        );
      },

      /**
       * The class as this instance may change it: a class only Cloud Code defines is copied here first (a column
       * or CLP added through /schemas is then stored in _SCHEMA, which takes precedence from then on).
       */
      own: (className: string) => {
        if (!traitApi.schemas.has(className)) {
          const code = codeSchema(className);
          if (code) traitApi.schemas.set(className, code);
        }
        return traitApi.schemas.get(className);
      },

      /** Fills the fields with a `defaultValue` that `data` does not set (Parse Server, on create). */
      applyDefaults: (className: string, data: Record<string, any>) => {
        const schema = traitApi.getSchema(className);
        for (const [name, def] of Object.entries<any>(schema?.fields ?? {})) {
          if (data[name] === undefined && def?.defaultValue !== undefined) {
            data[name] = structuredClone(def.defaultValue);
          }
        }
        return data;
      },

      /** Parse CLP check. `roles`: the caller's role names (without the `role:` prefix). */
      checkCLP: (
        className: string,
        operation: string,
        userId: string | null,
        master: boolean,
        roles: string[] = [],
      ) => {
        if (master) return true;
        const schema = traitApi.getSchema(className);
        if (!schema) return true;
        const clpForOp = schema.clp?.[operation];
        if (!clpForOp) return true;
        if (clpForOp["*"] === true) return true;
        if (!userId) return false;
        if (clpForOp.requiresAuthentication === true) return true;
        if (clpForOp[userId] === true) return true;
        // Before: any signed-in user passed a rule naming "role:admin".
        return roles.some((r) => clpForOp[`role:${r}`] === true);
      },
    };

    // The profile holds no password, and a profile first seen through a bearer token has no username yet: both live
    // in engine-auth (ADR-012). Required here, no profile could ever be saved.
    traitApi.registerSystemClass("_User", {
      username: { type: "String" },
      password: { type: "String" },
      email: { type: "String" },
      emailVerified: { type: "Boolean" },
      authData: { type: "Object" },
    });
    traitApi.registerSystemClass("_Role", {
      name: { type: "String", required: true },
      users: { type: "Relation", targetClass: "_User" },
      roles: { type: "Relation", targetClass: "_Role" },
    });
    traitApi.registerSystemClass("_Session", {
      user: { type: "Pointer", targetClass: "_User" },
      installationId: { type: "String" },
      sessionToken: { type: "String" },
      expiresWithSessionToken: { type: "Boolean" },
    });
    traitApi.registerSystemClass("_Installation", {
      installationId: { type: "String", required: true },
      deviceToken: { type: "String" },
      channels: { type: "Array" },
      pushType: { type: "String" },
    });
    traitApi.registerSystemClass("_SCHEMA", {
      className: { type: "String", required: true },
      fields: { type: "Object" },
      clp: { type: "Object" },
    });

    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    const classOf = (req: Request, ctx: any): string => {
      const name = ctx?.params?.className ??
        decodeURIComponent(new URL(req.url).pathname.split("/").pop() ?? "");
      if (typeof name !== "string" || !/^_?[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)) {
        throw schemaError(ZenithErrorCode.INVALID_CLASS_NAME, `Invalid class name: ${name}.`);
      }
      return name;
    };
    /** The class a request defines or changes: not one that the engine reserves. */
    const writtenClass = (req: Request, ctx: any): string => clientClassName(classOf(req, ctx));
    const bodyOf = async (req: Request): Promise<Record<string, any>> => {
      try {
        const b = await req.json();
        if (b && typeof b === "object" && !Array.isArray(b)) return b;
      } catch (_e) { /* below */ }
      throw schemaError(ZenithErrorCode.INVALID_JSON, "The body must be a JSON object.");
    };
    /** Parse's `classLevelPermissions`, or `clp` (Zenith's older name). */
    const clpOf = (body: Record<string, any>) => body.classLevelPermissions ?? body.clp;
    const classParam = [{
      name: "className",
      in: "path",
      required: true,
      schema: { type: "string" },
    }];
    const schemaBody = {
      content: {
        "application/json": {
          schema: {
            type: "object",
            properties: {
              fields: { type: "object" },
              classLevelPermissions: { type: "object" },
              clp: { type: "object" },
              indexes: { type: "object" },
            },
          },
        },
      },
    };

    const createClass = async (className: string, body: any) => {
      if (
        // A piece's class (collaboration's `Note`) may still be taken over by a project's own.
        traitApi.systemClasses.includes(className) || codeSchemaFields(className) ||
        await db.findOne("_SCHEMA", { className })
      ) {
        throw schemaError(
          ZenithErrorCode.INVALID_CLASS_NAME,
          `Class ${className} already exists.`,
        );
      }
      const schema = await traitApi.defineClass(className, body.fields ?? {}, {
        clp: clpOf(body),
        indexes: body.indexes,
      });
      return json(parseSchema(schema));
    };

    const schema_routes = [
      {
        method: "POST" as const,
        path: "/schemas",
        _openapi: {
          summary: "Crea el esquema de la clase que dice el cuerpo",
          description: "Como `POST /schemas/:className`, con el nombre en `className` del cuerpo.",
          requestBody: schemaBody,
        },
        handler: async (req: Request) => {
          const body = await bodyOf(req);
          if (typeof body.className !== "string") {
            throw schemaError(135 as ZenithErrorCode, "className is missing.");
          }
          return await createClass(clientClassName(body.className), body);
        },
      },
      {
        method: "POST" as const,
        path: "/schemas/:className",
        _openapi: {
          summary: "Crea el esquema de una clase",
          description:
            "Campos, classLevelPermissions e índices. Responde 103 si la clase ya tiene esquema: se cambia con PUT.",
          parameters: classParam,
          requestBody: schemaBody,
        },
        handler: async (req: Request, ctx: any) => {
          return await createClass(writtenClass(req, ctx), await bodyOf(req));
        },
      },
      {
        method: "GET" as const,
        path: "/schemas/:className",
        readOnly: "as-is" as const,
        _openapi: { summary: "Lee el esquema de una clase", parameters: classParam },
        handler: async (req: Request, ctx: any) => {
          const className = classOf(req, ctx);
          const schema = await traitApi.resolve(className);
          if (!schema) {
            return json({
              code: ZenithErrorCode.INVALID_CLASS_NAME,
              error: `Class ${className} does not exist.`,
            }, 404);
          }
          return json(shownSchema(schema, ctx));
        },
      },
      {
        method: "GET" as const,
        path: "/schemas/:className/indexes",
        readOnly: true,
        _openapi: {
          summary: "Lista los índices que una clase tiene en la base de datos",
          description:
            "Los de verdad, también los que crea el motor o alguien a mano. `declared` dice si está en el esquema.",
          parameters: classParam,
        },
        handler: async (req: Request, ctx: any) => {
          const className = classOf(req, ctx);
          const schema = await traitApi.resolve(className);
          if (!schema) {
            throw schemaError(
              ZenithErrorCode.INVALID_CLASS_NAME,
              `Class ${className} does not exist.`,
              404,
            );
          }
          if (typeof db.supports === "function" && !db.supports("listIndexes")) {
            throw schemaError(
              ZenithErrorCode.COMMAND_UNAVAILABLE,
              "This database has no list of indexes.",
              501,
            );
          }
          const stored: StoredIndex[] = await db.listIndexes(className);
          const has = (name: string) => stored.some((i) => i.name === name);
          return json({
            results: stored.map((i) => ({
              ...i,
              declared: Object.hasOwn(schema.indexes ?? {}, i.name),
            })),
            // In the schema and not in the database: it could not be created, or someone dropped it.
            missing: Object.keys(schema.indexes ?? {}).filter((name) => !has(name)),
          });
        },
      },
      {
        method: "GET" as const,
        path: "/schemas",
        // Names of fields; the only values, the default ones, are redacted by shownSchema.
        readOnly: "as-is" as const,
        _openapi: { summary: "Lista los esquemas" },
        handler: async (_req: Request, ctx: any) =>
          json({ results: (await traitApi.loadSchemas()).map((s: any) => shownSchema(s, ctx)) }),
      },
      {
        method: "PUT" as const,
        path: "/schemas/:className",
        _openapi: {
          summary: "Actualiza un esquema",
          description:
            'Añade campos (o los quita con {"__op": "Delete"}), classLevelPermissions e índices.',
          parameters: classParam,
          requestBody: schemaBody,
        },
        handler: async (req: Request, ctx: any) => {
          const className = writtenClass(req, ctx);
          const body = await bodyOf(req);
          if (!await toChange(className)) {
            return json({
              code: ZenithErrorCode.INVALID_CLASS_NAME,
              error: `Class ${className} does not exist.`,
            }, 404);
          }
          const specs = indexSpecs(body.indexes);
          const clp = clpOf(body);
          const current = traitApi.own(className).fields ?? {};
          for (const [name, def] of Object.entries<any>(body.fields ?? {})) {
            const old = Object.hasOwn(current, name) ? current[name] : undefined;
            if (!old || def?.__op === "Delete" || typeof def?.type !== "string") continue;
            if (old.type !== def.type || (old.targetClass ?? null) !== (def.targetClass ?? null)) {
              throw schemaError(
                ZenithErrorCode.CLASS_NOT_EMPTY,
                `Field ${name} exists as ${old.type}, cannot change its type. Delete it first.`,
              );
            }
          }
          if (clp) await traitApi.setCLP(className, clp, body.fields ?? {});
          for (const [fieldName, fieldDef] of Object.entries<any>(body.fields ?? {})) {
            if (fieldDef?.__op === "Delete") {
              const relation = current[fieldName]?.type === "Relation";
              await traitApi.deleteColumn(className, fieldName);
              // Its values go too, as in Parse: a field added again with that name starts empty.
              if (typeof db.supports !== "function" || db.supports("unsetField")) {
                await db.unsetField?.(className, fieldName);
                if (relation) await db.dropClass?.(`_Join:${fieldName}:${className}`);
              }
            } else if (typeof fieldDef?.type !== "string") {
              throw schemaError(ZenithErrorCode.INCORRECT_TYPE, `Field ${fieldName} needs a type.`);
            } else await traitApi.addColumn(className, fieldName, fieldDef.type, fieldDef);
          }
          if (specs.length || body.fields) {
            const schema = await toChange(className);
            for (const { name, spec } of specs) {
              if (spec) schema.indexes = { ...schema.indexes, [name]: spec };
              else if (schema.indexes) delete schema.indexes[name];
            }
            await store(className, schema, "indexes");
            await traitApi.applyIndexes(className, specs, body.fields ?? {});
          }
          return json(parseSchema(traitApi.getSchema(className)));
        },
      },
      {
        method: "DELETE" as const,
        path: "/schemas/:className",
        _openapi: {
          summary: "Borra una clase vacía",
          description: "Borra su esquema y su colección. Responde 255 si tiene objetos.",
          parameters: classParam,
        },
        handler: async (req: Request, ctx: any) =>
          json(await traitApi.deleteClass(classOf(req, ctx))),
      },
    ];

    const classView = object({
      objectId: "string",
      className: "string!",
      fields: "object! Cada campo con su type y, si es un puntero o una relación, su targetClass",
      classLevelPermissions: "object",
      clp: "object Lo mismo que classLevelPermissions",
      indexes: "object",
      systemClass: "boolean La que trae Zenith, como _User",
      definedBy: "string Quien la declara en el código: cloud o trait:<nombre>",
      createdAt: "date",
      updatedAt: "date",
    });
    describeAnswers(schema_routes, {
      "GET /schemas": object({ results: listOf(classView) }, { required: ["results"] }),
      "GET /schemas/:className": classView,
      "POST /schemas": classView,
      "POST /schemas/:className": classView,
      "PUT /schemas/:className": classView,
      "DELETE /schemas/:className": empty,
      "GET /schemas/:className/indexes": object({
        results: listOf(object({
          name: "string!",
          fields: "object!",
          unique: "boolean",
          sparse: "boolean",
          expireAfterSeconds: "integer",
          declared: "boolean! Está en el schema de la clase",
        }, { additionalProperties: true })),
        missing: "string[]! Los declarados que la base de datos no tiene",
      }),
    });

    return {
      "schema-routes": schema_routes,
      "schema": traitApi,
      "schemaValidator": traitApi.validate,
    };
  },
});
