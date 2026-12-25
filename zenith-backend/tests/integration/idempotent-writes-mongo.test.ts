/**
 * Writes with a request id run once, and `Zen-If-Updated-At` refuses a write over a newer version: two engines on one
 * MongoDB, through their HTTP handlers.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { dropApp } from "./_drop_app.ts";
import { IDEMPOTENCY_CLASS } from "../../src/traits/rest/idempotency.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

type Doc = Record<string, any>;

Deno.test({
  name: "a write with a request id runs once across replicas, and a stale version is refused",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async (t) => {
    const appId = `idem${Date.now()}`;
    const masterKey = crypto.randomUUID();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const rows = client.db(appId).collection(IDEMPOTENCY_CLASS);
    const start = async (more: Doc = {}) =>
      (await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: {},
        ...more,
      } as any)).handler!;
    try {
      const [one, two] = [await start(), await start()];
      const send = async (
        handler: typeof one,
        method: string,
        path: string,
        body?: unknown,
        headers: Record<string, string> = {},
        master = false,
      ) => {
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers: {
            "X-Parse-Application-Id": appId,
            ...(master ? { "X-Parse-Master-Key": masterKey } : {}),
            ...headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        (req as any).__socketAddr = { hostname: "127.0.0.1" };
        const r = await handler(req);
        return { status: r.status, body: await r.json() as Doc };
      };
      const all = Object.fromEntries(
        ["find", "get", "count", "create", "update", "delete"].map((op) => [op, { "*": true }]),
      );
      await send(
        one,
        "POST",
        "/schemas/Note",
        {
          fields: { text: { type: "String" }, n: { type: "Number" } },
          classLevelPermissions: all,
        },
        {},
        true,
      );
      const ACL = { "*": { read: true, write: true } };
      const count = () => client.db(appId).collection("Note").countDocuments({});
      const rid = (id: string) => ({ "Zen-Request-Id": id });

      let id = "";
      await t.step("a repeated create answers 159 with what the first one said", async () => {
        const first = await send(
          one,
          "POST",
          "/classes/Note",
          { text: "a", ACL },
          rid("create-0001"),
        );
        assertEquals(first.status, 201);
        id = first.body.objectId;
        const again = await send(two, "POST", "/classes/Note", { text: "a", ACL }, {
          "X-Parse-Request-Id": "create-0001",
        });
        assertEquals([again.status, again.body.code], [400, 159]);
        assertEquals([again.body.result.objectId, again.body.result.createdAt], [
          id,
          first.body.createdAt,
        ]);
        assertEquals("text" in again.body.result, false);
        assertEquals(await count(), 1);
        // The same id from another caller is another request.
        const other = await send(one, "POST", "/classes/Note", { ACL }, rid("create-0001"), true);
        assertEquals(other.status, 201);
        assertEquals((await send(one, "POST", "/classes/Note", {}, rid("short"))).body.code, 102);
        assertEquals(await count(), 2);
      });

      await t.step("ten at once, on two servers: one object", async () => {
        const before = await count();
        const answers = await Promise.all(
          Array.from(
            { length: 10 },
            (_, i) => send(i % 2 ? one : two, "POST", "/classes/Note", { ACL }, rid("race-00001")),
          ),
        );
        assertEquals(answers.filter((a) => a.status === 201).length, 1);
        assert(answers.every((a) => a.status === 201 || a.body.code === 159));
        assertEquals(await count(), before + 1);
      });

      await t.step("an increment counts once, a delete repeats as done", async () => {
        const inc = { n: { __op: "Increment", amount: 5 } };
        const first = await send(one, "PUT", `/classes/Note/${id}`, inc, rid("inc-000001"));
        assertEquals(first.body.n, 5);
        const again = await send(two, "PUT", `/classes/Note/${id}`, inc, rid("inc-000001"));
        assertEquals([again.body.code, again.body.result.updatedAt], [159, first.body.updatedAt]);
        assertEquals((await send(one, "GET", `/classes/Note/${id}`)).body.n, 5);
        const gone = (await send(one, "POST", "/classes/Note", { ACL })).body.objectId;
        assertEquals(
          (await send(one, "DELETE", `/classes/Note/${gone}`, undefined, rid("del-000001"))).status,
          200,
        );
        assertEquals(
          (await send(two, "DELETE", `/classes/Note/${gone}`, undefined, rid("del-000001"))).body
            .code,
          159,
        );
      });

      await t.step("a refused write may be sent again with its id", async () => {
        const bad = await send(one, "POST", "/classes/Note", { text: 5, ACL }, rid("fail-00001"));
        assertEquals(bad.body.code, 111);
        const good = await send(
          one,
          "POST",
          "/classes/Note",
          { text: "5", ACL },
          rid("fail-00001"),
        );
        assertEquals(good.status, 201);
      });

      await t.step("a server that stopped half way: waits, then finds the new object", async () => {
        const before = await count();
        const made = await send(one, "POST", "/classes/Note", { ACL }, rid("crash-0001"));
        // As it stopped after writing the object and before noting it.
        const row = await rows.findOne({ "result.objectId": made.body.objectId });
        const set = (lease: number) =>
          rows.updateOne({ _id: row!._id }, {
            $set: { state: "running", lease },
            $unset: { result: "" },
          });
        await set(Date.now() + 60_000);
        const wait = await send(two, "POST", "/classes/Note", { ACL }, rid("crash-0001"));
        assertEquals([wait.status, wait.body.code, wait.body.pending], [409, 159, true]);
        await set(Date.now() - 1);
        const found = await send(two, "POST", "/classes/Note", { ACL }, rid("crash-0001"));
        assertEquals([found.body.code, found.body.result.objectId], [159, made.body.objectId]);
        // And once the row itself expired.
        await rows.deleteOne({ _id: row!._id });
        const late = await send(two, "POST", "/classes/Note", { ACL }, rid("crash-0001"));
        assertEquals([late.body.code, late.body.result.objectId], [159, made.body.objectId]);
        assertEquals(await count(), before + 1);
      });

      await t.step("Zen-If-Updated-At: only over the version the client read", async () => {
        const v1 = (await send(one, "GET", `/classes/Note/${id}`)).body.updatedAt;
        const at = (when: string) => ({ "Zen-If-Updated-At": when });
        const path = `/classes/Note/${id}`;
        const v2 = await send(one, "PUT", path, { text: "b" }, at(v1));
        assertEquals([v2.status, v2.body.text], [200, "b"]);
        const stale = await send(two, "PUT", path, { text: "c" }, {
          ...at(v1),
          ...rid("stale-0001"),
        });
        assertEquals([stale.status, stale.body.code], [409, 650]);
        assertEquals((await send(one, "DELETE", path, undefined, at(v1))).body.code, 650);
        assertEquals((await send(one, "PUT", path, { text: "c" }, at("ayer"))).body.code, 102);
        // Refused, so the same request goes through over the version it now names.
        const now = { ...at(v2.body.updatedAt), ...rid("stale-0001") };
        assertEquals((await send(two, "PUT", path, { text: "c" }, now)).body.text, "c");
        // Many at once over one version: one wins.
        const v3 = (await send(one, "GET", path)).body.updatedAt;
        const race = await Promise.all(
          Array.from(
            { length: 8 },
            (_, i) => send(i % 2 ? one : two, "PUT", path, { text: `r${i}` }, at(v3)),
          ),
        );
        assertEquals(race.filter((r) => r.status === 200).length, 1);
        const v4 = (await send(one, "GET", path)).body.updatedAt;
        assertEquals((await send(one, "DELETE", path, undefined, at(v4))).status, 200);
      });

      await t.step("rows expire, and idempotency: false ignores the header", async () => {
        const ttl = (await rows.indexes()).find((i) => i.expireAfterSeconds === 0);
        assertEquals(ttl?.key, { expiresAt: 1 });
        assert((await rows.findOne({}))!.expiresAt instanceof Date);
        const off = await start({ idempotency: false });
        const before = await count();
        for (let i = 0; i < 2; i++) {
          assertEquals(
            (await send(off, "POST", "/classes/Note", { ACL }, rid("off-000001"))).status,
            201,
          );
        }
        assertEquals(await count(), before + 2);
      });
    } finally {
      await dropApp(client, appId);
      await client.close();
    }
  },
});
