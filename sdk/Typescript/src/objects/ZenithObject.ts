import { RESTController } from "../rest/RESTController.js";
import { ZenithError, ZenithErrorCode } from "../core/ZenithError.js";
import type { FieldName, FieldValue, WritableName, WritableValue, ZenithPointer } from "../types/fields.js";

export type { ZenithPointer } from "../types/fields.js";

/**
 * Represents a field operation for atomic mutations.
 */
interface FieldOperation {
  __op: string;
  [key: string]: any;
}

/** `F` as the caller says it, and not guessed from the values passed: `new ZenithObject("A", { x: 1 })` takes any field. */
type Given<F> = [F][F extends unknown ? 0 : never];

/**
 * What the server gets for a value: a ZenithObject, or an object that `include()` brought, goes as its Pointer; also
 * inside a list and in what `addUnique` and `remove` name.
 */
function toWire(value: any): any {
  if (Array.isArray(value)) return value.map(toWire);
  if (value instanceof ZenithObject) return value.toPointer();
  if (value?.__type === "Object" && value.className && value.objectId) {
    return ZenithObject.pointer(value.className, value.objectId);
  }
  return Array.isArray(value?.objects) && value.__op ? { ...value, objects: value.objects.map(toWire) } : value;
}

/**
 * @class ZenithObject
 * Core data model for Zenith. Full parity with Parse.Object.
 * 
 * @example
 * const score = new ZenithObject("GameScore");
 * score.set("score", 1337);
 * score.set("player", user); // a saved object goes as its Pointer; without it: ZenithObject.pointer("_User", userId)
 * await score.save();
 *
 * `F` says the fields of the class; without it any name goes and values are `any`. `zen types` writes it from the
 * classes of an app:
 * @example
 * const score: GameScore = new ZenithObject("GameScore"); // GameScore = ZenithObject<{ score: number }>
 * score.set("score", "high"); // does not compile
 */
export class ZenithObject<F extends object = Record<string, any>> {
  public className: string;
  public objectId?: string;
  public createdAt?: Date;
  public updatedAt?: Date;
  private _attributes: Record<string, any> = {};
  private _pendingOps: Record<string, FieldOperation> = {};
  private _dirty: Set<string> = new Set();

  constructor(className: string, attributes?: Partial<Given<F>>) {
    this.className = className;
    if (attributes) {
      this._hydrate(attributes);
    }
  }

  // ─── Static Factories ──────────────────────────────────────────────────────

  /**
   * Creates a reference to an existing object without fetching it.
   * Equivalent to Parse.Object.createWithoutData().
   */
  public static createWithoutData<F extends object = Record<string, any>>(className: string, objectId: string): ZenithObject<F> {
    const obj = new ZenithObject<F>(className);
    obj.objectId = objectId;
    return obj;
  }

  /**
   * Creates a Pointer JSON object compatible with Parse Server protocol.
   * Use this to set relation fields on objects.
   * 
   * @example
   * post.set("author", ZenithObject.pointer("_User", user.objectId!));
   */
  public static pointer<C extends string>(className: C, objectId: string): ZenithPointer<C> {
    return { __type: "Pointer", className, objectId };
  }

  /**
   * Deserializes a JSON object (from REST response or toJSON) into a ZenithObject.
   */
  public static fromJSON(json: Record<string, any>): ZenithObject {
    const { __type: _type, className, objectId, createdAt, updatedAt, ...rest } = json;
    const obj = new ZenithObject(className || "_Object");
    if (objectId)  obj.objectId  = objectId;
    if (createdAt) obj.createdAt = ZenithObject.parseApiDate(createdAt);
    if (updatedAt) obj.updatedAt = ZenithObject.parseApiDate(updatedAt);
    obj._attributes = rest;
    return obj;
  }

  // ─── Getters / Setters ────────────────────────────────────────────────────

  /**
   * Parse SDK parity: `.id` is the canonical identifier for a ZenithObject.
   * Returns `objectId` — the string assigned by the backend on save().
   * Without this getter, `user.id` is `undefined` and `isMe` checks break.
   */
  public get id(): string | undefined {
    return this.objectId;
  }

  /** A copy of the object's fields, as Parse.Object.attributes. Change them with set(). */
  public get attributes(): Readonly<F> {
    return { ...this._attributes } as F;
  }

  public get<K extends FieldName<F>>(key: K): FieldValue<F, K>;
  public get(key: string): any {
    if (key === "objectId") return this.objectId;
    if (key === "createdAt") return this.createdAt;
    if (key === "updatedAt") return this.updatedAt;
    return this._attributes[key];
  }

  /**
   * The object a Pointer field points to: with its fields if the query brought it (`include`), else only its class and
   * id, to `fetch()`. `undefined` when the field holds no pointer.
   * @example
   * const author = await post.getObject("author")?.fetch();
   */
  public getObject(key: FieldName<F>): ZenithObject | undefined {
    const value: any = this._attributes[key];
    if (value instanceof ZenithObject) return value;
    const points = value?.__type === "Pointer" || value?.__type === "Object";
    return points && value.className ? ZenithObject.fromJSON(value) : undefined;
  }

  public set<K extends WritableName<F>>(key: K, value: WritableValue<F[K]>): this;
  public set(fields: { [K in WritableName<F>]?: WritableValue<F[K]> }): this;
  public set(keyOrObj: string | Record<string, any>, value?: any): this {
    if (typeof keyOrObj === "string") {
      this._attributes[keyOrObj] = value;
      this._dirty.add(keyOrObj);
    } else {
      for (const k in keyOrObj) {
        if (k === "objectId") this.objectId = keyOrObj[k];
        else if (k === "createdAt") this.createdAt = ZenithObject.parseApiDate(keyOrObj[k]);
        else if (k === "updatedAt") this.updatedAt = ZenithObject.parseApiDate(keyOrObj[k]);
        else {
          this._attributes[k] = keyOrObj[k];
          this._dirty.add(k);
        }
      }
    }
    return this;
  }

  public unset(key: WritableName<F>): this {
    delete this._attributes[key];
    this._pendingOps[key] = { __op: "Delete" };
    this._dirty.add(key);
    return this;
  }

  /** Drops a value locally, with no pending operation: nothing is sent to the server for it. */
  protected _forget(key: string): void {
    delete this._attributes[key];
    delete this._pendingOps[key];
    this._dirty.delete(key);
  }

  public has(key: FieldName<F>): boolean {
    return this._attributes[key] !== undefined && this._attributes[key] !== null;
  }

  // ─── Atomic Operations ────────────────────────────────────────────────────

  /**
   * Atomically increments a numeric field.
   * @example score.increment("score", 100);
   */
  public increment(key: WritableName<F>, amount = 1): this {
    const existing = this._pendingOps[key];
    if (existing?.__op === "Increment") {
      this._pendingOps[key] = { __op: "Increment", amount: existing.amount + amount };
    } else {
      this._pendingOps[key] = { __op: "Increment", amount };
    }
    this._dirty.add(key);
    return this;
  }

  public decrement(key: WritableName<F>, amount = 1): this {
    return this.increment(key, -amount);
  }

  /**
   * Atomically adds elements to an array field, only if not already present.
   */
  public addUnique(key: WritableName<F>, objects: any[]): this {
    this._pendingOps[key] = { __op: "AddUnique", objects };
    this._dirty.add(key);
    return this;
  }

  /**
   * Atomically removes elements from an array field.
   */
  public remove(key: WritableName<F>, objects: any[]): this {
    this._pendingOps[key] = { __op: "Remove", objects };
    this._dirty.add(key);
    return this;
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  /**
   * Normalises every date format Parse Server may emit:
   *   • ISO string          "2024-01-01T12:00:00.000Z"          (REST find/save)
   *   • Parse date object   { __type: "Date", iso: "2024..." }  (LiveQuery events)
   *   • JS Date             already a Date                       (local optimistic)
   * Returns undefined when the input is absent.
   */
  private static parseApiDate(val: unknown): Date | undefined {
    if (!val) return undefined;
    if (val instanceof Date) return isNaN(val.getTime()) ? undefined : val;
    if (typeof val === "string") { const d = new Date(val); return isNaN(d.getTime()) ? undefined : d; }
    if (typeof val === "object") {
      const iso = (val as any).iso;
      if (iso) { const d = new Date(iso); return isNaN(d.getTime()) ? undefined : d; }
    }
    return undefined;
  }

  // ─── Persistence ──────────────────────────────────────────────────────────

  public async save(options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<this> {
    // Merge pending ops into the payload
    const payload: Record<string, any> = {};
    
    // Only dirty fields for updates (bandwidth optimization)
    for (const key of this._dirty) {
      if (this._pendingOps[key]) {
        payload[key] = toWire(this._pendingOps[key]);
      } else {
        payload[key] = toWire(this._attributes[key]);
      }
    }

    if (this.objectId) {
      const res = await RESTController.request("PUT", `/classes/${this.className}/${this.objectId}`, payload, options);
      if (res.updatedAt) this.updatedAt = new Date(res.updatedAt);
    } else {
      // For new objects, send all attributes
      const all = Object.fromEntries(Object.entries(this._attributes).map(([k, v]) => [k, toWire(v)]));
      const res = await RESTController.request("POST", `/classes/${this.className}`, { ...all, ...payload }, options);
      this._hydrate(res);
    }

    this._dirty.clear();
    this._pendingOps = {};
    return this;
  }

  public async fetch(options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<this> {
    if (!this.objectId) throw new ZenithError(ZenithErrorCode.MISSING_OBJECT_ID, "Cannot fetch an object without an objectId.");
    const res = await RESTController.request("GET", `/classes/${this.className}/${this.objectId}`, undefined, options);
    this._hydrate(res);
    return this;
  }

  public async destroy(options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<void> {
    if (!this.objectId) throw new ZenithError(ZenithErrorCode.MISSING_OBJECT_ID, "Cannot destroy an object without an objectId.");
    await RESTController.request("DELETE", `/classes/${this.className}/${this.objectId}`, undefined, options);
    this.objectId = undefined;
  }

  // ─── Serialization ────────────────────────────────────────────────────────

  public toJSON(): Record<string, any> {
    return {
      className: this.className,
      objectId: this.objectId,
      createdAt: this.createdAt?.toISOString(),
      updatedAt: this.updatedAt?.toISOString(),
      ...this._attributes,
    };
  }

  public toPointer(): ZenithPointer {
    if (!this.objectId) throw new ZenithError(ZenithErrorCode.MISSING_OBJECT_ID, "Cannot create pointer from unsaved object.");
    return ZenithObject.pointer(this.className, this.objectId);
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  private _hydrate(data: Record<string, any>): void {
    for (const k in data) {
      if (k === "objectId") this.objectId = data[k];
      else if (k === "createdAt") this.createdAt = ZenithObject.parseApiDate(data[k]);
      else if (k === "updatedAt") this.updatedAt = ZenithObject.parseApiDate(data[k]);
      else this._attributes[k] = data[k];
    }
  }
}
