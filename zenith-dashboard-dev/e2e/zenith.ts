/**
 * A real Zenith for trying the dashboard: the engine of this repository on MongoDB, with sample data. With
 * ENGINE_AUTH_BIN and ZUTOOL_LIB_DIR it also has users who can sign in ("browse as").
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017 deno run -A --unstable-kv --config zenith-backend/deno.json \
 *     zenith-dashboard-dev/e2e/zenith.ts [port]
 *
 * Prints `ready <json>` with its address, and drops its database when it ends.
 */
import { createZenithApp } from "../../zenith-backend/src/mod.ts";
import { fakeEnginePush } from "../../zenith-backend/tests/unit/_fake_engine_push.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "../../zenith-backend/tests/integration/_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO") ?? "mongodb://127.0.0.1:27017";
const port = Number(Deno.args[0] ?? 0);
const appId = `dash${Date.now()}`;
const masterKey = crypto.randomUUID() + crypto.randomUUID();
const readOnlyMasterKey = crypto.randomUUID();
const databaseURI = `${MONGO}/${appId}?directConnection=true`;

const ea = BIN && LIB_DIR ? await EngineAuth.start({}, { socket: true }) : null;
// The shape of engine-push, without sending anything.
const push = await fakeEnginePush();
Deno.env.set("ENGINE_PUSH_SOCKET", push.path);
/**
 * A model of our own with OpenAI's API: it says what it was told, so a test can read it. With tools, it reads the tags
 * and then does the worst it could: it asks to delete them all.
 */
const model = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
  const { messages, tools } = await req.json();
  const step = messages.slice(messages.findLastIndex((m: { role: string }) => m.role === "user")).length;
  const wants = tools && [["find_objects", { className: "Tag" }], ["delete_objects", { className: "Tag", where: {} }]][Math.floor(step / 2)];
  if (wants) {
    return Response.json({
      id: "1",
      object: "chat.completion",
      model: "echo",
      choices: [{
        index: 0,
        message: {
          role: "assistant",
          content: null,
          tool_calls: [{ id: `c${step}`, type: "function", function: { name: wants[0], arguments: JSON.stringify(wants[1]) } }],
        },
        finish_reason: "tool_calls",
      }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  }
  const told = messages.map((m: { role: string; content: unknown }) => `${m.role}: ${JSON.stringify(m.content)}`).join("\n");
  return Response.json({
    id: "1",
    object: "chat.completion",
    model: "echo",
    choices: [{ index: 0, message: { role: "assistant", content: `I was told\n${told}` }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
});
// A CAPTCHA provider of our own, for the widget that the test puts in place of hCaptcha's. Off until a test turns it on.
Deno.env.set("ZENITH_CAPTCHA_SECRET", "for the double");
const captcha = {
  provider: {
    name: "double",
    verify: ({ token }: { token: string }) =>
      Promise.resolve(token.startsWith("solved-") ? { result: "passed", hostname: "127.0.0.1" } : { result: "refused", codes: [] }),
  },
  hostnames: ["127.0.0.1"],
  routes: ["login"],
};
// deno-lint-ignore no-explicit-any
const { engine, handler } = await createZenithApp({
  appId,
  masterKey,
  readOnlyMasterKey,
  serverURL: `http://127.0.0.1:${port}`,
  port,
  databaseURI,
  cloudCodePath: new URL("./cloud/main.ts", import.meta.url).pathname,
  cloudCodeSource: true,
  security: { enableCheck: true },
  captcha,
  aiConfig: {
    providers: {
      echo: { kind: "openai-compatible", baseURL: `http://127.0.0.1:${model.addr.port}/v1`, model: "echo" },
    },
  },
  features: JSON.parse(
    Deno.env.get("E2E_FEATURES") ??
      '{"admin":true,"push":true,"multiTenant":true,"licenses":true,"metering":true,"compliance":true,"ai":true,"captcha":true,"gdpr":true,"iot":true}',
  ),
  ...(ea
    ? {
      engineAuth: {
        issuer: ea.url,
        accountSocket: ea.socket,
        clientId: "zenith",
        audience: AUD,
        libDir: LIB_DIR,
        sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
      },
    }
    : {}),
} as any);
// A migration of the project, still pending: the engine's own ran at boot.
// deno-lint-ignore no-explicit-any
(engine as any).migrations.register({ name: "100_sample", up: async () => {}, down: async () => {} });

const server = Deno.serve({ hostname: "127.0.0.1", port, onListen: () => {} }, (req, info) => {
  // deno-lint-ignore no-explicit-any
  (req as any).__socketAddr = info.remoteAddr;
  return handler!(req);
});
const url = `http://127.0.0.1:${(server.addr as Deno.NetAddr).port}`;

const call = async (method: string, path: string, body?: unknown, master = true) => {
  const res = await fetch(url + path, {
    method,
    headers: {
      "X-Parse-Application-Id": appId,
      ...(master ? { "X-Parse-Master-Key": masterKey } : {}),
      ...(body instanceof Uint8Array ? { "content-type": "image/png" } : { "content-type": "application/json" }),
    },
    body: body instanceof Uint8Array ? body as Uint8Array<ArrayBuffer> : body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
};

const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGNgYPiPB41KY0MADjtjnVd5oCgAAAAASUVORK5CYII="),
  (c) => c.charCodeAt(0),
);
const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });
const PUBLIC = { "*": { read: true } };

async function seed() {
  await call("POST", "/schemas/Supplier", { fields: { name: { type: "String" }, country: { type: "String" } } });
  await call("POST", "/schemas/Tag", { fields: { label: { type: "String" } } });
  await call("POST", "/schemas/Product", {
    fields: {
      name: { type: "String", required: true },
      price: { type: "Number" },
      available: { type: "Boolean" },
      releasedAt: { type: "Date" },
      supplier: { type: "Pointer", targetClass: "Supplier" },
      tags: { type: "Relation", targetClass: "Tag" },
      sizes: { type: "Array" },
      specs: { type: "Object" },
      photo: { type: "File" },
      warehouse: { type: "GeoPoint" },
      deliveryArea: { type: "Polygon" },
      checksum: { type: "Bytes" },
      costPrice: { type: "Number" },
    },
  });
  await call("POST", "/schemas/Empty", { fields: { title: { type: "String" } } });
  const suppliers = [];
  for (const [name, country] of [["Aceros del Norte", "ES"], ["Lumen Works", "DE"], ["Taller Ribera", "PT"]]) {
    suppliers.push(await call("POST", "/classes/Supplier", { name, country, ACL: PUBLIC }));
  }
  const tags = [];
  for (const label of ["new", "sale", "outdoor", "kitchen", "refurbished"]) {
    tags.push(await call("POST", "/classes/Tag", { label, ACL: PUBLIC }));
  }
  const photo = await call("POST", "/files/lamp.png", PNG);
  const names = ["Desk lamp", "Steel shelf", "Garden chair", "Kitchen scale", "Wall clock", "Tool box", "Reading light"];
  for (let i = 0; i < 230; i++) {
    const p = await call("POST", "/classes/Product", {
      name: `${names[i % names.length]} ${100 + i}`,
      price: Math.round((9.5 + (i * 37) % 180) * 100) / 100,
      ...(i % 11 ? { available: i % 3 !== 0 } : {}),
      releasedAt: { __type: "Date", iso: new Date(Date.UTC(2026, i % 12, 1 + i % 27, 9, 30)).toISOString() },
      supplier: ptr("Supplier", suppliers[i % 3].objectId),
      sizes: ["S", "M", "L"].slice(0, 1 + i % 3),
      specs: { weight: 1 + i % 9, colour: ["black", "white", "red"][i % 3], care: { washable: i % 2 === 0 } },
      ...(i % 4 === 0 ? { photo: { __type: "File", name: photo.name } } : {}),
      warehouse: { __type: "GeoPoint", latitude: 40.4 + (i % 10) / 10, longitude: -3.7 + (i % 7) / 10 },
      deliveryArea: { __type: "Polygon", coordinates: [[40, -4], [40, -3], [41, -3], [40, -4]] },
      checksum: { __type: "Bytes", base64: btoa(`product-${i}`) },
      costPrice: 5 + i % 60,
      ACL: i % 5 ? PUBLIC : {},
    });
    if (i < 3) {
      await call("PUT", `/classes/Product/${p.objectId}`, {
        tags: { __op: "AddRelation", objects: tags.slice(0, 2 + i).map((t) => ptr("Tag", t.objectId)) },
      });
    }
  }
  await call("PUT", "/config", { params: { welcome: "Hello", maxItems: 20 }, masterKeyOnly: { maxItems: true } });
  await call("POST", "/classes/_Installation", { deviceType: "android", deviceToken: "t".repeat(64), installationId: crypto.randomUUID() });
  await call("POST", "/tenants", { tenantId: "acme", name: "Acme SA" });
  await call("POST", "/licenses", { tenantId: "acme", app: "store", plan: "team" });
  await call("POST", "/zen/automation/rules", {
    name: "Tag every new supplier",
    trigger: { event: "Supplier.created" },
    actions: [{ type: "add_tag", params: { tag: "new" } }],
  });
  if (ea) {
    for (const username of ["ana", "luis", "zoe"]) {
      await call("POST", "/users", { username, email: `${username}@example.test`, password: "una frase larga y fácil" }, false);
    }
  }
}

const mongo = async () => {
  const { MongoClient } = await import("../../zenith-backend/node_modules/mongodb/lib/index.js").catch(() => import("mongodb"));
  return await new MongoClient(`${MONGO}/?directConnection=true`).connect();
};
/** The app's signing key, for a dashboard that mints its own tokens instead of holding the master key. */
async function signingKey(): Promise<string> {
  const client = await mongo();
  const keys = await client.db(appId).collection("_GlobalConfig").findOne({ _id: "jwt_keys" });
  await client.close();
  return keys.privateKey;
}

/** Whether this engine-auth can list and close sessions: 0.1.13 or later. */
async function sessions(): Promise<boolean> {
  if (!ea) return false;
  const { results } = await call("GET", "/classes/_User?limit=1");
  return await call("GET", `/account/users/${results[0].objectId}/sessions`).then(() => true, () => false);
}

let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await server.shutdown().catch(() => {});
  const client = await mongo();
  await client.db(appId).dropDatabase();
  await client.close();
  // deno-lint-ignore no-explicit-any
  await (ea as any)?.stop?.();
  Deno.exit(0);
}
for (const s of ["SIGINT", "SIGTERM"] as const) Deno.addSignalListener(s, close);

/** Whether this engine talks to the model above: engines without provider configuration do not list it. */
const assistant = () =>
  call("GET", "/ai/providers").then((r) => r.results?.some((p: { name: string }) => p.name === "echo") ?? false, () => false);

try {
  await seed();
  await call("PUT", "/zen/features/captcha", { enabled: false });
  console.log(`ready ${JSON.stringify({ url, appId, masterKey, readOnlyMasterKey, signingKey: await signingKey(), users: !!ea, sessions: await sessions(), assistant: await assistant() })}`);
} catch (e) {
  console.error(e);
  await close();
}
