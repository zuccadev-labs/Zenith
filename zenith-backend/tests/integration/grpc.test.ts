/**
 * The gRPC server of createZenithApp, with a client made from zenith.proto as any other language would: the routes
 * answer as over HTTP and refuse what HTTP refuses. Two apps share the port.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import * as grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import { MongoClient } from "mongodb";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";
import { FEDERATION, federationDefinition } from "../../src/traits/cluster/federation.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PROTO = new URL("../../src/traits/cluster/zenith.proto", import.meta.url).pathname;
const proto = loadSync(PROTO, { keepCase: true, defaults: true });
const Client = grpc.makeGenericClientConstructor(
  proto[FEDERATION] as grpc.ServiceDefinition,
  FEDERATION,
);

function freePort(): number {
  const l = Deno.listen({ port: 0, hostname: "127.0.0.1" });
  l.close();
  return (l.addr as Deno.NetAddr).port;
}

Deno.test("the engine's gRPC descriptor is zenith.proto", () => {
  const shape = (d: any) =>
    Object.entries(d[FEDERATION] ?? d).map(([name, m]: [string, any]) => [
      name,
      m.path,
      ...[m.requestType, m.responseType].map((t) =>
        t.type.field.map((f: any) => [f.name, f.number, f.type])
      ),
    ]);
  assertEquals(shape(federationDefinition), shape(proto));
});

Deno.test({
  name: "grpc: a real client runs the app's routes with the access of HTTP",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const port = freePort();
    const MASTER = "m".repeat(64);
    const READ_ONLY = "r".repeat(64);
    const stamp = Date.now();
    const ids = [`zit_grpc_a_${stamp}`, `zit_grpc_b_${stamp}`];
    const boot = (appId: string, extra = {}) =>
      createZenithApp({
        appId,
        masterKey: MASTER,
        readOnlyMasterKey: READ_ONLY,
        serverURL: "http://localhost:1409",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        topology: ["http", "grpc"],
        allowClientClassCreation: true,
        grpc: { port },
        ...extra,
      } as any);
    const apps = [await boot(ids[0]), await boot(ids[1])];
    Zen.Cloud.define("grpcHello", (r: any) => `hello ${r.params.name}`);
    const client = new Client(`127.0.0.1:${port}`, grpc.credentials.createInsecure()) as any;
    const call = (
      action: string,
      body?: unknown,
      headers: Record<string, string> = {},
      app = ids[0],
    ) => {
      const md = new grpc.Metadata();
      for (const [k, v] of Object.entries(headers)) md.set(k, v);
      return new Promise<any>((resolve, reject) =>
        client.Call(
          { targetAppId: app, action, payloadJson: body === undefined ? "" : JSON.stringify(body) },
          md,
          (e: Error | null, r: any) =>
            e ? reject(e) : resolve({ ...r, data: r.dataJson && JSON.parse(r.dataJson) }),
        )
      );
    };
    const master = { "x-parse-master-key": MASTER };
    const failsWith = async (code: grpc.status, run: () => Promise<unknown>) =>
      assertEquals(((await assertRejects(run)) as unknown as { code: number }).code, code);
    try {
      const pong = await new Promise<any>((ok, no) =>
        client.Ping({ nodeId: "x" }, (e: Error | null, r: unknown) => e ? no(e) : ok(r))
      );
      assertEquals(pong.alive, true);

      const made = await call("POST /classes/Post", { title: "uno" }, master);
      assertEquals([made.success, made.httpStatus], [true, 201]);
      const read = await call(`GET /classes/Post/${made.data.objectId}`, undefined, master);
      assertEquals(read.data.title, "uno");
      const list = await call('GET /classes/Post?where={"title":"uno"}&limit=1', undefined, master);
      assertEquals(list.data.results.length, 1);
      // Each app has its own data.
      const other = await call("GET /classes/Post", undefined, master, ids[1]);
      assertEquals(other.data.results, []);

      // As over HTTP: no key, a wrong one, and the master key through a proxy are refused.
      const refused = await call("GET /schemas");
      assertEquals([refused.success, refused.httpStatus], [false, 401]);
      assert(refused.error);
      assertEquals(
        (await call("GET /schemas", undefined, { "x-parse-master-key": "no" })).success,
        false,
      );
      assertEquals((await call("GET /schemas", undefined, master)).success, true);
      const proxied = await call("GET /schemas", undefined, {
        ...master,
        "x-forwarded-for": "9.9.9.9",
      });
      assertEquals(proxied.success, false);
      const missing = await call("GET /classes/Post/nope", undefined, master);
      assertEquals([missing.success, missing.errorCode, missing.httpStatus], [false, 101, 404]);

      // Read-only master access is read-only here too, with its secrets hidden.
      const readOnly = { "x-parse-master-key": READ_ONLY };
      await call("POST /classes/Post", { title: "dos", apiKey: "sk-1" }, master);
      const fields = { title: { type: "String" }, apiKey: { type: "String" } };
      await call("POST /schemas/Post", { className: "Post", fields }, master);
      const seen = await call('GET /classes/Post?where={"title":"dos"}', undefined, readOnly);
      assertEquals(seen.data.results[0].apiKey, "[redacted]");
      for (
        const [action, body] of [
          ["POST /classes/Post", { title: "tres" }],
          [`DELETE /classes/Post/${made.data.objectId}`],
          ["POST /schemas/Nope", { fields: {} }],
          ["POST /functions/grpcHello", { name: "Ana" }],
        ] as [string, unknown?][]
      ) {
        const r = await call(action, body, readOnly);
        assertEquals([r.success, r.errorCode, r.httpStatus], [false, 119, 403], action);
      }
      assertEquals((await call("GET /classes/Post", undefined, master)).data.results.length, 2);

      const fn = await call("POST /functions/grpcHello", { name: "Ana" }, master);
      assertEquals(fn.data, { result: "hello Ana" });

      await failsWith(grpc.status.NOT_FOUND, () => call("GET /health", undefined, {}, "nobody"));
      for (const bad of ["db.find", "get /classes/Post", "GET http://other/x", "GET //other/x"]) {
        await failsWith(grpc.status.INVALID_ARGUMENT, () => call(bad));
      }

      // The port is taken: the boot says so.
      const taken = Deno.listen({ port: 0, hostname: "127.0.0.1" });
      const used = (taken.addr as Deno.NetAddr).port;
      await assertRejects(() => boot(ids[0], { grpc: { port: used } }), Error, "cannot listen");
      taken.close();

      // One app leaves and the other goes on; the last one closes the port.
      await stopBackground(apps[0].engine as any);
      await failsWith(grpc.status.NOT_FOUND, () => call("GET /schemas", undefined, master));
      assertEquals((await call("GET /schemas", undefined, master, ids[1])).success, true);
      client.close();
      await stopBackground(apps[1].engine as any);
      await assertRejects(() => Deno.connect({ hostname: "127.0.0.1", port }));
    } finally {
      const db = await new MongoClient(MONGO!, { directConnection: true }).connect();
      for (const id of ids) await db.db(id).dropDatabase();
      await db.close();
    }
  },
});
