/**
 * The credentials of email and calendar channels against MongoDB: those stored in clear are encrypted when the engine
 * starts, and no way of reading data (/classes, GraphQL, LiveQuery, exports, the routes) or the log shows them, not
 * even to the master key. Needs ZENITH_TEST_MONGO.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { MongoClient } from "mongodb";
import { isSealed } from "../../src/core/crypto.ts";
import { createZenithApp } from "../../src/mod.ts";
import { serve, wsClient } from "./_ws.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const OLD = "stored-in-clear-before", NEW = "written-through-the-route";

Deno.test({
  name: "channel credentials: old ones are encrypted at start, and nothing shows any",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const appId = `chcred${Date.now()}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const before = Deno.env.get("ZENITH_CHANNEL_SECRETS_KEY");
    Deno.env.set("ZENITH_CHANNEL_SECRETS_KEY", "k".repeat(40));
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const db = client.db(appId);
    const logged: string[] = [];
    const real = { log: console.log, warn: console.warn, info: console.info, error: console.error };
    for (const k of Object.keys(real) as (keyof typeof real)[]) {
      console[k] = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
    }
    let srv: ReturnType<typeof serve> | undefined;
    try {
      const old = (cls: string, email: string, credentials: unknown) =>
        db.collection<any>(cls).insertOne({
          _id: `old${email[0]}`,
          email,
          provider: "custom",
          status: "active",
          credentials,
        });
      await old("EmailChannel", "a@example.test", { token: OLD, nested: { port: 1 } });
      await old("EmailChannel", "b@example.test", OLD);
      await old("CalendarChannel", "c@example.test", { token: OLD });

      const { handler, engine } = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/?directConnection=true`,
        features: { graphql: true },
        liveQuery: { classNames: ["EmailChannel", "CalendarChannel"] },
      } as any);
      const local = { remoteAddr: { transport: "tcp", hostname: "127.0.0.1", port: 1 } } as any;
      srv = serve((req, info) => handler!(req, info) as Promise<Response>);
      const stored = async () =>
        [
          ...await db.collection("EmailChannel").find().toArray(),
          ...await db.collection("CalendarChannel").find().toArray(),
        ].map((d) => d.credentials);
      for (
        let i = 0;
        i < 100 && !(await stored()).every((c) => typeof c === "string" && isSealed(c));
        i++
      ) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assertEquals((await stored()).map((c) => typeof c === "string" && isSealed(c)), [
        true,
        true,
        true,
      ]);

      const headers = {
        "X-Parse-Application-Id": appId,
        "X-Parse-Master-Key": masterKey,
        "Content-Type": "application/json",
      };
      const call = async (method: string, path: string, body?: unknown) => {
        const r = await handler!(
          new Request(`http://localhost${path}`, {
            method,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          }),
          local,
        );
        return { status: r.status, text: await r.text() };
      };

      const seen: string[] = [];
      const ws = await wsClient(srv.url(`/livequery?appId=${appId}`), {
        "X-Parse-Master-Key": masterKey,
      });
      ws.send({ op: "connect", applicationId: appId });
      await ws.nextOf("connected");
      ws.send({ op: "subscribe", requestId: 1, query: { className: "EmailChannel", where: {} } });
      await ws.nextOf("subscribed");

      const tokens: any[] = [];
      (engine as any).emailSync.registerAdapter({
        provider: "custom",
        fetchMessages: (c: any) => (tokens.push(c.credentials), Promise.resolve([])),
        sendMessage: () => Promise.resolve({ messageId: "m" }),
      });
      for (const kind of ["email", "calendar"]) {
        const made = await call("POST", `/zen/${kind}/channels`, {
          email: "n@example.test",
          provider: "custom",
          credentials: { token: NEW },
        });
        assertEquals(made.status, 201, made.text);
        seen.push(made.text, (await call("GET", `/zen/${kind}/channels`)).text);
      }
      assertEquals((await call("POST", "/zen/email/channels/olda/sync")).status, 200);
      assertEquals(tokens, [{ token: OLD, nested: { port: 1 } }]);
      const touched = await call("PUT", "/classes/EmailChannel/olda", { name: "Sales" });
      assertEquals(touched.status, 200, touched.text);
      const event = await ws.nextOf("update");
      assertEquals(event.object.name, "Sales");
      seen.push(touched.text, JSON.stringify(event));

      for (const cls of ["EmailChannel", "CalendarChannel"]) {
        for (
          const path of [`/classes/${cls}`, `/zen/export/${cls}`, `/zen/csv/export/${cls}`]
        ) {
          const r = await call("GET", path);
          assertEquals(r.status, 200, `${path}: ${r.text}`);
          assertStringIncludes(r.text, "n@example.test");
          seen.push(r.text);
        }
      }
      const graphql = async (query: string) => (await call("POST", "/graphql", { query })).text;
      const type = JSON.parse(
        await graphql(`{ __type(name: "EmailChannel") { fields { name } } }`),
      );
      const fields = type.data.__type.fields.map((f: any) => f.name);
      const asked = fields.includes("credentials") ? "email credentials" : "email";
      const listed = await graphql(`{ emailChannels { edges { node { ${asked} } } } }`);
      assertStringIncludes(listed, "n@example.test");
      seen.push(listed);
      for (const text of [...seen, ...logged]) {
        assert(!text.includes(OLD) && !text.includes(NEW), text.slice(0, 400));
      }
      await ws.close();
    } finally {
      Object.assign(console, real);
      if (before === undefined) Deno.env.delete("ZENITH_CHANNEL_SECRETS_KEY");
      else Deno.env.set("ZENITH_CHANNEL_SECRETS_KEY", before);
      await srv?.server.shutdown().catch(() => {});
      await db.dropDatabase().catch(() => {});
      await client.close();
    }
  },
});
