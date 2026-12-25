/**
 * What `/aggregate` and the other places that take a class name let the master key do: read the app's classes, never
 * the collections that only the engine uses, and never run code in the database.
 */
import { assertEquals, assertThrows } from "@std/assert";
import { checkPipeline, clientClassName } from "../../src/traits/rest/crud.guard.ts";
import { ZenithError } from "../../src/core/errors.ts";

const codeOf = (run: () => unknown) => (assertThrows(run) as ZenithError).code;

const INTERNAL = [
  ...["_GlobalConfig", "_SCHEMA", "_AuditKey", "_TenantKey", "_TenantKeyShred"],
  ...[
    "_FieldEncryptionState",
    "_FieldEncryptionSettings",
    "_SessionHandoff",
    "_DeviceAuthorization",
  ],
  ...["_AuthPurgeSync", "_Migration", "_ZenithFeature", "_InboundDelivery", "_IdempotencyRequest"],
  "_RateLimit",
  "_FileUpload",
  "_FileVariant",
  "_AgentDefinition",
  "_SearchIndex",
  "_SearchDoc",
];

Deno.test("the collections only the engine uses are not classes, not even for the master key", () => {
  for (const name of INTERNAL) assertEquals(codeOf(() => clientClassName(name)), 119, name);
  assertEquals(codeOf(() => clientClassName("_Join:users:_Role")), 103);
  for (const name of ["Post", "_User", "_Role", "_JobStatus"]) {
    assertEquals(clientClassName(name), name);
  }
});

Deno.test("aggregate: a class is checked wherever the pipeline names it", () => {
  const refs = (name: unknown) => [
    { $lookup: { from: name, localField: "a", foreignField: "b", as: "x" } },
    { $lookup: { from: name, pipeline: [], as: "x" } },
    { $graphLookup: { from: name, startWith: "$a", as: "x" } },
    { $unionWith: name },
    { $unionWith: { coll: name } },
  ];
  const nests = [
    (s: unknown) => [s],
    (s: unknown) => [{ $facet: { a: [{ $limit: 1 }], b: [s] } }],
    (s: unknown) => [{ $lookup: { from: "Post", pipeline: [s], as: "x" } }],
    (s: unknown) => [{ $unionWith: { coll: "Post", pipeline: [{ $facet: { a: [s] } }] } }],
  ];
  for (const nest of nests) {
    for (const stage of refs("Author")) checkPipeline(nest(stage));
    for (const name of INTERNAL) {
      for (const stage of refs(name)) {
        assertEquals(codeOf(() => checkPipeline(nest(stage))), 119, JSON.stringify(nest(stage)));
      }
    }
    for (const name of ["_Join:users:_Role", { db: "other", coll: "Post" }, undefined, 1]) {
      for (const stage of refs(name)) assertThrows(() => checkPipeline(nest(stage)), ZenithError);
    }
    assertThrows(() => checkPipeline(nest({ $unionWith: { db: "other", coll: "Post" } })));

    // Stages that write, read the server or are not known.
    for (
      const op of [
        ...["$out", "$merge", "$collStats", "$indexStats", "$currentOp", "$listSessions"],
        ...[
          "$listLocalSessions",
          "$planCacheStats",
          "$documents",
          "$changeStream",
          "$new",
          "match",
        ],
        ...["$listSampledQueries", "$listSearchIndexes", "$shardedDataDistribution"],
      ]
    ) assertEquals(codeOf(() => checkPipeline(nest({ [op]: {} }))), 102, op);
    assertThrows(() => checkPipeline(nest({ $limit: 1, $out: "x" })), ZenithError);

    // Code, wherever it is.
    for (
      const stage of [
        { $match: { $where: "1" } },
        { $match: { $or: [{ $expr: { $function: {} } }] } },
        { $project: { a: { $add: [1, { $function: {} }] } } },
        { $group: { _id: null, a: { $accumulator: {} } } },
      ]
    ) assertEquals(codeOf(() => checkPipeline(nest(stage))), 102, JSON.stringify(stage));
  }
});

Deno.test("aggregate: ordinary reports pass", () => {
  checkPipeline([
    { $match: { status: "paid", total: { $gt: 1 } } },
    { $group: { objectId: "$city", total: { $sum: "$total" } } },
    { $sort: { total: -1 } },
    { $facet: { top: [{ $limit: 3 }], count: [{ $count: "n" }] } },
  ]);
  let deep: unknown[] = [{ $limit: 1 }];
  for (let i = 0; i < 6; i++) deep = [{ $unionWith: { coll: "Post", pipeline: deep } }];
  assertThrows(() => checkPipeline(deep), ZenithError);
});
