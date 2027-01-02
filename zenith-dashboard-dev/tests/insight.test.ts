import { createStore } from "jotai";
import { beforeEach, expect, it } from "vitest";
import { counterOf, groupable, inBatches, pipelineOf, readForm, readScripts, type SavedView, scriptsFor, startOf, viewsAtom } from "../src/state";
import { isAllowed } from "../src/ui/media-hosts";
import { linkOf } from "../src/ui/RichValue";

beforeEach(() => localStorage.clear());

it("reads the scripts of a Parse Dashboard configuration, with classes in either form", () => {
  const fits = { title: "Refund", classes: ["Order", { name: "Payment" }], cloudCodeFunction: "refund" };
  expect(readScripts([fits, null, { title: "no function", classes: ["Order"] }, { ...fits, classes: "Order" }])).toEqual([
    { ...fits, classes: [{ name: "Order" }, { name: "Payment" }], executionBatchSize: 1 },
  ]);
});

it("offers a script of some fields only on them, with the rule for the value", () => {
  const recent = "value => value > new Date('2025')";
  const [byField, byRow] = readScripts([
    { title: "A", cloudCodeFunction: "a", classes: [{ name: "Order", fields: ["status", { name: "createdAt", validator: recent }] }], executionBatchSize: 500 },
    { title: "B", cloudCodeFunction: "b", classes: ["Order"] },
  ]);
  const all = [byField!, byRow!];
  expect(scriptsFor(all, "Order", "createdAt")).toEqual([{ script: byField, validator: recent }, { script: byRow }]);
  expect(scriptsFor(all, "Order", "status").map((s) => s.script.title)).toEqual(["A", "B"]);
  expect(scriptsFor(all, "Order", "total").map((s) => s.script.title)).toEqual(["B"]);
  // A selection is about whole rows.
  expect(scriptsFor(all, "Order").map((s) => s.script.title)).toEqual(["B"]);
  expect(byField!.executionBatchSize).toBe(50);
});

it("reads the form a script answers with, and what it starts with", () => {
  expect(readForm({ form: { elements: [] } })).toBeUndefined();
  const { form, payload } = readForm({ __type: "ScriptResponse", payload: 7, form: { elements: [{ element: "dropDown", items: [{ title: "A", value: 1 }] }, null, { element: "toggle", default: true }, { element: "textInput" }] } })!;
  expect([payload, ...form.elements.map(startOf)]).toEqual([7, 1, true, ""]);
});

it("runs so many rows at a time, and goes on after one that fails", async () => {
  let now = 0, most = 0;
  const results = await inBatches([1, 2, 3, 4, 5], 2, async (n) => {
    most = Math.max(most, ++now);
    await Promise.resolve();
    now--;
    if (n === 2) throw new Error("no");
    return n;
  });
  expect(most).toBe(2);
  expect(results.map((r) => r.status === "fulfilled" ? r.value : "failed")).toEqual([1, "failed", 3, 4, 5]);
});

it("links only to the web or inside the app, and shows media only from the hosts allowed", () => {
  const app = "/dashboard/apps/Shop";
  expect(linkOf({ url: "https://example.com/a" }, app)).toBe("https://example.com/a");
  expect(linkOf({ url: "browser/Order", isRelativeUrl: true, urlQuery: 'filters=[{"field":"a"}]' }, app)).toBe(`${app}/browser/Order?filters=%5B%7B%22field%22%3A%22a%22%7D%5D`);
  for (const url of ["javascript:alert(1)", "//evil.example", "data:text/html,x", 3]) expect(linkOf({ url }, app)).toBeNull();
  expect(linkOf({ url: "../../../api/logout", isRelativeUrl: true }, app)).toBeNull();
  const hosts = ["cdn.example.com", "*.images.example"];
  expect(isAllowed("https://cdn.example.com/a.png", hosts)).toBe(true);
  expect(isAllowed("https://a.images.example/a.png", hosts)).toBe(true);
  for (const url of ["http://cdn.example.com/a.png", "https://cdn.example.com.evil.example/a.png", "https://images.example/a.png"]) expect(isAllowed(url, hosts)).toBe(false);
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
  // The counter of a view does not stop at the groups it shows.
  expect(counterOf({ kind: "group", by: "status", measure: "count" })).toEqual([{ $group: { _id: "$status", value: { $sum: 1 } } }, { $count: "n" }]);
  expect(counterOf({ kind: "pipeline", pipeline })).toEqual([...pipeline, { $count: "n" }]);
  expect([groupable({ type: "String" }), groupable({ type: "Pointer", targetClass: "A" }), groupable({ type: "Object" })]).toEqual([true, true, false]);
});

it("keeps the views in this browser, and ignores what it cannot read", () => {
  const view: SavedView = {
    id: "v1",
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
