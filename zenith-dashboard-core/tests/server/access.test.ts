import { assert, assertEquals } from "@std/assert";
import { refusal } from "../../server/access.ts";

const GUARD = new URL("../../../zenith-backend/src/traits/rest/crud.guard.ts", import.meta.url);

Deno.test("access: every class the engine reserves is closed here, as a class and named by an aggregate", async () => {
  // Read as text: the engine does not export the list, and the panel does not depend on its code.
  const source = await Deno.readTextFile(GUARD);
  const list = source.match(/const RESERVED_CLASSES = new Map\(\[([\s\S]*?)\n\]\);/)?.[1] ?? "";
  const names = [...list.matchAll(/"(_\w+)"/g)].map((m) => m[1]);
  assert(names.length > 10 && names.includes("_SCHEMA"), `the engine's list was not found: ${names}`);
  const why = "This class belongs to Zenith and is not available from the dashboard.";
  for (const name of names) {
    const asked = (path: string[], query?: Record<string, string>) =>
      refusal({
        method: "GET",
        path,
        query: new URLSearchParams(query),
        readOnly: false,
        preventSchemaEdits: false,
        preventDataExport: false,
      });
    assertEquals(asked(["classes", name]), why, name);
    assertEquals(asked(["aggregate", name]), why, name);
    const pipeline = JSON.stringify([{ $lookup: { from: name, as: "x" } }]);
    assertEquals(asked(["aggregate", "Order"], { pipeline }), why, `${name} in $lookup`);
  }
});
