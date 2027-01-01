/**
 * @module @zenith/cli/commands/parse
 *
 * `zen parse import`: copies a MongoDB database written by Parse Server into the database of a Zenith app.
 *
 *   zen parse import --from <mongodb-uri> [--to <mongodb-uri>] [--classes A,B] [--dry-run] [--merge]
 *                    [--batch 500] [--installations] [--accounts <engine-auth socket>]
 *
 * What it copies, per class in Parse's `_SCHEMA`:
 * - the objects, converted to how Zenith stores them (adapters/database/mongo-values.ts in the engine):
 *   `_created_at`/`_updated_at` → `createdAt`/`updatedAt`, `_p_<field>` (`Class$id`) → a Pointer, `_acl` (or
 *   `_rperm`/`_wperm`) → `ACL`, GeoPoints (`[lng, lat]`) → GeoJSON points, Polygons keep their GeoJSON with a
 *   `__type`, File names → `{__type: "File", name}`, Bytes to their Parse value. Every other field whose name starts with `_` is Parse Server's own
 *   (password hash, tokens, `authData`, lockout counters) and is dropped without being read further;
 * - the class definition into `_SCHEMA` (fields, CLP and indexes), except for the classes the engine defines itself;
 * - its Relations, the `_Join:<field>:<Class>` collections, as `{owningId, relatedId}`.
 *
 * Skipped: `_Session` (sessions live in engine-auth), `_Installation` unless `--installations`, and Parse Server's
 * internal classes (`_PushStatus`, `_JobStatus`, `_Hooks`…). Files themselves (GridFS or S3) are not copied.
 *
 * Every write is an upsert by objectId (or by `owningId` + `relatedId`), so a second run gives the same result. A
 * target that already holds data for these classes is refused unless `--merge`. URIs are printed without
 * credentials or query string; password hashes and tokens are never read into the output.
 *
 * With `--accounts <socket>`, each `_User` with an e-mail or a username gets its engine-auth account
 * (`account/import`, engine-auth 0.1.13+): the same id, the e-mail, the username and Parse Server's bcrypt hash
 * (`_hashed_password`), so the user signs in with the password they had. The hash goes only to the socket, never to
 * the output or a log. What engine-auth imports with less than it got comes back as warnings (`bad_username`,
 * `unsupported_hash`), listed by id; with engine-auth 0.1.14+, a `bad_username` brings a suggested name, and the
 * account is asked to choose one at its next sign-in (`usernameRequired`).
 *
 * Parse's anonymous users (`_auth_data_anonymous`, with the random username Parse gives them) that have neither an
 * e-mail nor a password are not sent: Zenith has no anonymous users. They are counted as `anonymousSkipped`.
 *
 * Of the other auth data (`_auth_data_<provider>`: Google, Apple, GitHub…) only each provider's `id` is read, inside
 * MongoDB (its tokens never leave the database), and sent as `authData: {<provider>: {id}}`: engine-auth 0.2.3 links
 * it to its oidc or oauth2 provider of that id, so the user signs in with that provider as before. What it cannot
 * link comes back as warnings (`authdata_unknown`, `authdata_invalid`, `identity_taken`) with the provider.
 */
import { parseArgs } from "@std/cli/parse-args";
import { type AnyBulkWriteOperation, Binary, type Db, MongoClient } from "mongodb";
import { loadDotEnv } from "./_utils.ts";

// deno-lint-ignore no-explicit-any
type Doc = Record<string, any>;

export const HELP = `
zen parse — datos de una base de Parse Server

  import --from <uri>        Copia una base MongoDB de Parse Server en la de la app
         [--to <uri>]        Destino; por defecto ZENITH_DATABASE_URI (entorno o .env)
         [--classes A,B]     Solo esas clases (y sus relaciones)
         [--dry-run]         Lee y convierte, sin escribir nada
         [--merge]           Escribe aunque el destino ya tenga datos de esas clases
         [--batch 500]       Documentos por escritura (1 a 10000)
         [--installations]   Copia también _Installation
         [--accounts <sock>] Crea las cuentas de _User en engine-auth (su socket local), con
                             el nombre de usuario y el hash bcrypt de Parse (engine-auth 0.1.13+)
                             y el id de cada proveedor de authData (engine-auth 0.2.3)

  --from puede venir de PARSE_SERVER_DATABASE_URI. Las URI se muestran sin credenciales.
`;

/** Classes the engine defines in code: their objects are copied, their `_SCHEMA` entry is not. */
export const ENGINE_CLASSES = new Set(["_User", "_Role", "_Session", "_Installation"]);

/** Fields every class has; the rest of a system class's fields are reported as custom. */
const BUILTIN_FIELDS: Record<string, Set<string>> = {
  _User: new Set(["username", "password", "email", "emailVerified", "authData"]),
  _Role: new Set(["name", "users", "roles"]),
  _Installation: new Set([
    "installationId",
    "deviceType",
    "deviceToken",
    "pushType",
    "GCMSenderId",
    "channels",
    "badge",
    "appVersion",
    "appName",
    "appIdentifier",
    "parseVersion",
    "timeZone",
    "localeIdentifier",
    "user",
  ]),
};
const BASE_FIELDS = new Set(["objectId", "createdAt", "updatedAt", "ACL"]);

/** Parse Server's own classes, never copied. */
export const PARSE_INTERNAL_CLASSES = new Set([
  "_Session",
  "_PushStatus",
  "_JobStatus",
  "_JobSchedule",
  "_Hooks",
  "_GlobalConfig",
  "_GraphQLConfig",
  "_Audience",
  "_Idempotency",
]);

const PARSE_TYPES: Record<string, string> = {
  string: "String",
  number: "Number",
  boolean: "Boolean",
  date: "Date",
  object: "Object",
  map: "Object",
  array: "Array",
  geopoint: "GeoPoint",
  file: "File",
  bytes: "Bytes",
  polygon: "Polygon",
  acl: "ACL",
};

/** A field type of Parse's `_SCHEMA` (`"string"`, `"*_User"`, `"relation<Post>"`) as Zenith declares it. */
export function zenithField(parseType: unknown): { type: string; targetClass?: string } | null {
  if (isPlain(parseType) && typeof parseType.type === "string") {
    // Already in REST form (some tools write it so).
    const t = parseType.type as string;
    const out: { type: string; targetClass?: string } = { type: t };
    if (typeof parseType.targetClass === "string") out.targetClass = parseType.targetClass;
    return out;
  }
  if (typeof parseType !== "string") return null;
  if (parseType.startsWith("*") && parseType.length > 1) {
    return { type: "Pointer", targetClass: parseType.slice(1) };
  }
  const rel = /^relation<(.+)>$/.exec(parseType);
  if (rel) return { type: "Relation", targetClass: rel[1] };
  const t = PARSE_TYPES[parseType.toLowerCase()];
  return t ? { type: t } : null;
}

const DEFAULT_CLP = {
  find: { "*": true },
  count: { "*": true },
  get: { "*": true },
  create: { "*": true },
  update: { "*": true },
  delete: { "*": true },
  addField: { "*": true },
  protectedFields: {},
};

/** Parse Server answers an operation its stored CLP does not name as master only; Zenith, as open. */
const closeMissingOps = (clp: Doc): Doc => ({
  ...Object.fromEntries(Object.keys(DEFAULT_CLP).map((op) => [op, {}])),
  ...clp,
});

const INDEX_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const INDEX_KINDS = new Set<unknown>([1, -1, "text", "2dsphere"]);
const TIMESTAMP_FIELDS: Record<string, string> = {
  _created_at: "createdAt",
  _updated_at: "updatedAt",
};

/** A Parse `_SCHEMA` document as the record Zenith keeps in its `_SCHEMA`. */
export function convertSchema(doc: Doc): {
  record: Doc;
  unknownTypes: string[];
  skippedIndexes: string[];
} {
  const className = String(doc._id);
  const meta: Doc = isPlain(doc._metadata) ? doc._metadata : {};
  const options: Doc = isPlain(meta.fields_options) ? meta.fields_options : {};
  const fields: Doc = {
    objectId: { type: "String" },
    createdAt: { type: "Date" },
    updatedAt: { type: "Date" },
    ACL: { type: "ACL" },
  };
  const unknownTypes: string[] = [];
  for (const [name, t] of Object.entries(doc)) {
    if (name === "_id" || name === "_metadata" || BASE_FIELDS.has(name)) continue;
    const f = zenithField(t);
    if (!f) {
      unknownTypes.push(name);
      continue;
    }
    const opt = isPlain(options[name]) ? options[name] : {};
    fields[name] = {
      ...f,
      ...(opt.required === true ? { required: true } : {}),
      ...(opt.defaultValue !== undefined ? { defaultValue: opt.defaultValue } : {}),
    };
  }
  const indexes: Doc = {};
  const skippedIndexes: string[] = [];
  for (const [name, spec] of Object.entries(isPlain(meta.indexes) ? meta.indexes : {})) {
    if (name === "_id_") continue;
    const mapped = isPlain(spec) && INDEX_NAME.test(name)
      ? Object.entries(spec).map(([k, v]) => [TIMESTAMP_FIELDS[k] ?? k, v] as const)
      : [];
    const ok = mapped.length > 0 && mapped.length <= 8 &&
      mapped.every(([k, v]) => !k.startsWith("_") && INDEX_KINDS.has(v));
    if (ok) indexes[name] = Object.fromEntries(mapped);
    else skippedIndexes.push(name);
  }
  const now = new Date();
  return {
    record: {
      className,
      fields,
      clp: isPlain(meta.class_permissions) ? closeMissingOps(meta.class_permissions) : DEFAULT_CLP,
      indexes,
      createdAt: now,
      updatedAt: now,
    },
    unknownTypes,
    skippedIndexes,
  };
}

/** Counters of one class copy, without values (nothing secret ever reaches them). */
export interface ConvertStats {
  /** Objects without `_acl`, `_rperm` or `_wperm`. */
  withoutAcl: number;
  /** `_p_<field>` values that are not `Class$objectId`. */
  badPointers: number;
  /** Names of Parse's internal fields that were dropped (`_hashed_password`, `_auth_data_google`…). */
  dropped: Set<string>;
}

export const newStats = (): ConvertStats => ({ withoutAcl: 0, badPointers: 0, dropped: new Set() });

/**
 * One Parse object as Zenith stores it. `types` maps a field to its Zenith type (from the class schema), which
 * says how to read Parse's storage of GeoPoints, Files and Polygons.
 */
export function convertObject(doc: Doc, types: Record<string, string>, stats: ConvertStats): Doc {
  const out: Doc = { _id: doc._id };
  let acl: Doc | undefined;
  let rperm: unknown[] | undefined;
  let wperm: unknown[] | undefined;
  for (const [k, v] of Object.entries(doc)) {
    if (k === "_id") continue;
    if (k in TIMESTAMP_FIELDS) {
      const d = asDate(v);
      if (d) out[TIMESTAMP_FIELDS[k]] = d;
    } else if (k === "_acl") {
      acl = aclOf(v);
    } else if (k === "_rperm") {
      rperm = Array.isArray(v) ? v : undefined;
    } else if (k === "_wperm") {
      wperm = Array.isArray(v) ? v : undefined;
    } else if (k.startsWith("_p_")) {
      const p = pointerOf(v);
      if (p) out[k.slice(3)] = p;
      else stats.badPointers++;
    } else if (k.startsWith("_")) {
      stats.dropped.add(k.startsWith("_auth_data_") ? "_auth_data_*" : k);
    } else if (k !== "ACL") {
      out[k] = convertValue(v, types[k]);
    }
  }
  if (acl) out.ACL = acl;
  else if (rperm || wperm) out.ACL = aclFromPerms(rperm ?? [], wperm ?? []);
  else stats.withoutAcl++;
  return out;
}

/** Parse's `_acl` (`{who: {r, w}}`) as Zenith's `ACL`, keeping only `true` grants. */
function aclOf(v: unknown): Doc | undefined {
  if (!isPlain(v)) return undefined;
  const out: Doc = {};
  for (const [who, p] of Object.entries(v)) {
    if (!who || who.startsWith("$") || who.includes(".") || !isPlain(p)) continue;
    const e: Doc = {};
    if (p.r === true || p.read === true) e.r = true;
    if (p.w === true || p.write === true) e.w = true;
    if (e.r || e.w) out[who] = e;
  }
  return out;
}

function aclFromPerms(r: unknown[], w: unknown[]): Doc {
  const out: Doc = {};
  for (const who of r) if (typeof who === "string") out[who] = { ...out[who], r: true };
  for (const who of w) if (typeof who === "string") out[who] = { ...out[who], w: true };
  return out;
}

/** `Class$objectId` as a Pointer, keys in the order the engine stores them. */
function pointerOf(v: unknown): Doc | null {
  if (typeof v !== "string") return null;
  const i = v.indexOf("$");
  if (i <= 0 || i === v.length - 1) return null;
  return { __type: "Pointer", className: v.slice(0, i), objectId: v.slice(i + 1) };
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;

function asDate(v: unknown): Date | null {
  if (v instanceof Date) return v;
  if (typeof v === "string" && ISO.test(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (isPlain(v) && v.__type === "Date") return asDate(v.iso);
  return null;
}

const isLngLat = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number");

/** A top-level value, read by its schema type. */
function convertValue(v: unknown, type: string | undefined): unknown {
  if (type === "GeoPoint" && isLngLat(v)) return { type: "Point", coordinates: [v[0], v[1]] };
  if (type === "File" && typeof v === "string") return { __type: "File", name: v };
  if (
    type === "Polygon" && isPlain(v) && v.type === "Polygon" && Array.isArray(v.coordinates) &&
    Array.isArray(v.coordinates[0])
  ) {
    return { __type: "Polygon", type: "Polygon", coordinates: v.coordinates };
  }
  return interior(v);
}

/** A nested value as the engine stores it (mongo-values.ts `toStored`), plus BSON binaries as Parse Bytes. */
function interior(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(interior);
  if (v instanceof Binary) return { __type: "Bytes", base64: bytesToBase64(v.buffer) };
  if (!isPlain(v)) return v;
  if (v.__type === "Date") return asDate(v.iso) ?? v;
  if (
    v.__type === "GeoPoint" && typeof v.latitude === "number" && typeof v.longitude === "number"
  ) {
    return { type: "Point", coordinates: [v.longitude, v.latitude] };
  }
  if (
    v.__type === "Pointer" && typeof v.className === "string" &&
    typeof v.objectId === "string" && Object.keys(v).length === 3
  ) {
    return { __type: "Pointer", className: v.className, objectId: v.objectId };
  }
  const out: Doc = {};
  for (const [k, x] of Object.entries(v)) out[k] = interior(x);
  return out;
}

function bytesToBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) {
    s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function isPlain(v: unknown): v is Doc {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

const URI = /^(mongodb(?:\+srv)?:\/\/)(?:([^@/]*)@)?([^/?]*)(?:\/([^?]*))?/;

/** A MongoDB URI fit to print: no password, no query string (it may carry key passwords). */
export function redactUri(uri: string): string {
  const m = URI.exec(uri);
  if (!m) return "<URI no válida>";
  const user = m[2] ? `${m[2].split(":")[0]}:***@` : "";
  return `${m[1]}${user}${m[3]}/${m[4] ?? ""}`;
}

/** The database a URI names, or `null` without one. */
export function databaseOf(uri: string): string | null {
  const name = URI.exec(uri)?.[4];
  return name ? decodeURIComponent(name) : null;
}

/** Removes both URIs and their passwords from an error message (driver errors may echo them). */
function scrub(message: string, uris: string[]): string {
  let out = message;
  for (const uri of uris) {
    const cred = URI.exec(uri)?.[2];
    out = out.split(uri).join(redactUri(uri));
    const pw = cred?.includes(":") ? cred.slice(cred.indexOf(":") + 1) : "";
    if (pw) {
      out = out.split(pw).join("***");
      let decoded = pw;
      try {
        decoded = decodeURIComponent(pw);
      } catch { /* not percent-encoded */ }
      out = out.split(decoded).join("***");
    }
  }
  return out;
}

/** The engine-auth call this command makes; a fake implements it in tests. */
export interface AccountImporter {
  importAccounts(
    users: Array<{
      id: string;
      email?: string;
      emailVerified?: boolean;
      createdAt?: number;
      username?: string;
      /** Parse Server's bcrypt `_hashed_password`: only ever sent to the socket. */
      passwordHash?: string;
      /** engine-auth 0.2.3: each provider's id of Parse's auth data (never a token). */
      authData?: Record<string, { id: string }>;
    }>,
  ): Promise<{
    imported: string[];
    existing: string[];
    conflicts: { id: string; reason?: string }[];
    /** engine-auth 0.1.13+: what an account was imported without. */
    warnings?: {
      id: string;
      reason: string;
      suggestion?: string | null;
      /** engine-auth 0.2.3, with `authdata_*` and `identity_taken`: the auth data's provider. */
      provider?: string;
    }[];
  }>;
}

/** A bcrypt hash as Parse Server writes it (`$2a$`, `$2b$` or `$2y$`, cost and 53 characters). */
const BCRYPT = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

export interface ImportOptions {
  from: string;
  to: string;
  classes?: string[];
  dryRun?: boolean;
  merge?: boolean;
  batch?: number;
  installations?: boolean;
  /** engine-auth's account socket: creates an account for each copied `_User` with an e-mail. */
  accounts?: string | AccountImporter;
  log?: (line: string) => void;
}

export interface ClassReport {
  className: string;
  objects: number;
  withoutAcl: number;
  badPointers: number;
  dropped: string[];
  schema: "copied" | "engine" | "missing";
  customFields: string[];
  unknownTypes: string[];
  skippedIndexes: string[];
}

export interface ImportReport {
  dryRun: boolean;
  classes: ClassReport[];
  relations: { collection: string; rows: number }[];
  skipped: string[];
  /** Destination collections that already had data (allowed with `--merge`). */
  nonEmpty: string[];
  accounts?: {
    imported: number;
    existing: number;
    /** Ids refused by engine-auth, with why (`email_taken`, `username_taken`…). */
    conflicts: { id: string; reason: string }[];
    /** Users skipped: no e-mail and no username to sign in with. */
    withoutLogin: number;
    /** Parse anonymous users (`authData.anonymous`) without an e-mail or a password: skipped, Zenith has none. */
    anonymousSkipped: number;
    /** Accounts sent with Parse's bcrypt hash (the rest get a password through the reset flow). */
    bcryptImported: number;
    /** Accounts sent with the ids of their Parse auth data (Google, Apple, GitHub…), for engine-auth to link. */
    authDataSent: number;
    /**
     * What engine-auth imported an account without (`bad_username`, `unsupported_hash`), by id. With `bad_username`,
     * engine-auth 0.1.14+ adds a free, valid name close to the old one (`suggestion`), which the user is offered at
     * the next sign-in (`usernameRequired`). With the auth data (engine-auth 0.2.3), `authdata_unknown` (no provider
     * of that id in engine-auth), `authdata_invalid` (no id) and `identity_taken`, with the `provider`.
     */
    warnings: { id: string; reason: string; suggestion?: string; provider?: string }[];
  };
}

/** The classes to copy from the source `_SCHEMA`, and the ones left out with their reason. */
export function planClasses(
  schemaClasses: string[],
  opts: { classes?: string[]; installations?: boolean },
): { copy: string[]; skipped: string[] } {
  const copy: string[] = [];
  const skipped: string[] = [];
  const wanted = opts.classes?.length ? new Set(opts.classes) : null;
  if (wanted) {
    const missing = [...wanted].filter((c) => !schemaClasses.includes(c));
    if (missing.length) {
      throw new Error(`Clases que no están en el _SCHEMA de origen: ${missing.join(", ")}`);
    }
  }
  for (const c of schemaClasses) {
    if (wanted && !wanted.has(c)) continue;
    if (PARSE_INTERNAL_CLASSES.has(c)) skipped.push(c);
    else if (c === "_Installation" && !opts.installations) skipped.push(c);
    else copy.push(c);
  }
  return { copy, skipped };
}

/** The class a `_Join:<field>:<Class>` collection belongs to. */
const joinOwner = (name: string): string | null => {
  const m = /^_Join:[^:]+:(.+)$/.exec(name);
  return m ? m[1] : null;
};

/** Copies (or with `dryRun`, reads and converts) a Parse Server database into a Zenith one. */
export async function importParse(opts: ImportOptions): Promise<ImportReport> {
  const log = opts.log ?? ((l: string) => console.log(l));
  const batch = opts.batch ?? 500;
  if (!Number.isInteger(batch) || batch < 1 || batch > 10_000) {
    throw new Error("--batch va de 1 a 10000.");
  }
  for (const [flag, uri] of [["--from", opts.from], ["--to", opts.to]] as const) {
    if (!URI.test(uri)) throw new Error(`${flag} no es una URI de MongoDB (mongodb://…).`);
    if (!databaseOf(uri)) throw new Error(`${flag} no nombra la base: ${redactUri(uri)}`);
  }
  if (redactUri(opts.from) === redactUri(opts.to)) {
    throw new Error("El origen y el destino son la misma base.");
  }
  const uris = [opts.from, opts.to];
  const source = new MongoClient(opts.from, { serverSelectionTimeoutMS: 10_000 });
  const target = new MongoClient(opts.to, { serverSelectionTimeoutMS: 10_000 });
  try {
    await source.connect();
    await target.connect();
    return await copy(source.db(), target.db(), { ...opts, batch }, log);
  } catch (e) {
    throw new Error(scrub((e as Error).message ?? String(e), uris));
  } finally {
    await source.close().catch(() => {});
    await target.close().catch(() => {});
  }
}

async function copy(
  src: Db,
  dst: Db,
  opts: ImportOptions & { batch: number },
  log: (line: string) => void,
): Promise<ImportReport> {
  const dryRun = opts.dryRun === true;
  log(`${dryRun ? "Simulación" : "Copia"}: ${src.databaseName} → ${dst.databaseName}`);
  const schemas = await src.collection("_SCHEMA").find({}).toArray() as Doc[];
  if (!schemas.length) {
    throw new Error("El origen no tiene _SCHEMA: no parece una base de Parse Server.");
  }
  const byClass = new Map(schemas.map((s) => [String(s._id), s]));
  const { copy: classes, skipped } = planClasses([...byClass.keys()], opts);
  const collections = new Set(
    (await src.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
  );
  const joins = [...collections].filter((n) => classes.includes(joinOwner(n) ?? "")).sort();

  // Refuse a target that already has data for these classes, unless --merge.
  const nonEmpty: string[] = [];
  for (const name of [...classes, ...joins]) {
    if (await dst.collection(name).estimatedDocumentCount() > 0) nonEmpty.push(name);
  }
  const ownSchemas = classes.filter((c) => !ENGINE_CLASSES.has(c));
  if (ownSchemas.length) {
    const defined = await dst.collection("_SCHEMA").find(
      { className: { $in: ownSchemas } },
      { projection: { className: 1 } },
    ).toArray();
    for (const d of defined) nonEmpty.push(`_SCHEMA (${d.className})`);
  }
  // A class with sensitive fields (fieldEncryption) in the target would get plaintext written past the server's
  // encryption, and its definition replaced by Parse's: refused even with --merge.
  const sensitive = await dst.collection("_SCHEMA").find(
    { className: { $in: classes } },
    { projection: { className: 1, fields: 1 } },
  ).toArray();
  const encrypted = sensitive.filter((d) =>
    Object.values((d.fields ?? {}) as Doc).some((f) => f?.sensitive === true)
  ).map((d) => String(d.className));
  if (encrypted.length) {
    throw new Error(
      `El destino tiene campos sensibles (cifrados) en ${
        encrypted.join(", ")
      }: importa antes de declararlos ` +
        "sensibles y luego cífralos con zen fields encrypt.",
    );
  }
  if (nonEmpty.length && !opts.merge) {
    const msg =
      `El destino ya tiene datos de: ${nonEmpty.join(", ")}. Usa --merge para escribir encima ` +
      "(cada objeto se reemplaza por el de Parse, por objectId).";
    if (!dryRun) throw new Error(msg);
    log(`⚠️  ${msg}`);
  }

  const report: ImportReport = { dryRun, classes: [], relations: [], skipped, nonEmpty };
  for (const className of classes) {
    const schemaDoc = byClass.get(className)!;
    const { record, unknownTypes, skippedIndexes } = convertSchema(schemaDoc);
    const types: Record<string, string> = Object.fromEntries(
      Object.entries(record.fields as Doc).map(([k, f]) => [k, f.type]),
    );
    const engine = ENGINE_CLASSES.has(className);
    const builtin = BUILTIN_FIELDS[className];
    const customFields = engine
      ? Object.keys(record.fields).filter((f) => !BASE_FIELDS.has(f) && !builtin?.has(f))
      : [];
    if (!engine && !dryRun) {
      await dst.collection("_SCHEMA").updateOne(
        { className },
        { $set: record },
        { upsert: true },
      );
    }

    const relations = Object.fromEntries(
      Object.entries(record.fields as Doc).filter(([, f]) => f.type === "Relation")
        .map(([name, f]) => [name, { __type: "Relation", className: f.targetClass }]),
    );
    const stats = newStats();
    const col = dst.collection(className);
    let objects = 0;
    let ops: AnyBulkWriteOperation<Doc>[] = [];
    const total = collections.has(className)
      ? await src.collection(className).estimatedDocumentCount()
      : 0;
    const flush = async () => {
      if (!dryRun && ops.length) await col.bulkWrite(ops, { ordered: false });
      ops = [];
      log(`  ${className}: ${objects}/${total}`);
    };
    if (collections.has(className)) {
      const cursor = src.collection(className).find({}).batchSize(opts.batch);
      for await (const doc of cursor) {
        // Parse builds a Relation's value from the schema when it answers; Zenith keeps it in the object.
        const out = { ...convertObject(doc as Doc, types, stats), ...structuredClone(relations) };
        ops.push({ replaceOne: { filter: { _id: out._id }, replacement: out, upsert: true } });
        objects++;
        if (ops.length >= opts.batch) await flush();
      }
    }
    if (ops.length || objects === 0) await flush();

    if (!dryRun) {
      // Geo queries need a 2dsphere index; the declared indexes are created as the engine would.
      for (const [field, type] of Object.entries(types)) {
        if (type !== "GeoPoint") continue;
        await col.createIndex({ [field]: "2dsphere" }).catch((e) =>
          log(`  ⚠️  ${className}.${field}: no se pudo crear el índice 2dsphere (${e.message})`)
        );
      }
      if (!engine) {
        for (const [name, spec] of Object.entries(record.indexes as Doc)) {
          await col.createIndex(spec, { name }).catch((e) =>
            log(`  ⚠️  ${className}: no se pudo crear el índice ${name} (${e.message})`)
          );
        }
      }
    }
    report.classes.push({
      className,
      objects,
      withoutAcl: stats.withoutAcl,
      badPointers: stats.badPointers,
      dropped: [...stats.dropped].sort(),
      schema: engine ? "engine" : "copied",
      customFields,
      unknownTypes,
      skippedIndexes,
    });
  }

  for (const name of joins) {
    const col = dst.collection(name);
    if (!dryRun) {
      await col.createIndex({ owningId: 1, relatedId: 1 }, { unique: true });
      await col.createIndex({ relatedId: 1 });
    }
    let rows = 0;
    let ops: AnyBulkWriteOperation<Doc>[] = [];
    const flush = async () => {
      if (!dryRun && ops.length) await col.bulkWrite(ops, { ordered: false });
      ops = [];
    };
    for await (const doc of src.collection(name).find({}).batchSize(opts.batch)) {
      const owningId = doc.owningId;
      const relatedId = doc.relatedId;
      if (typeof owningId !== "string" || typeof relatedId !== "string") continue;
      ops.push({
        updateOne: {
          filter: { owningId, relatedId },
          update: { $setOnInsert: { owningId, relatedId } },
          upsert: true,
        },
      });
      rows++;
      if (ops.length >= opts.batch) await flush();
    }
    await flush();
    log(`  ${name}: ${rows}`);
    report.relations.push({ collection: name, rows });
  }

  if (opts.accounts && classes.includes("_User") && !dryRun) {
    report.accounts = await importAccounts(src, opts.accounts, opts.batch, log);
  }
  return report;
}

/**
 * Gives each copied `_User` with an e-mail or a username its engine-auth account, with the same id, the username and
 * Parse's bcrypt hash when there is one. The hash is read only to be sent to the socket.
 */
async function importAccounts(
  src: Db,
  accounts: string | AccountImporter,
  batch: number,
  log: (line: string) => void,
): Promise<NonNullable<ImportReport["accounts"]>> {
  let client: AccountImporter;
  if (typeof accounts === "string") {
    const { AccountSocketClient } = await import("@zuccadev-labs/zenith");
    client = new AccountSocketClient(accounts) as unknown as AccountImporter;
  } else client = accounts;
  const out: NonNullable<ImportReport["accounts"]> = {
    imported: 0,
    existing: 0,
    conflicts: [],
    withoutLogin: 0,
    anonymousSkipped: 0,
    bcryptImported: 0,
    authDataSent: 0,
    warnings: [],
  };
  let users: Parameters<AccountImporter["importAccounts"]>[0] = [];
  const flush = async () => {
    if (!users.length) return;
    const r = await client.importAccounts(users);
    out.imported += r.imported.length;
    out.existing += r.existing.length;
    out.conflicts.push(...r.conflicts.map((c) => ({ id: c.id, reason: c.reason ?? "conflict" })));
    // The id, the reason and the suggested name; not engine-auth's message, which quotes the old one.
    out.warnings.push(
      ...(r.warnings ?? []).map((w) => ({
        id: w.id,
        reason: w.reason,
        ...(typeof w.suggestion === "string" && w.suggestion ? { suggestion: w.suggestion } : {}),
        ...(typeof w.provider === "string" && w.provider ? { provider: w.provider } : {}),
      })),
    );
    users = [];
    log(`  cuentas: ${out.imported} creadas, ${out.existing} ya estaban`);
  };
  // Only the fields an account needs: tokens are not even read. Of the auth data, whether an anonymous one exists (its
  // id is never used) and, for every other provider, only its `id`, picked inside MongoDB.
  const cursor = src.collection("_User").aggregate([{
    $project: {
      _id: 1,
      email: 1,
      emailVerified: 1,
      username: 1,
      _hashed_password: 1,
      _created_at: 1,
      _auth_data_anonymous: 1,
      authIds: {
        $map: {
          input: {
            $filter: {
              input: { $objectToArray: "$$ROOT" },
              as: "f",
              cond: { $regexMatch: { input: "$$f.k", regex: "^_auth_data_" } },
            },
          },
          as: "f",
          in: { k: "$$f.k", id: "$$f.v.id" },
        },
      },
    },
  }]);
  for await (const u of cursor) {
    const email = typeof u.email === "string" && u.email.includes("@") ? u.email : undefined;
    const username = typeof u.username === "string" && u.username.trim()
      ? u.username.trim()
      : undefined;
    if (!email && !username) {
      out.withoutLogin++;
      continue;
    }
    const hash = typeof u._hashed_password === "string" && BCRYPT.test(u._hashed_password)
      ? u._hashed_password
      : undefined;
    // A Parse anonymous user: its username is a random one Parse made up, and it has no way to sign in.
    if (isAnonymousParseUser(u) && !email && !hash) {
      out.anonymousSkipped++;
      continue;
    }
    if (hash) out.bcryptImported++;
    const authData = authDataIds(u.authIds);
    if (authData) out.authDataSent++;
    const created = asDate(u._created_at);
    users.push({
      id: String(u._id),
      ...(email ? { email, emailVerified: u.emailVerified === true } : {}),
      ...(username ? { username } : {}),
      ...(hash ? { passwordHash: hash } : {}),
      ...(authData ? { authData } : {}),
      ...(created ? { createdAt: Math.floor(created.getTime() / 1000) } : {}),
    });
    if (users.length >= batch) await flush();
  }
  await flush();
  return out;
}

/**
 * `{<provider>: {id}}` from the `[{k: "_auth_data_<provider>", id}]` the import reads: every provider but anonymous
 * with a string or numeric id (an unlinked one is `null` in Parse and has none). `undefined` when there is none.
 */
export function authDataIds(list: unknown): Record<string, { id: string }> | undefined {
  if (!Array.isArray(list)) return undefined;
  const out: Record<string, { id: string }> = {};
  for (const e of list) {
    const k = typeof e?.k === "string" ? e.k.slice("_auth_data_".length) : "";
    const id = e?.id;
    if (!k || k === "anonymous" || !/^[A-Za-z0-9_-]{1,64}$/.test(k)) continue;
    if ((typeof id === "string" && id) || typeof id === "number") out[k] = { id: String(id) };
  }
  return Object.keys(out).length ? out : undefined;
}

/** Whether a Parse Server `_User` document has anonymous auth data (`_auth_data_anonymous`, not unlinked). */
export function isAnonymousParseUser(u: Doc): boolean {
  const a = u._auth_data_anonymous;
  return !!a && typeof a === "object";
}

/** The summary printed after a run. */
export function summary(r: ImportReport): string {
  const lines = ["", r.dryRun ? "Simulación terminada (no se escribió nada):" : "Copia terminada:"];
  for (const c of r.classes) {
    const notes: string[] = [];
    if (c.schema === "engine") notes.push("esquema del motor");
    if (c.withoutAcl) notes.push(`${c.withoutAcl} sin ACL`);
    if (c.badPointers) notes.push(`${c.badPointers} punteros no válidos omitidos`);
    if (c.dropped.length) notes.push(`campos internos omitidos: ${c.dropped.join(", ")}`);
    if (c.customFields.length) notes.push(`campos propios: ${c.customFields.join(", ")}`);
    if (c.unknownTypes.length) notes.push(`tipos desconocidos: ${c.unknownTypes.join(", ")}`);
    if (c.skippedIndexes.length) notes.push(`índices omitidos: ${c.skippedIndexes.join(", ")}`);
    lines.push(
      `  ${c.className}: ${c.objects} objetos${notes.length ? ` (${notes.join("; ")})` : ""}`,
    );
  }
  for (const j of r.relations) lines.push(`  ${j.collection}: ${j.rows} filas`);
  if (r.skipped.length) lines.push(`  Omitidas: ${r.skipped.join(", ")}`);
  if (r.accounts) {
    lines.push(
      `  Cuentas en engine-auth: ${r.accounts.imported} creadas, ${r.accounts.existing} ya estaban, ` +
        `${r.accounts.conflicts.length} en conflicto, ${r.accounts.bcryptImported} con su contraseña de Parse, ` +
        `${r.accounts.withoutLogin} sin email ni nombre de usuario`,
    );
    if (r.accounts.authDataSent) {
      lines.push(
        `  Cuentas con proveedores de Parse (authData) para vincular en engine-auth: ${r.accounts.authDataSent}`,
      );
    }
    if (r.accounts.anonymousSkipped) {
      lines.push(
        `  Usuarios anónimos de Parse omitidos (sin email ni contraseña; Zenith no tiene usuarios anónimos): ` +
          `${r.accounts.anonymousSkipped}`,
      );
    }
    const byReason = (
      list: { id: string; reason: string; suggestion?: string; provider?: string }[],
    ) => {
      const m = new Map<string, string[]>();
      for (const x of list) {
        const label = x.suggestion
          ? `${x.id} → ${x.suggestion}`
          : x.provider
          ? `${x.id} (${x.provider})`
          : x.id;
        m.set(x.reason, [...(m.get(x.reason) ?? []), label]);
      }
      return [...m].map(([reason, ids]) => `${reason}: ${ids.join(", ")}`);
    };
    for (const l of byReason(r.accounts.conflicts)) lines.push(`  En conflicto (${l})`);
    for (const l of byReason(r.accounts.warnings)) lines.push(`  Aviso de engine-auth (${l})`);
  }
  return lines.join("\n");
}

export async function run(argv: string[]): Promise<void> {
  const args = parseArgs(argv, {
    string: ["from", "to", "classes", "batch", "accounts"],
    boolean: ["help", "dry-run", "merge", "installations", "json"],
    alias: { help: "h" },
  });
  const sub = args._[0] as string | undefined;
  if (!sub || args.help) return void console.log(HELP);
  if (sub !== "import") throw new Error(`Subcomando desconocido: ${sub}. Usa: zen parse --help`);
  await loadDotEnv();
  const from = args.from ?? Deno.env.get("PARSE_SERVER_DATABASE_URI");
  const to = args.to ?? Deno.env.get("ZENITH_DATABASE_URI");
  if (!from) throw new Error("Falta --from (o PARSE_SERVER_DATABASE_URI).");
  if (!to) throw new Error("Falta --to (o ZENITH_DATABASE_URI en el entorno o en .env).");
  const batch = args.batch === undefined ? 500 : Number(args.batch);
  const report = await importParse({
    from,
    to,
    classes: args.classes?.split(",").map((c) => c.trim()).filter(Boolean),
    dryRun: args["dry-run"],
    merge: args.merge,
    batch,
    installations: args.installations,
    accounts: args.accounts,
    log: args.json ? () => {} : undefined,
  });
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else console.log(summary(report));
}
