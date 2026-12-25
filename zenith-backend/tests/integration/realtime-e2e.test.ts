/**
 * LiveQuery and the media room as an app serves them: `createZenithApp`'s handler behind Deno.serve (as `zen dev`
 * runs it), MongoDB and the real engine-auth. Writes go through `/classes` and `/batch`; the events arrive over a
 * real WebSocket, filtered by ACL.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=…
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";
import { serve, wsClient } from "./_ws.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PASSWORD = "otra frase larga para zenith";

Deno.test({
  name:
    "realtime e2e: LiveQuery events from /classes and /batch, media room, through the app handler",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    const appId = `rt${Date.now()}`;
    const master = crypto.randomUUID() + crypto.randomUUID();
    const { handler } = await createZenithApp({
      appId,
      masterKey: master,
      serverURL: "http://localhost:1/parse",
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
    } as any);
    // As zen.ts serves it: the real request, with the socket address for the pipeline.
    const srv = serve((req, info) => {
      (req as any).__socketAddr = info.remoteAddr;
      return handler!(req);
    });
    const call = async (
      method: string,
      path: string,
      o: { body?: unknown; token?: string; master?: boolean } = {},
    ) => {
      const headers: Record<string, string> = {
        "X-Parse-Application-Id": appId,
        "content-type": "application/json",
      };
      if (o.token) headers["X-Parse-Session-Token"] = o.token;
      if (o.master) headers["X-Parse-Master-Key"] = master;
      const req = new Request(`http://zenith.test${path}`, {
        method,
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
      });
      (req as any).__socketAddr = { hostname: o.master ? "127.0.0.1" : "198.51.100.40" };
      const r = await handler!(req);
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    try {
      const signup = async (name: string) => {
        const r = await call("POST", "/users", {
          body: { username: name, email: `${name}@example.test`, password: PASSWORD },
        });
        assertEquals(r.status, 201, JSON.stringify(r.body));
        return { id: r.body.objectId as string, token: r.body.sessionToken as string };
      };
      const ana = await signup("ana"), bob = await signup("bob");
      assertEquals(
        (await call("POST", "/schemas/Note", { master: true, body: { fields: {} } })).status,
        200,
      );

      // A plain GET of the socket route is not an upgrade.
      const plain = await fetch(`http://127.0.0.1:${srv.port}/livequery?appId=${appId}`);
      assertEquals(plain.status, 426);
      await plain.body?.cancel();

      const lq = async (token: string) => {
        const c = await wsClient(srv.url(`/livequery?appId=${appId}`));
        c.send({ op: "connect", applicationId: appId, sessionToken: token });
        await c.nextOf("connected");
        c.send({ op: "subscribe", requestId: 1, query: { className: "Note", where: {} } });
        await c.nextOf("subscribed");
        return c;
      };
      const anaWs = await lq(ana.token), bobWs = await lq(bob.token);

      // Ana's note without an ACL is hers alone: she hears about it, Bob does not.
      const created = await call("POST", "/classes/Note", {
        token: ana.token,
        body: { t: "mine" },
      });
      assertEquals(created.status, 201, JSON.stringify(created.body));
      const ev = await anaWs.nextOf("create");
      assertEquals(ev.object.objectId, created.body.objectId);
      assertEquals(ev.object.t, "mine");
      assert(await bobWs.silent(), "Bob must not hear about Ana's private note");

      // Ana shares it with Bob: for him it enters, for her it is an update.
      const shared = await call("PUT", `/classes/Note/${created.body.objectId}`, {
        token: ana.token,
        body: { ACL: { [ana.id]: { read: true, write: true }, [bob.id]: { read: true } } },
      });
      assertEquals(shared.status, 200, JSON.stringify(shared.body));
      assertEquals((await bobWs.nextOf("enter")).object.objectId, created.body.objectId);
      assertEquals((await anaWs.nextOf("update")).object.objectId, created.body.objectId);

      // /batch goes through the same path.
      const batch = await call("POST", "/batch", {
        token: bob.token,
        body: { requests: [{ method: "POST", path: "/classes/Note", body: { t: "bob's" } }] },
      });
      assertEquals(batch.status, 200, JSON.stringify(batch.body));
      assertEquals((await bobWs.nextOf("create")).object.t, "bob's");
      assert(await anaWs.silent());

      // Delete.
      await call("DELETE", `/classes/Note/${created.body.objectId}`, { token: ana.token });
      assertEquals((await bobWs.nextOf("delete")).object.objectId, created.body.objectId);

      // `_User` is for the master key.
      anaWs.send({ op: "subscribe", requestId: 2, query: { className: "_User", where: {} } });
      assertEquals((await anaWs.nextOf("error")).code, 119);
      await anaWs.close();
      await bobWs.close();

      // Media room: the session in the URL, as the SDK sends it.
      const join = async (token: string | undefined) => {
        const q = token ? `&sessionToken=${encodeURIComponent(token)}` : "";
        const c = await wsClient(srv.url(`/media/sala-1?appId=${appId}${q}`));
        c.send({ type: "join", username: "x", e2eeMode: "off" });
        return c;
      };
      const ma = await join(ana.token);
      assertEquals((await ma.nextOf("joined")).participantId, ana.id);
      const mb = await join(bob.token);
      await mb.nextOf("joined");
      assertEquals((await ma.nextOf("peer_joined")).participantId, bob.id);
      mb.send({ type: "offer", target: ana.id, sdp: { type: "offer", sdp: "v=0" } });
      const sig = await ma.nextOf("standard_signal");
      assertEquals(sig.senderId, bob.id);
      await mb.close();
      assertEquals((await ma.nextOf("peer_left")).participantId, bob.id);
      await ma.close();
      const anon = await join(undefined);
      assertEquals((await anon.nextOf("error")).code, 355);
      await anon.closed;
    } finally {
      await srv.server.shutdown();
      await ea.stop();
    }
  },
});

Deno.test({
  name: "realtime e2e: two replicas of one app, LiveQuery through the MongoDB fan-out",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    const appId = `rep${Date.now()}`;
    const master = crypto.randomUUID() + crypto.randomUUID();
    const sessionKey = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const boot = () =>
      createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: {},
        liveQuery: { fanout: "mongo" },
        engineAuth: {
          issuer: ea.url,
          clientId: "zenith",
          audience: AUD,
          libDir: LIB_DIR,
          sessionKey,
        },
      } as any);
    const a = await boot(), b = await boot();
    const srvB = serve((req, info) => {
      (req as any).__socketAddr = info.remoteAddr;
      return b.handler!(req);
    });
    const callA = async (
      method: string,
      path: string,
      o: { body?: unknown; token?: string; master?: boolean },
    ) => {
      const headers: Record<string, string> = {
        "X-Parse-Application-Id": appId,
        "content-type": "application/json",
      };
      if (o.token) headers["X-Parse-Session-Token"] = o.token;
      if (o.master) headers["X-Parse-Master-Key"] = master;
      const req = new Request(`http://zenith.test${path}`, {
        method,
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
      });
      (req as any).__socketAddr = { hostname: o.master ? "127.0.0.1" : "198.51.100.41" };
      const r = await a.handler!(req);
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    try {
      assertEquals((a.engine as any).liveQuery.fanoutKind(), "mongo");
      const signup = await callA("POST", "/users", {
        body: { username: "eva", email: "eva@example.test", password: PASSWORD },
      });
      assertEquals(signup.status, 201, JSON.stringify(signup.body));
      const token = signup.body.sessionToken as string;
      assertEquals(
        (await callA("POST", "/schemas/Note", { master: true, body: { fields: {} } })).status,
        200,
      );

      // Subscribed on replica B; the write lands on replica A.
      const ws = await wsClient(srvB.url(`/livequery?appId=${appId}`));
      ws.send({ op: "connect", applicationId: appId, sessionToken: token });
      await ws.nextOf("connected");
      ws.send({ op: "subscribe", requestId: 1, query: { className: "Note", where: {} } });
      await ws.nextOf("subscribed");

      const created = await callA("POST", "/classes/Note", { token, body: { t: "desde A" } });
      assertEquals(created.status, 201, JSON.stringify(created.body));
      const ev = await ws.nextOf("create", 5000);
      assertEquals(ev.object.objectId, created.body.objectId);
      assertEquals(ev.object.t, "desde A");
      // Still filtered on B by the ACL: a note readable only by another user does not arrive.
      const hidden = await callA("POST", "/classes/Note", {
        master: true,
        body: { t: "privada", ACL: { someoneElse: { read: true } } },
      });
      assertEquals(hidden.status, 201, JSON.stringify(hidden.body));
      assert(await ws.silent(1000), "the ACL is checked on the receiving replica");

      // Channels, with a rule of Cloud Code: a client on each replica, and the server.
      Zen.Channels.define(`e2e-${appId}:*`, {
        join: ({ user, match }) => match === user?.objectId,
      });
      const channel = `e2e-${appId}:${signup.body.objectId}`;
      const srvA = serve((req, info) => {
        (req as any).__socketAddr = info.remoteAddr;
        return a.handler!(req);
      });
      const other = await wsClient(srvA.url(`/livequery?appId=${appId}`));
      other.send({ op: "connect", applicationId: appId, sessionToken: token });
      await other.nextOf("connected");
      other.send({ op: "channel_join", requestId: 5, channel: `e2e-${appId}:someone` });
      assertEquals((await other.nextOf("error")).code, 119);
      for (const c of [ws, other]) {
        c.send({ op: "channel_join", requestId: 6, channel });
        await c.nextOf("channel_joined", 5000);
      }
      ws.send({ op: "channel_broadcast", channel, event: "chat", payload: "desde B" });
      assertEquals((await other.nextOf("channel_message", 5000)).payload, "desde B");
      const body = { channel, event: "aviso", payload: 1 };
      assertEquals((await callA("POST", "/zen/channels/broadcast", { token, body })).status, 403);
      const sent = await callA("POST", "/zen/channels/broadcast", { master: true, body });
      assertEquals(sent.status, 200, JSON.stringify(sent.body));
      assertEquals((await ws.nextOf("channel_message", 5000)).event, "aviso");
      const members = await callA("GET", `/zen/channels/members?channel=${channel}`, {
        master: true,
      });
      assertEquals(members.body.results.length, 2);
      await other.close();
      await srvA.server.shutdown();
      await ws.close();
    } finally {
      await (a.engine as any).liveQuery.close();
      await (b.engine as any).liveQuery.close();
      await srvB.server.shutdown();
      await ea.stop();
    }
  },
});
