/**
 * The indexes of the engine's pieces on a real MongoDB: they are created once the server is up, and a user's list reads
 * its page and nothing else.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { isMongo } from "./_mongo.ts";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { SchemaManagementTrait } from "../../src/traits/schema/schema.trait.ts";
import { NotificationsTrait } from "../../src/traits/notifications/notifications.trait.ts";
import { WorkspaceTrait } from "../../src/traits/workspace/workspace.trait.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "piece indexes on MongoDB: a user's notifications and workspaces are found without a scan",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const database = client.db(`pieces${Date.now()}`);
    try {
      const adapter = createMongoAdapter(database);
      const db = createDb(() => adapter as never);
      const traits: Record<string, unknown> = { db };
      // deno-lint-ignore no-explicit-any
      const make = (t: any) => Object.assign(traits, t.create({ traits })) as any;
      const { schema } = make(SchemaManagementTrait);
      const { notifications } = make(NotificationsTrait);
      make(WorkspaceTrait);
      const start = Date.now();
      await database.collection("Notification").insertMany(
        Array.from({ length: 20_000 }, (_, i) => ({
          userId: `u${i % 100}`,
          body: "x",
          isRead: i % 200 < 100,
          createdAt: new Date(start - i * 1000),
        })),
      );
      const before = await notifications.list("u7", { limit: "10" });
      await schema.startBackground();
      const after = await notifications.list("u7", { limit: "10" });
      assertEquals(after, before);
      assertEquals([after.total, after.unreadCount, after.results.length], [200, 100, 10]);

      const mongo = await isMongo(database);
      const page = await database.collection("Notification").find({ userId: "u7" })
        .sort({ createdAt: -1, _id: 1 }).limit(10).explain("executionStats");
      assert(!mongo || page.executionStats.totalDocsExamined <= 10, "only the page is read");
      for (
        const [cls, where] of [
          ["WorkspaceMember", { "user.objectId": "u1", status: "active" }],
          ["_Role", { "users.objectId": "u1" }],
          ["_Join:users:_Role", { relatedId: "u1" }],
          ["_Installation", { channels: { $in: ["news"] } }],
        ] as const
      ) {
        const plan = JSON.stringify(await database.collection(cls).find(where).explain());
        if (mongo) {
          assert(plan.includes("IXSCAN") && !plan.includes("COLLSCAN"), `${cls} is indexed`);
        }
      }
      assertEquals(
        (await schema.resolve("Notification")).indexes.userId_createdAt_objectId,
        { userId: 1, createdAt: -1, _id: 1 },
      );
    } finally {
      await database.dropDatabase();
      await client.close();
    }
  },
});
