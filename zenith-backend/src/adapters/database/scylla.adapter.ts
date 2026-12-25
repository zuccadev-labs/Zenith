/**
 * ScyllaDB / Cassandra adapter for Zenith — Wide-column database integration.
 *
 * Parse values, with the column type each one needs (the tables are not created here, except the join tables):
 *
 * - `createdAt`, `updatedAt` and Parse Dates (`{__type: "Date", iso}`): `timestamp`. Read back as ISO strings
 *   (`createdAt`, `updatedAt`) and as `Date` (the rest; the REST CRUD answers `{__type: "Date", iso}`), as with
 *   MongoDB.
 * - GeoPoints: `frozen<tuple<double, double>>`, latitude first. Read back as `{__type: "GeoPoint"}`.
 * - Pointers, Files and the marker of a Relation field: `frozen<map<text, text>>`.
 * - Relations: their members live in the join table of `_Join:<field>:<Class>`, named
 *   `_Join_<length of field>_<field>_<Class>` (a CQL table name cannot have `:`), with `owningId` and `relatedId`
 *   columns. The adapter creates it, with an index on each column, the first time it is used.
 *
 * Geo queries (`$nearSphere`, `$within`, `$geoWithin`) have no index here: the database narrows the rows to the band
 * of latitudes the condition allows, and the adapter checks the exact condition and sorts by distance.
 *
 * `order` and `skip`: CQL sorts only by clustering columns and has no offset, so the adapter reads every match, sorts
 * as MongoDB does (compareByOrder) and cuts the page. A geo, ordered or skipped query that would read more than
 * {@link MAX_SCAN} rows is refused with 102: it never answers a page of a part of the matches.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type { DatabaseAdapter, ZenithObject, ZenithQuery } from "../../core/types.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import cassandra from "cassandra-driver";
import type { Client } from "cassandra-driver";
import {
  compareByOrder,
  type GeoCondition,
  geoCondition,
  GeoQueryError,
  isGeoOperator,
  isGeoPoint,
  isoDate,
  isParseDate,
  isPlain,
  orderFields,
  type RelationWrite,
  relationWrite,
  TIMESTAMPS,
} from "./parse-values.ts";

const { Tuple, Long, Uuid } = cassandra.types;

/** The subset of the cassandra-driver Client the adapter uses (a fake one in the tests, without the metadata). */
export type CqlClient = Pick<Client, "execute"> & Partial<Pick<Client, "metadata" | "keyspace">>;

/** CQL identifiers are not parameters: only plain names reach a statement. */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;

function ident(name: string): string {
  if (!IDENTIFIER.test(name)) {
    // `$or`, `$and` and `owner.objectId` end here too: CQL has none of them.
    throw ZenithErrors.invalidQuery(`ScyllaDB: "${name}" is not a valid CQL identifier.`);
  }
  return name;
}

/**
 * A quoted identifier: CQL folds unquoted names to lower case (`leaseUntil` would come back as `leaseuntil`) and
 * does not take one that starts with `_` (`_Session`).
 */
const quoted = (name: string) => `"${ident(name)}"`;

const JOIN = /^_Join:([A-Za-z0-9_]+):([A-Za-z0-9_]+)$/;

/**
 * The table of a collection: the class name, or `_Join_<n>_<field>_<Class>` for the join collection
 * `_Join:<field>:<Class>` of a Relation (`n` is the length of the field name, so no two collections share a table).
 */
export function scyllaTable(collection: string): string {
  const m = JOIN.exec(collection);
  return ident(m ? `_Join_${m[1].length}_${m[1]}_${m[2]}` : collection);
}

/** Zenith's `objectId` is the table's `id` primary key column. */
const column = (key: string) => (key === "objectId" ? "id" : quoted(key));

/** Rows a geo, ordered or skipped query may read: past this, it is refused (102) and has to be narrowed. */
export const MAX_SCAN = 10_000;

/** A value as CQL takes it: dates as `Date` (a `timestamp` column), GeoPoints as `(latitude, longitude)` tuples. */
function toCql(key: string, v: unknown): unknown {
  if (TIMESTAMPS.has(key)) {
    const d = isoDate(v) ?? (isParseDate(v) ? isoDate(v.iso) : null);
    if (d) return d;
  }
  if (isParseDate(v)) return isoDate(v.iso);
  if (isGeoPoint(v)) return new Tuple(v.latitude, v.longitude);
  if (Array.isArray(v)) return v.map((x) => toCql("", x));
  return v;
}

/** A value as the database returns it, as Zenith reads it (the reverse of toCql). */
function fromCql(key: string, v: unknown): unknown {
  if (v instanceof Date) return TIMESTAMPS.has(key) ? v.toISOString() : v;
  if (v instanceof Tuple) {
    const [lat, lng] = [v.get(0), v.get(1)];
    if (v.length === 2 && typeof lat === "number" && typeof lng === "number") {
      return { __type: "GeoPoint", latitude: lat, longitude: lng };
    }
    return v.values().map((x: unknown) => fromCql("", x));
  }
  if (v instanceof Long) return v.toNumber();
  if (v instanceof Uuid) return v.toString();
  if (Array.isArray(v)) return v.map((x) => fromCql("", x));
  if (isPlain(v)) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromCql("", x)]));
  }
  return v;
}

const OPERATORS: Record<string, string> = {
  $eq: "=",
  $ne: "!=",
  $lt: "<",
  $lte: "<=",
  $gt: ">",
  $gte: ">=",
  $in: "IN",
};

const isOperatorObject = (v: unknown): v is Record<string, unknown> =>
  isPlain(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => k.startsWith("$"));

/** What the adapter cannot ask the database, as the client's error (102). */
const unsupported = (what: string) => ZenithErrors.invalidQuery(`ScyllaDB: ${what}`);

/**
 * Parse/Mongo conditions as CQL: `{a: 1, b: {$lt: 5}, c: null}` → `"a" = ? AND "b" < ? AND "c" = null`.
 * Values go as parameters, as CQL stores them (toCql). `inIf` is for `IF` clauses, which compare with the literal
 * `null` and have `!=`. `WHERE` has neither: `"c" = null` is accepted and matches no row, so it is refused here.
 */
function cqlConditions(
  where: Record<string, unknown>,
  inIf: boolean,
): { clause: string[]; params: unknown[] } {
  const clause: string[] = [];
  const params: unknown[] = [];
  const isNull = (col: string, key: string, not = false) => {
    if (!inIf) throw unsupported(`"${key}" cannot be compared with null or by $exists in a query.`);
    clause.push(`${col} ${not ? "!=" : "="} null`);
  };
  for (const [key, value] of Object.entries(where)) {
    const col = column(key);
    if (isOperatorObject(value)) {
      for (const [op, operand] of Object.entries(value)) {
        if (op === "$exists") {
          isNull(col, key, !!operand);
          continue;
        }
        const cql = OPERATORS[op];
        if (!cql || (cql === "!=" && !inIf)) {
          throw unsupported(`the ${op} operator is not supported here.`);
        }
        if (operand === null || operand === undefined) {
          if (op !== "$eq" && op !== "$ne") throw unsupported(`${op} needs a value.`);
          isNull(col, key, op === "$ne");
        } else if (op === "$in" && (!Array.isArray(operand) || operand.some((v) => v == null))) {
          throw unsupported("$in needs a list of values, without null.");
        } else {
          clause.push(`${col} ${cql} ?`);
          params.push(toCql(key, operand));
        }
      }
    } else if (value === null || value === undefined) {
      isNull(col, key);
    } else {
      clause.push(`${col} = ?`);
      params.push(toCql(key, value));
    }
  }
  return { clause, params };
}

/** The same conditions, checked on a row the database returned (the current values of a failed IF). */
function rowMatches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  const same = (x: unknown, y: unknown) =>
    x instanceof Date && y instanceof Date ? x.getTime() === y.getTime() : x === y;
  const cmp = (a: unknown, op: string, b: unknown): boolean => {
    const x = a ?? null;
    const y = b ?? null;
    switch (op) {
      case "$eq":
        return same(x, y);
      case "$ne":
        return !same(x, y);
      case "$in":
        return Array.isArray(b) && b.some((z) => same(x, z));
      case "$exists":
        return (x !== null) === !!b;
    }
    if (x === null || y === null) return false;
    const [p, q] = [x as number, y as number];
    return op === "$lt" ? p < q : op === "$lte" ? p <= q : op === "$gt" ? p > q : p >= q;
  };
  return Object.entries(where).every(([key, value]) => {
    const current = fromCql("", row[key === "objectId" ? "id" : key]);
    return isOperatorObject(value)
      ? Object.entries(value).every(([op, operand]) =>
        cmp(
          current,
          op,
          Array.isArray(operand) ? operand.map((o) => toCql("", o)) : toCql("", operand),
        )
      )
      : cmp(current, "$eq", toCql("", value));
  });
}

/** A row as a Zenith object: the `id` column back to `objectId`, Parse values back (fromCql), no null columns. */
function toObject(row: Record<string, unknown>): ZenithObject {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === null || v === undefined) continue; // a column the row never set
    if (k === "id") out.objectId = String(v);
    else out[k] = fromCql(k, v);
  }
  return out as ZenithObject;
}

/** The refusal (102) of a query that would have to read more than MAX_SCAN rows to answer right. */
const tooMany = (what: "geo" | "order" | "skip") =>
  ZenithErrors.invalidQuery(
    what === "geo"
      ? `The geo query reads more than ${MAX_SCAN} objects; add a maximum distance or other conditions.`
      : `ScyllaDB has no ${
        what === "order" ? "order" : "skip"
      } of its own: this query would read more than ${MAX_SCAN} objects; add conditions that narrow it.`,
  );

/** The geo conditions of a `where`, taken out of it: the database runs the rest. */
function splitGeo(where: Record<string, unknown>) {
  const rest: Record<string, unknown> = {};
  const geo: Array<[string, GeoCondition]> = [];
  for (const [key, value] of Object.entries(where)) {
    if (!isPlain(value) || !Object.keys(value).some(isGeoOperator)) {
      rest[key] = value;
      continue;
    }
    const g = geoCondition(value);
    if (!g) throw new GeoQueryError(`${key}: a distance needs $nearSphere.`);
    geo.push([key, g]);
    const others = Object.entries(value).filter(([op]) => !isGeoOperator(op));
    if (others.length) rest[key] = Object.fromEntries(others);
  }
  return { rest, geo };
}

/** Whether a condition of an `IF` also holds for a row that does not exist: CQL would create it. */
const holdsWithoutRow = (value: unknown): boolean =>
  value === null || value === undefined ||
  (isOperatorObject(value) &&
    Object.entries(value).every(([op, v]) =>
      op === "$exists" ? !v : op === "$eq" ? v == null : op === "$ne" && v != null
    ));

/** What the driver would turn into another value without a word, by the type code of the column. */
const { dataTypes } = cassandra.types;
const INTEGER = new Set<number>([
  dataTypes.bigint,
  dataTypes.int,
  dataTypes.smallint,
  dataTypes.tinyint,
  dataTypes.varint,
]);
function fits(code: number, v: unknown): boolean {
  if (Array.isArray(v)) return v.every((x) => fits(code, x)); // the values of an $in
  if (v === null || v === undefined || v instanceof Long) return true;
  if (INTEGER.has(code)) return Number.isSafeInteger(v);
  if (code === dataTypes.double || code === dataTypes.float) return typeof v === "number";
  if (code === dataTypes.boolean) return typeof v === "boolean";
  return true;
}

const appliedOf = (rows: Record<string, unknown>[]) => rows[0]?.["[applied]"] === true;

/** The id of a join row: one per (owningId, relatedId), so adding a member twice writes the same row. */
const joinId = (owningId: string, relatedId: string) => JSON.stringify([owningId, relatedId]);

/** Fields an update never writes: the key, and the timestamps the adapter owns. */
const NOT_UPDATED = new Set(["objectId", "createdAt", "updatedAt"]);

/** Codes of the database's refusals of a statement (the driver's `responseErrorCodes`). */
const { invalid: INVALID, syntaxError: SYNTAX } = cassandra.types.responseErrorCodes;

const typeName = (code: number) =>
  Object.entries(dataTypes).find(([, c]) => c === code)?.[0] ?? "different";

const wrongType = (why: string) =>
  new ZenithError(ZenithErrorCode.INCORRECT_TYPE, `ScyllaDB: ${why}`, 400);

/** Attempts of a compare-and-set that lost to a concurrent write while its conditions still held. */
const CAS_ATTEMPTS = 5;

/**
 * Creates a pure ScyllaDB / Cassandra adapter implementing the standard DatabaseAdapter interface.
 * Tables have an `id` primary key (Zenith's `objectId`); class and field names must be plain CQL
 * identifiers, and are quoted, so a table and its columns are created with the same names, quoted
 * (`CREATE TABLE "_Session" (id text PRIMARY KEY, "leaseUntil" bigint, …)`). Statements are prepared, with
 * values always as parameters. The client has to be connected to a keyspace.
 *
 * @param client - Connected Cassandra Client instance
 * @returns DatabaseAdapter — standard CRUD interface consumed by the Zenith pipeline
 */
export function createScyllaAdapter(client: CqlClient): DatabaseAdapter {
  /**
   * Runs a statement. The driver answers one page (5000 rows by default) per call: every page is read. A statement
   * that is not a SELECT nor has an `IF` answers no `rows` at all.
   */
  const run = async (cql: string, params: unknown[]) => {
    const rows: Record<string, unknown>[] = [];
    let pageState: string | undefined;
    do {
      const page = await client.execute(cql, params as never[], {
        prepare: true,
        ...(pageState ? { pageState } : {}),
      }).catch((e) => {
        // The driver (a value of another type) and the database (an unknown column, a condition it does not take).
        if (e instanceof TypeError) throw wrongType(e.message);
        const { code, message } = e as { code?: unknown; message?: string };
        if (code === INVALID || code === SYNTAX) throw unsupported(String(message));
        throw e;
      });
      for (const row of page.rows ?? []) rows.push(row as unknown as Record<string, unknown>);
      pageState = page.pageState || undefined;
    } while (pageState);
    return rows;
  };

  /** Refuses a value the driver would cut or convert to fit its column (`1.5` in a `bigint`, `"no"` in a `boolean`). */
  const checkTypes = async (table: string, values: Array<[string, unknown]>) => {
    const name = table.slice(1, -1);
    const info = await client.metadata?.getTable(client.keyspace!, name);
    for (const [key, v] of values) {
      const type = info?.columnsByName[key === "objectId" ? "id" : key]?.type;
      for (const x of isOperatorObject(v) ? Object.values(v) : [v]) {
        if (type && !fits(type.code, x)) {
          throw wrongType(`"${key}" is a ${typeName(type.code)} column.`);
        }
      }
    }
  };

  /** Join tables this adapter has created (or found), by collection. */
  const joins = new Map<string, Promise<void>>();

  /** The quoted table of `collection`; a join table is created the first time it is used. */
  const tableOf = async (collection: string): Promise<string> => {
    const table = quoted(scyllaTable(collection));
    if (!JOIN.test(collection)) return table;
    let ready = joins.get(collection);
    if (!ready) {
      ready = (async () => {
        await run(
          `CREATE TABLE IF NOT EXISTS ${table} (id text PRIMARY KEY, "owningId" text, "relatedId" text)`,
          [],
        );
        for (const col of ["owningId", "relatedId"]) {
          try {
            await run(`CREATE INDEX IF NOT EXISTS ON ${table} ("${col}")`, []);
          } catch (e) {
            // Without the index the lookups still run, filtering the table.
            console.warn(`[ScyllaAdapter] no index on ${table}.${col}:`, (e as Error).message);
          }
        }
      })();
      joins.set(collection, ready);
      ready.catch(() => joins.delete(collection));
    }
    await ready;
    return table;
  };

  /** Relation changes of an update, in their join table, as Parse Server keeps them. */
  const writeRelations = async (collection: string, objectId: string, rels: RelationWrite[]) => {
    for (const r of rels) {
      const join = await tableOf(`_Join:${r.key}:${collection}`);
      for (const relatedId of new Set(r.add)) {
        await run(`INSERT INTO ${join} (id, "owningId", "relatedId") VALUES (?, ?, ?)`, [
          joinId(objectId, relatedId),
          objectId,
          relatedId,
        ]);
      }
      for (const relatedId of new Set(r.remove)) {
        await run(`DELETE FROM ${join} WHERE id = ?`, [joinId(objectId, relatedId)]);
      }
    }
  };

  const select = async (collection: string, query: ZenithQuery, limit?: number) => {
    const table = await tableOf(collection);
    let split: ReturnType<typeof splitGeo>;
    try {
      split = splitGeo(query.where ?? {});
    } catch (e) {
      if (e instanceof GeoQueryError) throw ZenithErrors.invalidQuery(e.message);
      throw e;
    }
    const { rest, geo } = split;
    const { clause, params } = cqlConditions(rest, false);
    await checkTypes(table, Object.entries(rest));
    const onlyKey = clause.length === 1 && !geo.length && Object.keys(rest)[0] === "objectId";
    for (const [key, g] of geo) {
      if (!g.lat) continue;
      if (g.lat[0] > g.lat[1]) return []; // no latitude meets every condition
      // Tuples compare latitude first: this is the band of latitudes, whatever the longitude.
      clause.push(`${column(key)} >= ?`, `${column(key)} <= ?`);
      params.push(new Tuple(g.lat[0], -180), new Tuple(g.lat[1], 180));
    }
    const wanted = limit ?? query.limit;
    const n = wanted ? Math.max(1, Math.floor(wanted)) : 0;
    const skip = Math.max(0, Math.floor(query.skip ?? 0));
    const order = orderFields(query.order);
    // One object at most: nothing to sort. Without `order`, the rows come in the table's own (token) order, which
    // does not change between pages, so skip + limit rows are enough.
    const sorts = order.length > 0 && !onlyKey;
    const scans = geo.length > 0 || sorts;
    if (!scans && skip > 0 && skip + n > MAX_SCAN) throw tooMany("skip");
    const cqlLimit = scans || (skip > 0 && !n) ? MAX_SCAN + 1 : skip + n;
    const cql = `SELECT * FROM ${table}${clause.length ? ` WHERE ${clause.join(" AND ")}` : ""}${
      cqlLimit ? ` LIMIT ${cqlLimit}` : ""
    }${clause.length && !onlyKey ? " ALLOW FILTERING" : ""}`;
    let rows = (await run(cql, params)).map(toObject);
    if ((scans || skip > 0) && rows.length > MAX_SCAN) {
      throw tooMany(geo.length ? "geo" : sorts ? "order" : "skip");
    }
    if (geo.length) {
      const at = (row: ZenithObject, key: string): [number, number] | null => {
        const p = row[key];
        return isGeoPoint(p) ? [p.longitude, p.latitude] : null;
      };
      rows = rows.filter((row) =>
        geo.every(([key, g]) => {
          const p = at(row, key);
          return p !== null && g.test(p);
        })
      );
      const near = geo.find(([, g]) => g.distance);
      if (near && !sorts) {
        const [key, g] = near;
        const d = new Map(rows.map((row) => [row, g.distance!(at(row, key)!)]));
        rows.sort((a, b) => d.get(a)! - d.get(b)!);
      }
    }
    if (sorts) {
      // Ties go by objectId, so the pages of one query never repeat or lose an object.
      const by = compareByOrder(
        order.some(([f]) => f === "objectId") ? order : [...order, ["objectId", 1]],
      );
      rows.sort(by);
    }
    return n ? rows.slice(skip, skip + n) : skip ? rows.slice(skip) : rows;
  };

  /**
   * Compare-and-set with a lightweight transaction: `UPDATE … WHERE id = ? IF <conditions>`, applied
   * only if the database reports `[applied] = true`. Returns the object with `data`, or `null` when
   * the conditions did not hold (or the row does not exist). It stamps `updatedAt`, as update does.
   *
   * CQL cannot add to a regular column, so an `Increment` reads the value and adds a guard
   * `IF col = <read value>`. If only that guard failed (another write changed it while the
   * caller's conditions still hold, judged on the current values the database returns), it reads
   * again and retries, up to 5 times.
   */
  const casUpdate = async (
    collection: string,
    objectId: string,
    conditions: Record<string, unknown>,
    data: Partial<ZenithObject>,
  ): Promise<ZenithObject | null> => {
    const table = await tableOf(collection);
    const { objectId: condId, ...where } = conditions;
    if (condId !== undefined && condId !== objectId) return null;
    const keys = Object.keys(data).filter((k) => !NOT_UPDATED.has(k));
    const increments = keys.filter((k) => (data[k] as { __op?: string })?.__op === "Increment");
    for (const k of keys) {
      const op = (data[k] as { __op?: string })?.__op;
      if (op && op !== "Increment" && op !== "Delete") {
        throw unsupported(`the ${op} operation is not supported.`);
      }
    }
    const user = cqlConditions(where, true);
    await checkTypes(table, [
      ...Object.entries(where),
      ...keys.filter((k) => !(data[k] as { __op?: string })?.__op).map((k): [string, unknown] => [
        k,
        data[k],
      ]),
    ]);
    // `IF "a" = null` holds for a row that does not exist, and would create it: look for the row first, and ask for
    // its updatedAt too, in case it is deleted meanwhile.
    const loose = Object.values(where).every(holdsWithoutRow);
    const reads = [...increments, ...(loose && user.clause.length ? ["updatedAt"] : [])];

    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      let current: Record<string, unknown> | undefined;
      if (reads.length) {
        const rows = await run(
          `SELECT ${reads.map(quoted).join(", ")} FROM ${table} WHERE id = ?`,
          [objectId],
        );
        if (!rows.length) return null;
        current = rows[0];
      }
      const set: string[] = [];
      const setParams: unknown[] = [];
      const result: Record<string, unknown> = {};
      for (const k of keys) {
        const v = data[k] as { __op?: string; amount?: number } | undefined;
        if (v?.__op === "Delete") {
          set.push(`${quoted(k)} = null`);
          result[k] = undefined;
        } else if (v?.__op === "Increment") {
          const next = Number(fromCql(k, current![k]) ?? 0) + Number(v.amount ?? 0);
          await checkTypes(table, [[k, next]]);
          set.push(`${quoted(k)} = ?`);
          setParams.push(next);
          result[k] = next;
        } else {
          set.push(`${quoted(k)} = ?`);
          setParams.push(toCql(k, v));
          result[k] = v;
        }
      }
      if (!JOIN.test(collection)) {
        set.push(`"updatedAt" = ?`);
        setParams.push(new Date());
      }
      const guard = cqlConditions(
        Object.fromEntries(increments.map((k) => [k, current![k] ?? null])),
        true,
      );
      const clause = [
        ...user.clause,
        ...guard.clause,
        ...(loose && current?.updatedAt ? [`"updatedAt" != null`] : []),
      ];
      const rows = await run(
        `UPDATE ${table} SET ${set.join(", ")} WHERE id = ?${
          clause.length ? ` IF ${clause.join(" AND ")}` : " IF EXISTS"
        }`,
        [...setParams, objectId, ...user.params, ...guard.params],
      );
      if (appliedOf(rows)) return { objectId, ...result } as ZenithObject;
      // Not applied: the caller's conditions failed (or no row), unless only our guard did.
      if (!increments.length || !rows[0] || !rowMatches(rows[0], where)) return null;
    }
    throw new Error(
      `ScyllaDB: updateIf on ${collection}/${objectId} lost ${CAS_ATTEMPTS} times to concurrent writes.`,
    );
  };

  return {
    connect: async () => {/* Manejado por el inyector padre */},
    disconnect: async () => {/* Manejado por el inyector padre */},

    find: (collection: string, query: ZenithQuery): Promise<ZenithObject[]> =>
      select(collection, query),

    findOne: async (collection: string, query: ZenithQuery): Promise<ZenithObject | null> =>
      (await select(collection, query, 1))[0] ?? null,

    insert: async (collection: string, data: ZenithObject): Promise<ZenithObject> => {
      const table = await tableOf(collection);
      // The id is chosen here (not uuid() in CQL) so the caller gets its objectId back.
      const objectId = typeof data.objectId === "string" && data.objectId
        ? data.objectId
        : JOIN.test(collection) && typeof data.owningId === "string" &&
            typeof data.relatedId === "string"
        ? joinId(data.owningId, data.relatedId)
        : crypto.randomUUID();
      const keys = Object.keys(data).filter((k) => k !== "objectId" && data[k] !== undefined);
      const cols = ["id", ...keys.map(quoted)];
      await checkTypes(table, keys.map((k) => [k, data[k]]));
      // An INSERT writes over the row with that id: IF NOT EXISTS refuses it, as a repeated _id in MongoDB. A member
      // of a relation is the same row every time.
      const once = !JOIN.test(collection);
      const rows = await run(
        `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})${
          once ? " IF NOT EXISTS" : ""
        }`,
        [objectId, ...keys.map((k) => toCql(k, data[k]))],
      );
      if (once && !appliedOf(rows)) {
        // The code of MongoDB's: the CRUD answers it as 137, and the pieces that expect a repeated key look for it.
        throw Object.assign(new Error("ScyllaDB: there is already a row with that id."), {
          code: 11000,
        });
      }
      return { ...data, objectId };
    },

    /**
     * Sets the fields of `data` and stamps `updatedAt` with the time of the write (the adapter owns it, as with
     * MongoDB). `AddRelation`, `RemoveRelation` and their `Batch` change the join table and leave the field as its
     * Relation marker.
     */
    update: async (
      collection: string,
      objectId: string,
      data: Partial<ZenithObject>,
    ): Promise<ZenithObject> => {
      const relations: RelationWrite[] = [];
      const set: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(data)) {
        const rel = relationWrite(k, v);
        if (rel) relations.push(rel);
        set[k] = rel ? { __type: "Relation", className: rel.className } : v;
      }
      // An UPDATE of a row that does not exist creates it: this one needs it (IF EXISTS), as with MongoDB.
      const stored = await casUpdate(collection, objectId, {}, set);
      if (stored) await writeRelations(collection, objectId, relations);
      return { objectId, ...data } as ZenithObject;
    },

    updateIf: casUpdate,

    delete: async (collection: string, objectId: string): Promise<void> => {
      // Every write of a row goes through the same transactions: mixed with plain ones, CQL does not keep their order.
      await run(
        `DELETE FROM ${await tableOf(collection)} WHERE id = ?${
          JOIN.test(collection) ? "" : " IF EXISTS"
        }`,
        [objectId],
      );
    },

    ping: async (): Promise<void> => {
      await run("SELECT release_version FROM system.local", []);
    },
  };
}

/**
 * TRAIT BARRITS: Inyector del plugin de ScyllaDB
 *
 * @barrits-trait ZenithDatabaseScylla
 * @barrits-summary ZenithDatabaseScylla
 * @barrits-provides database-crud, injectScyllaPlugin
 * @barrits-consumes
 * @barrits-state scylla_plugin
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const DatabaseScyllaTrait = createTraitDescriptor({
  name: "ZenithDatabaseScylla",
  provides: ["database-crud", "injectScyllaPlugin"],
  consumes: [],
  state: ["scylla_plugin"],
  runtimes: ["deno"],
  create: (_deps: Record<string, any>) => {
    let dbAdapter: DatabaseAdapter | null = null;

    const traitApi = {
      injectScyllaPlugin: (plugin: DatabaseAdapter) => {
        dbAdapter = plugin;
        console.log("[ScyllaTrait] ScyllaDB Plugin Injected");
      },
      // Exponemos la interfaz estándar bajo la llave "database-crud"
      "database-crud": {
        find: (col: string, q: ZenithQuery) => dbAdapter!.find(col, q),
        findOne: (col: string, q: ZenithQuery) => dbAdapter!.findOne(col, q),
        insert: (col: string, data: ZenithObject) => dbAdapter!.insert(col, data),
        update: (col: string, id: string, data: Partial<ZenithObject>) =>
          dbAdapter!.update(col, id, data),
        // Compare-and-set over a lightweight transaction (the sessions' lease, stock reservation).
        updateIf: (
          col: string,
          id: string,
          conditions: Record<string, unknown>,
          data: Partial<ZenithObject>,
        ) => dbAdapter!.updateIf!(col, id, conditions, data),
        delete: (col: string, id: string) => dbAdapter!.delete(col, id),
        ping: () => dbAdapter!.ping!(),
      },
    };
    return traitApi;
  },
});
