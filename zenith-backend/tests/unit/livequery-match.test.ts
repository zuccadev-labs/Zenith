import { assert, assertEquals, assertThrows } from "@std/assert";
import { liveQueryWhere, matchesWhere, safeRegexSource } from "../../src/traits/realtime/match.ts";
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

Deno.test("livequery match: geo operators, as the database answers them", () => {
  const geo = (latitude: number, longitude: number) => ({
    __type: "GeoPoint",
    latitude,
    longitude,
  });
  const at = { loc: geo(40.41, -3.7) };
  const is = (o: Record<string, unknown>, where: Record<string, unknown>) =>
    matchesWhere(o, liveQueryWhere(where));
  assert(is(at, { loc: { $nearSphere: geo(40.4, -3.7), $maxDistanceInKilometers: 5 } }));
  assert(!is(at, { loc: { $nearSphere: geo(41.4, -3.7), $maxDistanceInKilometers: 5 } }));
  assert(!is({}, { loc: { $nearSphere: geo(40.4, -3.7) } }));
  assert(is(at, { loc: { $within: { $box: [geo(40, -4), geo(41, -3)] } } }));
  const triangle = [geo(40, -4), geo(42, -4), geo(40, -2)];
  assert(is(at, { loc: { $geoWithin: { $polygon: triangle } } }));
  assert(!is({ loc: geo(10, 10) }, { loc: { $geoWithin: { $polygon: triangle } } }));
  assert(!is(at, { loc: { $maxDistance: 1 } }), "a distance to nothing");

  const zone = {
    area: { __type: "Polygon", coordinates: [[40, 100], [40, 101], [60, 101], [60, 100]] },
  };
  assert(is(zone, { area: { $geoIntersects: { $point: geo(55, 100.5) } } }));
  assert(!is(zone, { area: { $geoIntersects: { $point: geo(39, 100.5) } } }));
  assert(!is({}, { area: { $geoIntersects: { $point: geo(39, 100.5) } } }));
});

Deno.test("livequery match: $containedBy, as the database answers it", () => {
  const has = (tags: unknown, more = {}) =>
    matchesWhere({ tags }, { tags: { $containedBy: ["a", "b"], ...more } });
  assertEquals([has(["a", "b"]), has(["a", "c"]), has([]), has(undefined)], [
    true,
    false,
    true,
    true,
  ]);
  assertEquals(has(undefined, { $exists: true }), false);
});

Deno.test("livequery match: $text and malformed values are refused at subscribe time", () => {
  const codeOf = (where: Record<string, unknown>) =>
    assertThrows(() => liveQueryWhere({ $and: [where] }), ZenithError).code;
  assertEquals(codeOf({ title: { $text: { $search: { $term: "x" } } } }), 102);
  assertEquals(codeOf({ loc: { $nearSphere: "here" } }), 102);
  assertEquals(codeOf({ tags: { $containedBy: "a" } }), 107);
  assertEquals(codeOf({ area: { $geoIntersects: { $point: [1, 2] } } }), 107);
  assertEquals(liveQueryWhere({ n: 1 }), { n: 1 });
});

Deno.test("livequery match - $regex: only literal text, optionally anchored, is accepted", () => {
  for (
    const ok of [
      "^ab",
      "ab$",
      "^ab$",
      "a\\.b",
      "\\Qa.b*c\\E",
      "^\\Qx\\E\\\\E\\Qy\\E$",
      "hello world",
    ]
  ) {
    assert(safeRegexSource(ok), ok);
    liveQueryWhere({ f: { $regex: ok } });
  }
  for (
    const bad of [
      "(a+)+$",
      "(a|aa)*",
      "a*a*a*a*a*b",
      "foo.*bar",
      "[a-z]+@x\\.com",
      "(ab)+",
      "a{2,5}",
      "\\d+",
      "(a)\\1",
      "x".repeat(257),
      "a$b",
    ]
  ) {
    assert(!safeRegexSource(bad), bad);
    assertThrows(() => liveQueryWhere({ f: { $regex: bad } }));
  }
  assertThrows(() => liveQueryWhere({ f: { $regex: "a", $options: "x" } }));
  liveQueryWhere({ f: { $regex: "a", $options: "i" } });
});

Deno.test("livequery match - $regex: startsWith, endsWith and contains as the Parse SDKs send them", () => {
  const m = (f: string, where: Record<string, unknown>) => matchesWhere({ f }, { f: where });
  assertEquals(m("Hello world", { $regex: "^\\QHello\\E" }), true);
  assertEquals(m("Hello world", { $regex: "\\Qworld\\E$" }), true);
  assertEquals(m("Hello world", { $regex: "\\Qo w\\E" }), true);
  assertEquals(m("Hello world", { $regex: "^\\Qworld\\E" }), false);
  assertEquals(m("Hello world", { $regex: "^hello", $options: "i" }), true);
  assertEquals(m("Hello world", { $regex: "^hello" }), false);
  assertEquals(m("a.b", { $regex: "a\\.b" }), true);
  assertEquals(m("axb", { $regex: "a\\.b" }), false);
  assertEquals(m("x\\Ey", { $regex: "^\\Qx\\E\\\\E\\Qy\\E$" }), true);
  // Longer than the input cap: never matches.
  assertEquals(m("a".repeat(1_001), { $regex: "a" }), false);
});

Deno.test("livequery match - $regex: a backtracking pattern never runs, however the input is shaped", () => {
  const t0 = performance.now();
  // Before, `a*a*a*a*a*b` passed the old check and took seconds on a run of `a`.
  assertEquals(matchesWhere({ f: "a".repeat(1_000) }, { f: { $regex: "a*a*a*a*a*b" } }), false);
  assertEquals(matchesWhere({ f: "a".repeat(40) + "!" }, { f: { $regex: "(a+)+$" } }), false);
  assert(performance.now() - t0 < 200);
});

Deno.test("livequery match - a dotted path never walks into the prototype", () => {
  assertEquals(matchesWhere({ a: {} }, { "a.constructor": { $exists: true } }), false);
  assertEquals(matchesWhere({ a: {} }, { "a.__proto__": { $exists: true } }), false);
});

Deno.test("livequery match - containsAllStartingWith and $relativeTime, read at the moment of each event", () => {
  const all = (...p: string[]) => ({ tags: { $all: p.map((x) => ({ $regex: `^\\Q${x}\\E` })) } });
  assertEquals(matchesWhere({ tags: ["wood", "metal"] }, all("wo", "me")), true);
  assertEquals(matchesWhere({ tags: ["wood"] }, all("wo", "me")), false);
  const at = (ms: number) => ({ at: new Date(Date.now() + ms).toISOString() });
  const recent = { at: { $gt: { $relativeTime: "1 hour ago" } } };
  assertEquals(matchesWhere(at(-60_000), recent), true);
  assertEquals(matchesWhere(at(-7_200_000), recent), false);
});
