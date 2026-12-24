/**
 * The classDatabases piece without a database: the checks of `databases` (what stops a boot, and that no message
 * carries a connection string), the collections a pipeline joins, and the order of a shutdown.
 * tests/integration/class-databases-mongo.test.ts runs the routing on MongoDB.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  assertDatabasesPiece,
  databaseEnv,
  planDatabases,
} from "../../src/traits/databases/databases.trait.ts";
import { ownerClass, pipelineCollections } from "../../src/traits/databases/routed-adapter.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";

const URI = "mongodb://svc:s3cr3t@db.example.test:27017/ai?authSource=admin";
const noEnv = () => undefined;

Deno.test("databases: a declaration, with its URI in the configuration or in the environment", () => {
  assertEquals(planDatabases(undefined, noEnv), []);
  assertEquals(databaseEnv("ai"), "ZENITH_DATABASE_AI_URI");
  const plan = planDatabases(
    { ai: { uri: URI, classes: ["Chat", "Message"] }, stats: { classes: ["PageView"] } },
    (k) => k === "ZENITH_DATABASE_STATS_URI" ? "mongodb+srv://h.example.test/metrics" : undefined,
  );
  assertEquals(plan.map((p) => [p.name, p.database, p.classes]), [
    ["ai", "ai", ["Chat", "Message"]],
    ["stats", "metrics", ["PageView"]],
  ]);
});

Deno.test("databases: what cannot work stops the boot, naming the problem and never the URI", () => {
  const ok = { uri: URI, classes: ["Chat"] };
  const cases: Array<[unknown, string]> = [
    [[], "an object of"],
    [{ main: ok }, '"main" is the database of databaseURI'],
    [{ "AI db": ok }, "names are lowercase letters"],
    [{ ai: { uri: URI, classes: [] } }, "list the classes"],
    [{ ai: { uri: URI } }, "list the classes"],
    [{ ai: { uri: URI, classes: ["Chat", "_User"] } }, "_User is a server class"],
    [{ ai: { uri: URI, classes: ["_SCHEMA"] } }, "stays in the main database"],
    [{ ai: { uri: URI, classes: ["_Join:users:_Role"] } }, "stays in the main database"],
    [{ ai: { uri: URI, classes: ["a.b"] } }, "is not a class name"],
    [{ ai: { uri: URI, classes: ["Chat", "Chat"] } }, "Chat is listed twice"],
    [{ ai: ok, b: { uri: URI, classes: ["Chat"] } }, "Chat already lives in databases.ai"],
    [{ ai: { classes: ["Chat"] } }, "set its uri or ZENITH_DATABASE_AI_URI"],
    [{ ai: { uri: "scylla://svc:s3cr3t@h/ks", classes: ["Chat"] } }, "only MongoDB"],
    [{ ai: { uri: "mongodb://svc:s3cr3t@h:27017", classes: ["Chat"] } }, "name a valid database"],
    [{ ai: { uri: "mongodb://svc:s3cr3t@h/a.b", classes: ["Chat"] } }, "name a valid database"],
    [{ ai: { uri: "mongodb://svc:x/s3cr3t?@h", classes: ["Chat"] } }, ""],
  ];
  for (const [config, message] of cases) {
    try {
      planDatabases(config, noEnv);
      assertEquals(message, "", `accepted: ${message}`);
    } catch (e) {
      const text = (e as Error).message;
      assert(text.includes(message), `${text} (expected: ${message})`);
      assert(!text.includes("s3cr3t"), text);
    }
  }
});

Deno.test("databases: declared with the piece off stops the boot; undeclared is nothing to check", () => {
  const e = assertThrows(
    () => assertDatabasesPiece({ databases: { ai: { uri: URI, classes: ["Chat"] } } }, false),
    Error,
    "features.classDatabases",
  );
  assert(!(e as Error).message.includes("s3cr3t"));
  assertDatabasesPiece({}, false);
  assertDatabasesPiece({ databases: {} }, false);
  assertDatabasesPiece({ databases: { ai: {} } }, true);
});

Deno.test("databases: a join collection belongs to its class; a pipeline's other collections, nested too", () => {
  assertEquals(ownerClass("_Join:authors:Post"), "Post");
  assertEquals(ownerClass("_Join:users:_Role"), "_Role");
  assertEquals(ownerClass("Post"), "Post");
  assertEquals(
    pipelineCollections([
      { $match: { from: "NotOne" } },
      { $lookup: { from: "A", pipeline: [{ $unionWith: "B" }], as: "x" } },
      { $graphLookup: { from: "C" } },
      { $facet: { one: [{ $unionWith: { coll: "D", pipeline: [{ $lookup: { from: "E" } }] } }] } },
      { $merge: { into: { db: "x", coll: "F" } } },
      { $out: "G" },
    ]),
    ["A", "B", "C", "D", "E", "F", "G"],
  );
});

Deno.test("lifecycle: connections close once, after the last background work has stopped", async () => {
  const log: string[] = [];
  const queue = {
    startBackground() {},
    stopBackground: async () => {
      await new Promise((r) => setTimeout(r, 20));
      log.push("work stopped");
    },
  };
  const layer = { closeConnections: async () => void log.push("closed") };
  const stopped = await stopBackground({ layer, alias: layer, queue });
  assertEquals(log, ["work stopped", "closed"]);
  assertEquals(stopped, 1);
});
