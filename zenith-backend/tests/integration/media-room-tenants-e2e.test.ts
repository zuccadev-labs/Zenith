/**
 * The mesh rooms of two customers, as an app serves them: two engines on one MongoDB, real sessions of engine-auth and
 * real memberships. Needs ZENITH_TEST_MONGO, ENGINE_AUTH_BIN and ZUTOOL_LIB_DIR.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";
import { serve, wsClient } from "./_ws.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "media room e2e: two customers, the same room id, two replicas",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    const appId = `roomt${Date.now()}`;
    const master = crypto.randomUUID() + crypto.randomUUID();
    const sessionKey = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const boot = async () => {
      const { handler, engine } = await createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { multiTenant: true },
        liveQuery: { fanout: "mongo" },
        engineAuth: {
          issuer: ea.url,
          clientId: "zenith",
          audience: AUD,
          libDir: LIB_DIR,
          sessionKey,
        },
      } as any);
      const srv = serve((req, info) => {
        (req as any).__socketAddr = info.remoteAddr;
        return handler!(req);
      });
      return { handler: handler!, srv, rooms: (engine as any).mediaRooms };
    };
    const a = await boot(), b = await boot();
    const call = async (
      method: string,
      path: string,
      body?: unknown,
      asMaster = true,
      token?: string,
    ) => {
      const req = new Request(`http://zenith.test${path}`, {
        method,
        headers: {
          "X-Parse-Application-Id": appId,
          "content-type": "application/json",
          ...(token ? { "X-Parse-Session-Token": token } : {}),
          ...(asMaster ? { "X-Parse-Master-Key": master } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      (req as any).__socketAddr = { hostname: asMaster ? "127.0.0.1" : "198.51.100.42" };
      const res = await a.handler(req);
      const json = await res.json().catch(() => null);
      assert(res.ok, `${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
      return json;
    };
    const mongo = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const watched: unknown[] = [];
    Zen.Cloud.beforeWatch((request) => {
      watched.push([request.user?.objectId, request.tenantId]);
    });
    try {
      const user = async (username: string) =>
        await call("POST", "/users", {
          username,
          email: `${username}@example.test`,
          password: "otra frase larga para zenith",
        }, false);
      const ana = await user("ana"), bob = await user("bob"), eve = await user("eve");
      for (const tenantId of ["acme", "globex"]) {
        await call("POST", "/tenants", { tenantId, name: tenantId });
      }
      for (const [t, u] of [["acme", ana], ["acme", bob], ["globex", eve]] as const) {
        await call("POST", `/tenants/${t}/members`, { userId: u.objectId, role: "member" });
      }
      const enter = async (on: typeof a, u: any, tenantId?: string) => {
        const c = await wsClient(on.srv.url(`/media/lobby?appId=${appId}`));
        c.send({ type: "join", sessionToken: u.sessionToken, tenantId });
        return c;
      };
      const wsAna = await enter(a, ana, "acme");
      await wsAna.nextOf("joined", 8000);
      const wsEve = await enter(a, eve, "globex");
      assertEquals((await wsEve.nextOf("joined", 8000)).participants, []);
      const wsBob = await enter(b, bob, "acme");
      assertEquals(
        (await wsBob.nextOf("joined", 8000)).participants.map((p: any) => p.participantId),
        [ana.objectId],
      );
      assertEquals((await wsAna.nextOf("peer_joined", 8000)).participantId, bob.objectId);
      assert(await wsEve.silent(1000), "the other customer hears nothing");
      const intruder = await enter(b, eve, "acme");
      assertEquals((await intruder.nextOf("error", 8000)).code, 119);
      assertEquals(watched, [
        [ana.objectId, "acme"],
        [eve.objectId, "globex"],
        [bob.objectId, "acme"],
      ]);
      const own = await enter(a, ana);
      await own.nextOf("joined", 8000);
      await a.rooms.check();
      await b.rooms.check();
      assert(await wsBob.silent(500), "nobody leaves while everything stands");

      const found = await mongo.db(appId).collection("_Session").find({ tokenHash: "x" }).explain();
      assert(JSON.stringify(found).includes("tokenHash_1"), "a session is found by an index");

      await call("DELETE", `/tenants/acme/members/${bob.objectId}`);
      await b.rooms.check();
      assertEquals((await wsBob.closed).code, 4003);
      assertEquals((await wsAna.nextOf("peer_left", 8000)).participantId, bob.objectId);

      await call("PUT", "/tenants/acme", { status: "suspended" });
      await a.rooms.check();
      assertEquals((await wsAna.closed).code, 4003);
      assert(await own.silent(500), "the room of no customer goes on");
      const late = await enter(a, ana, "acme");
      assertEquals((await late.nextOf("error", 8000)).code, 119);
      await call("POST", "/logout", {}, false, ana.sessionToken);
      // By itself, with the engine's own timer.
      assertEquals((await own.closed).code, 4001);
      await wsEve.close();
    } finally {
      Zen.Cloud.beforeWatch(() => {});
      await ea.stop();
      await a.srv.server.shutdown();
      await b.srv.server.shutdown();
      await mongo.db(appId).dropDatabase().catch(() => {});
      await mongo.close();
    }
  },
});
