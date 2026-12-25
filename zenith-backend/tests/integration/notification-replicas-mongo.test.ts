/**
 * The live stream of notifications with several replicas: one created on a replica reaches, once, the user connected
 * to another, and nobody else. Needs ZENITH_TEST_MONGO.
 */
// deno-lint-ignore-file no-explicit-any
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

/** What a stream brings within `ms` of silence. */
function reader(res: Response) {
  const events: any[] = [];
  const lines = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  (async () => {
    let text = "";
    for (;;) {
      const { value, done } = await lines.read();
      if (done) return;
      const parts = (text + value).split("\n\n");
      text = parts.pop()!;
      for (const p of parts) if (p.startsWith("data: ")) events.push(JSON.parse(p.slice(6)));
    }
  })();
  return { events, close: () => lines.cancel() };
}

Deno.test({
  name: "notifications: created on one replica, streamed to the user connected to another, once",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `notirep${Date.now()}`;
    const start = async () => {
      const { engine } = await createZenithApp({
        appId,
        masterKey: crypto.randomUUID() + crypto.randomUUID(),
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/?directConnection=true`,
        liveQuery: { fanout: "mongo" },
      } as any);
      return (engine as any).notifications;
    };
    const a = await start(), b = await start();
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const streams = {
      onA: reader(a.createStream("ana")),
      onB: reader(b.createStream("ana")),
      bob: reader(b.createStream("bob")),
    };
    try {
      await a.create("ana", { title: "Hi", body: "private text" });
      await b.create("ana", { body: "second" });
      for (let i = 0; i < 100 && streams.onA.events.length + streams.onB.events.length < 4; i++) {
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => setTimeout(r, 300));
      const bodies = (s: { events: any[] }) => s.events.map((e) => e.data.body).sort();
      assertEquals(bodies(streams.onA), ["private text", "second"]);
      assertEquals(bodies(streams.onB), ["private text", "second"]);
      assertEquals(streams.onB.events[0].event, "notification");
      assertEquals(streams.bob.events, []);
      // What travels between replicas is not the text.
      const sent = await client.db(appId).collection("_NotificationEvent").find().toArray();
      assertEquals(JSON.stringify(sent).includes("private text"), false);
    } finally {
      for (const s of Object.values(streams)) await s.close();
      await a.closeConnections();
      await b.closeConnections();
      await client.db(appId).dropDatabase().catch(() => {});
      await client.close();
    }
  },
});
