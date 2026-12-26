/**
 * A real Zenith for the browser tests of the SDK: the engine of this repository on MongoDB, with two classes anyone may
 * write. With ENGINE_AUTH_BIN and ZUTOOL_LIB_DIR it also has two users who can sign in; with an origin as its argument,
 * pages of that origin may have cookie sessions.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno run -A --unstable-kv --config zenith-backend/deno.json \
 *     sdk/Typescript/e2e/zenith.ts
 *
 * Prints `ready <json>` with its address, and drops its database when it ends.
 */
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../../zenith-backend/src/mod.ts";
import { AUD, BIN, EngineAuth, LIB_DIR, PASSWORD } from "../../../zenith-backend/tests/integration/_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO") ?? "mongodb://127.0.0.1:27017";
const appId = `sdk${Date.now()}`;
const masterKey = crypto.randomUUID() + crypto.randomUUID();
const origin = Deno.args[0];
const ea = !BIN || !LIB_DIR ? null : await (origin ? EngineAuth.start({ sign: {} }, { socket: true }) : EngineAuth.start());
// deno-lint-ignore no-explicit-any
const { handler } = await createZenithApp({
  appId,
  masterKey,
  serverURL: "http://127.0.0.1:1",
  port: 1,
  databaseURI: `${MONGO}/${appId}?directConnection=true`,
  features: { e2ee_media: true },
  // The tests may be repeated in a row, all from this machine.
  rateLimit: { requestsPerMinute: 100_000 },
  ...(ea
    ? {
      engineAuth: {
        issuer: ea.url,
        clientId: "zenith",
        audience: AUD,
        libDir: LIB_DIR,
        sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
        ...(origin ? { accountSocket: ea.socket, cookieSessions: { origins: [origin], accessSeconds: 60 } } : {}),
      },
    }
    : {}),
} as any);
const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req, info) => {
  // deno-lint-ignore no-explicit-any
  (req as any).__socketAddr = info.remoteAddr;
  return handler!(req);
});
const url = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;

const post = async (path: string, body: unknown, master = true) => {
  const res = await fetch(url + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Parse-Application-Id": appId,
      ...(master ? { "X-Parse-Master-Key": masterKey } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  await res.body?.cancel();
};

async function close() {
  await server.shutdown().catch(() => {});
  const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
  await client.db(appId).dropDatabase();
  await client.close();
  // deno-lint-ignore no-explicit-any
  await (ea as any)?.stop?.();
  Deno.exit(0);
}
for (const s of ["SIGINT", "SIGTERM"] as const) Deno.addSignalListener(s, close);

try {
  const classLevelPermissions = Object.fromEntries(
    ["find", "get", "count", "create", "update", "delete"].map((op) => [op, { "*": true }]),
  );
  await post("/schemas/List", { fields: { name: { type: "String" } }, classLevelPermissions });
  await post("/schemas/Note", {
    fields: { title: { type: "String" }, n: { type: "Number" }, list: { type: "Pointer", targetClass: "List" } },
    classLevelPermissions,
  });
  if (ea) {
    for (const username of ["ana", "luis"]) {
      await post("/users", { username, email: `${username}@example.test`, password: PASSWORD }, false);
    }
  }
  console.log(`ready ${JSON.stringify({ url, appId, users: !!ea, password: PASSWORD })}`);
} catch (e) {
  console.error(e);
  await close();
}
