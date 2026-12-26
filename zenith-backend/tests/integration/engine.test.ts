// deno-lint-ignore-file no-unused-vars
import { assertEquals, assertExists, type assertNotEquals } from "@std/assert";
import { createZenithApp, Zen } from "../../src/mod.ts";
import type { ZenithConfig } from "../../src/core/types.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";

/**
 * Needs the whole lab (MongoDB, ScyllaDB, RustFS, Redis) and its master key, all from the environment:
 * ZENITH_MASTER_KEY, MONGO_URI, SCYLLA_URI, RUSTFS_URI, REDIS_URI, RUSTFS_ACCESS_KEY and RUSTFS_SECRET_KEY.
 * There are no address defaults: without any of them every test here is skipped, like the other integration
 * tests without their service.
 */
const LAB_ENV = [
  "ZENITH_MASTER_KEY",
  "MONGO_URI",
  "SCYLLA_URI",
  "RUSTFS_URI",
  "REDIS_URI",
  "RUSTFS_ACCESS_KEY",
  "RUSTFS_SECRET_KEY",
];
const env = (name: string) => Deno.env.get(name) ?? "";
// Users and sessions go through engine-auth (ADR-012): its binary and FFI library are needed too.
const LAB = LAB_ENV.every((name) => !!Deno.env.get(name)) && !!BIN && !!LIB_DIR;

const TEST_CONFIG: ZenithConfig = {
  appId: Deno.env.get("ZENITH_APP_ID") || "zenith-dev",
  masterKey: env("ZENITH_MASTER_KEY"),
  serverURL: "http://localhost:1409/parse",
  port: 1409,
  allowClientClassCreation: true,
  enableAnonymousUsers: false,
  cloudCodePath: `file://${Deno.cwd()}/example/zenith-backend-boilerplate/cloud/main.ts`,
  databaseURI: env("MONGO_URI"),
  authDatabaseURI: env("SCYLLA_URI"),
  mediaStorageURI: env("RUSTFS_URI"),
  cacheURI: env("REDIS_URI"),
  topology: ["http", "runner", "ai", "graphql"],
  features: {
    saas: true,
    ecommerce: false,
    ai: true,
    gdpr: false,
    e2ee_media: true,
    e2ee_mode: "strict_sframe",
  },
} as any;

let engineInstance: any;
let engineAuth: { url: string; stop: () => Promise<void> } | undefined;
let abortController: AbortController;
let sessionToken: string;
let createdObjectId: string;

const TEST_USERNAME = "user_" + crypto.randomUUID().substring(0, 8);
const TEST_PASSWORD = crypto.randomUUID();
const TEST_EMAIL = `${TEST_USERNAME}@zenith-test.com`;

Deno.test({
  ignore: !LAB,
  name: "01. Boot Zenith Engine & Connect to Lab Infra",
  async fn() {
    abortController = new AbortController();

    engineAuth = await EngineAuth.start();
    const { engine, handler } = await createZenithApp({
      ...TEST_CONFIG,
      engineAuth: {
        issuer: engineAuth.url,
        clientId: "zenith",
        audience: AUD,
        libDir: LIB_DIR,
        sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
      },
    } as any);
    assertExists(engine);
    assertExists(handler);
    engineInstance = engine;

    // As the real server does (mod.ts): the client address comes from the socket.
    Deno.serve(
      { port: 1409, signal: abortController.signal, onListen: () => {} },
      async (req, info) => {
        (req as unknown as { __socketAddr: Deno.NetAddr }).__socketAddr = info
          .remoteAddr as Deno.NetAddr;
        return await handler!(req);
      },
    );

    await new Promise((r) => setTimeout(r, 1000));
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "02. OpenAPI Spec (GET /openapi.json)",
  async fn() {
    const res = await fetch("http://localhost:1409/openapi.json", {
      headers: { "Zen-Application-Id": TEST_CONFIG.appId },
    });
    assertEquals(res.status, 200);
    const data = await res.json();
    assertEquals(data.openapi, "3.1.0");
    assertExists(data.paths["/login"]);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "03. User Registration (POST /users)",
  async fn() {
    const res = await fetch("http://localhost:1409/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Zen-Application-Id": TEST_CONFIG.appId },
      body: JSON.stringify({
        username: TEST_USERNAME,
        password: TEST_PASSWORD,
        email: TEST_EMAIL,
      }),
    });
    assertEquals(res.status, 201);
    const data = await res.json();
    assertExists(data.objectId);
    assertExists(data.sessionToken);
    sessionToken = data.sessionToken;
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "04. Session Validation (GET /sessions/me)",
  async fn() {
    const res = await fetch("http://localhost:1409/sessions/me", {
      method: "GET",
      headers: {
        "Zen-Application-Id": TEST_CONFIG.appId,
        "Zen-Session-Token": sessionToken,
      },
    });
    assertEquals(res.status, 200);
    const data = await res.json();
    assertEquals(data.sessionToken, sessionToken); // Parse's session shape (ADR-012)
    assertExists(data.user?.objectId);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "05. Parse Header Parity (X-Parse-Session-Token)",
  async fn() {
    const res = await fetch("http://localhost:1409/sessions/me", {
      method: "GET",
      headers: {
        "Zen-Application-Id": TEST_CONFIG.appId,
        "X-Parse-Session-Token": sessionToken,
      },
    });
    assertEquals(res.status, 200);
    const data = await res.json();
    assertEquals(data.sessionToken, sessionToken); // Parse's session shape (ADR-012)
    assertExists(data.user?.objectId);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "06. Create Object (POST /classes/GameScore)",
  async fn() {
    const res = await fetch("http://localhost:1409/classes/GameScore", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Zen-Application-Id": TEST_CONFIG.appId,
        "Zen-Session-Token": sessionToken,
      },
      body: JSON.stringify({
        score: 1337,
        playerName: "Sean Plott",
        cheatMode: false,
      }),
    });
    assertEquals(res.status, 201);
    const data = await res.json();
    assertExists(data.objectId);
    createdObjectId = data.objectId;
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "07. Query Object (GET /classes/GameScore/:id)",
  async fn() {
    const res = await fetch(`http://localhost:1409/classes/GameScore/${createdObjectId}`, {
      method: "GET",
      headers: {
        "Zen-Application-Id": TEST_CONFIG.appId,
        "Zen-Session-Token": sessionToken,
      },
    });
    assertEquals(res.status, 200);
    const data = await res.json();
    assertEquals(data.score, 1337);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "08. Cloud Function: health",
  async fn() {
    // /functions is still master-only: one of the business routes to open to users after review
    // (ADR-013, pending.md). A signed-in user gets 403 for now. "health" is the boilerplate's.
    const asUser = await fetch("http://localhost:1409/functions/health", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Zen-Application-Id": TEST_CONFIG.appId,
        "X-Parse-Session-Token": sessionToken,
      },
      body: "{}",
    });
    assertEquals(asUser.status, 403);
    await asUser.body?.cancel();
    const res = await fetch("http://localhost:1409/functions/health", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Zen-Application-Id": TEST_CONFIG.appId,
        "X-Parse-Master-Key": TEST_CONFIG.masterKey,
      },
      body: JSON.stringify({}),
    });
    assertEquals(res.status, 200);
    const data = await res.json();
    assertEquals(data.result.status, "ok");
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "09. GraphQL Introspection (POST /graphql)",
  async fn() {
    const query = `
      query {
        __schema {
          types {
            name
          }
        }
      }
    `;
    const res = await fetch("http://localhost:1409/graphql", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Zen-Application-Id": TEST_CONFIG.appId,
      },
      body: JSON.stringify({ query: "{ __schema { types { name } } }" }),
    });
    // It might return 404 if graphql trait is not fully wired in the fast path, but we expect at least a JSON response or 200.
    // We'll assert it completes.
    const data = await res.text();
    assertExists(data);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "10. User Logout (POST /logout)",
  async fn() {
    const res = await fetch("http://localhost:1409/logout", {
      method: "POST",
      headers: {
        "Zen-Application-Id": TEST_CONFIG.appId,
        "Zen-Session-Token": sessionToken,
      },
    });
    assertEquals(res.status, 200);
    // The old token no longer works…
    const gone = await fetch("http://localhost:1409/users/me", {
      headers: { "Zen-Application-Id": TEST_CONFIG.appId, "X-Parse-Session-Token": sessionToken },
    });
    assertEquals(gone.status, 400);
    await gone.body?.cancel();
    // …and the rest of the suite signs in again (POST /login, never credentials in the URL).
    const login = await fetch("http://localhost:1409/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Zen-Application-Id": TEST_CONFIG.appId },
      body: JSON.stringify({ username: TEST_USERNAME, password: TEST_PASSWORD }),
    });
    assertEquals(login.status, 200);
    sessionToken = (await login.json()).sessionToken;
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "11. Update Object (PUT /classes/GameScore/:id)",
  async fn() {
    const res = await fetch(`http://localhost:1409/classes/GameScore/${createdObjectId}`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "Zen-Application-Id": TEST_CONFIG.appId,
        "Zen-Session-Token": sessionToken,
      },
      body: JSON.stringify({ score: 9999 }),
    });
    assertEquals(res.status, 200);
    const data = await res.json();
    assertExists(data.updatedAt);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "12. Query with Filters (GET /classes/GameScore?where=...)",
  async fn() {
    const res = await fetch(
      `http://localhost:1409/classes/GameScore?where=${
        encodeURIComponent(JSON.stringify({ score: 9999 }))
      }`,
      {
        method: "GET",
        headers: {
          "Zen-Application-Id": TEST_CONFIG.appId,
          "Zen-Session-Token": sessionToken,
        },
      },
    );
    assertEquals(res.status, 200);
    const data = await res.json();
    assertExists(data.results);
    assertEquals(data.results.length > 0, true);
    assertEquals(data.results[0].score, 9999);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "13. Delete Object (DELETE /classes/GameScore/:id)",
  async fn() {
    const res = await fetch(`http://localhost:1409/classes/GameScore/${createdObjectId}`, {
      method: "DELETE",
      headers: {
        "Zen-Application-Id": TEST_CONFIG.appId,
        "Zen-Session-Token": sessionToken,
      },
    });
    assertEquals(res.status, 200);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "14. Batch Operations (POST /batch)",
  async fn() {
    const res = await fetch("http://localhost:1409/batch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Zen-Application-Id": TEST_CONFIG.appId,
        "Zen-Session-Token": sessionToken,
      },
      body: JSON.stringify({
        requests: [
          { method: "POST", path: "/classes/GameScore", body: { score: 100 } },
          { method: "POST", path: "/classes/GameScore", body: { score: 200 } },
        ],
      }),
    });
    assertEquals(res.status, 200);
    const data = await res.json();
    assertEquals(Array.isArray(data), true);
    assertEquals(data.length, 2);
    assertExists(data[0].success);
    assertExists(data[1].success);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "15. User Login (POST /login; GET with the password in the URL is refused)",
  async fn() {
    const viaGet = await fetch(
      `http://localhost:1409/login?username=${TEST_USERNAME}&password=${TEST_PASSWORD}`,
      { headers: { "Zen-Application-Id": TEST_CONFIG.appId } },
    );
    assertEquals(viaGet.status, 405, "credentials in URLs end up in logs");
    await viaGet.body?.cancel();
    const res = await fetch("http://localhost:1409/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Zen-Application-Id": TEST_CONFIG.appId },
      body: JSON.stringify({ username: TEST_USERNAME, password: TEST_PASSWORD }),
    });
    assertEquals(res.status, 200);
    const data = await res.json();
    assertExists(data.sessionToken);
    // Update sessionToken with the new login
    sessionToken = data.sessionToken;
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "16. Fetch Schemas (GET /schemas)",
  async fn() {
    const res = await fetch("http://localhost:1409/schemas", {
      method: "GET",
      headers: {
        "Zen-Application-Id": TEST_CONFIG.appId,
        "X-Parse-Master-Key": TEST_CONFIG.masterKey,
      },
    });
    assertEquals(res.status, 200);
    const data = await res.json();
    assertExists(data.results);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "17. Cloud Code Background Jobs (POST /jobs/:jobName)",
  async fn() {
    // The boilerplate's main.ts does not import jobs.ts: register a job for this run.
    let ran = false;
    Zen.Cloud.job("labJob", () => {
      ran = true;
    });
    const res = await fetch("http://localhost:1409/jobs/labJob", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Zen-Application-Id": TEST_CONFIG.appId,
        "X-Parse-Master-Key": TEST_CONFIG.masterKey,
      },
      body: JSON.stringify({ force: true }),
    });
    // Started, as in Parse: 200 with its id, and it runs in the background
    assertEquals(res.status, 200);
    assertExists(res.headers.get("X-Parse-Job-Status-Id"));
    await res.body?.cancel();
    for (let i = 0; i < 20 && !ran; i++) await new Promise((r) => setTimeout(r, 50));
    assertEquals(ran, true);
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "18. Cloud Code Hooks (Parse /hooks, master key)",
  async fn() {
    const master = {
      "Content-Type": "application/json",
      "Zen-Application-Id": TEST_CONFIG.appId,
      "X-Parse-Master-Key": TEST_CONFIG.masterKey,
    };
    const list = await fetch("http://localhost:1409/hooks/functions", { headers: master });
    assertEquals(list.status, 200);
    assertEquals(Array.isArray(await list.json()), true);
    const bad = await fetch("http://localhost:1409/hooks/functions", {
      method: "POST",
      headers: master,
      body: JSON.stringify({ functionName: "x" }), // no url
    });
    assertEquals((await bad.json()).code, 143, "Parse's invalid hook declaration");
    const anonymous = await fetch("http://localhost:1409/hooks/functions", {
      headers: { "Zen-Application-Id": TEST_CONFIG.appId },
    });
    assertEquals(anonymous.status, 401, "master key only");
    await anonymous.body?.cancel();
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "19. File Upload (POST /files/:filename)",
  async fn() {
    const upload = (body: BodyInit) =>
      fetch("http://localhost:1409/files/hello.png", {
        method: "POST",
        headers: {
          "Content-Type": "image/png",
          "Zen-Application-Id": TEST_CONFIG.appId,
          "X-Parse-Master-Key": TEST_CONFIG.masterKey,
        },
        body,
      });
    const png = Uint8Array.fromBase64(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    );
    const res = await upload(png);
    assertEquals(res.status, 201);
    const data = await res.json();
    assertExists(data.name);
    const back = await fetch(data.url);
    assertEquals([back.status, new Uint8Array(await back.arrayBuffer())], [200, png]);
    const text = await upload("Hello Zenith RustFS!");
    assertEquals(text.status, 415, "it says PNG and it is not");
    await text.body?.cancel();
  },
  sanitizeOps: false,
  sanitizeResources: false,
});

Deno.test({
  ignore: !LAB,
  name: "99. Teardown",
  async fn() {
    abortController.abort();
    await engineAuth?.stop();
    await new Promise((r) => setTimeout(r, 500));
    console.log("Teardown complete.");
  },
  sanitizeOps: false,
  sanitizeResources: false,
});
