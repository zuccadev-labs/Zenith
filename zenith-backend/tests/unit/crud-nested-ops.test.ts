/**
 * Operations of a write (crud.guard.ts): paths into an Object field go to the database as they are, while hooks and
 * checks see the whole field; `SetOnInsert` counts only for the object the write creates.
 */
import { assertEquals, assertThrows } from "@std/assert";
import { applyOps, clientFields, opsOnCreate } from "../../src/traits/rest/crud.guard.ts";

Deno.test("applyOps: a path keeps its operation for the database, and the field whole for the hooks", () => {
  const existing = { objectId: "o1", stats: { games: 2, tags: ["a"], old: 1 }, name: "x" };
  const before = structuredClone(existing);
  const data = clientFields(
    {
      "stats.games": { __op: "Increment", amount: 3 },
      "stats.tags": { __op: "AddUnique", objects: ["a", "b"] },
      "stats.old": { __op: "Delete" },
      "stats.best.score": 9,
      "fresh.at": 1,
    },
    undefined,
    true,
  );
  const { store, result } = applyOps(existing, data);
  assertEquals(store, data);
  assertEquals(result, {
    stats: { games: 5, tags: ["a", "b"], best: { score: 9 } },
    fresh: { at: 1 },
  });
  assertEquals(existing, before, "the object read is not touched");
  assertThrows(() => clientFields({ "stats.games": 1 }), Error, "Invalid field name");
});

Deno.test("SetOnInsert: the value on create, nothing on an object that exists", () => {
  const data = { code: { __op: "SetOnInsert", amount: "first" }, n: 1 };
  assertEquals(opsOnCreate(data), { code: "first", n: 1 });
  assertEquals(applyOps({ objectId: "o1", code: "kept" }, data), {
    store: { n: 1 },
    result: { n: 1 },
  });
});
