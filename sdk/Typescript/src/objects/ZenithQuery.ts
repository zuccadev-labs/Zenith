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

  /** Adds conditions to those the field has, as Parse does; over a value (`equalTo`) or the same condition, in its place. */
  private _constrain(key: string, conditions: Record<string, any>): this {
    const now = this._where[key];
    const conditional = now !== null && typeof now === "object" && Object.keys(now).every((k) => k.startsWith("$"));
    this._where[key] = { ...(conditional ? now : {}), ...conditions };
    return this;
  }

  // ─── Equality Constraints ──────────────────────────────────────────────────

  public equalTo<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    this._where[key] = comparable(value);
    return this;
  }

  public notEqualTo<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    return this._constrain(key, { $ne: comparable(value) });
  }

  // ─── Comparison Constraints ───────────────────────────────────────────────

  public greaterThan<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    return this._constrain(key, { $gt: value });
  }

  public greaterThanOrEqualTo<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    return this._constrain(key, { $gte: value });
  }

  public lessThan<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    return this._constrain(key, { $lt: value });
  }

  public lessThanOrEqualTo<K extends QueryName<FieldsOf<T>>>(key: K, value: QueryValue<FieldsOf<T>, K>): this {
    return this._constrain(key, { $lte: value });
  }

  // ─── Array/Set Constraints ────────────────────────────────────────────────

  public containedIn<K extends QueryName<FieldsOf<T>>>(key: K, values: QueryValue<FieldsOf<T>, K>[]): this {
    return this._constrain(key, { $in: values.map(comparable) });
  }

  public notContainedIn<K extends QueryName<FieldsOf<T>>>(key: K, values: QueryValue<FieldsOf<T>, K>[]): this {
    return this._constrain(key, { $nin: values.map(comparable) });
  }

  public containsAll<K extends QueryName<FieldsOf<T>>>(key: K, values: QueryValue<FieldsOf<T>, K>[]): this {
    return this._constrain(key, { $all: values.map(comparable) });
  }

  /** A list with, for each of `prefixes`, some text that starts with it (case matters, as in Parse). */
  public containsAllStartingWith(key: QueryName<FieldsOf<T>>, prefixes: string[]): this {
    return this._constrain(key, { $all: prefixes.map((p) => ({ $regex: `^\\Q${p.replace(/\\E/g, "\\E\\\\E\\Q")}\\E` })) });
  }

  // ─── Existence Constraints ────────────────────────────────────────────────

  public exists(key: QueryName<FieldsOf<T>>): this {
    return this._constrain(key, { $exists: true });
  }

  public doesNotExist(key: QueryName<FieldsOf<T>>): this {
    return this._constrain(key, { $exists: false });
  }

  // ─── String Constraints ───────────────────────────────────────────────────

  public startsWith(key: QueryName<FieldsOf<T>>, prefix: string): this {
    return this._constrain(key, { $regex: `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, $options: "i" });
  }

  public contains(key: QueryName<FieldsOf<T>>, substring: string): this {
    return this._constrain(key, { $regex: substring.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" });
  }

  public matches(key: QueryName<FieldsOf<T>>, regex: RegExp): this {
    return this._constrain(key, { $regex: regex.source, $options: regex.flags });
  }

  // ─── Sub-Query Constraints ────────────────────────────────────────────────

  public matchesQuery(key: QueryName<FieldsOf<T>>, query: ZenithQuery<any>): this {
    return this._constrain(key, {
      $inQuery: {
        ...query._asSubquery(),
      },
    });
  }

  public doesNotMatchQuery(key: QueryName<FieldsOf<T>>, query: ZenithQuery<any>): this {
    return this._constrain(key, {
      $notInQuery: {
        ...query._asSubquery(),
      },
    });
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
    return await this._find(this._buildParams(), options);
  }

  private async _find(params: Record<string, any>, options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<T[]> {
    const res = await RESTController.request("GET", `/classes/${this.className}`, params, options);
    if (res.results && Array.isArray(res.results)) {
      return res.results.map((item: any) => this._toObject(item));
    }
    return [];
  }

  /**
   * Returns the first matching object, or undefined.
   */
  public async first(options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<T | undefined> {
    const results = await this._find({ ...this._buildParams(), limit: 1 }, options);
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
   * Calls back with every result, one at a time, in pages of 100 by objectId: the callback may delete or change them.
   * As in Parse, a query with an order, a `skip` or a `limit` is refused.
   */
  public async each(callback: (obj: T) => Promise<void> | void, options?: { useMasterKey?: boolean; sessionToken?: string }): Promise<void> {
    if (this._order?.length || this._skip || this._limit !== undefined) {
      throw new Error("ZenithQuery.each cannot go through a query with an order, a skip or a limit.");
    }
    const page = new ZenithQuery<T>(this.className);
    Object.assign(page, this, { _where: { ...this._where } });
    page.limit(100)._order = ["objectId"];
    while (true) {
      const results = await page.find(options);
      for (const obj of results) await callback(obj);
      if (results.length < 100) return;
      page._constrain("objectId", { $gt: results[99].id });
    }
  }

  // Expose internals for LiveQuery and subqueries
  public get _whereClause() { return this._where; }
}
