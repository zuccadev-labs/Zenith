/**
 * The notifications the engine writes by itself (a task assigned, a mention) are in the language of who gets them: the
 * `locale` of their profile, the one of their last device, or the project's. Needs ZENITH_TEST_MONGO.
 */
import { assertEquals, assertRejects } from "@std/assert";
import { MongoClient, ObjectId } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "notifications: a task and a mention in the language of the user, else in the project's",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `lang${Date.now()}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const config = (language: string) => ({
      appId,
      masterKey,
      serverURL: "http://localhost:1/parse",
      port: 1,
      databaseURI: `${MONGO}/?directConnection=true`,
      notifications: { language },
      // deno-lint-ignore no-explicit-any
    } as any);
    const { handler } = await createZenithApp(config("en"));
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const db = client.db(appId);
    try {
      const users = { profile: new ObjectId(), device: new ObjectId(), unknown: new ObjectId() };
      await db.collection("_User").insertMany([
        { _id: users.profile, username: "profile", locale: "es-MX" },
        { _id: users.device, username: "device" },
        { _id: users.unknown, username: "unknown", locale: "fr" },
      ]);
      const user = (id: ObjectId) => ({ __type: "Pointer", className: "_User", objectId: `${id}` });
      await db.collection("_Installation").insertMany([
        {
          installationId: "old",
          user: user(users.device),
          localeIdentifier: "en-US",
          updatedAt: new Date(1),
        },
        {
          installationId: "new",
          user: user(users.device),
          localeIdentifier: "es_ES",
          updatedAt: new Date(2),
        },
        // deno-lint-ignore no-explicit-any
      ] as any[]);
      const post = async (path: string, body: unknown) => {
        const res = await handler(
          new Request(`http://localhost${path}`, {
            method: "POST",
            headers: {
              "X-Parse-Application-Id": appId,
              "X-Parse-Master-Key": masterKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          }),
          // deno-lint-ignore no-explicit-any
          { remoteAddr: { transport: "tcp", hostname: "127.0.0.1", port: 1 } } as any,
        );
        assertEquals(res.status, 201, await res.clone().text());
        return await res.json();
      };
      for (const id of Object.values(users)) {
        await post("/zen/tasks", { title: "Call", assigneeId: `${id}` });
      }
      const task = await post("/zen/tasks", { title: "Unassigned" });
      await post("/zen/comments", {
        body: "look",
        targetClassName: "Task",
        targetId: task.objectId,
        mentions: [{ objectId: `${users.profile}` }],
      });
      let rows: Record<string, unknown>[] = [];
      for (let i = 0; i < 50 && rows.length < 4; i++) {
        await new Promise((r) => setTimeout(r, 100));
        rows = await db.collection("Notification").find().toArray();
      }
      const got = rows.map((n) => [String(n.userId), n.type, n.title]).sort();
      assertEquals(
        got,
        [
          [`${users.profile}`, "mention", "Te mencionaron"],
          [`${users.profile}`, "task", "Nueva tarea asignada"],
          [`${users.device}`, "task", "Nueva tarea asignada"],
          [`${users.unknown}`, "task", "New task assigned to you"],
        ].sort(),
      );
      await assertRejects(
        () => createZenithApp(config("klingon")),
        Error,
        "notifications.language",
      );
    } finally {
      await db.dropDatabase();
      await client.close();
    }
  },
});
