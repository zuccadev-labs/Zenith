import { createStore } from "jotai";
import { beforeEach, expect, it } from "vitest";
import { groupable, pipelineOf, readScripts, type SavedView, viewsAtom } from "../src/state";

beforeEach(() => localStorage.clear());

it("reads the scripts of a Parse Dashboard configuration, with classes in either form", () => {
  const fits = { title: "Refund", classes: ["Order", { name: "Payment" }], cloudCodeFunction: "refund" };
  expect(readScripts([fits, null, { title: "no function", classes: ["Order"] }, { ...fits, classes: "Order" }])).toEqual([
    { ...fits, classes: ["Order", "Payment"] },
  ]);
});

it("asks the database for the groups of a view, by date in order and the rest by size", () => {
  expect(pipelineOf({ kind: "group", by: "createdAt", bucket: "month", measure: "count" })).toEqual([
    { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } }, value: { $sum: 1 } } },
    { $sort: { _id: 1 } },
    { $limit: 500 },
  ]);
  expect(pipelineOf({ kind: "group", by: "status", measure: "avg", field: "total" }).slice(0, 2)).toEqual([
    { $group: { _id: "$status", value: { $avg: "$total" } } },
    { $sort: { value: -1, _id: 1 } },
  ]);
  const pipeline = [{ $match: { paid: true } }];
  expect(pipelineOf({ kind: "pipeline", pipeline })).toBe(pipeline);
  expect([groupable({ type: "String" }), groupable({ type: "Pointer", targetClass: "A" })]).toEqual([true, false]);
});

it("keeps the views in this browser, and ignores what it cannot read", () => {
  const view: SavedView = {
    name: "By status",
    className: "Order",
    show: "bars",
    source: { kind: "group", by: "status", measure: "count" },
  };
  createStore().set(viewsAtom, (now) => [...now, view]);
  expect(createStore().get(viewsAtom)).toEqual([view]);
  for (const key of Object.keys(localStorage)) localStorage.setItem(key, '[{"name":1}]');
  expect(createStore().get(viewsAtom)).toEqual([]);
});
