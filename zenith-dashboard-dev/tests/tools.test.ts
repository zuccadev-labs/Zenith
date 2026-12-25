import { beforeEach, expect, it } from "vitest";
import { publicOperations, readHistory, remember, review } from "../src/state";
import { readObject, splitPath } from "../src/screens/tools/format";
import { tools } from "../src/i18n/tools";

beforeEach(() => localStorage.clear());

it("reads what a class leaves open to everybody", () => {
  expect(publicOperations(undefined)).toContain("delete");
  expect(publicOperations({ find: { "*": true }, create: { requiresAuthentication: true } } as never)).toEqual(["find"]);
  expect(publicOperations({ find: {}, get: { "role:Admin": true } } as never)).toEqual([]);
});

it("reports the open classes of the app, worst first, and not the engine's own", () => {
  const found = review([
    { className: "Post", fields: {}, classLevelPermissions: { find: { "*": true }, get: {}, create: {} } as never },
    { className: "Order", fields: {}, classLevelPermissions: { create: { "*": true }, addField: { "*": true } } as never },
    { className: "_User", fields: {} },
    { className: "Lead", fields: {}, definedBy: "trait:crm" },
  ], { masterKeyOverHttp: true, production: true });
  expect(found.map((f) => [f.level, f.id, f.className])).toEqual([
    ["high", "masterOverHttp", undefined],
    ["high", "openWrite", "Order"],
    ["medium", "openFields", "Order"],
    ["low", "openRead", "Post"],
  ]);
  for (const f of found) expect(tools.translate("es")(`finding_${f.id}Fix`)).not.toBe("");
});

it("keeps the values a parameter had, newest first and up to the limit", () => {
  for (const [i, value] of ["a", "b", "c"].entries()) remember("shop", "welcome", value, 2, new Date(i * 1000));
  expect(readHistory("shop", "welcome").map((h) => h.value)).toEqual(["c", "b"]);
  expect(readHistory("other", "welcome")).toEqual([]);
  remember("shop", "off", 1, 0);
  expect(readHistory("shop", "off")).toEqual([]);
});

it("takes only paths of this app and only JSON objects", () => {
  expect(splitPath("classes/Post?limit=2&order=-createdAt")).toEqual({
    route: "/classes/Post",
    query: { limit: "2", order: "-createdAt" },
  });
  for (const bad of ["", "/", "https://example.com/x", "//example.com", "javascript:alert(1)"]) {
    expect(splitPath(bad)).toBeNull();
  }
  expect(readObject("")).toEqual({});
  expect(readObject('{"a":1}')).toEqual({ a: 1 });
  expect(readObject("[1]")).toBeUndefined();
  expect(readObject("{")).toBeUndefined();
});
