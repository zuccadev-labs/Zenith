import { describe, expect, it } from "vitest";
import { arrange, countAll, groupClasses, readPlace, readValue, readView, type View, writeValue, writeView } from "../src/state";
import { readOptions } from "../src/screens/zenith/DataDialogs";
import { reorder } from "../src/screens/browser/Grid";
import { collect } from "../src/screens/browser/export";
import { labelField } from "../src/screens/browser/editors/label-field";
import type { ParseObject, Schema } from "@core/parse/types";

const schema: Schema = {
  className: "Product",
  fields: {
    objectId: { type: "String" },
    createdAt: { type: "Date" },
    updatedAt: { type: "Date" },
    ACL: { type: "ACL" },
    code: { type: "String" },
    name: { type: "String" },
    price: { type: "Number" },
  },
};

describe("the address", () => {
  it("round-trips a view", () => {
    const view: View = {
      filters: [{ field: "name", constraint: "eq", compareTo: "a&b" }],
      match: "any",
      order: "price",
      page: 3,
      size: 50,
      relation: { className: "Order", objectId: "o1", key: "lines" },
    };
    expect(readView(writeView(view))).toEqual(view);
  });
  it("falls back to the defaults for what it does not understand", () => {
    expect(readView("?order=a;b&page=-2&size=7&rel=A&filters=x")).toEqual({
      filters: [],
      match: "all",
      order: "-createdAt",
      page: 1,
      size: 100,
      relation: undefined,
    });
    expect(writeView(readView(""))).toBe("");
  });
  it("reads the place", () => {
    expect(readPlace("/apps/my%20app/browser/Product")).toEqual({ slug: "my app", section: "browser", name: "Product" });
    expect(readPlace("/apps/%E0%A4%A")).toEqual({ slug: undefined, section: undefined, name: undefined });
    expect(readPlace("/other")).toEqual({});
  });
});

describe("columns", () => {
  it("puts the class's own fields in the middle", () => {
    expect(arrange(schema).map((c) => c.name)).toEqual(["objectId", "code", "name", "price", "createdAt", "updatedAt", "ACL"]);
  });
  it("respects what was chosen, forgets fields that are gone and adds the new ones", () => {
    const columns = arrange(schema, [{ name: "price", visible: true, width: 90 }, { name: "gone" }, { name: "code", visible: false }]);
    expect(columns.slice(0, 3)).toEqual([
      { name: "price", visible: true, width: 90 },
      { name: "code", visible: false },
      { name: "objectId", visible: true },
    ]);
    expect(columns).toHaveLength(7);
  });
  it("keeps a hidden column next to its neighbour when others move", () => {
    const [a, b, c] = ["a", "b", "c"].map((name) => ({ name, visible: name !== "b" }));
    expect(reorder([a!, b!, c!], ["c", "a"]).map((x) => x.name)).toEqual(["c", "a", "b"]);
  });
});

it("separates the classes of the pieces from the app's", () => {
  const of = (className: string, definedBy?: string) => ({ className, definedBy, fields: {} });
  expect(groupClasses([of("Lead", "trait:ZenithCRM"), of("_User"), of("Product"), of("Cart", "cloud")])).toEqual({
    own: ["Cart", "Product"],
    system: ["_User"],
    pieces: ["Lead"],
  });
});

it("counts four classes at a time and skips the ones it may not count", async () => {
  let now = 0;
  let most = 0;
  const count = async (name: string) => {
    most = Math.max(most, ++now);
    await new Promise((done) => setTimeout(done));
    now--;
    if (name === "c3") throw new Error("denied");
    return 1;
  };
  const counts = await countAll({ count }, Array.from({ length: 10 }, (_, i) => `c${i}`));
  expect(most).toBe(4);
  expect(counts.size).toBe(9);
  expect(counts.has("c3")).toBe(false);
});

it("writes one file out of several pages", async () => {
  const pages = async function* (): AsyncGenerator<ParseObject[]> {
    yield [{ objectId: "1", name: "a" }];
    yield [{ objectId: "2" }];
  };
  const csv = await collect(pages(), "csv", ["objectId", "name"], () => {});
  expect(csv).toEqual({ parts: ["\uFEFF", "objectId,name\r\n1,a\r\n", "2,\r\n"], rows: 2 });
  const json = await collect(pages(), "json", ["objectId", "name"], () => {});
  expect(JSON.parse(json.parts.join(""))).toEqual([{ objectId: "1", name: "a" }, { objectId: "2" }]);
});

it("knows an object by its name before any other text", () => {
  expect(labelField(schema)).toBe("name");
  expect(labelField({ className: "X", fields: { objectId: { type: "String" }, note: { type: "String" } } })).toBe("note");
});

it("reads a segment's value as what it is, and writes it so that it reads the same", () => {
  for (const [text, value] of [["5", 5], ["true", true], ["pro", "pro"], ['"5"', "5"], ["", ""]] as const) {
    expect(readValue(text)).toBe(value);
    expect(writeValue(value)).toBe(text);
  }
});

it("reads the options of a field, one a line, and keeps the colours they had", () => {
  expect(readOptions("open = Open = now\n\n done \n", [{ value: "done", label: "Done", color: "green" }])).toEqual([
    { value: "open", label: "Open = now" },
    { value: "done", label: "done", color: "green" },
  ]);
});
