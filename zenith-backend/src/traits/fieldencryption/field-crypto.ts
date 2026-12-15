/**
 * @module @zenith/traits/fieldencryption/field-crypto
 *
 * Encryption at rest of the fields a schema marks `sensitive: true`, as a decorator of the database adapter: every
 * path that reaches the database (REST CRUD, `/batch`, GraphQL, Cloud Code's `Zen.DB`, triggers, exports, the
 * traits' own collections) writes ciphertext and reads plaintext, and nothing above the adapter changes. The
 * cryptography is syncbin's engine-vault (key-wrap-provider.ts); this module only decides what is sealed, with which
 * data key and bound to what.
 *
 * - **Stored form:** `{"__type": "Encrypted", "v": 1, "kid", "ct"}`. `ct` is the `zseal:v1:` string of
 *   `envelope.seal`; `kid` names the data key (`_TenantKey` objectId). The AAD is `tenant|class|objectId|field`, so a
 *   value moved to another row, field, class or tenant does not open.
 * - **Tenant:** the app (`appId`), or `appId/tenantId` for the rows of a tenant-scoped class (multiTenant). Each
 *   tenant has its own data keys in `_TenantKey`, stored wrapped only, never readable through the adapter.
 * - **Blind index:** a `searchable` field also stores `_bi_<field>`, the keyring's deterministic MAC of the value,
 *   for equality queries. `_bi_*` fields never leave the adapter.
 * - **Queries:** equality (`$eq`, `$in`, `$ne`, `$nin`) on a searchable field is rewritten to its blind index;
 *   `$exists` stays; anything else on a sensitive field (ranges, `$regex`, sorting, paths inside it) is 102.
 * - **Plaintext:** a sensitive field read in plaintext is an error unless the field is being migrated
 *   (`_FieldEncryptionState`): values are never silently mixed.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { randomHex, sha256Hex } from "../../core/crypto.ts";
import { isTenantScoped } from "../../core/cloud-schema.ts";
import type { KeyWrapProvider } from "./key-wrap-provider.ts";

type Doc = Record<string, any>;

/** `__type` of a stored sensitive value. */
export const ENCRYPTED_TYPE = "Encrypted";
/** Prefix of the blind index field of a searchable sensitive field. */
export const BLIND_PREFIX = "_bi_";
/** The wrapped data keys, one row per tenant and generation. Never readable through the adapter. */
export const TENANT_KEY_CLASS = "_TenantKey";
/** Fields being migrated to encryption: while listed, plaintext values are read as they are. */
export const STATE_CLASS = "_FieldEncryptionState";
/** Classes the decorated adapter hides: reads see nothing, writes are refused. */
export const HIDDEN_CLASSES: ReadonlySet<string> = new Set([TENANT_KEY_CLASS, STATE_CLASS]);

/** Field types a sensitive field may have. */
export const SENSITIVE_TYPES: ReadonlySet<string> = new Set([
  "String",
  "Number",
  "Boolean",
  "Date",
  "Object",
  "Array",
  "Bytes",
]);
/** Field types a searchable (blind-indexed) sensitive field may have. */
export const SEARCHABLE_TYPES: ReadonlySet<string> = new Set([
  "String",
  "Number",
  "Boolean",
  "Date",
]);
/** Fields that are never sensitive: the server's own, and the one that names the tenant. */
export const NEVER_SENSITIVE: ReadonlySet<string> = new Set([
  "objectId",
  "createdAt",
  "updatedAt",
  "ACL",
  "tenantId",
]);

/** A sensitive value as stored. */
export interface EncryptedValue {
  __type: "Encrypted";
  v: 1;
  kid: string;
  ct: string;
}

export const isEncrypted = (v: unknown): v is EncryptedValue =>
  !!v && typeof v === "object" && !Array.isArray(v) && (v as Doc).__type === ENCRYPTED_TYPE;

const blindKey = (field: string) => `${BLIND_PREFIX}${field}`;
const enc = new TextEncoder();
const dec = new TextDecoder();

const invalidQuery = (msg: string) => new ZenithError(ZenithErrorCode.INVALID_QUERY, msg, 400);
const incorrectType = (msg: string) => new ZenithError(ZenithErrorCode.INCORRECT_TYPE, msg, 400);
const forbidden = (msg: string) => new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, msg, 403);
/** What the client sees when a stored value does not open: no class, field or key detail. */
const undecryptable = () =>
  new ZenithError(
    ZenithErrorCode.INTERNAL_SERVER_ERROR,
    "A sensitive value could not be decrypted.",
    500,
  );

/** A value in its JSON (wire) form: dates as Parse Dates, the rest walked. */
function toWire(v: unknown): unknown {
  if (v instanceof Date) return { __type: "Date", iso: v.toISOString() };
  if (Array.isArray(v)) return v.map(toWire);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toWire(x)]));
  }
  return v;
}

/** A wire value as the adapter reads one back: Parse Dates become `Date` (adapters/database/mongo-values.ts). */
function fromWire(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(fromWire);
  if (v && typeof v === "object") {
    const o = v as Doc;
    if (o.__type === "Date" && typeof o.iso === "string" && Object.keys(o).length === 2) {
      const d = new Date(o.iso);
      if (!Number.isNaN(d.getTime())) return d;
    }
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, fromWire(x)]));
  }
  return v;
}

/** The objectId of a new row, in MongoDB's ObjectId shape (time first, so `_id` order stays creation order). */
export function newObjectId(): string {
  return Math.floor(Date.now() / 1000).toString(16).padStart(8, "0") + randomHex(8);
}

/** The options of one sensitive field. */
export interface SensitiveField {
  readonly searchable: boolean;
  readonly type?: string;
}

/** The sensitive fields of a class, from its schema fields. */
export function sensitiveFieldsOf(fields: Doc | null | undefined): Map<string, SensitiveField> {
  const out = new Map<string, SensitiveField>();
  for (const [name, def] of Object.entries<any>(fields ?? {})) {
    if (def?.sensitive === true && !NEVER_SENSITIVE.has(name)) {
      out.set(name, {
        searchable: def.searchable === true,
        ...(typeof def.type === "string" ? { type: def.type } : {}),
      });
    }
  }
  return out;
}

/**
 * The checks of a field's `sensitive` and `searchable` options (schema.trait.ts): their types, the field types they
 * fit and the fields that cannot take them. An error message, or null when the definition is fine.
 */
export function sensitiveOptionError(className: string, field: string, def: Doc): string | null {
  if (field.startsWith(BLIND_PREFIX)) {
    return `${className}.${field}: field names starting with ${BLIND_PREFIX} are reserved.`;
  }
  const { sensitive, searchable } = def ?? {};
  if (sensitive === undefined && searchable === undefined) return null;
  if (sensitive !== undefined && typeof sensitive !== "boolean") {
    return `${className}.${field}: sensitive must be true or false.`;
  }
  if (searchable !== undefined && typeof searchable !== "boolean") {
    return `${className}.${field}: searchable must be true or false.`;
  }
  if (searchable === true && sensitive !== true) {
    return `${className}.${field}: searchable needs sensitive: true.`;
  }
  if (sensitive !== true) return null;
  if (className.startsWith("_")) {
    return `${className}.${field}: server classes cannot have sensitive fields.`;
  }
  if (NEVER_SENSITIVE.has(field)) return `${className}.${field} cannot be sensitive.`;
  if (!SENSITIVE_TYPES.has(def.type)) {
    return `${className}.${field}: a ${def.type} field cannot be sensitive (${
      [...SENSITIVE_TYPES].join(", ")
    }).`;
  }
  if (searchable === true && !SEARCHABLE_TYPES.has(def.type)) {
    return `${className}.${field}: a ${def.type} field cannot be searchable (${
      [...SEARCHABLE_TYPES].join(", ")
    }).`;
  }
  return null;
}

/** The database adapter (`database-crud`), as far as the decorator touches it. */
export interface CrudAdapter {
  find(collection: string, query: Doc): Promise<Doc[]>;
  findOne(collection: string, query: Doc): Promise<Doc | null>;
  insert(collection: string, data: Doc): Promise<Doc>;
  update(collection: string, objectId: string, data: Doc): Promise<Doc>;
  delete(collection: string, objectId: string): Promise<unknown>;
  updateIf?(collection: string, objectId: string, conditions: Doc, data: Doc): Promise<Doc | null>;
  deleteIf?(collection: string, objectId: string, conditions: Doc): Promise<boolean>;
  count?(collection: string, where?: Doc): Promise<number>;
  distinct?(collection: string, field: string, where?: Doc): Promise<unknown[]>;
  aggregate?(collection: string, pipeline: Doc[]): Promise<Doc[]>;
  listClasses?(): Promise<string[]>;
  createIndex?(collection: string, spec: Doc, options?: Doc): Promise<string>;
  dropClass?(collection: string): Promise<void>;
  [other: string]: unknown;
}

const isDuplicate = (e: unknown) => {
  const err = e as { code?: number; message?: string };
  return err?.code === 11000 || /\bE11000\b/.test(String(err?.message ?? ""));
};

// ─── Data keys ────────────────────────────────────────────────────────────────

/** One `_TenantKey` row as the status route shows it: never the wrapped key. */
export interface TenantKeyInfo {
  kid: string;
  tenant: string;
  generation: number;
  alg: string;
  kek: string;
  createdAt: string;
}

export interface KeyRingOptions {
  /** How long an unwrapped data key stays in memory (default 5 minutes). */
  readonly cacheTtlMs?: number;
  /** At most this many unwrapped data keys in memory (default 1000). */
  readonly cacheMax?: number;
  /** How long the active generation of a tenant is remembered (default 30 s). */
  readonly activeTtlMs?: number;
}

/**
 * The data keys of every tenant: created on first use, stored wrapped in `_TenantKey` (through the raw adapter, so
 * nothing above it can read them), unwrapped by the keyring and cached for a short time. An evicted key is
 * overwritten with zeros. A data key whose key-encryption key was rotated is rewrapped when it is loaded.
 */
export class KeyRing {
  readonly #provider: KeyWrapProvider;
  readonly #store: CrudAdapter;
  readonly #ttl: number;
  readonly #max: number;
  readonly #activeTtl: number;
  readonly #keys = new Map<string, { dek: Uint8Array; tenant: string; at: number }>();
  readonly #loading = new Map<string, Promise<Uint8Array>>();
  readonly #active = new Map<string, { kid: string; at: number }>();

  constructor(provider: KeyWrapProvider, store: CrudAdapter, opts: KeyRingOptions = {}) {
    this.#provider = provider;
    this.#store = store;
    this.#ttl = opts.cacheTtlMs ?? 5 * 60_000;
    this.#max = opts.cacheMax ?? 1000;
    this.#activeTtl = opts.activeTtlMs ?? 30_000;
  }

  /** The data key `kid` of `tenant`: from memory, or unwrapped by the keyring. */
  async dek(kid: string, tenant: string): Promise<Uint8Array> {
    const hit = this.#keys.get(kid);
    if (hit && Date.now() - hit.at < this.#ttl) {
      if (hit.tenant !== tenant) throw undecryptable();
      return hit.dek;
    }
    if (hit) this.#evict(kid);
    let p = this.#loading.get(kid);
    if (!p) {
      p = this.#load(kid, tenant).finally(() => this.#loading.delete(kid));
      this.#loading.set(kid, p);
    }
    return await p;
  }

  async #load(kid: string, tenant: string): Promise<Uint8Array> {
    const row = await this.#store.findOne(TENANT_KEY_CLASS, { where: { objectId: kid } });
    // A value that names another tenant's key is refused before the keyring sees it.
    if (!row || row.tenant !== tenant) throw undecryptable();
    const un = await this.#provider.unwrapDek(tenant, String(row.wrapped));
    if (!un.current) {
      const re = await this.#provider.rewrapDek(tenant, String(row.wrapped));
      await this.#store.update(TENANT_KEY_CLASS, kid, { wrapped: re.wrapped, kek: re.kid });
      console.info(`[fieldEncryption] data key ${kid} rewrapped under the current key`);
    }
    this.#remember(kid, tenant, un.dek);
    return un.dek;
  }

  #remember(kid: string, tenant: string, dek: Uint8Array) {
    const now = Date.now();
    for (const [k, v] of this.#keys) {
      if (now - v.at >= this.#ttl) this.#evict(k);
    }
    while (this.#keys.size >= this.#max) this.#evict(this.#keys.keys().next().value!);
    this.#keys.set(kid, { dek, tenant, at: now });
  }

  #evict(kid: string) {
    this.#keys.get(kid)?.dek.fill(0);
    this.#keys.delete(kid);
  }

  /** The id of the keys of `tenant`: the generation follows it (`<id>.<generation>`). */
  async #tenantTag(tenant: string): Promise<string> {
    return (await sha256Hex(`zenith-tenant-key|${tenant}`)).slice(0, 24);
  }

  async #newest(tenant: string): Promise<Doc | null> {
    const [row] = await this.#store.find(TENANT_KEY_CLASS, {
      where: { tenant },
      order: "-generation",
      limit: 1,
    });
    return row ?? null;
  }

  /**
   * Stores a new generation of the data key of `tenant` (the first one when none exists). Two instances creating the
   * same generation at once collide on its objectId and the second takes the first one's.
   */
  async #create(tenant: string, generation: number): Promise<string> {
    const kid = `${await this.#tenantTag(tenant)}.${generation}`;
    const fresh = await this.#provider.newDek(tenant);
    try {
      await this.#store.insert(TENANT_KEY_CLASS, {
        objectId: kid,
        tenant,
        generation,
        alg: fresh.alg,
        kek: fresh.kid,
        wrapped: fresh.wrapped,
        createdAt: new Date().toISOString(),
      });
      this.#remember(kid, tenant, fresh.dek);
    } catch (e) {
      fresh.dek.fill(0);
      if (!isDuplicate(e)) throw e;
    }
    return kid;
  }

  /** The current data key of `tenant` (created on first use): its id and the key. */
  async active(tenant: string): Promise<{ kid: string; dek: Uint8Array }> {
    const known = this.#active.get(tenant);
    let kid = known && Date.now() - known.at < this.#activeTtl ? known.kid : undefined;
    if (!kid) {
      const row = await this.#newest(tenant);
      kid = row ? String(row.objectId) : await this.#create(tenant, 1);
      this.#active.set(tenant, { kid, at: Date.now() });
    }
    return { kid, dek: await this.dek(kid, tenant) };
  }

  /** A new generation of the data key of `tenant`; values move to it with `reencrypt`. Its id. */
  async rotate(tenant: string): Promise<string> {
    const row = await this.#newest(tenant);
    const kid = await this.#create(tenant, (Number(row?.generation) || 0) + 1);
    this.#active.set(tenant, { kid, at: Date.now() });
    return kid;
  }

  /** Rewraps every stored data key under the keyring's current key-encryption key. */
  async rewrapAll(): Promise<{ total: number; rewrapped: number }> {
    let total = 0, rewrapped = 0;
    for (let skip = 0;; skip += 200) {
      const rows = await this.#store.find(TENANT_KEY_CLASS, {
        where: {},
        order: "objectId",
        skip,
        limit: 200,
      });
      for (const row of rows) {
        total++;
        const before = String(row.kek ?? "");
        const re = await this.#provider.rewrapDek(String(row.tenant), String(row.wrapped));
        await this.#store.update(TENANT_KEY_CLASS, String(row.objectId), {
          wrapped: re.wrapped,
          kek: re.kid,
        });
        if (re.kid !== before) rewrapped++;
      }
      if (rows.length < 200) break;
    }
    return { total, rewrapped };
  }

  /** The stored data keys, without their wrapped form. */
  async list(): Promise<TenantKeyInfo[]> {
    const rows = await this.#store.find(TENANT_KEY_CLASS, {
      where: {},
      order: "objectId",
      limit: 10_000,
    });
    return rows.map((r) => ({
      kid: String(r.objectId),
      tenant: String(r.tenant),
      generation: Number(r.generation),
      alg: String(r.alg ?? ""),
      kek: String(r.kek ?? ""),
      createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
    }));
  }

  /** The tenants that have data keys. */
  async tenants(): Promise<string[]> {
    return [...new Set((await this.list()).map((k) => k.tenant))];
  }

  /** Forgets every unwrapped key, zeroized. */
  close(): void {
    for (const kid of [...this.#keys.keys()]) this.#evict(kid);
    this.#active.clear();
  }
}

// ─── Fields ───────────────────────────────────────────────────────────────────

/** Where the sensitive fields of a class come from: its schema's fields (schema.resolve). */
export type SchemaFieldsSource = (className: string) => Promise<Doc | null | undefined>;

export interface FieldCryptoOptions extends KeyRingOptions {
  readonly provider: KeyWrapProvider;
  /** The raw adapter: `_TenantKey` and `_FieldEncryptionState` live there. */
  readonly store: CrudAdapter;
  readonly appId: string;
  readonly fields: SchemaFieldsSource;
  /** How long the list of fields under migration is remembered (default 10 s). */
  readonly stateTtlMs?: number;
  /** At most this many tenants in one blind-index query over every tenant (default 200). */
  readonly maxQueryTenants?: number;
}

/** A row read in plaintext from a sensitive field that is not being migrated. */
const plaintextFound = (className: string, field: string) => {
  console.error(
    `[fieldEncryption] ${className}.${field} holds a value that is not encrypted; run ` +
      `zen fields encrypt ${className} ${field}`,
  );
  return new ZenithError(
    ZenithErrorCode.INTERNAL_SERVER_ERROR,
    `${className}.${field} holds values that are not encrypted yet: an operator must run its encryption migration.`,
    500,
  );
};

/** Sensitive field encryption for one app over one adapter. */
export class FieldCrypto {
  readonly keys: KeyRing;
  readonly #provider: KeyWrapProvider;
  readonly #store: CrudAdapter;
  readonly #appId: string;
  readonly #fields: SchemaFieldsSource;
  readonly #stateTtl: number;
  readonly #maxQueryTenants: number;
  #states: { at: number; set: Set<string> } | null = null;

  constructor(opts: FieldCryptoOptions) {
    this.#provider = opts.provider;
    this.#store = opts.store;
    this.#appId = opts.appId;
    this.#fields = opts.fields;
    this.#stateTtl = opts.stateTtlMs ?? 10_000;
    this.#maxQueryTenants = opts.maxQueryTenants ?? 200;
    this.keys = new KeyRing(opts.provider, opts.store, opts);
  }

  get providerName(): string {
    return this.#provider.name;
  }

  /** The sensitive fields of `className`; none for server classes (`_…`). */
  async policy(className: string): Promise<Map<string, SensitiveField>> {
    if (className.startsWith("_")) return new Map();
    return sensitiveFieldsOf((await this.#fields(className)) ?? {});
  }

  /** The tenant whose keys seal the values of `row`. */
  tenantOf(className: string, row: Doc | null | undefined): string {
    const t = row?.tenantId;
    return isTenantScoped(className) && typeof t === "string" && t
      ? `${this.#appId}/${t}`
      : this.#appId;
  }

  #aad(tenant: string, className: string, objectId: string, field: string): Uint8Array {
    return enc.encode(`${tenant}|${className}|${objectId}|${field}`);
  }

  // ── Migration state ──

  async #migrating(): Promise<Set<string>> {
    if (this.#states && Date.now() - this.#states.at < this.#stateTtl) return this.#states.set;
    const rows = await this.#store.find(STATE_CLASS, { where: {}, limit: 10_000 });
    const set = new Set(rows.map((r) => `${r.className}.${r.field}`));
    this.#states = { at: Date.now(), set };
    return set;
  }

  /** Whether `className.field` is being migrated (its plaintext values are read as they are). */
  async isMigrating(className: string, field: string): Promise<boolean> {
    return (await this.#migrating()).has(`${className}.${field}`);
  }

  /** Marks `className.field` as being migrated; returns when it started. */
  async startMigration(className: string, field: string): Promise<Date> {
    const objectId = `${className}.${field}`;
    const found = await this.#store.findOne(STATE_CLASS, { where: { objectId } });
    if (found) return new Date(found.since);
    const since = new Date().toISOString();
    try {
      await this.#store.insert(STATE_CLASS, { objectId, className, field, since });
    } catch (e) {
      if (!isDuplicate(e)) throw e;
    }
    this.#states = null;
    return new Date(since);
  }

  /** When the migration of `className.field` started, or null. */
  async migrationSince(className: string, field: string): Promise<Date | null> {
    const found = await this.#store.findOne(STATE_CLASS, {
      where: { objectId: `${className}.${field}` },
    });
    return found ? new Date(found.since) : null;
  }

  async endMigration(className: string, field: string): Promise<void> {
    await this.#store.delete(STATE_CLASS, `${className}.${field}`);
    this.#states = null;
  }

  // ── Values ──

  /** Seals `value` of `className.field` in row `objectId` of `tenant` under the tenant's current data key. */
  async encryptValue(
    tenant: string,
    className: string,
    objectId: string,
    field: string,
    value: unknown,
  ): Promise<EncryptedValue> {
    const { kid, dek } = await this.keys.active(tenant);
    const plaintext = enc.encode(JSON.stringify(toWire(value)));
    const ct = await this.#provider.seal(
      dek,
      this.#aad(tenant, className, objectId, field),
      plaintext,
    );
    plaintext.fill(0);
    return { __type: ENCRYPTED_TYPE, v: 1, kid, ct };
  }

  /** Opens a stored value; `wire` keeps dates as Parse Dates instead of `Date`. Throws 1 when it does not open. */
  async decryptValue(
    tenant: string,
    className: string,
    objectId: string,
    field: string,
    value: EncryptedValue,
    wire = false,
  ): Promise<unknown> {
    try {
      if (value.v !== 1 || typeof value.kid !== "string" || typeof value.ct !== "string") {
        throw new Error("unknown stored form");
      }
      const dek = await this.keys.dek(value.kid, tenant);
      const out = await this.#provider.open(
        dek,
        this.#aad(tenant, className, objectId, field),
        value.ct,
      );
      const parsed = JSON.parse(dec.decode(out.value));
      out.value.fill(0);
      return wire ? parsed : fromWire(parsed);
    } catch (e) {
      // Class, field and row only: never the value, the key or the sealed text.
      console.error(
        `[fieldEncryption] ${className}.${field} of ${objectId} did not decrypt:`,
        e instanceof ZenithError ? e.message : (e as Error)?.name ?? "error",
      );
      throw undecryptable();
    }
  }

  /** The blind index of `value` for `className.field` in `tenant`. */
  async blindOf(
    tenant: string,
    className: string,
    field: string,
    value: unknown,
    type?: string,
  ): Promise<string> {
    return await this.#provider.blind(tenant, `${className}.${field}`, canonical(value, type));
  }

  /** Throws when a write carries a stored form or a blind index: only this module writes those. */
  #assertClean(className: string, data: Doc) {
    for (const [k, v] of Object.entries(data)) {
      if (k.startsWith(BLIND_PREFIX)) {
        throw incorrectType(
          `${className}.${k}: fields starting with ${BLIND_PREFIX} are reserved.`,
        );
      }
      if (isEncrypted(v)) {
        throw incorrectType(`${className}.${k}: Encrypted values are written by the server only.`);
      }
    }
  }

  /**
   * The stored form of the sensitive fields `data` sets: sealed values, their blind indexes, and a removed blind
   * index for a removed value. Parse operations other than Delete are refused (111): the server would have to
   * read and write the value in two steps.
   */
  async #sealFields(
    className: string,
    objectId: string,
    tenant: string,
    data: Doc,
    policy: Map<string, SensitiveField>,
  ): Promise<Doc> {
    const out: Doc = {};
    for (const [field, opts] of policy) {
      if (!Object.hasOwn(data, field)) continue;
      const v = data[field];
      if (v === undefined) continue;
      if (v === null || (v && typeof v === "object" && v.__op === "Delete")) {
        out[field] = v;
        if (opts.searchable) out[blindKey(field)] = { __op: "Delete" };
        continue;
      }
      if (v && typeof v === "object" && typeof v.__op === "string") {
        throw incorrectType(
          `${className}.${field} is encrypted: send its new value instead of ${v.__op}.`,
        );
      }
      out[field] = await this.encryptValue(tenant, className, objectId, field, v);
      if (opts.searchable) {
        out[blindKey(field)] = await this.blindOf(tenant, className, field, v, opts.type);
      }
    }
    return out;
  }

  /** `row` with its sensitive fields sealed (it must carry its objectId). For new rows and LiveQuery events. */
  async protectRow(
    className: string,
    row: Doc,
    policy?: Map<string, SensitiveField>,
  ): Promise<Doc> {
    const pol = policy ?? await this.policy(className);
    if (!pol.size) return row;
    const id = String(row.objectId);
    return {
      ...row,
      ...await this.#sealFields(className, id, this.tenantOf(className, row), row, pol),
    };
  }

  /**
   * `row` as callers see it: sealed values opened, blind indexes removed. A sensitive field in plaintext throws
   * unless it is being migrated. `wire` keeps dates as Parse Dates (LiveQuery events).
   */
  async revealRow(
    className: string,
    row: Doc,
    policy: Map<string, SensitiveField>,
    wire = false,
  ): Promise<Doc> {
    let out: Doc | null = null;
    const copy = () => (out ??= { ...row });
    for (const [k, v] of Object.entries(row)) {
      if (k.startsWith(BLIND_PREFIX)) {
        delete copy()[k];
      } else if (isEncrypted(v)) {
        copy()[k] = await this.decryptValue(
          this.tenantOf(className, row),
          className,
          String(row.objectId),
          k,
          v,
          wire,
        );
      } else if (v !== null && v !== undefined && policy.has(k)) {
        if (!await this.isMigrating(className, k)) throw plaintextFound(className, k);
      }
    }
    return out ?? row;
  }

  // ── Queries ──

  /** The tenants whose blind indexes a query on `className` must match. */
  async #queryTenants(className: string, where: Doc): Promise<string[]> {
    if (!isTenantScoped(className)) return [this.#appId];
    const pinned = pinnedTenant(where);
    if (pinned !== undefined) return [this.tenantOf(className, { tenantId: pinned })];
    const prefix = `${this.#appId}/`;
    const all = [
      this.#appId,
      ...(await this.keys.tenants()).filter((t) => t.startsWith(prefix)),
    ];
    if (all.length > this.#maxQueryTenants) {
      throw invalidQuery(
        `${className}: an equality query on an encrypted field must name its tenantId.`,
      );
    }
    return all;
  }

  /**
   * `where` with every condition on a sensitive field rewritten: equality to its blind index, `$exists` as it is,
   * anything else 102. A condition on a `_bi_` field is refused too.
   */
  async rewriteWhere(
    className: string,
    where: Doc | undefined,
    policy: Map<string, SensitiveField>,
  ): Promise<Doc | undefined> {
    if (!where || typeof where !== "object") return where;
    const tenants: { list?: string[] } = {};
    const macs = async (field: string, opts: SensitiveField, values: unknown[]) => {
      tenants.list ??= await this.#queryTenants(className, where);
      const out: string[] = [];
      for (const t of tenants.list) {
        for (const v of values) out.push(await this.blindOf(t, className, field, v, opts.type));
      }
      return out;
    };
    const walk = async (w: Doc): Promise<Doc> => {
      const out: Doc = {};
      const extra: Doc[] = [];
      for (const [k, v] of Object.entries(w)) {
        if ((k === "$or" || k === "$and" || k === "$nor") && Array.isArray(v)) {
          out[k] = await Promise.all(v.map((x) => walk(x)));
          continue;
        }
        if (k.startsWith(BLIND_PREFIX)) {
          throw invalidQuery(`${className}: ${k} cannot be queried.`);
        }
        const base = k.split(".")[0];
        const opts = policy.get(base);
        if (!opts) {
          out[k] = v;
          continue;
        }
        if (k !== base) {
          throw invalidQuery(`${className}.${base} is encrypted: ${k} cannot be queried.`);
        }
        extra.push(
          await fieldCondition(
            className,
            base,
            opts,
            v,
            macs,
            await this.isMigrating(className, base),
          ),
        );
      }
      if (extra.length) out.$and = [...(Array.isArray(out.$and) ? out.$and : []), ...extra];
      return out;
    };
    return await walk(where);
  }

  // ── The decorated adapter ──

  /**
   * `inner` with sensitive fields sealed on the way in and opened on the way out, `_TenantKey` and
   * `_FieldEncryptionState` hidden and blind indexes kept inside. Same methods as `inner` (callers check which
   * exist), so it replaces it anywhere.
   */
  wrapAdapter<T extends CrudAdapter>(inner: T): T {
    const hidden = (c: string) => HIDDEN_CLASSES.has(c);
    const reserved = (c: string) => forbidden(`Class ${c} is reserved for the server.`);
    const rows = async (c: string, list: Doc[]) => {
      const pol = await this.policy(c);
      return await Promise.all(
        list.map((r) => needsReveal(r, pol) ? this.revealRow(c, r, pol) : r),
      );
    };
    /** The keys a projection must keep for a row to open: its objectId and tenant. */
    const projection = (q: Doc, pol: Map<string, SensitiveField>) => {
      if (!pol.size || !Array.isArray(q?.keys)) return { q, added: [] as string[] };
      const added = ["objectId", "tenantId"].filter((k) => !q.keys.includes(k));
      return { q: { ...q, keys: [...q.keys, ...added] }, added };
    };
    const order = (c: string, o: unknown, pol: Map<string, SensitiveField>) => {
      if (typeof o !== "string") return;
      for (const f of o.split(",")) {
        const name = f.trim().replace(/^-/, "");
        if (pol.has(name.split(".")[0]) || name.startsWith(BLIND_PREFIX)) {
          throw invalidQuery(`${c}.${name.split(".")[0]} is encrypted: it cannot sort a query.`);
        }
      }
    };
    /** The stored form of an update of row `id`, with what callers see of it. */
    const sealUpdate = async (c: string, id: string, data: Doc) => {
      this.#assertClean(c, data);
      const pol = await this.policy(c);
      const touches = [...pol.keys()].some((f) => Object.hasOwn(data, f));
      const retenant = pol.size && isTenantScoped(c) && Object.hasOwn(data, "tenantId");
      if (!touches && !retenant) return { stored: data, shown: {} as Doc };
      const before = isTenantScoped(c) ? await inner.findOne(c, { where: { objectId: id } }) : null;
      const tenant = this.tenantOf(c, retenant ? { tenantId: data.tenantId } : before);
      const stored: Doc = { ...data, ...await this.#sealFields(c, id, tenant, data, pol) };
      const shown: Doc = {};
      if (retenant && before && this.tenantOf(c, before) !== tenant) {
        // A row that changes tenant: its other sealed values move to the new tenant's key.
        const rest = new Map([...pol].filter(([f]) => !Object.hasOwn(data, f)));
        const plain = await this.revealRow(c, before, pol);
        const moved = Object.fromEntries(
          [...rest.keys()].filter((f) => isEncrypted(before[f])).map((f) => [f, plain[f]]),
        );
        Object.assign(stored, await this.#sealFields(c, id, tenant, moved, rest));
        Object.assign(shown, moved);
      }
      return { stored, shown };
    };
    const visible = (data: Doc, shown: Doc, result: Doc) => {
      const out: Doc = { ...result, ...data, ...shown };
      for (const k of Object.keys(out)) if (k.startsWith(BLIND_PREFIX)) delete out[k];
      return out;
    };

    const wrapped: CrudAdapter = {
      ...inner,
      find: async (c: string, q: Doc = {}) => {
        if (hidden(c)) return [];
        const pol = await this.policy(c);
        order(c, q?.order, pol);
        const { q: query, added } = projection(q, pol);
        const where = await this.rewriteWhere(c, query?.where, pol);
        const found = await rows(c, await inner.find(c, { ...query, where }));
        return added.length ? found.map((r) => omit(r, added)) : found;
      },
      findOne: async (c: string, q: Doc = {}) => {
        if (hidden(c)) return null;
        const pol = await this.policy(c);
        order(c, q?.order, pol);
        const { q: query, added } = projection(q, pol);
        const where = await this.rewriteWhere(c, query?.where, pol);
        const r = await inner.findOne(c, { ...query, where });
        if (!r) return null;
        const [out] = await rows(c, [r]);
        return added.length ? omit(out, added) : out;
      },
      insert: async (c: string, data: Doc) => {
        if (hidden(c)) throw reserved(c);
        this.#assertClean(c, data);
        const pol = await this.policy(c);
        if (![...pol.keys()].some((f) => data[f] !== undefined && data[f] !== null)) {
          return await inner.insert(c, data);
        }
        const objectId = typeof data.objectId === "string" && data.objectId
          ? data.objectId
          : newObjectId();
        const stored = await this.protectRow(c, { ...data, objectId }, pol);
        const r = await inner.insert(c, stored);
        return visible(data, {}, { ...r, objectId: r?.objectId ?? objectId });
      },
      update: async (c: string, id: string, data: Doc) => {
        if (hidden(c)) throw reserved(c);
        const { stored, shown } = await sealUpdate(c, id, data);
        if (stored === data) return await inner.update(c, id, data);
        return visible(data, shown, await inner.update(c, id, stored) ?? { objectId: id });
      },
      delete: async (c: string, id: string) => {
        if (hidden(c)) throw reserved(c);
        return await inner.delete(c, id);
      },
    };
    if (inner.updateIf) {
      wrapped.updateIf = async (c: string, id: string, conditions: Doc, data: Doc) => {
        if (hidden(c)) throw reserved(c);
        const pol = await this.policy(c);
        const where = await this.rewriteWhere(c, conditions, pol) ?? {};
        const { stored, shown } = await sealUpdate(c, id, data);
        const r = await inner.updateIf!(c, id, where, stored);
        return r && stored !== data ? visible(data, shown, r) : r;
      };
    }
    if (inner.deleteIf) {
      wrapped.deleteIf = async (c: string, id: string, conditions: Doc) => {
        if (hidden(c)) throw reserved(c);
        const where = await this.rewriteWhere(c, conditions, await this.policy(c)) ?? {};
        return await inner.deleteIf!(c, id, where);
      };
    }
    if (inner.count) {
      wrapped.count = async (c: string, where?: Doc) => {
        if (hidden(c)) return 0;
        return await inner.count!(c, await this.rewriteWhere(c, where, await this.policy(c)));
      };
    }
    if (inner.distinct) {
      wrapped.distinct = async (c: string, field: string, where?: Doc) => {
        if (hidden(c)) return [];
        const pol = await this.policy(c);
        const base = field.split(".")[0];
        if (pol.has(base) || base.startsWith(BLIND_PREFIX)) {
          throw invalidQuery(`${c}.${base} is encrypted: distinct cannot read it.`);
        }
        const values = await inner.distinct!(c, field, await this.rewriteWhere(c, where, pol));
        return values.filter((v) => !isEncrypted(v));
      };
    }
    if (inner.aggregate) {
      wrapped.aggregate = async (c: string, pipeline: Doc[]) => {
        if (hidden(c)) return [];
        const pol = await this.policy(c);
        const named = referencedField(pipeline, pol);
        if (named) {
          throw invalidQuery(`${c}.${named} is encrypted: an aggregation cannot read it.`);
        }
        return scrub(await inner.aggregate!(c, pipeline)) as Doc[];
      };
    }
    if (inner.listClasses) {
      wrapped.listClasses = async () => (await inner.listClasses!()).filter((c) => !hidden(c));
    }
    if (inner.createIndex) {
      wrapped.createIndex = async (c: string, spec: Doc, options?: Doc) => {
        if (hidden(c)) return await inner.createIndex!(c, spec, options);
        const pol = await this.policy(c);
        const mapped: Doc = {};
        for (const [f, kind] of Object.entries(spec)) {
          const opts = pol.get(f);
          if (!opts) mapped[f] = kind;
          else if (opts.searchable && (kind === 1 || kind === -1)) mapped[blindKey(f)] = kind;
          else {throw invalidQuery(
              `${c}.${f} is encrypted: only a searchable field can be indexed.`,
            );}
        }
        return await inner.createIndex!(c, mapped, options);
      };
    }
    if (inner.dropClass) {
      wrapped.dropClass = async (c: string) => {
        if (hidden(c)) throw reserved(c);
        return await inner.dropClass!(c);
      };
    }
    return wrapped as T;
  }

  /** A LiveQuery event as it may be stored on its way to other replicas: sensitive fields sealed. */
  async sealEvent<E extends { className: string; object: Doc; original?: Doc }>(
    event: E,
  ): Promise<E> {
    const pol = await this.policy(event.className);
    if (!pol.size) return event;
    return {
      ...event,
      object: await this.protectRow(event.className, event.object, pol),
      ...(event.original
        ? { original: await this.protectRow(event.className, event.original, pol) }
        : {}),
    };
  }

  /** A LiveQuery event from another replica, opened again (dates stay Parse Dates, as they were sent). */
  async openEvent<E extends { className: string; object: Doc; original?: Doc }>(
    event: E,
  ): Promise<E> {
    const pol = await this.policy(event.className);
    return {
      ...event,
      object: await this.revealRow(event.className, event.object, pol, true),
      ...(event.original
        ? { original: await this.revealRow(event.className, event.original, pol, true) }
        : {}),
    };
  }

  // ── Migration and rotation ──

  /**
   * Seals the plaintext values of `className.field` in rows `skip` to `skip + limit` (by objectId), and fills
   * missing blind indexes. Each row is written only while it still holds the value read (where the adapter can
   * condition a write), so a concurrent save is never overwritten with an older value.
   */
  async encryptPage(
    className: string,
    field: string,
    skip: number,
    limit: number,
  ): Promise<{ read: number; written: number }> {
    const pol = await this.policy(className);
    const opts = pol.get(field);
    if (!opts) throw invalidQuery(`${className}.${field} is not sensitive.`);
    const list = await this.#store.find(className, { where: {}, order: "objectId", skip, limit });
    let written = 0;
    for (const row of list) {
      const v = row[field];
      if (v === null || v === undefined) continue;
      const id = String(row.objectId);
      const tenant = this.tenantOf(className, row);
      let patch: Doc;
      let condition: Doc;
      if (isEncrypted(v)) {
        if (!opts.searchable || typeof row[blindKey(field)] === "string") continue;
        const plain = await this.decryptValue(tenant, className, id, field, v);
        patch = {
          [blindKey(field)]: await this.blindOf(tenant, className, field, plain, opts.type),
        };
        condition = { [`${field}.ct`]: v.ct };
      } else {
        patch = await this.#sealFields(
          className,
          id,
          tenant,
          { [field]: v },
          new Map([[field, opts]]),
        );
        // Scalars and dates are matched by value; objects and arrays by the row's updatedAt, when it has one.
        const scalar = v instanceof Date || typeof v !== "object";
        condition = scalar
          ? { [field]: toWire(v) }
          : row.updatedAt !== undefined
          ? { updatedAt: row.updatedAt }
          : {};
      }
      const done = this.#store.updateIf && Object.keys(condition).length
        ? await this.#store.updateIf(className, id, condition, patch)
        : await this.#store.update(className, id, patch);
      if (done) written++;
    }
    return { read: list.length, written };
  }

  /** How many rows of `className` still hold `field` in plaintext. */
  async plaintextCount(className: string, field: string): Promise<number> {
    const where = {
      $and: [
        { [field]: { $exists: true } },
        { [field]: { $ne: null } },
        { [`${field}.__type`]: { $ne: ENCRYPTED_TYPE } },
      ],
    };
    if (this.#store.count) return await this.#store.count(className, where);
    return (await this.#store.find(className, { where, limit: 1_000_000 })).length;
  }

  /** How many rows of `className` hold `field` sealed but without its blind index. */
  async missingBlindCount(className: string, field: string): Promise<number> {
    const where = {
      $and: [
        { [`${field}.__type`]: ENCRYPTED_TYPE },
        { [blindKey(field)]: { $exists: false } },
      ],
    };
    if (this.#store.count) return await this.#store.count(className, where);
    return (await this.#store.find(className, { where, limit: 1_000_000 })).length;
  }

  /**
   * Moves the sealed values of rows `skip` to `skip + limit` of `className` to their tenant's current data key:
   * opened with the old key, sealed again under the new one by `envelope.open` with `previousKeys`.
   */
  async reencryptPage(
    className: string,
    skip: number,
    limit: number,
  ): Promise<{ read: number; written: number }> {
    const list = await this.#store.find(className, { where: {}, order: "objectId", skip, limit });
    let written = 0;
    for (const row of list) {
      const tenant = this.tenantOf(className, row);
      const id = String(row.objectId);
      for (const [field, v] of Object.entries(row)) {
        if (!isEncrypted(v)) continue;
        const active = await this.keys.active(tenant);
        if (v.kid === active.kid) continue;
        let sealed: string;
        try {
          const old = await this.keys.dek(v.kid, tenant);
          const out = await this.#provider.open(
            active.dek,
            this.#aad(tenant, className, id, field),
            v.ct,
            [old],
          );
          out.value.fill(0);
          sealed = out.sealed;
        } catch (e) {
          console.error(
            `[fieldEncryption] ${className}.${field} of ${id} could not be re-encrypted:`,
            (e as Error)?.name ?? "error",
          );
          throw undecryptable();
        }
        const patch = { [field]: { __type: ENCRYPTED_TYPE, v: 1, kid: active.kid, ct: sealed } };
        const done = this.#store.updateIf
          ? await this.#store.updateIf(className, id, { [`${field}.ct`]: v.ct }, patch)
          : await this.#store.update(className, id, patch);
        if (done) written++;
      }
    }
    return { read: list.length, written };
  }

  close(): void {
    this.keys.close();
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const omit = (row: Doc, keys: string[]) => {
  const out = { ...row };
  for (const k of keys) delete out[k];
  return out;
};

const needsReveal = (row: Doc, pol: Map<string, SensitiveField>) => {
  for (const [k, v] of Object.entries(row)) {
    if (k.startsWith(BLIND_PREFIX) || isEncrypted(v)) return true;
    if (pol.has(k) && v !== null && v !== undefined) return true;
  }
  return false;
};

/** The canonical text of a value for its blind index, so equal values give equal MACs. */
export function canonical(value: unknown, type?: string): string {
  if (value instanceof Date) return `d:${value.toISOString()}`;
  if (
    value && typeof value === "object" && (value as Doc).__type === "Date" &&
    typeof (value as Doc).iso === "string"
  ) {
    const d = new Date((value as Doc).iso);
    if (!Number.isNaN(d.getTime())) return `d:${d.toISOString()}`;
  }
  if (typeof value === "string") {
    if (type === "Date") {
      const d = new Date(value);
      if (!Number.isNaN(d.getTime())) return `d:${d.toISOString()}`;
    }
    return `s:${value}`;
  }
  if (typeof value === "number" && Number.isFinite(value)) return `n:${value}`;
  if (typeof value === "boolean") return `b:${value}`;
  throw invalidQuery(
    "An encrypted field can only be compared with a string, number, boolean or date.",
  );
}

/** The `tenantId` a where pins with plain equality, at its top level or in a top-level `$and`. */
function pinnedTenant(where: Doc): string | undefined {
  if (typeof where.tenantId === "string") return where.tenantId;
  if (
    where.tenantId && typeof where.tenantId === "object" && typeof where.tenantId.$eq === "string"
  ) {
    return where.tenantId.$eq;
  }
  if (Array.isArray(where.$and)) {
    for (const w of where.$and) {
      const t = w && typeof w === "object" ? pinnedTenant(w) : undefined;
      if (t !== undefined) return t;
    }
  }
  return undefined;
}

const isOperatorObject = (v: unknown): v is Doc =>
  !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) &&
  Object.keys(v).length > 0 && Object.keys(v).every((k) => k.startsWith("$"));

/** The condition on a sensitive field, as the database can answer it. */
async function fieldCondition(
  className: string,
  field: string,
  opts: SensitiveField,
  cond: unknown,
  macs: (field: string, opts: SensitiveField, values: unknown[]) => Promise<string[]>,
  migrating: boolean,
): Promise<Doc> {
  const bi = blindKey(field);
  const refuse = (what: string) =>
    invalidQuery(
      `${className}.${field} is encrypted: ${what}. It answers only $exists${
        opts.searchable ? ", equality, $in, $ne and $nin" : " (mark it searchable for equality)"
      }.`,
    );
  const need = () => {
    if (!opts.searchable) throw refuse("it is not searchable");
  };
  const eq = async (v: unknown): Promise<Doc> => {
    if (v === null) return { [field]: null };
    need();
    const m = await macs(field, opts, [v]);
    const blind = { [bi]: m.length === 1 ? m[0] : { $in: m } };
    return migrating ? { $or: [blind, { [field]: v }] } : blind;
  };
  const ne = async (v: unknown): Promise<Doc> => {
    if (v === null) return { [field]: { $ne: null } };
    need();
    const blind = { [bi]: { $nin: await macs(field, opts, [v]) } };
    return migrating ? { $and: [blind, { [field]: { $ne: v } }] } : blind;
  };
  const list = (v: unknown) => {
    if (!Array.isArray(v)) throw invalidQuery(`${className}.${field}: $in and $nin take an array.`);
    return { values: v.filter((x) => x !== null), hasNull: v.includes(null) };
  };
  if (!isOperatorObject(cond)) return await eq(cond);
  const parts: Doc[] = [];
  for (const [op, v] of Object.entries(cond)) {
    switch (op) {
      case "$exists":
        parts.push({ [field]: { $exists: v } });
        break;
      case "$eq":
        parts.push(await eq(v));
        break;
      case "$ne":
        parts.push(await ne(v));
        break;
      case "$in": {
        const { values, hasNull } = list(v);
        const any: Doc[] = [];
        if (values.length) {
          need();
          any.push({ [bi]: { $in: await macs(field, opts, values) } });
          if (migrating) any.push({ [field]: { $in: values } });
        }
        if (hasNull) any.push({ [field]: null });
        parts.push(any.length === 1 ? any[0] : { $or: any.length ? any : [{ [bi]: { $in: [] } }] });
        break;
      }
      case "$nin": {
        const { values, hasNull } = list(v);
        if (values.length) {
          need();
          parts.push({ [bi]: { $nin: await macs(field, opts, values) } });
          if (migrating) parts.push({ [field]: { $nin: values } });
        }
        if (hasNull) parts.push({ [field]: { $ne: null } });
        break;
      }
      default:
        throw refuse(`${op} cannot query it`);
    }
  }
  return parts.length === 1 ? parts[0] : { $and: parts };
}

/** The first sensitive field (or blind index) an aggregation pipeline names, as a key or as `$field`. */
function referencedField(pipeline: unknown, pol: Map<string, SensitiveField>): string | null {
  const hit = (name: string): string | null => {
    const base = name.split(".")[0];
    return pol.has(base) || base.startsWith(BLIND_PREFIX) ? base : null;
  };
  const walk = (v: unknown): string | null => {
    if (typeof v === "string") {
      return v.startsWith("$") && !v.startsWith("$$") ? hit(v.slice(1)) : null;
    }
    if (Array.isArray(v)) {
      for (const x of v) {
        const h = walk(x);
        if (h) return h;
      }
      return null;
    }
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        const h = (k.startsWith("$") ? null : hit(k)) ?? walk(x);
        if (h) return h;
      }
    }
    return null;
  };
  return walk(pipeline);
}

/** An aggregation's output without sealed values or blind indexes (a `$$ROOT` would carry them). */
function scrub(v: unknown): unknown {
  if (Array.isArray(v)) return v.filter((x) => !isEncrypted(x)).map(scrub);
  if (v && typeof v === "object" && !(v instanceof Date)) {
    if (v.constructor !== Object) return v;
    const out: Doc = {};
    for (const [k, x] of Object.entries(v)) {
      if (k.startsWith(BLIND_PREFIX) || isEncrypted(x)) continue;
      out[k] = scrub(x);
    }
    return out;
  }
  return v;
}

/**
 * The classes and fields that a schema marks sensitive, for the boot check when the piece is off: `_SCHEMA` rows and
 * the classes defined in code.
 */
export function sensitiveDeclarations(schemas: Doc[]): string[] {
  const out: string[] = [];
  for (const s of schemas) {
    for (const f of sensitiveFieldsOf(s?.fields).keys()) out.push(`${s.className}.${f}`);
  }
  return out;
}
