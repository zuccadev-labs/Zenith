import { describe, expect, it } from "vitest";
import { parseCsv, planCsv, planJson, toCsv } from "../../src/parse/csv";
import { type Filter, filterFromCell, readFilters, toWhere } from "../../src/parse/filters";
import { aclRows, clpRows, toAcl, toClp } from "../../src/parse/permissions";
import type { Field, FieldType, ParseObject } from "../../src/parse/types";
import { fromText, InvalidValue, toText, typeOf } from "../../src/parse/values";

const FIELDS: Record<string, Field> = {
  objectId: { type: "String" },
  name: { type: "String" },
  price: { type: "Number" },
  sold: { type: "Boolean" },
  when: { type: "Date" },
  supplier: { type: "Pointer", targetClass: "Supplier" },
  tags: { type: "Relation", targetClass: "Tag" },
  sizes: { type: "Array" },
  specs: { type: "Object" },
  place: { type: "GeoPoint" },
};
const VALUES: Partial<Record<FieldType, unknown>> = {
  String: " two\nlines, and \"quotes\" ",
  Number: -1.5,
  Boolean: false,
  Date: { __type: "Date", iso: "2026-02-03T04:05:06.789Z" },
  Pointer: { __type: "Pointer", className: "Supplier", objectId: "s1" },
  File: { __type: "File", name: "a.png" },
  GeoPoint: { __type: "GeoPoint", latitude: 40.5, longitude: -3.25 },
  Polygon: { __type: "Polygon", coordinates: [[0, 0], [0, 1], [1, 1]] },
  Bytes: { __type: "Bytes", base64: "aG9sYQ==" },
  Array: [1, "a", { b: null }],
  Object: { a: { b: [1] } },
};

describe("values", () => {
  it.each(Object.entries(VALUES))("%s goes to text and back", (type, value) => {
    expect(typeOf(value)).toBe(type);
    expect(fromText(type as FieldType, toText(value), "Supplier")).toEqual(value);
  });
  it.each([
    ["Number", "abc"],
    ["Number", "Infinity"],
    ["Boolean", "maybe"],
    ["Date", "yesterday"],
    ["GeoPoint", "91, 0"],
    ["GeoPoint", "1,"],
    ["Polygon", "(0, 0) (1, 1)"],
    ["Bytes", "a"],
    ["Array", "{}"],
    ["Object", "[]"],
    ["Object", "{"],
  ] as const)("%s refuses %s", (type, text) => {
    expect(() => fromText(type, text)).toThrow(InvalidValue);
  });
  it("reads empty text as no value, except in a String", () => {
    expect(fromText("Number", " ")).toBeNull();
    expect(fromText("String", "")).toBe("");
  });
});

describe("filters", () => {
  const where = (...filters: Filter[]) => toWhere(filters, FIELDS);
  it("writes each type as Parse does", () => {
    expect(where({ field: "supplier", constraint: "eq", compareTo: "s1" })).toEqual({
      supplier: { __type: "Pointer", className: "Supplier", objectId: "s1" },
    });
    expect(where({ field: "when", constraint: "after", compareTo: "2026-01-01T00:00:00.000Z" })).toEqual({
      when: { $gt: { __type: "Date", iso: "2026-01-01T00:00:00.000Z" } },
    });
    expect(where({ field: "specs", constraint: "keyGt", compareTo: { key: "size.w", value: "5" } })).toEqual({
      "specs.size.w": { $gt: 5 },
    });
    expect(where({ field: "name", constraint: "containedIn", compareTo: "a, b," })).toEqual({ name: { $in: ["a", "b"] } });
  });
  it("escapes what someone types so that it is not a pattern", () => {
    expect(where({ field: "name", constraint: "starts", compareTo: "a.b(" })).toEqual({ name: { $regex: "^a\\.b\\(" } });
  });
  it("keeps two conditions on the same field", () => {
    const more: Filter = { field: "price", constraint: "gt", compareTo: 1 };
    const less: Filter = { field: "price", constraint: "lt", compareTo: 9 };
    expect(where(more, less)).toEqual({ $and: [{ price: { $gt: 1 } }, { price: { $lt: 9 } }] });
    expect(toWhere([more, less], FIELDS, "any")).toEqual({ $or: [{ price: { $gt: 1 } }, { price: { $lt: 9 } }] });
    expect(where(more, { field: "name", constraint: "exists" })).toEqual({ price: { $gt: 1 }, name: { $exists: true } });
  });
  it("leaves out what is unfinished or about a field that is gone", () => {
    expect(where({ field: "price", constraint: "gt" }, { field: "gone", constraint: "exists" })).toEqual({});
  });
  it("reads only well-formed filters from a link", () => {
    expect(readFilters('[{"field":"a","constraint":"eq","compareTo":1},{"field":"a","constraint":"$where"},3]')).toEqual([
      { field: "a", constraint: "eq", compareTo: 1 },
    ]);
    expect(readFilters("{")).toEqual([]);
  });
  it("makes a filter from a cell", () => {
    const row = { objectId: "1", supplier: VALUES.Pointer } as ParseObject;
    expect(filterFromCell("supplier", FIELDS.supplier!, row)).toEqual({ field: "supplier", constraint: "eq", compareTo: "s1" });
    expect(filterFromCell("price", FIELDS.price!, row)).toEqual({ field: "price", constraint: "dne" });
    expect(filterFromCell("specs", FIELDS.specs!, { objectId: "1", specs: {} })).toBeNull();
  });
});

describe("permissions", () => {
  it("reads both spellings of an ACL and writes Parse's", () => {
    const rows = aclRows({ "*": { r: true }, "role:Admin": { read: true, write: true } });
    expect(rows[0]).toEqual({ who: "*", read: true, write: false });
    expect(toAcl([...rows, { who: "u1", read: false, write: false }])).toEqual({
      "*": { read: true },
      "role:Admin": { read: true, write: true },
    });
  });
  it("shows an operation without a rule as open, and writes closed ones as empty", () => {
    const rows = clpRows({ find: { "role:Admin": true }, get: {} });
    const everyone = rows.find((r) => r.who === "*")!;
    expect(everyone.allow.has("find")).toBe(false);
    expect(everyone.allow.has("create")).toBe(true);
    const clp = toClp(rows, { "*": ["email"] });
    expect(clp.find).toEqual({ "role:Admin": true });
    expect(clp.get).toEqual({});
    expect(clp.create).toEqual({ "*": true });
    expect(clp.protectedFields).toEqual({ "*": ["email"] });
  });
});

describe("CSV and JSON", () => {
  it("round-trips a row of every kind", () => {
    const row = {
      objectId: "p1",
      name: 'a "b", c\nd',
      price: 2.5,
      sold: true,
      when: VALUES.Date,
      supplier: VALUES.Pointer,
      sizes: ["S"],
      specs: { a: 1 },
      place: VALUES.GeoPoint,
    } as ParseObject;
    const names = Object.keys(row);
    const plan = planCsv(toCsv([row], names), FIELDS);
    const { objectId, ...data } = row;
    expect(plan).toEqual({ rows: [{ objectId, data }], problems: [], unknown: [] });
  });
  it("does not let a spreadsheet run a cell, and gives the text back", () => {
    const text = toCsv([{ objectId: "1", name: "=1+1", price: -5 }], ["name", "price"]);
    expect(text).toBe("name,price\r\n'=1+1,-5\r\n");
    expect(planCsv(text, FIELDS).rows[0]!.data).toEqual({ name: "=1+1", price: -5 });
  });
  it("guards what ends up in the cell, whatever its type", () => {
    const row = {
      objectId: "1",
      photo: { __type: "File", name: "=cmd.png" },
      owner: { __type: "Pointer", className: "_User", objectId: "@x" },
      note: "\n=1+1",
    } as never;
    const cells = parseCsv(toCsv([row], ["photo", "owner", "note"]))[1]!;
    expect(cells).toEqual(["'=cmd.png", expect.stringMatching(/^'@x|^_User/), "'\n=1+1"]);
  });
  it("reads semicolons, the byte order mark and a last line without an end", () => {
    expect(parseCsv('\uFEFFa;b\r\n1;"x;y"')).toEqual([["a", "b"], ["1", "x;y"]]);
  });
  it("says which cells do not fit and which columns are not fields", () => {
    const plan = planCsv("name,price,colour\nx,cheap,red\n", FIELDS);
    expect(plan.problems).toEqual([{ row: 1, field: "price", reason: "number" }]);
    expect(plan.unknown).toEqual(["colour"]);
  });
  it("reads Parse's JSON export with its ids and dates apart", () => {
    const plan = planJson('{"results":[{"objectId":"1","createdAt":"2026-01-01T00:00:00Z","name":"x"}]}', FIELDS);
    expect(plan.rows).toEqual([{ objectId: "1", dates: { createdAt: "2026-01-01T00:00:00Z" }, data: { name: "x" } }]);
    expect(() => planJson('{"a":1}', FIELDS)).toThrow(InvalidValue);
  });
});
