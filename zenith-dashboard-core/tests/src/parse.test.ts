import { describe, expect, it } from "vitest";
import { fieldFor, parseCsv, planCsv, planJson, toCsv } from "../../src/parse/csv";
import { type Filter, filterFromCell, readFilters, relatedClasses, toWhere, uniqueField } from "../../src/parse/filters";
import { readFormula } from "../../src/parse/formula";
import { drawGraph, readGraph } from "../../src/parse/graph";
import { aclRows, CLP_OPERATIONS, clpRows, SIGNED_IN, toAcl, toClp } from "../../src/parse/permissions";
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
  const CLASSES: Record<string, Record<string, Field>> = {
    Product: FIELDS,
    Supplier: { name: { type: "String" }, city: { type: "String" } },
    Review: { stars: { type: "Number" }, product: { type: "Pointer", targetClass: "Product" } },
    Alone: { name: { type: "String" } },
  };
  const fieldsOf = (name: string) => CLASSES[name];
  const where = (...filters: Filter[]) => toWhere(filters, "Product", fieldsOf);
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
    expect(toWhere([more, less], "Product", fieldsOf, "any")).toEqual({ $or: [{ price: { $gt: 1 } }, { price: { $lt: 9 } }] });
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
  it("filters through a class it points to, and through one that points to it", () => {
    expect(relatedClasses("Product", Object.keys(CLASSES), fieldsOf)).toEqual(["Supplier", "Review"]);
    const city: Filter = { class: "Supplier", field: "city", constraint: "eq", compareTo: "Vigo" };
    const many: Filter = { class: "Review", field: "stars", constraint: "gte", compareTo: 4 };
    const few: Filter = { class: "Review", field: "stars", constraint: "lt", compareTo: 5 };
    expect(where(city, { field: "price", constraint: "gt", compareTo: 1 })).toEqual({
      price: { $gt: 1 },
      supplier: { $inQuery: { className: "Supplier", where: { city: "Vigo" } } },
    });
    // Both conditions are about the same review.
    expect(where(many, few)).toEqual({
      objectId: {
        $select: {
          query: { className: "Review", where: { $and: [{ stars: { $gte: 4 } }, { stars: { $lt: 5 } }] } },
          key: "product.objectId",
        },
      },
    });
    expect(toWhere([many, city], "Product", fieldsOf, "any").$or).toHaveLength(2);
    expect(where({ class: "Alone", field: "name", constraint: "exists" })).toEqual({});
  });
  it("reads the operands of a Parse Dashboard configuration", () => {
    const [relative] = readFilters([{ field: "when", constraint: "after", compareTo: { __type: "RelativeDate", value: -3600 } }]);
    const at = Date.parse((where(relative!).when as { $gt: { iso: string } }).$gt.iso);
    expect(Math.abs(Date.now() - 3_600_000 - at)).toBeLessThan(5000);
    expect(where(...readFilters([
      { field: "when", constraint: "onOrBefore", compareTo: VALUES.Date },
      { field: "supplier", constraint: "eq", compareTo: VALUES.Pointer },
      { field: "specs", constraint: "keyGte", compareTo: '{"w":5,"code":"7"}' },
      { field: "name", constraint: "matches", compareTo: "^a", modifiers: "i" },
      { field: "price", constraint: "containedIn", compareTo: [1, 2] },
    ]))).toEqual({
      when: { $lte: VALUES.Date },
      supplier: VALUES.Pointer,
      "specs.w": { $gte: 5 },
      "specs.code": { $gte: "7" },
      name: { $regex: "^a", $options: "i" },
      price: { $in: [1, 2] },
    });
  });
  it("lists the different values of a field", () => {
    const unique: Filter = { field: "name", constraint: "unique" };
    expect(uniqueField([unique], "Product")).toBe("name");
    expect(where(unique, { field: "price", constraint: "exists" })).toEqual({ price: { $exists: true } });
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
  const open = Object.fromEntries(CLP_OPERATIONS.map((op) => [op, { "*": true }]));
  const mayDo = (rows: ReturnType<typeof clpRows>, who: string) => [...rows.find((r) => r.who === who)!.allow];
  it("shows an operation without a rule as Zenith applies it: reads open, writes for who signed in", () => {
    const rows = clpRows({ find: { "role:Admin": true }, get: {} });
    expect(mayDo(rows, "*")).toEqual(["count"]);
    expect(mayDo(rows, SIGNED_IN)).toEqual(["create", "update", "delete", "addField"]);
    expect(clpRows(open)).toEqual(clpRows(undefined));
    // Somebody chose this one: its writes are open to anybody.
    expect(mayDo(clpRows({ ...open, find: {} }), "*")).toContain("create");
  });
  it("sends only the operations that changed, closed ones as empty", () => {
    const before = clpRows(open);
    // Closing the searches of a class with the default permissions must not say anything about its writes.
    const closed = before.map((r) => ({ who: r.who, allow: new Set([...r.allow].filter((op) => op !== "find")) }));
    expect(toClp(closed, {}, before)).toEqual({ find: {}, protectedFields: {} });
    expect(toClp(before, { "*": ["email"] }, before)).toEqual({ protectedFields: { "*": ["email"] } });
    const opened = before.map((r) => r.who === "*" ? { ...r, allow: new Set([...r.allow, "create" as const]) } : r);
    expect(toClp(opened, {}, before).create).toEqual({ "*": true, [SIGNED_IN]: true });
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
    expect(plan).toEqual({ rows: [{ objectId, data }], problems: [], unknown: [], creatable: {} });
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
    expect(plan.creatable).toEqual({ colour: { type: "String" } });
  });
  it.each([
    ["units", ["1", "-2.5", ""], true, { type: "Number" }],
    ["code", ["007", "12"], true, { type: "String" }],
    ["account", ["12345678901234567890"], true, { type: "String" }],
    ["sold", ["true", "FALSE"], true, { type: "Boolean" }],
    ["at", ["2026-01-02", "2026-01-02T10:00:00Z"], true, { type: "Date" }],
    ["at", ["2026-99-99"], true, { type: "String" }],
    ["mixed", ["1", "x"], true, { type: "String" }],
    ["mixed", [1, "x"], false, undefined],
    ["empty", ["", null], true, undefined],
    ["not a name", ["x"], true, undefined],
    ["owner", [{ __type: "Pointer", className: "A", objectId: "1" }], false, { type: "Pointer", targetClass: "A" }],
    ["owner", [{ __type: "Pointer", className: "A", objectId: "1" }, { __type: "Pointer", className: "B", objectId: "1" }], false, undefined],
    ["tags", [["a"]], false, { type: "Array" }],
  ])("creates a field for the column %s with %j", (name, values, text, field) => {
    expect(fieldFor(name, values, text)).toEqual(field);
  });
  it("reads Parse's JSON export with its ids and dates apart", () => {
    const plan = planJson('{"results":[{"objectId":"1","createdAt":"2026-01-01T00:00:00Z","name":"x"}]}', FIELDS);
    expect(plan.rows).toEqual([{ objectId: "1", dates: { createdAt: "2026-01-01T00:00:00Z" }, data: { name: "x" } }]);
    expect(() => planJson('{"a":1}', FIELDS)).toThrow(InvalidValue);
  });
});

describe("formulas", () => {
  const of = (text: string, values: Record<string, number> = {}) => readFormula(text).value((n) => values[n] ?? 0);
  it.each([
    ["price * quantity", 6],
    ["round(price / quantity * 100, 2)", 66.67],
    ["price > 1 ? price : 0", 2],
    ["-price ^ 2", -4],
    ["2 ^ 3 ^ 2", 512],
    ["(1 + 2) * 3 % 4", 1],
    ["1 + 2 * 3 == 7 and not 0", 1],
    ["max(price, $quantity, 1)", 3],
    ["$round + round(1.6)", 11],
    ["price / 0", null],
    ["specs.size * 2", 14],
  ])("%s", (text, result) => {
    expect(of(text, { price: 2, quantity: 3, round: 9, "specs.size": 7 })).toBe(result);
  });
  it.each(["", "1 +", "price price", "alert(1)", "constructor(1)", "a = 1", "[1]", "(1", "1..toString()", "`x`"])("refuses %s", (text) => {
    expect(() => readFormula(text)).toThrow(SyntaxError);
  });
});

describe("graphs", () => {
  const rows = [
    { objectId: "1", color: "red", price: 10, cost: 4, day: "a" },
    { objectId: "2", color: "red", price: 20, cost: 16, day: "b" },
    { objectId: "3", color: "blue", price: 30, cost: 0, day: "a", supplier: VALUES.Pointer },
  ];
  const graph = (g: Record<string, unknown>) => readGraph({ id: "g", ...g })!;
  it("adds up series and groups", () => {
    const { data, series } = drawGraph(rows, graph({ chartType: "bar", xColumn: "day", series: [{ fields: ["price"], aggregationType: "sum" }], groupByColumn: "color" }));
    expect(series.map((s) => s.label)).toEqual(["price (red)", "price (blue)"]);
    expect(data).toEqual([{ x: "a", s0: 10, s1: 30 }, { x: "b", s0: 20, s1: 0 }]);
  });
  it("works out calculated values, each with the ones before it", () => {
    const { data } = drawGraph(rows, graph({
      chartType: "pie",
      calculatedValues: [
        { name: "profit", operator: "formula", formula: "price - cost" },
        { name: "double", operator: "formula", formula: "profit * 2" },
        { name: "margin", operator: "percent", fields: ["cost", "price"] },
        { name: "mean", operator: "average", fields: ["price"] },
        { name: "gap", operator: "difference", fields: ["price", "cost"] },
        { name: "broken", operator: "formula", formula: "price +" },
      ],
    }));
    // A percentage is of the sums, not the mean of each row's; a formula is the mean of the rows, as in Parse Dashboard.
    expect(Object.fromEntries(data.map((d) => [d.label, Math.round(d.value as number * 100) / 100]))).toEqual({
      profit: 13.33,
      double: 26.67,
      margin: 33.33,
      mean: 20,
      gap: 40,
    });
  });
  it("counts what is not a number, and orders the axis by number", () => {
    const { data } = drawGraph([{ n: 10, a: "x" }, { n: 9, a: "y" }, { n: 9 }], graph({ chartType: "line", xColumn: "n", series: [{ fields: ["a"] }] }));
    expect(data).toEqual([{ x: "9", s0: 1 }, { x: "10", s0: 1 }]);
  });
  it("draws points, and nothing from what is not a graph", () => {
    expect(drawGraph(rows, graph({ chartType: "scatter", xColumn: "price", yColumn: "cost" })).data[0]).toEqual({ x: 10, y: 4, name: "1" });
    expect(readGraph({ id: "x", chartType: "cube" })).toBeUndefined();
  });
});
