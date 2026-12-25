/**
 * The engine embedded as its front page shows: `Deno.serve({ port }, handler)`, with nothing around it. The master key
 * works from this machine because the handler reads the client's address from `Deno.serve`.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 deno test -A --unstable-kv tests/integration/embedded-server.test.ts
 */
import { assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");

Deno.test({
  name: "Deno.serve(handler): the master key works from localhost, and never without an address",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const appId = `embed_${crypto.randomUUID().slice(0, 8)}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const { handler } = await createZenithApp({
      appId,
      masterKey,
      databaseURI: `${MONGO}/${appId}?directConnection=true`,
      serverURL: "http://localhost:1409",
      port: 1409,
    });
    const headers = {
      "X-Parse-Application-Id": appId,
      "X-Parse-Master-Key": masterKey,
      "Content-Type": "application/json",
    };
    const body = JSON.stringify({ title: "Buy milk", done: false });

    const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, handler!);
    try {
      const url = `http://127.0.0.1:${server.addr.port}/classes/Todo`;
      const saved = await fetch(url, { method: "POST", headers, body });
      assertEquals([saved.status, typeof (await saved.json()).objectId], [201, "string"]);
      const proxied = await fetch(url, {
        method: "POST",
        headers: { ...headers, "X-Forwarded-For": "203.0.113.7" },
        body,
      });
      await proxied.body?.cancel();
      assertEquals(proxied.ok, false);
    } finally {
      await server.shutdown();
    }

    const remote = { transport: "tcp", hostname: "203.0.113.7", port: 1 } as const;
    for (const info of [undefined, { remoteAddr: remote }]) {
      const refused = await handler!(
        new Request("http://localhost:1409/classes/Todo", { method: "POST", headers, body }),
        info,
      );
      await refused.body?.cancel();
      assertEquals(refused.ok, false);
    }
  },
});
