/**
 * Read-only master access on a real server and MongoDB: a `readonly` token and `readOnlyMasterKey` read the schemas,
 * the objects and the aggregates, nothing they send changes the database, and no answer carries a session token or a
 * hook's credentials.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno test -A --unstable-kv tests/integration/read-only-master-mongo.test.ts
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "read-only master access: reads without secrets and writes nothing",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `readonly${Date.now()}`;
    const masterKey = crypto.randomUUID();
    const readOnlyMasterKey = crypto.randomUUID();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const db = client.db(appId);
    let app: Awaited<ReturnType<typeof createZenithApp>> | undefined;
    try {
      app = await createZenithApp({
        appId,
        masterKey,
        readOnlyMasterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: {},
        // deno-lint-ignore no-explicit-any
      } as any);
      const { engine, handler } = app;
      const send = async (
        cred: Record<string, string>,
        method: string,
        path: string,
        body?: unknown,
        socket = "127.0.0.1",
      ) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: { "X-Parse-Application-Id": appId, "content-type": "application/json", ...cred },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        // deno-lint-ignore no-explicit-any
        (req as any).__socketAddr = { hostname: socket };
        const r = await handler!(req);
        // deno-lint-ignore no-explicit-any
        return { status: r.status, body: await r.json().catch(() => null) as any };
      };
      const full = { "X-Parse-Master-Key": masterKey };
      await send(full, "POST", "/schemas/Post", {
        fields: {
          title: { type: "String" },
          views: { type: "Number" },
          apiKey: { type: "String" },
        },
      });
      for (const [title, views] of [["a", 1], ["b", 2], ["b", 3]]) {
        await send(full, "POST", "/classes/Post", {
          title,
          views,
          apiKey: "sk-secret",
          config: { password: "secret", kind: "k" },
        });
      }
      await db.collection("_Session").insertOne(
        // deno-lint-ignore no-explicit-any
        { _id: "s1", sessionToken: "r:secret", createdWith: { action: "login" } } as any,
      );
      await db.collection("ZenithWebhook").insertOne({
        name: "w",
        url: "https://hooks.test/services/s3cr3t",
        headers: { "X-Auth": "s3cr3t" },
        events: ["*"],
        status: "active",
      });
      await db.collection("_Hooks").insertOne(
        // deno-lint-ignore no-explicit-any
        { _id: "h1", functionName: "f", url: "https://u:p@hooks.test/f?key=secret" } as any,
      );
      const snapshot = async () =>
        JSON.stringify(
          await Promise.all(
            (await db.listCollections().toArray()).map((c) => c.name).sort()
              .filter((n) => ["Post", "_Session", "_Hooks", "_SCHEMA", "_JobStatus"].includes(n))
              .map(async (n) => [n, await db.collection(n).find().sort({ _id: 1 }).toArray()]),
          ),
        );
      const before = await snapshot();

      const token = () =>
        engine.mintInternalToken!({ sub: "dashboard", ttlSec: 60, readonly: true });
      const creds: Array<[string, () => Record<string, string>, string]> = [
        ["token", () => ({ "Zen-Internal-Token": token() }), "203.0.113.9"],
        ["readOnlyMasterKey", () => ({ "X-Parse-Master-Key": readOnlyMasterKey }), "127.0.0.1"],
      ];
      for (const [name, cred, socket] of creds) {
        const get = (path: string) => send(cred(), "GET", path, undefined, socket);
        const schema = await get("/schemas/Post");
        assertEquals(schema.body.fields.apiKey, { type: "String" }, `${name}: schemas as they are`);
        const posts = await get("/classes/Post?count=1&order=views");
        assertEquals([posts.body.count, posts.body.results[0].apiKey], [3, "[redacted]"]);
        const sum = await get(
          `/aggregate/Post?pipeline=${
            encodeURIComponent(JSON.stringify([
              { $match: { title: "b" } },
              { $group: { objectId: "$title", total: { $sum: "$views" } } },
            ]))
          }`,
        );
        assertEquals(sum.body.results, [{ objectId: "b", total: 5 }]);
        assertEquals(
          (await get("/classes/_Session")).body.results[0].sessionToken,
          "[redacted]",
        );
        assertEquals((await get("/hooks/functions")).body, [
          { functionName: "f", url: "https://hooks.test/[redacted]" },
        ]);
        // The endpoints of the webhooks piece: their own route shows them without credentials, the CRUD never.
        const endpoints = await get("/zen/webhooks");
        const shownAs = JSON.stringify(endpoints.body);
        assert(shownAs.includes("X-Auth") && !shownAs.includes("s3cr3t"), shownAs);
        for (
          const path of [
            "/classes/ZenithWebhook",
            "/aggregate/ZenithWebhook?distinct=url",
            "/zen/csv/export/ZenithWebhook",
            "/zen/search?q=hooks&classes=ZenithWebhook",
          ]
        ) {
          const r = await get(path);
          assert(!JSON.stringify(r.body).includes("s3cr3t"), `${name}: ${path}`);
        }
        // What the database computes out of an object never says what is inside.
        const pipe = (...stages: unknown[]) =>
          get(`/aggregate/Post?pipeline=${encodeURIComponent(JSON.stringify(stages))}`);
        const asText = await pipe({ $project: { x: { $toString: "$config" } } });
        assertEquals([asText.status, asText.body.code], [403, 119]);
        const whole = await pipe(
          { $match: { views: 1 } },
          { $group: { _id: "$title", all: { $push: "$config" }, n: { $sum: 1 } } },
          { $addFields: { label: { $add: ["$n", 1] } } },
        );
        assertEquals(whole.body.results, [
          { objectId: "a", all: [{ password: "[redacted]", kind: "k" }], n: 1, label: 2 },
        ]);
        assertEquals((await get("/serverInfo")).body.zenith.readOnly, true);
        assertEquals((await get("/zen/features")).status, 200);

        for (
          const [method, path, body] of [
            ["POST", "/classes/Post", { title: "x" }],
            ["DELETE", "/purge/Post"],
            ["POST", "/schemas/Other", {}],
            ["DELETE", "/schemas/Post"],
            ["PUT", "/config", { params: { a: 1 } }],
            ["POST", "/functions/f", {}],
            ["POST", "/jobs/j", {}],
            ["POST", "/zen/api-keys", { name: "k" }],
            ["POST", "/login", { username: "a", password: "b" }],
            ["GET", "/shell/history"],
          ] as Array<[string, string, unknown?]>
        ) {
          const r = await send(cred(), method, path, body, socket);
          // A piece that is off has no route: 404 is as good a refusal.
          assert(
            (r.status === 403 && r.body.code === 119) ||
              (path === "/shell/history" && r.status === 404),
            `${name}: ${method} ${path} answered ${r.status} ${JSON.stringify(r.body)}`,
          );
        }
      }
      assertEquals(await snapshot(), before, "nothing changed");
      // Read-only access minted for the network does not make the read-only key work from there.
      const far = await send(
        { "X-Parse-Master-Key": readOnlyMasterKey },
        "GET",
        "/schemas",
        undefined,
        "203.0.113.9",
      );
      assertEquals(far.status, 401);
    } finally {
      await dropApp(client, appId, app);
      await client.close();
    }
  },
});
