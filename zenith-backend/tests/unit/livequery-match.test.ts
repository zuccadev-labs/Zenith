import { assert, assertEquals, assertThrows } from "@std/assert";
import { liveQueryWhere, matchesWhere } from "../../src/traits/realtime/match.ts";
import { ZenithError } from "../../src/core/errors.ts";

const obj = {
  objectId: "o1",
  title: "Hola Mundo",
  n: 5,
  tags: ["a", "b"],
  owner: { __type: "Pointer", className: "_User", objectId: "u1" },
  when: "2026-11-30T10:00:00.000Z",
  meta: { level: 3 },
};

Deno.test("livequery match: equality, arrays, pointers, dotted paths", () => {
  assert(matchesWhere(obj, {}));
  assert(matchesWhere(obj, { n: 5 }));
  assert(!matchesWhere(obj, { n: 6 }));
  assert(matchesWhere(obj, { tags: "a" }), "a scalar matches an array that contains it");
  assert(matchesWhere(obj, { owner: { __type: "Pointer", className: "_User", objectId: "u1" } }));
  assert(!matchesWhere(obj, { owner: { __type: "Pointer", className: "_User", objectId: "u2" } }));
  assert(matchesWhere(obj, { "meta.level": 3 }));
  assert(matchesWhere(obj, { missing: null }), "a missing field equals null");
});

Deno.test("livequery match: comparison and set operators", () => {
  assert(matchesWhere(obj, { n: { $gt: 4, $lte: 5 } }));
  assert(!matchesWhere(obj, { n: { $lt: 5 } }));
  assert(matchesWhere(obj, { n: { $ne: 4 } }));
  assert(matchesWhere(obj, { n: { $in: [1, 5] } }));
  assert(!matchesWhere(obj, { n: { $nin: [5] } }));
  assert(matchesWhere(obj, { tags: { $all: ["b", "a"] } }));
  assert(!matchesWhere(obj, { tags: { $all: ["c"] } }));
  assert(matchesWhere(obj, { title: { $exists: true }, gone: { $exists: false } }));
  assert(matchesWhere(obj, { when: { $gt: { __type: "Date", iso: "2026-11-29T00:00:00.000Z" } } }));
  assert(
    !matchesWhere(obj, { when: { $lt: { __type: "Date", iso: "2026-11-29T00:00:00.000Z" } } }),
  );
});

Deno.test("livequery match: $regex and logic", () => {
  assert(matchesWhere(obj, { title: { $regex: "^hola", $options: "i" } }));
  assert(!matchesWhere(obj, { title: { $regex: "^hola" } }));
  assert(matchesWhere(obj, { $or: [{ n: 1 }, { n: 5 }] }));
  assert(!matchesWhere(obj, { $and: [{ n: 5 }, { title: "x" }] }));
  assert(matchesWhere(obj, { $nor: [{ n: 1 }] }));
  assert(!matchesWhere(obj, { n: { $unknown: 1 } }), "an unknown operator never matches");
});

Deno.test("livequery match: geo operators are refused at subscribe time", () => {
  const e = assertThrows(
    () => liveQueryWhere({ loc: { $nearSphere: { latitude: 1, longitude: 2 } } }),
    ZenithError,
  );
  assertEquals(e.code, 102);
  assertEquals(liveQueryWhere({ n: 1 }), { n: 1 });
});
