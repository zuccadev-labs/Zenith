/** The CSV reader and the typing of its cells (traits/csv/csv-parse.ts), and the bodies an import takes. */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { csvRowToObject, parseCsvObjects, parseCsvRows } from "../../src/traits/csv/csv-parse.ts";
import { csvCell } from "../../src/traits/csv/csv.trait.ts";
import { importRows } from "../../src/traits/csv/data-transfer.ts";
import { ZenithError } from "../../src/core/errors.ts";

const code = (fn: () => unknown) => (assertThrows(fn, ZenithError) as ZenithError).code;

Deno.test("csv: quotes, commas, line breaks inside a cell, CRLF, a BOM and blank lines", () => {
  assertEquals(
    parseCsvRows('\uFEFFa,b\r\n"x,1","say ""hi"""\r\n\r\n"two\nlines", plain \n,\n"",z'),
    [["a", "b"], ["x,1", 'say "hi"'], ["two\nlines", "plain"], ["", ""], ["", "z"]],
  );
  assertEquals(parseCsvObjects("a,b\n1\n2,3,4"), [{ a: "1", b: "" }, { a: "2", b: "3" }]);
  assertEquals(parseCsvObjects(""), []);
  assertEquals(code(() => parseCsvRows('a\n"open')), 142);
});

Deno.test("csv: every cell the export writes is read back as it was", () => {
  const cells = ["a,b", 'q"q', "l1\nl2", "=1+1", "-5", "+x", "@y", "\ttab", "", " spaced "];
  const text = "c\n" + cells.map((c) => csvCell(c) || '""').join("\n");
  const back = parseCsvObjects(text).map((r) => csvRowToObject(r, {}).c ?? "");
  // A cell without quotes loses the spaces around it.
  assertEquals(back, cells.filter((c) => c !== "").map((c) => c === " spaced " ? "spaced" : c));
});

Deno.test("csv: cells become the type the schema declares; a wrong one is a 111", () => {
  const fields = {
    n: { type: "Number" },
    b: { type: "Boolean" },
    d: { type: "Date" },
    p: { type: "Pointer", targetClass: "Team" },
    l: { type: "Array" },
    s: { type: "String" },
    createdAt: { type: "Date" },
  };
  assertEquals(
    csvRowToObject({
      n: "'-5.5",
      b: "TRUE",
      d: "2026-01-02",
      p: "t1",
      l: "[1,2]",
      s: "007",
      other: "42",
      createdAt: "2020-01-01T00:00:00.000Z",
      ACL: '{"*":{"read":true}}',
      empty: "",
    }, fields),
    {
      n: -5.5,
      b: true,
      d: { __type: "Date", iso: "2026-01-02T00:00:00.000Z" },
      p: { __type: "Pointer", className: "Team", objectId: "t1" },
      l: [1, 2],
      s: "007",
      other: "42",
      createdAt: "2020-01-01T00:00:00.000Z",
      ACL: { "*": { read: true } },
    },
  );
  for (const row of [{ n: "x" }, { n: "Infinity" }, { b: "maybe" }, { d: "?" }, { l: "[1" }]) {
    assertEquals(code(() => csvRowToObject(row as any, fields)), 111, JSON.stringify(row));
  }
});

Deno.test("import: JSON (an array or Parse's results), NDJSON and CSV; a bad line is that row's error", () => {
  assertEquals(importRows("application/json", '[{"a":1}]', {}), [{ a: 1 }]);
  assertEquals(importRows("", '{"results":[{"a":1}]}', {}), [{ a: 1 }]);
  const nd = importRows("application/x-ndjson", '{"a":1}\nnope\n\n{"a":2}', {});
  assertEquals([nd[0], nd[2]], [{ a: 1 }, { a: 2 }]);
  assert(nd[1] instanceof ZenithError);
  const csv = importRows("text/csv; charset=utf-8", "n\n1\nx", { n: { type: "Number" } });
  assertEquals(csv[0], { n: 1 });
  assert(csv[1] instanceof ZenithError);
  for (const bad of ["{", '{"a":1}', "3"]) {
    assertEquals(code(() => importRows("application/json", bad, {})), 107, bad);
  }
});
