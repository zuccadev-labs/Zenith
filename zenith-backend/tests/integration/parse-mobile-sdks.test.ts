/**
 * The requests of Parse's own mobile SDKs, over HTTP, against MongoDB and the real engine-auth. Android 4.4.0 and Apple
 * 7.1.0 send every query and delete as a `POST` with `_method`; Dart 9.7.1 signs up on `/classes/_User` and names
 * desktops `MacOS`.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=…
 */
import { assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PASSWORD = "otra frase larga para zenith";

Deno.test({
  name: "Parse's Android, Apple and Dart SDKs: sign-up, queries, deletes and installations",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(MONGO!).connect();
    const appId = `mobile${Date.now()}`;
    const master = crypto.randomUUID() + crypto.randomUUID();
    const { handler } = await createZenithApp({
      appId,
      masterKey: master,
      serverURL: "http://localhost:1",
      port: 1,
      databaseURI: `${MONGO}/${appId}?directConnection=true`,
      features: {},
      engineAuth: {
        issuer: ea.url,
        clientId: "zenith",
        audience: AUD,
        libDir: LIB_DIR,
        sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
      },
      // deno-lint-ignore no-explicit-any
    } as any);
    const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req, i) => {
      // deno-lint-ignore no-explicit-any
      (req as any).__socketAddr = i.remoteAddr;
      return handler!(req);
    });
    const url = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;
    const send = async (path: string, body: unknown, headers: Record<string, string>) => {
      const res = await fetch(url + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "X-Parse-Application-Id": appId,
          ...headers,
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    try {
      await send("/schemas/Note", { fields: { title: { type: "String" } } }, {
        "X-Parse-Master-Key": master,
      });

      // Dart: the sign-up is a POST to the class.
      const account = { username: "ana", email: "ana@example.test", password: PASSWORD };
      const up = await send("/classes/_User", account, { "X-Parse-Revocable-Session": "1" });
      assertEquals([up.status, typeof up.body.sessionToken], [201, "string"]);
      const desktop = await send("/installations", { installationId: "d1", deviceType: "MacOS" }, {
        "X-Parse-Installation-Id": "d1",
      });
      assertEquals(desktop.status, 201, JSON.stringify(desktop.body));

      // Android and Apple: `_method` in the body.
      const native = { "X-Parse-OS-Version": "16" };
      const login = await send(
        "/login",
        { username: "ana", password: PASSWORD, _method: "GET" },
        native,
      );
      assertEquals(login.status, 200, JSON.stringify(login.body));
      const as = { ...native, "X-Parse-Session-Token": login.body.sessionToken };
      const note = await send("/classes/Note", { title: "hola" }, as);
      const find = (where: unknown, headers: Record<string, string>) =>
        send("/classes/Note", { where, limit: "10", _method: "GET" }, headers);
      assertEquals((await find({ title: "hola" }, as)).body.results.length, 1);
      assertEquals((await find({ title: "otra" }, as)).body.results.length, 0);
      // The ACL holds: somebody without a session finds nothing.
      assertEquals((await find({ title: "hola" }, native)).body.results, []);
      assertEquals((await send("/users/me", { _method: "GET" }, as)).body.username, "ana");
      const gone = await send(`/classes/Note/${note.body.objectId}`, { _method: "DELETE" }, as);
      assertEquals(gone.status, 200);
      assertEquals((await find({ title: "hola" }, as)).body.results.length, 0);
    } finally {
      await server.shutdown();
      await client.db(appId).dropDatabase();
      await client.close();
      await ea.stop();
    }
  },
});
