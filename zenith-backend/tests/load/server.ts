/**
 * The server the load tests hit: a normal app on MongoDB with one open class, in production mode and with the
 * per-address limit raised, because k6 sends everything from one address.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 PORT=14090 deno run -A --unstable-kv tests/load/server.ts
 */
import { createZenithApp, shutdownOnSignal } from "../../src/mod.ts";

const mongo = Deno.env.get("ZENITH_TEST_MONGO");
if (!mongo) throw new Error("Set ZENITH_TEST_MONGO.");
const port = Number(Deno.env.get("PORT") ?? 14090);
const appId = Deno.env.get("LOAD_APP_ID") ?? "load";
const masterKey = crypto.randomUUID() + crypto.randomUUID();

const { engine, handler } = await createZenithApp({
  appId,
  masterKey,
  // Only to create the class below: requests from outside never count as local (see `at`).
  masterKeyOverHttp: true,
  serverURL: `http://127.0.0.1:${port}`,
  port,
  databaseURI: `${mongo}/${appId}?directConnection=true`,
  rateLimit: { store: "memory", requestsPerMinute: 1_000_000 },
  liveQuery: { classNames: ["LoadItem"] },
  features: {},
  // deno-lint-ignore no-explicit-any
} as any);

const at = (req: Request, hostname: string) => {
  (req as unknown as { __socketAddr: unknown }).__socketAddr = { hostname };
  return handler!(req);
};
const open = { "*": true };
const schema = await at(
  new Request(`http://127.0.0.1:${port}/schemas/LoadItem`, {
    method: "POST",
    headers: {
      "X-Parse-Application-Id": appId,
      "X-Parse-Master-Key": masterKey,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      className: "LoadItem",
      fields: { name: { type: "String" }, value: { type: "Number" }, group: { type: "String" } },
      // The query of the mix: without it each one reads the whole class, which grows during the run.
      indexes: { group_newest: { group: 1, createdAt: -1 } },
      classLevelPermissions: { find: open, get: open, count: open, create: open, update: open },
    }),
  }),
  "127.0.0.1",
);
if (!schema.ok && schema.status !== 400) throw new Error(`schema: ${await schema.text()}`);

const server = Deno.serve({ port, hostname: "0.0.0.0" }, (req, info) => {
  if (new URL(req.url).pathname === "/healthz") return Response.json({ status: "ok" });
  // Never the master key from here: k6 is a client like any other.
  return at(
    req,
    info.remoteAddr.hostname === "127.0.0.1" ? "198.51.100.1" : info.remoteAddr.hostname,
  );
});
shutdownOnSignal(() => server, [engine as unknown as Record<string, unknown>]);
console.log("load server ready");
