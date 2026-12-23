/**
 * LiveQuery with an API key and a session token together: the key's scopes still bound what the socket may do, as
 * on REST (router.ts `denied`), and a device key never carries a person's session (pipeline.ts).
 */
import { assertEquals } from "@std/assert";
import { createLiveQueryServer } from "../../src/traits/realtime/livequery.ts";
import { serve, wsClient } from "../integration/_ws.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

function server(apiKey: { id: string; scopes: string[]; kind?: "device" }) {
  const lq = createLiveQueryServer({
    schema: { resolve: async (c: string) => ({ className: c }) } as Any,
    authenticate: async (t: string) =>
      t === "r:good" ? { master: false, user: { objectId: "u1", roles: [] } } : null,
    runTrigger: async () => ({ ran: false }),
    log: () => {},
  });
  const ctx = {
    appId: "app",
    clientIp: "203.0.113.9",
    apiKey: { ...apiKey, metadata: {} },
    principal: { kind: "apiKey", keyId: apiKey.id, scopes: apiKey.scopes, metadata: {} },
  };
  const srv = serve((req) => lq.handleUpgrade(req, ctx as Any));
  return {
    srv,
    stop: async () => {
      lq.closeAll();
      await srv.server.shutdown();
    },
  };
}

const subscribe = { op: "subscribe", requestId: 1, query: { className: "Board", where: {} } };

Deno.test("LiveQuery: a session beside an API key without data:subscribe does not lift the key's scopes", async () => {
  const { srv, stop } = server({ id: "k1", scopes: ["data:read"] });
  try {
    // The session in connect.
    const c = await wsClient(srv.url("/livequery"));
    c.send({ op: "connect", applicationId: "app", sessionToken: "r:good" });
    assertEquals((await c.next()).op, "connected");
    c.send(subscribe);
    const err = await c.next();
    assertEquals([err.op, err.requestId, err.code], ["error", 1, 119]);
    await c.close();
    // The session in subscribe.
    const d = await wsClient(srv.url("/livequery"));
    d.send({ op: "connect", applicationId: "app" });
    assertEquals((await d.next()).op, "connected");
    d.send({ ...subscribe, sessionToken: "r:good" });
    assertEquals((await d.next()).code, 119);
    await d.close();
  } finally {
    await stop();
  }
});

Deno.test("LiveQuery: a session beside a subscribing API key subscribes", async () => {
  const { srv, stop } = server({ id: "k2", scopes: ["data:subscribe", "data:read"] });
  try {
    const c = await wsClient(srv.url("/livequery"));
    c.send({ op: "connect", applicationId: "app", sessionToken: "r:good" });
    assertEquals((await c.next()).op, "connected");
    c.send(subscribe);
    assertEquals((await c.next()).op, "subscribed");
    await c.close();
  } finally {
    await stop();
  }
});

Deno.test("LiveQuery: a device key never carries a user session", async () => {
  const { srv, stop } = server({
    id: "k3",
    scopes: ["data:subscribe", "data:read"],
    kind: "device",
  });
  try {
    const c = await wsClient(srv.url("/livequery"));
    c.send({ op: "connect", applicationId: "app", sessionToken: "r:good" });
    const err = await c.next();
    assertEquals([err.op, err.code], ["error", 119]);
    assertEquals((await c.closed).code, 4003);
  } finally {
    await stop();
  }
});
