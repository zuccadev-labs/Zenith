/**
 * Pushes on MongoDB: two replicas share a scheduled one, a third goes on after both stopped, and queries with dates
 * and pointers reach whom they should. The engine-push is a double on a Unix socket.
 *
 * Needs ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999.
 */
import { assertEquals, assertRejects } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";
import { fakeEnginePush } from "../unit/_fake_engine_push.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "push on MongoDB: scheduled, once across replicas, and after a restart",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `push${Date.now()}`;
    const daemon = await fakeEnginePush();
    const booted: any[] = [];
    const boot = async () => {
      const { engine } = await createZenithApp({
        appId,
        masterKey: crypto.randomUUID() + crypto.randomUUID(),
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { push: true },
        enginePush: { socket: daemon.path },
      } as any);
      booted.push(engine);
      return engine as any;
    };
    const sends = () =>
      daemon.calls.filter((c) => c.method === "push/send").map((c) =>
        String(c.params.owner).split(":").pop()
      ).sort();
    const over = async (e: any, id: string) => {
      for (let i = 0; i < 150; i++) {
        const s = await e.push.status(id);
        if (s.status === "succeeded" || s.status === "failed") return s;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error("timed out");
    };
    const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
    /** Its time comes. */
    const due = (e: any, objectId: string) =>
      e.db.update("_PushStatus", { objectId }, { nextAttemptAt: new Date().toISOString() });
    const client = await new MongoClient(MONGO!).connect();
    try {
      const [a, b] = [await boot(), await boot()];
      const ids = Array.from({ length: 130 }, (_, i) => `d${String(i).padStart(3, "0")}`);
      for (const [i, installationId] of ids.entries()) {
        await a.db.create("_Installation", {
          installationId,
          deviceType: "android",
          deviceToken: `t-${installationId}`,
          channels: i < 2 ? ["few", "all"] : ["all"],
          ...(i === 0 ? { user: { __type: "Pointer", className: "_User", objectId: "ana" } } : {}),
        });
      }
      await a.db.create("_Installation", { installationId: "no-token", channels: ["all"] });

      // Both replicas poll; each device gets it once, over two pages.
      const { pushStatusId } = await a.push.send({
        channels: ["all"],
        data: { alert: "hi", badge: "Increment" },
        push_time: inAnHour(),
      });
      assertEquals((await b.push.status(pushStatusId)).status, "scheduled");
      await due(a, pushStatusId);
      const s = await over(b, pushStatusId);
      assertEquals([s.status, s.numSent, s.numFailed, s.count], ["succeeded", 130, 0, 130]);
      assertEquals(sends(), ids);
      const indexes = await client.db(appId).collection("_PushStatus").indexes();
      assertEquals(
        indexes.find((i) => i.name === "zenith_ttl_succeeded")?.expireAfterSeconds,
        90 * 86_400,
      );
      assertEquals((await a.db.findOne("_Installation", { installationId: "d000" })).badge, 1);

      // Parse's encodings in a query.
      daemon.calls.length = 0;
      const user = { __type: "Pointer", className: "_User", objectId: "ana" };
      const mine = await b.push.send({ where: { user }, data: { alert: "ana" } });
      assertEquals([mine.status, mine.sent, sends()], ["succeeded", 1, ["d000"]]);
      const past = { __type: "Date", iso: "2020-01-01T00:00:00.000Z" };
      const recent = await b.push.send({
        where: { createdAt: { $gt: past }, channels: "few" },
        data: { alert: "new" },
      });
      assertEquals(recent.sent, 2);
      await assertRejects(() => a.push.send({ where: { x: { $nope: 1 } }, data: { alert: "x" } }));

      // Everything stops before its time; a new process sends it.
      daemon.calls.length = 0;
      const later = await a.push.send({
        channels: ["few"],
        data: { alert: "later" },
        push_time: inAnHour(),
      });
      await Promise.all([stopBackground(a), stopBackground(b)]);
      await due(a, later.pushStatusId);
      await new Promise((r) => setTimeout(r, 1500));
      assertEquals(sends(), []);
      const c = await boot();
      assertEquals((await over(c, later.pushStatusId)).numSent, 2);
      assertEquals(sends(), ["d000", "d001"]);
    } finally {
      await Promise.all(booted.map((e) => stopBackground(e)));
      await daemon.close();
      await client.db(appId).dropDatabase();
      await client.close();
    }
  },
});
