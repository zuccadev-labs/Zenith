/**
 * A real Zenith for trying the dashboard: the engine of this repository on MongoDB, with the business pieces on, one
 * person per role and two customers. The people sign in through engine-auth, so it needs ENGINE_AUTH_BIN and
 * ZUTOOL_LIB_DIR.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=… \
 *     deno run -A --unstable-kv --config zenith-backend/deno.json zenith-dashboard-admin/e2e/zenith.ts [origin]
 *
 * `origin` is the dashboard's address, which engine-auth has to know for passkeys. Prints `ready <json>` with its own
 * address, and drops its database when it ends.
 */
import { createZenithApp } from "../../zenith-backend/src/mod.ts";
import { AUD, EngineAuth, LIB_DIR, PASSWORD } from "../../zenith-backend/tests/integration/_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO") ?? "mongodb://127.0.0.1:27017";
const origin = Deno.args[0] ?? "http://localhost:4041";
const appId = `admin${Date.now()}`;
const masterKey = crypto.randomUUID() + crypto.randomUUID();

const ea = await EngineAuth.start({
  mfa: { totp: true, providers: ["local"], issuerLabel: "Zenith test" },
  webauthn: { rpId: "localhost", rpName: "Zenith test", origins: [origin], passwordless: true, secondFactor: true },
}, { socket: true });

const nothing = () => Promise.resolve();
const nowhere = { sendMail: nothing, sendPasswordResetEmail: nothing, sendVerificationEmail: nothing };

const { handler } = await createZenithApp({
  appId,
  masterKey,
  serverURL: "http://127.0.0.1:1409",
  port: 1409,
  databaseURI: `${MONGO}/${appId}?directConnection=true`,
  cloudCodePath: new URL("./cloud/main.ts", import.meta.url).pathname,
  // The dashboard's server is the proxy in front: the caller's address comes from it.
  trustedProxies: ["127.0.0.1"],
  features: JSON.parse(
    Deno.env.get("E2E_FEATURES") ??
      '{"admin":true,"multiTenant":true,"licenses":true,"metering":true,"compliance":true,"cms":true,"workflow":true,"segmentation":true,"featureFlags":true}',
  ),
  // Without them the engine does not let anyone change their password: it has to tell them by mail.
  email: { from: "Lumen <no-reply@example.test>", adapter: nowhere },
  accountLinks: { resetPassword: `${origin}/r?t={token}`, verifyEmail: `${origin}/v?t={token}` },
  cms: { tenantRoles: { admin: ["cms:read", "cms:edit"] } },
  engineAuth: {
    issuer: ea.url,
    accountSocket: ea.socket,
    clientId: "zenith",
    audience: AUD,
    libDir: LIB_DIR,
    sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
    passkeys: true,
    mfa: { enabled: true, requiredRoles: ["must-have-code"] },
  },
  // deno-lint-ignore no-explicit-any
} as any);

const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, (req, info) => {
  // deno-lint-ignore no-explicit-any
  (req as any).__socketAddr = info.remoteAddr;
  return handler!(req);
});
const url = `http://127.0.0.1:${server.addr.port}`;

const call = async (method: string, path: string, body?: unknown, token?: string, tenant?: string) => {
  const res = await fetch(url + path, {
    method,
    headers: {
      "X-Parse-Application-Id": appId,
      "content-type": "application/json",
      ...(tenant ? { "Zen-Tenant-Id": tenant } : {}),
      ...(token === undefined ? { "X-Parse-Master-Key": masterKey } : token ? { "X-Parse-Session-Token": token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
};

/** Who there is: the role each one has, if any. */
const PEOPLE: Record<string, string | null> = {
  sofia: "superadmin",
  andres: "admin",
  berta: "billing",
  samuel: "support",
  vera: "viewer",
  // Must sign in with a second factor and has none yet.
  mario: "must-have-code",
  // No role: a customer of the business, and a colleague nobody has given access to.
  carla: null,
  nadia: null,
  // For the tests that change the account itself.
  tomas: "viewer",
  pilar: "viewer",
};

async function seed() {
  await call("POST", "/roles", { name: "must-have-code", ACL: {}, permissions: ["users:read"] });
  const ids: Record<string, string> = {};
  let carla = "";
  for (const [username, role] of Object.entries(PEOPLE)) {
    const { objectId, sessionToken } = await call("POST", "/users", {
      username,
      email: `${username}@example.test`,
      password: PASSWORD,
    }, "");
    ids[username] = objectId;
    if (username === "sofia") await sales(sessionToken);
    else if (username === "carla") carla = sessionToken;
    else await call("POST", "/logout", {}, sessionToken);
    if (!role) continue;
    const { results } = await call("GET", `/roles?where=${encodeURIComponent(JSON.stringify({ name: role }))}`);
    await call("PUT", `/roles/${results[0].objectId}`, {
      users: { __op: "AddRelation", objects: [{ __type: "Pointer", className: "_User", objectId }] },
    });
  }
  await call("POST", "/tenants", { tenantId: "acme", name: "Aceros del Norte" });
  await call("POST", "/tenants", { tenantId: "globex", name: "Lumen Works" });
  await call("POST", "/tenants", { tenantId: "ribera", name: "Taller Ribera" });
  await call("PUT", "/tenants/ribera", { status: "suspended" });
  await call("POST", "/tenants/acme/members", { userId: ids.carla, role: "admin" });
  await call("POST", "/licenses", { tenantId: "acme", app: "store", plan: "team" });
  await call("POST", "/licenses", { tenantId: "globex", app: "store", plan: "solo" });
  // A customer at work: carla, in her company.
  for (let i = 0; i < 3; i++) await call("GET", "/zen/notifications", undefined, carla, "acme");
  await call("POST", "/logout", {}, carla);
  for (
    const [title, body] of [["Order 1042 is ready", "Pick it up from Monday."], [
      "New price list",
      "Valid from January.",
    ]]
  ) {
    await call("POST", "/zen/notifications", { userId: ids.sofia, type: "info", title, body });
  }
  return ids;
}

/** What sofia has in her CRM. */
async function sales(token: string) {
  for (
    const [title, stage, amount] of [["Shelving for the new hall", "proposal", 12400], [
      "Lamps, spring order",
      "negotiation",
      3150.5,
    ]]
  ) {
    await call("POST", "/zen/crm/deals", { title, stage, amount, currency: "EUR" }, token);
  }
  await call("POST", "/zen/tasks", { title: "Call Aceros del Norte", status: "todo" }, token);
}

let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await server.shutdown().catch(() => {});
  const { MongoClient } = await import("mongodb");
  const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
  await client.db(appId).dropDatabase();
  await client.close();
  await ea.stop();
  Deno.exit(0);
}
for (const s of ["SIGINT", "SIGTERM"] as const) Deno.addSignalListener(s, close);

try {
  const ids = await seed();
  console.log(`ready ${JSON.stringify({ url, appId, masterKey, password: PASSWORD, ids })}`);
} catch (e) {
  console.error(e);
  await close();
}
