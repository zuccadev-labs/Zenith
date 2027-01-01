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

/** `list` and the elements of `more` it does not have; two references to the same object are the same element. */
function union(list: any[], more: any[]): any[] {
  const seen = new Set(list.map((x) => JSON.stringify(toWire(x))));
  const added = more.filter((x) => {
    const key = JSON.stringify(toWire(x));
    return !seen.has(key) && seen.add(key);
  });
  return [...list, ...added];
}

/** The list a field holds, empty without one. */
function listOf(key: string, value: any): any[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`"${key}" is not a list.`);
  return value;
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
      this._assign(keyOrObj, value);
    } else {
      for (const k in keyOrObj) {
        if (k === "objectId") this.objectId = keyOrObj[k];
        else if (k === "createdAt") this.createdAt = ZenithObject.parseApiDate(keyOrObj[k]);
        else if (k === "updatedAt") this.updatedAt = ZenithObject.parseApiDate(keyOrObj[k]);
        else this._assign(k, keyOrObj[k]);
      }
    }
    return this;
  }

  /** A new value, which replaces any operation still to save on the field. */
  private _assign(key: string, value: any): void {
    this._attributes[key] = value;
    delete this._pendingOps[key];
    this._dirty.add(key);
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
   * Adds an operation to what the field has to save, merged as Parse does: over a value not saved yet it gives another
   * value, and over one of its kind a single operation (`join`). Parse cannot merge two different ones either: it throws.
   * The field holds the result (`apply`) at once.
   */
  private _operate(key: string, op: FieldOperation, apply: (value: any) => any, join: (earlier: FieldOperation) => FieldOperation): this {
    const earlier = this._pendingOps[key];
    const unset = earlier?.__op === "Delete";
    if (earlier && !unset && earlier.__op !== op.__op) {
      throw new Error(`"${key}" has a pending ${earlier.__op}: call save() before ${op.__op}.`);
    }
    if (unset && op.__op === "Remove") return this;
    const sendsValue = unset || (!earlier && (this._dirty.has(key) || (!this.objectId && key in this._attributes)));
    this._attributes[key] = apply(this._attributes[key]);
    if (sendsValue) delete this._pendingOps[key];
    else this._pendingOps[key] = earlier ? join(earlier) : op;
    this._dirty.add(key);
    return this;
  }

  /**
   * Atomically increments a numeric field.
   * @example score.increment("score", 100);
   */
  public increment(key: WritableName<F>, amount = 1): this {
    return this._operate(
      key,
      { __op: "Increment", amount },
      (value) => {
        if (value !== undefined && value !== null && typeof value !== "number") throw new Error(`"${key}" is not a number.`);
        return (value ?? 0) + amount;
      },
      (earlier) => ({ __op: "Increment", amount: earlier.amount + amount }),
    );
  }

  public decrement(key: WritableName<F>, amount = 1): this {
    return this.increment(key, -amount);
  }

  /**
   * Atomically adds elements to an array field, only if not already present.
   */
  public addUnique(key: WritableName<F>, objects: any[]): this {
    return this._operate(
      key,
      { __op: "AddUnique", objects },
      (value) => union(listOf(key, value), objects),
      (earlier) => ({ __op: "AddUnique", objects: union(earlier.objects, objects) }),
    );
  }

  /**
   * Atomically removes elements from an array field.
   */
  public remove(key: WritableName<F>, objects: any[]): this {
    const gone = new Set(objects.map((x) => JSON.stringify(toWire(x))));
    return this._operate(
      key,
      { __op: "Remove", objects },
      (value) => listOf(key, value).filter((x) => !gone.has(JSON.stringify(toWire(x)))),
      (earlier) => ({ __op: "Remove", objects: union(earlier.objects, objects) }),
    );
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
      // What an operation left: others may have written the field too.
      for (const key in this._pendingOps) {
        if (res[key] !== undefined) this._attributes[key] = res[key];
      }
    } else {
      // For new objects, send all attributes
      const all = Object.fromEntries(Object.entries(this._attributes).map(([k, v]) => [k, toWire(v)]));
      const res = await RESTController.request("POST", `/classes/${this.className}`, { ...all, ...payload }, options);
      this._hydrate(res);
    }

    this._settled();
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

  /** Nothing left to save: the server has every field as it is here. */
  protected _settled(): void {
    this._dirty.clear();
    this._pendingOps = {};
  }

  /** Takes what the server said, which is not a change to save. */
  protected _hydrate(data: Record<string, any>): void {
    for (const k in data) {
      if (k === "objectId") this.objectId = data[k];
      else if (k === "createdAt") this.createdAt = ZenithObject.parseApiDate(data[k]);
      else if (k === "updatedAt") this.updatedAt = ZenithObject.parseApiDate(data[k]);
      else this._attributes[k] = data[k];
    }
  }
}
