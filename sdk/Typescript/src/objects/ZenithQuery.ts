import { RESTController } from "../rest/RESTController.js";
import { ZenithObject } from "./ZenithObject.js";
import type { FieldName, FieldsOf, QueryName, QueryValue } from "../types/fields.js";

/** A value to compare with: an object, whole or not, as its Pointer. */
const comparable = (value: any) =>
  value && typeof value === "object" && value.objectId && value.className
    ? { __type: "Pointer", className: value.className, objectId: value.objectId }
    : value;

/**
 * @class ZenithQuery
 * Full parity with Parse.Query. Fluent, chainable API for querying objects.
 *
 * @example
 * const query = new ZenithQuery<GameScore>("GameScore");
 * query.equalTo("playerName", "Alice")
 *      .greaterThan("score", 1000)
 *      .include("level")
 *      .limit(10);
 * const results = await query.find();
 */
export class ZenithQuery<T extends ZenithObject<any> = ZenithObject> {
  public className: string;
  private _where: Record<string, any> = {};
  private _limit?: number;
  private _skip?: number;
  private _order?: string[];
  private _include?: string[];
  private _keys?: string[];
  private _exclude?: string[];
  private _count?: boolean;

  constructor(className: string) {
    this.className = className;
  }

  // ─── Equality Constraints ──────────────────────────────────────────────────

  public equalTo<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    this._where[key] = comparable(value);
    return this;
  }

  public notEqualTo<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    this._where[key] = { $ne: comparable(value) };
    return this;
  }

  // ─── Comparison Constraints ───────────────────────────────────────────────

  public greaterThan<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    this._where[key] = { ...this._where[key], $gt: value };
    return this;
  }

  public greaterThanOrEqualTo<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    this._where[key] = { ...this._where[key], $gte: value };
    return this;
  }

  public lessThan<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    this._where[key] = { ...this._where[key], $lt: value };
    return this;
  }

  public lessThanOrEqualTo<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    this._where[key] = { ...this._where[key], $lte: value };
    return this;
  }

  // ─── Array/Set Constraints ────────────────────────────────────────────────

  public containedIn<K extends QueryName<FieldsOf<T>>>(key: K, values: QueryValue<FieldsOf<T>, K>[]): this {
    this._where[key] = { $in: values.map(comparable) };
    return this;
  }

  public notContainedIn<K extends QueryName<FieldsOf<T>>>(key: K, values: QueryValue<FieldsOf<T>, K>[]): this {
    this._where[key] = { $nin: values.map(comparable) };
    return this;
  }

  public containsAll<K extends QueryName<FieldsOf<T>>>(key: K, values: QueryValue<FieldsOf<T>, K>[]): this {
    this._where[key] = { $all: values.map(comparable) };
    return this;
  }

  /** A list with, for each of `prefixes`, some text that starts with it (case matters, as in Parse). */
  public containsAllStartingWith(key: QueryName<FieldsOf<T>>, prefixes: string[]): this {
    this._where[key] = { $all: prefixes.map((p) => ({ $regex: `^\\Q${p.replace(/\\E/g, "\\E\\\\E\\Q")}\\E` })) };
    return this;
  }

  // ─── Existence Constraints ────────────────────────────────────────────────

  public exists(key: QueryName<FieldsOf<T>>): this {
    this._where[key] = { $exists: true };
    return this;
  }

  public doesNotExist(key: QueryName<FieldsOf<T>>): this {
    this._where[key] = { $exists: false };
    return this;
  }

  // ─── String Constraints ───────────────────────────────────────────────────

  public startsWith(key: QueryName<FieldsOf<T>>, prefix: string): this {
    this._where[key] = { $regex: `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, $options: "i" };
    return this;
  }

  public contains(key: QueryName<FieldsOf<T>>, substring: string): this {
    this._where[key] = { $regex: substring.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    return this;
  }

  public matches(key: QueryName<FieldsOf<T>>, regex: RegExp): this {
    this._where[key] = { $regex: regex.source, $options: regex.flags };
    return this;
  }

  // ─── Sub-Query Constraints ────────────────────────────────────────────────

  public matchesQuery(key: QueryName<FieldsOf<T>>, query: ZenithQuery<any>): this {
    this._where[key] = {
      $inQuery: {
        ...query._asSubquery(),
      },
    };
    return this;
  }

  public doesNotMatchQuery(key: QueryName<FieldsOf<T>>, query: ZenithQuery<any>): this {
    this._where[key] = {
      $notInQuery: {
        ...query._asSubquery(),
      },
    };
    return this;
  }

  // ─── Compound Constraints ─────────────────────────────────────────────────

  public static or<T extends ZenithObject<any>>(...queries: ZenithQuery<T>[]): ZenithQuery<T> {
    if (queries.length === 0) throw new Error("ZenithQuery.or requires at least one query.");
    const className = queries[0].className;
    const combined = new ZenithQuery<T>(className);
    (combined as any)._where = { $or: queries.map(q => (q as any)._where) };
    return combined;
  }

  public static and<T extends ZenithObject<any>>(...queries: ZenithQuery<T>[]): ZenithQuery<T> {
    if (queries.length === 0) throw new Error("ZenithQuery.and requires at least one query.");
    const className = queries[0].className;
    const combined = new ZenithQuery<T>(className);
    (combined as any)._where = { $and: queries.map(q => (q as any)._where) };
    return combined;
  }

  // ─── Ordering ────────────────────────────────────────────────────────────

  public ascending(...keys: QueryName<FieldsOf<T>>[]): this {
    this._order = [...(this._order || []), ...keys];
    return this;
  }

  public descending(...keys: QueryName<FieldsOf<T>>[]): this {
    this._order = [...(this._order || []), ...keys.map(k => `-${k}`)];
    return this;
  }

  // ─── Pagination ───────────────────────────────────────────────────────────

  public limit(n: number): this {
    this._limit = n;
    return this;
  }

  public skip(n: number): this {
    this._skip = n;
    return this;
  }

  // ─── Field Selection ──────────────────────────────────────────────────────

  public include(keys: QueryName<FieldsOf<T>> | QueryName<FieldsOf<T>>[]): this {
    this._include = Array.isArray(keys) ? keys : keys.split(",").map(s => s.trim());
    return this;
  }

  /** Brings the object behind every Pointer of the results, one level deep. */
  public includeAll(): this {
    this._include = [...(this._include ?? []), "*"];
    return this;
  }

  /** Leaves these fields out of the results; `author.email` leaves one out of an included object. */
  public exclude(keys: QueryName<FieldsOf<T>> | QueryName<FieldsOf<T>>[]): this {
    this._exclude = Array.isArray(keys) ? keys : keys.split(",").map(s => s.trim());
    return this;
  }

  public select(keys: QueryName<FieldsOf<T>> | QueryName<FieldsOf<T>>[]): this {
    this._keys = Array.isArray(keys) ? keys : keys.split(",").map(s => s.trim());
    return this;
  }

  // ─── Query Execution ──────────────────────────────────────────────────────

  /** This query inside another one: its `limit`, `skip` and order choose which objects count (Zenith 0.18.0 or later). */
  private _asSubquery(): Record<string, any> {
    const { where = {}, limit, skip, order } = this._buildParams();
    return {
      className: this.className,
      where,
      ...(limit === undefined ? {} : { limit }),
      ...(skip === undefined ? {} : { skip }),
      ...(order === undefined ? {} : { order }),
    };
  }

  private _buildParams(): Record<string, any> {
    const params: any = {};
    if (Object.keys(this._where).length > 0) params.where = this._where;
    if (this._limit !== undefined) params.limit = this._limit;
    if (this._skip !== undefined) params.skip = this._skip;
    if (this._order?.length) params.order = this._order.join(",");
    Object.assign(params, this._fields());
    if (this._count) params.count = 1;
    return params;
  }

  /** What each object of the answer brings. */
  private _fields(): Record<string, string> {
    return {
      ...(this._include?.length ? { include: this._include.join(",") } : {}),
      ...(this._keys?.length ? { keys: this._keys.join(",") } : {}),
      ...(this._exclude?.length ? { excludeKeys: this._exclude.join(",") } : {}),
    };
  }

  private _toObject(item: any): T {
    return new ZenithObject(this.className, item) as T;
  }

  /**
   * Finds all matching objects.
   */
  public async find(options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<T[]> {
    const res = await RESTController.request("GET", `/classes/${this.className}`, this._buildParams(), options);
    if (res.results && Array.isArray(res.results)) {
      return res.results.map((item: any) => this._toObject(item));
    }
    return [];
  }

  /**
   * Returns the first matching object, or undefined.
   */
  public async first(options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<T | undefined> {
    this.limit(1);
    const results = await this.find(options);
    return results[0];
  }

  /**
   * Retrieves a single object by its objectId.
   */
  public async get(objectId: string, options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<T> {
    const res = await RESTController.request("GET", `/classes/${this.className}/${objectId}`, this._fields(), options);
    return this._toObject(res);
  }

  /**
   * Returns the count of matching objects.
   */
  public async count(options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<number> {
    this._count = true;
    const params = { ...this._buildParams(), count: 1, limit: 0 };
    const res = await RESTController.request("GET", `/classes/${this.className}`, params, options);
    return res.count ?? 0;
  }

  /**
   * Iterates over each result, calling callback.
   */
  public async each(callback: (obj: T) => Promise<void> | void, options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<void> {
    this.limit(100);
    let skip = 0;
    while (true) {
      this.skip(skip);
      const results = await this.find(options);
      if (results.length === 0) break;
      for (const obj of results) {
        await callback(obj);
      }
      if (results.length < 100) break;
      skip += 100;
    }
  }

  // Expose internals for LiveQuery and subqueries
  public get _whereClause() { return this._where; }
}
