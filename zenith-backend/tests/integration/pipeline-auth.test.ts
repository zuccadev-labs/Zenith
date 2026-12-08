/**
 * Tests de integración del nuevo flujo de autenticación en el pipeline.
 *
 * Cubre:
 *   - API key válida (Bearer / X-API-Key) → ctx.apiKey presente, masterKey undefined
 *   - API key inválida → ctx.apiKeyRejected con motivo, masterKey fallback
 *   - Sin API key, master key correcta desde localhost → masterKey true
 *   - Sin API key, master key desde IP externa → bloqueado
 *   - Sin nada → ctx.apiKey undefined, ctx.masterKey undefined
 *   - Bootstrap: crea sk_live automáticamente en dev si no hay keys
 *   - Producción: NO bootstrap, fuerza al operador a crear keys
 *   - Backward compat: Parse-Server headers (X-Parse-Master-Key) siguen funcionando
 *
 * Estos tests NO levantan un servidor real; ejecutan `extractContext`
 * directamente como una función pura (es un factory que retorna PipelineStep).
 */

// deno-lint-ignore-file no-unused-vars
import { assertEquals, assertExists, type assertNotEquals, assertStrictEquals } from "@std/assert";
import { assertThrows } from "@std/assert";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { Buffer } from "node:buffer";
import { extractContext } from "../../src/core/pipeline.ts";
import { internalTokenPolicy, signInternalToken } from "../../src/security/internal-token.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { PerKeyRateLimiter } from "../../src/security/api-keys/middleware.ts";
import { bootstrapApiKey, bootstrapModeFromEnv } from "../../src/security/api-keys/bootstrap.ts";

// ─── Helpers ────────────────────────────────────────────────────────────────

interface TestRig {
  manager: ApiKeyManager;
  rateLimiter: PerKeyRateLimiter;
  configMasterKey: string;
  publicKey: string;
}

async function newRig(): Promise<TestRig> {
  return {
    manager: new ApiKeyManager(new InMemoryStore()),
    rateLimiter: new PerKeyRateLimiter(),
    configMasterKey: "x".repeat(64), // 64 chars (cumple minLength de Phase 0.B)
    publicKey: "-----BEGIN PUBLIC KEY-----\nFAKE\n-----END PUBLIC KEY-----",
  };
}

function makeRequest(opts: {
  headers?: Record<string, string>;
  url?: string;
  socketIp?: string;
}): Request {
  const req = new Request(opts.url ?? "http://localhost/parse/health", {
    headers: opts.headers ?? {},
  });
  (req as any).__socketAddr = { hostname: opts.socketIp ?? "127.0.0.1" };
  return req;
}

const PIPELINE_BASE_CTX = {} as any;

// ─── Tests: API key auth ────────────────────────────────────────────────────

Deno.test("integration - API key válida via Bearer autentica la request", async () => {
  const rig = await newRig();
  const { plaintext } = await rig.manager.create({
    appId: "app1",
    prefix: "sk",
    env: "live",
    scopes: ["data:read", "data:write"],
    name: "Test",
    createdBy: "test",
  });

  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });

  const req = makeRequest({
    headers: { "authorization": `Bearer ${plaintext}` },
    socketIp: "203.0.113.42", // IP externa
  });
  const ctx = await step(req, PIPELINE_BASE_CTX);

  assertExists(ctx.apiKey);
  assertEquals(ctx.apiKey.id.length, 8);
  assertEquals(ctx.apiKey.id.length, 8);
  assertEquals(ctx.apiKey.prefix, "sk");
  assertEquals(ctx.apiKey.env, "live");
  assertEquals(ctx.apiKey.appId, "app1");
  assertEquals(ctx.apiKey.scopes, ["data:read", "data:write"]);
  assertStrictEquals(ctx.masterKey, undefined); // NO se setea masterKey
  assertEquals(ctx.apiKeyRejected, undefined); // tampoco rejected
});

Deno.test("integration - API key válida via X-API-Key (Parse-Server compat)", async () => {
  const rig = await newRig();
  const { plaintext } = await rig.manager.create({
    appId: "app1",
    prefix: "sk",
    env: "live",
    scopes: ["data:read"],
    name: "Test",
    createdBy: "test",
  });

  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });

  const req = makeRequest({
    headers: { "x-api-key": plaintext },
  });
  const ctx = await step(req, PIPELINE_BASE_CTX);
  assertExists(ctx.apiKey);
});

Deno.test("integration - API key con scope * autentica como super admin, solo desde su lista de IP (ADR-015)", async () => {
  const rig = await newRig();
  const { plaintext } = await rig.manager.create({
    appId: "app1",
    prefix: "sk",
    env: "live",
    scopes: ["*"],
    name: "Super admin",
    createdBy: "test",
    allowedIps: ["127.0.0.1"],
    expiresIn: "30d",
  });

  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });

  const req = makeRequest({ headers: { "authorization": `Bearer ${plaintext}` } });
  const ctx = await step(req, PIPELINE_BASE_CTX);
  assertExists(ctx.apiKey);
  assertEquals(ctx.apiKey.scopes, ["*"]);

  // Outside its allowlist the key is not a credential: 401, not anonymous.
  await assertUnauthorized(() =>
    step(
      makeRequest({ headers: { "authorization": `Bearer ${plaintext}` }, socketIp: "203.0.113.9" }),
      PIPELINE_BASE_CTX,
    )
  );
});

async function assertUnauthorized(fn: () => Promise<unknown>) {
  let error: any = null;
  try {
    await fn();
  } catch (e) {
    error = e;
  }
  assertExists(error, "a rejected API key must be refused");
  assertEquals([error.httpStatus, error.code], [401, 212]);
}

// ─── Tests: API key inválida → master key fallback ─────────────────────────

Deno.test("integration - API key malformada: ctx.apiKeyRejected=malformed, masterKey fallback", async () => {
  const rig = await newRig();
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });

  const req = makeRequest({
    headers: {
      // A Bearer that is not key-shaped is not taken as an API key (it may be a session token); a
      // malformed key in an API key header still is.
      "x-api-key": "not-a-real-key",
      "x-parse-master-key": rig.configMasterKey, // master key presente
    },
  });
  const ctx = await step(req, PIPELINE_BASE_CTX);

  assertEquals(ctx.apiKey, undefined);
  assertEquals(ctx.apiKeyRejected, "malformed");
  assertEquals(ctx.masterKey, true); // master key granted (estamos en localhost)
});

Deno.test("integration - API key con secret incorrecto: 401 (wrong_secret)", async () => {
  const rig = await newRig();
  const { record } = await rig.manager.create({
    appId: "app1",
    prefix: "sk",
    env: "live",
    scopes: ["data:read"],
    name: "Test",
    createdBy: "test",
  });
  // Construir una key con el mismo id pero secret diferente
  const tampered = `sk_live_${record.id}_${"X".repeat(32)}`;

  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });

  const req = makeRequest({ headers: { "authorization": `Bearer ${tampered}` } });
  await assertUnauthorized(() => step(req, PIPELINE_BASE_CTX));
});

Deno.test("integration - API key revocada: 401 (revoked)", async () => {
  const rig = await newRig();
  const { plaintext, record } = await rig.manager.create({
    appId: "app1",
    prefix: "sk",
    env: "live",
    scopes: ["data:read"],
    name: "Test",
    createdBy: "test",
  });
  await rig.manager.revoke(record.id, "admin", "test");

  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });

  const req = makeRequest({ headers: { "authorization": `Bearer ${plaintext}` } });
  await assertUnauthorized(() => step(req, PIPELINE_BASE_CTX));
});

Deno.test("integration - a rejected API key next to a valid session is a 401, not the session's user", async () => {
  const rig = await newRig();
  const { plaintext, record } = await rig.manager.create({
    appId: "app1",
    prefix: "pk",
    env: "live",
    scopes: ["data:read"],
    name: "Web",
    createdBy: "test",
  });
  await rig.manager.revoke(record.id, "admin", "test");
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });
  // The session (as the SDK sends it) would verify; the key does not, and that decides.
  await assertUnauthorized(() =>
    step(
      makeRequest({
        headers: { "x-parse-session-token": `r:${"a".repeat(64)}`, "x-api-key": plaintext },
        socketIp: "203.0.113.42",
      }),
      PIPELINE_BASE_CTX,
    )
  );
  // A key of another app too.
  const other = await rig.manager.create({
    appId: "app2",
    prefix: "pk",
    env: "live",
    scopes: ["data:read"],
    name: "Other app",
    createdBy: "test",
  });
  const app1 = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
    appId: "app1",
  });
  await assertUnauthorized(() =>
    app1(makeRequest({ headers: { "x-api-key": other.plaintext } }), PIPELINE_BASE_CTX)
  );
  // The REST API key a Parse SDK sends is not shaped like ours: ignored, as before.
  const parse = await step(
    makeRequest({ headers: { "x-parse-rest-api-key": "parse-rest-key" } }),
    PIPELINE_BASE_CTX,
  );
  assertEquals(parse.apiKeyRejected, "malformed");
});

// ─── Tests: Sin API key, master key ────────────────────────────────────────

Deno.test("integration - sin API key, master key correcta desde localhost: masterKey=true", async () => {
  const rig = await newRig();
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });

  const req = makeRequest({
    headers: { "x-parse-master-key": rig.configMasterKey },
    socketIp: "127.0.0.1",
  });
  const ctx = await step(req, PIPELINE_BASE_CTX);
  assertEquals(ctx.masterKey, true);
  assertEquals(ctx.apiKey, undefined);
  assertEquals(ctx.apiKeyRejected, "no_key_provided");
});

Deno.test("integration - sin API key, master key desde IP externa: masterKey bloqueado", async () => {
  const rig = await newRig();
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });

  const req = makeRequest({
    headers: { "x-parse-master-key": rig.configMasterKey },
    socketIp: "203.0.113.42", // IP externa
  });
  // Silenciar el warning esperado
  const originalWarn = console.warn;
  console.warn = () => {};
  const ctx = await step(req, PIPELINE_BASE_CTX);
  console.warn = originalWarn;

  assertEquals(ctx.masterKey, undefined);
});

Deno.test("integration - sin API key, sin master key: todo undefined", async () => {
  const rig = await newRig();
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });

  const req = makeRequest({ headers: {} });
  const ctx = await step(req, PIPELINE_BASE_CTX);
  assertEquals(ctx.masterKey, undefined);
  assertEquals(ctx.apiKey, undefined);
  assertEquals(ctx.apiKeyRejected, "no_key_provided");
});

// ─── Tests: Backward compat (signature vieja) ──────────────────────────────

Deno.test("integration - signature vieja (string, string, []) sigue funcionando", async () => {
  const step = extractContext("x".repeat(64), undefined, []);
  const req = makeRequest({});
  const ctx = await step(req, PIPELINE_BASE_CTX);
  assertEquals(ctx.masterKey, undefined);
  assertEquals(ctx.apiKey, undefined);
  // Sin apiKeyManager, ctx.apiKeyRejected queda undefined
  assertEquals(ctx.apiKeyRejected, undefined);
});

// ─── Tests: Bootstrap ──────────────────────────────────────────────────────

Deno.test("integration - bootstrap: crea sk_live en dev si no hay keys (mode print)", async () => {
  const rig = await newRig();
  const result = await bootstrapApiKey(rig.manager, { appId: "freshApp", mode: "print" });
  assertEquals(result.created, true);
  assertExists(result.plaintext);
  assertStringIncludes(result.plaintext, "sk_live_");
  assertEquals(result.keyId.length, 8);

  // La key está en el store
  const keys = await rig.manager.listByApp("freshApp");
  assertEquals(keys.length, 1);
  assertEquals(keys[0].scopes, ["*"]);
});

Deno.test("integration - bootstrap: NO crea en producción (--mode=production)", async () => {
  const rig = await newRig();
  // Simular modo producción
  const originalArgs = Deno.args;
  // @ts-ignore - manipulación directa
  Deno.args = ["--mode=production"];
  const originalEnv = Deno.env.get("ZENITH_MODE");
  Deno.env.set("ZENITH_MODE", "production");

  try {
    const result = await bootstrapApiKey(rig.manager, { appId: "prodApp" });
    assertEquals(result.created, false);
    assertEquals(result.keyId, "");

    const keys = await rig.manager.listByApp("prodApp");
    assertEquals(keys.length, 0);
  } finally {
    // @ts-ignore
    Deno.args = originalArgs;
    if (originalEnv) Deno.env.set("ZENITH_MODE", originalEnv);
    else Deno.env.delete("ZENITH_MODE");
  }
});

Deno.test("integration - bootstrap: si ya hay key, no crea otra (idempotente)", async () => {
  const rig = await newRig();
  await rig.manager.create({
    appId: "existing",
    prefix: "sk",
    env: "live",
    scopes: ["data:read"],
    name: "Pre-existing",
    createdBy: "test",
  });

  const result = await bootstrapApiKey(rig.manager, { appId: "existing", mode: "print" });
  assertEquals(result.created, false);
  assertExists(result.keyId);

  const keys = await rig.manager.listByApp("existing");
  assertEquals(keys.length, 1); // solo la original
});

Deno.test("integration - bootstrap: auto without a terminal creates and prints nothing", async () => {
  // deno test's stdout is not a terminal, like CI, containers and e2e runs.
  if (Deno.stdout.isTerminal()) return;
  const rig = await newRig();
  const result = await bootstrapApiKey(rig.manager, { appId: "ciApp", mode: "auto" });
  assertEquals(result.created, false);
  assertEquals(result.plaintext, undefined);
  assertStringIncludes(result.message, "ZENITH_BOOTSTRAP_KEY=print");
  assertEquals((await rig.manager.listByApp("ciApp")).length, 0);
});

Deno.test("integration - bootstrap: off never creates a key", async () => {
  const rig = await newRig();
  const result = await bootstrapApiKey(rig.manager, { appId: "offApp", mode: "off" });
  assertEquals(result.created, false);
  assertEquals((await rig.manager.listByApp("offApp")).length, 0);
});

Deno.test("integration - bootstrap: ZENITH_BOOTSTRAP_KEY picks the mode", async () => {
  const original = Deno.env.get("ZENITH_BOOTSTRAP_KEY");
  try {
    for (
      const [value, mode] of [["", "auto"], ["print", "print"], ["OFF", "off"], ["loud", "auto"]]
    ) {
      if (value) Deno.env.set("ZENITH_BOOTSTRAP_KEY", value);
      else Deno.env.delete("ZENITH_BOOTSTRAP_KEY");
      assertEquals(bootstrapModeFromEnv(), mode);
    }
    Deno.env.set("ZENITH_BOOTSTRAP_KEY", "off");
    const rig = await newRig();
    assertEquals((await bootstrapApiKey(rig.manager, { appId: "envOff" })).created, false);
  } finally {
    if (original === undefined) Deno.env.delete("ZENITH_BOOTSTRAP_KEY");
    else Deno.env.set("ZENITH_BOOTSTRAP_KEY", original);
  }
});

// ─── Tests: appId propagation ──────────────────────────────────────────────

Deno.test("integration - appId se extrae de Zen-Application-Id header", async () => {
  const rig = await newRig();
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });
  const req = makeRequest({ headers: { "zen-application-id": "myApp42" } });
  const ctx = await step(req, PIPELINE_BASE_CTX);
  assertEquals(ctx.appId, "myApp42");
});

Deno.test("integration - appId fallback a X-Parse-Application-Id (compat)", async () => {
  const rig = await newRig();
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });
  const req = makeRequest({ headers: { "x-parse-application-id": "myApp42" } });
  const ctx = await step(req, PIPELINE_BASE_CTX);
  assertEquals(ctx.appId, "myApp42");
});

Deno.test("integration - appId fallback a query param ?appId=", async () => {
  const rig = await newRig();
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });
  const req = makeRequest({ url: "http://localhost/parse/health?appId=myApp42" });
  const ctx = await step(req, PIPELINE_BASE_CTX);
  assertEquals(ctx.appId, "myApp42");
});

// ─── Tests: IP resolution ──────────────────────────────────────────────────

Deno.test("integration - IP se lee del socket (H-02), no de X-Forwarded-For sin trustedProxies", async () => {
  const rig = await newRig();
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });

  // Atacante intenta spoof: socket=externa, X-Forwarded-For=127.0.0.1
  // Sin trustedProxies configurados, X-Forwarded-For debe ser IGNORADO
  const req = makeRequest({
    headers: {
      "x-forwarded-for": "127.0.0.1",
      "x-parse-master-key": rig.configMasterKey,
    },
    socketIp: "203.0.113.42",
  });
  const originalWarn = console.warn;
  console.warn = () => {};
  const ctx = await step(req, PIPELINE_BASE_CTX);
  console.warn = originalWarn;

  // El master key debe ser rechazado porque la IP real es externa
  assertEquals(ctx.masterKey, undefined);
});

Deno.test("integration - IP se confía en X-Forwarded-For si el socket está en trustedProxies", async () => {
  const rig = await newRig();
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    trustedProxies: ["10.0.0.5"], // ALB o nginx
    audit: false,
  });

  // The socket is 10.0.0.5 (the ALB). The proxy appended the real client after whatever the client sent.
  const req = makeRequest({
    headers: {
      "x-forwarded-for": "127.0.0.1, 198.51.100.7",
      "x-parse-master-key": rig.configMasterKey,
    },
    socketIp: "10.0.0.5",
  });
  const originalWarn = console.warn;
  console.warn = () => {};
  const ctx = await step(req, PIPELINE_BASE_CTX);
  console.warn = originalWarn;
  // The client is the rightmost untrusted hop, and a forwarded address is never local.
  assertEquals(ctx.clientIp, "198.51.100.7");
  assertEquals(ctx.masterKey, undefined);
});

Deno.test("integration - X-Forwarded-For: trusted hops are skipped from the right; a forwarded 127.0.0.1 is not local", async () => {
  const rig = await newRig();
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    trustedProxies: ["10.0.0.5", "10.0.0.6"],
    audit: false,
  });
  const originalWarn = console.warn;
  console.warn = () => {};
  const chained = await step(
    makeRequest({
      headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.6" },
      socketIp: "10.0.0.5",
    }),
    PIPELINE_BASE_CTX,
  );
  const spoofed = await step(
    makeRequest({
      headers: { "x-forwarded-for": "127.0.0.1", "x-parse-master-key": rig.configMasterKey },
      socketIp: "10.0.0.5",
    }),
    PIPELINE_BASE_CTX,
  );
  console.warn = originalWarn;
  assertEquals(chained.clientIp, "203.0.113.9");
  assertEquals(spoofed.clientIp, "127.0.0.1");
  assertEquals(spoofed.masterKey, undefined);
});

// Helper para string includes (assertStringIncludes no está exportado en el assert usado)
function assertStringIncludes(actual: string, expected: string): void {
  if (!actual.includes(expected)) {
    throw new Error(`Expected "${actual}" to include "${expected}"`);
  }
}

Deno.test("integration - API key over its per-minute limit answers 429 (code 155), not anonymous", async () => {
  const rig = await newRig();
  const { plaintext } = await rig.manager.create({
    appId: "app1",
    prefix: "rk",
    env: "live",
    scopes: ["analytics:read"],
    name: "Limited",
    createdBy: "test",
    requestsPerMinute: 2,
  });
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });
  const call = () =>
    step(
      makeRequest({
        headers: { "authorization": `Bearer ${plaintext}` },
        socketIp: "203.0.113.42",
      }),
      PIPELINE_BASE_CTX,
    );
  assertExists((await call()).apiKey);
  assertExists((await call()).apiKey);
  let error: any = null;
  try {
    await call();
  } catch (e) {
    error = e;
  }
  assertExists(error, "the third request in the minute must be refused");
  assertEquals(error.httpStatus, 429);
  assertEquals(error.code, 155);
});

// ─── Zen-Internal-Token ─────────────────────────────────────────────────────

async function internalTokenRig() {
  const nodeCrypto = await import("node:crypto");
  const pair = () => {
    const { publicKey, privateKey } = nodeCrypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
    });
    return {
      pub: publicKey.export({ type: "spki", format: "pem" }).toString(),
      priv: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    };
  };
  const good = pair();
  const other = pair();
  const b64url = (v: string | Uint8Array) =>
    Buffer.from(v).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  /** A hand-made token, to build the broken ones signInternalToken refuses to produce. */
  const raw = (
    header: Record<string, unknown>,
    claims: Record<string, unknown>,
    privPem = good.priv,
  ) => {
    const head = b64url(JSON.stringify(header));
    const body = b64url(JSON.stringify(claims));
    const sig = nodeCrypto.createSign("RSA-SHA256").update(`${head}.${body}`).sign(privPem);
    return `${head}.${body}.${b64url(sig)}`;
  };
  const rig = await newRig();
  // The options form, as server.trait.ts builds it: before, it dropped the public key and no token passed.
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    publicKeyStr: good.pub,
    appId: "app1",
    audit: false,
  });
  const as = async (token: string) => {
    try {
      const ctx = await step(
        makeRequest({ headers: { "zen-internal-token": token }, socketIp: "203.0.113.42" }),
        PIPELINE_BASE_CTX,
      );
      return { master: ctx.masterKey, status: 200 };
    } catch (e) {
      return { master: undefined, status: (e as any).httpStatus as number };
    }
  };
  return { good, other, raw, as, b64url, rig };
}

Deno.test("integration - Zen-Internal-Token: a valid token is master from a non-local address (options form)", async () => {
  const { good, as, raw } = await internalTokenRig();
  const token = signInternalToken(good.priv, { sub: "node-1", appId: "app1", ttlSec: 60 });
  assertEquals(await as(token), { master: true, status: 200 });
  // Without aud it is refused: aud and iss are required.
  const t = Math.floor(Date.now() / 1000);
  assertEquals(
    (await as(raw({ alg: "RS256" }, { sub: "node-1", iat: t, exp: t + 60 }))).status,
    401,
  );
});

Deno.test("integration - Zen-Internal-Token: every broken token is a 401, never anonymous", async () => {
  const { good, other, raw, as, b64url } = await internalTokenRig();
  const now = Math.floor(Date.now() / 1000);
  const rs = { alg: "RS256", typ: "JWT" };
  const cases: Record<string, string> = {
    "expired": raw(rs, { sub: "n", iat: now - 600, exp: now - 400 }),
    "no exp": raw(rs, { sub: "n", iat: now }),
    "no iat": raw(rs, { sub: "n", exp: now + 60 }),
    "no sub": raw(rs, { iat: now, exp: now + 60 }),
    "lifetime over 5 minutes": raw(rs, { sub: "n", iat: now, exp: now + 3600 }),
    "issued in the future": raw(rs, { sub: "n", iat: now + 600, exp: now + 700 }),
    "wrong key": signInternalToken(other.priv, { sub: "n", appId: "app1" }),
    "wrong audience": signInternalToken(good.priv, { sub: "n", appId: "app2" }),
    "alg none": `${b64url(JSON.stringify({ alg: "none" }))}.${
      b64url(JSON.stringify({ sub: "n", iat: now, exp: now + 60 }))
    }.`,
    "alg HS256 signed with the public key": (() => {
      const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
      const body = b64url(JSON.stringify({ sub: "n", iat: now, exp: now + 60 }));
      const mac = createHmac("sha256", good.pub).update(`${head}.${body}`).digest();
      return `${head}.${body}.${b64url(mac)}`;
    })(),
    "tampered claims": (() => {
      const [h, , s] = signInternalToken(good.priv, { sub: "n", appId: "app1" }).split(".");
      return `${h}.${b64url(JSON.stringify({ sub: "admin", iat: now, exp: now + 60 }))}.${s}`;
    })(),
    "garbage": "not-a-jwt",
  };
  for (const [name, token] of Object.entries(cases)) {
    assertEquals(await as(token), { master: undefined, status: 401 }, name);
  }
});

Deno.test("integration - Zen-Internal-Token: with the keys off (production without Vault) a token is a 401", async () => {
  const { good } = await internalTokenRig();
  const step = extractContext({ configMasterKey: "x".repeat(64), publicKeyStr: "", audit: false });
  let status = 0;
  try {
    await step(
      makeRequest({
        headers: {
          "zen-internal-token": signInternalToken(good.priv, { sub: "n", appId: "app1" }),
        },
        socketIp: "203.0.113.42",
      }),
      PIPELINE_BASE_CTX,
    );
  } catch (e) {
    status = (e as any).httpStatus;
  }
  assertEquals(status, 401);
});

Deno.test("Zen-Internal-Token: the key store policy", () => {
  assertEquals(internalTokenPolicy({ vault: true, production: true }).enabled, true);
  assertEquals(internalTokenPolicy({ vault: false, production: false }).enabled, true);
  assertEquals(internalTokenPolicy({ vault: false, production: true }).enabled, false);
  assertEquals(
    internalTokenPolicy({ vault: false, production: true, keystore: "mongo" }).enabled,
    true,
  );
});

Deno.test("Zen-Internal-Token: signInternalToken refuses a lifetime over 5 minutes and an empty sub", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  assertThrows(() => signInternalToken(privateKey, { sub: "n", appId: "app1", ttlSec: 301 }));
  assertThrows(() => signInternalToken(privateKey, { sub: "", appId: "app1" }));
  assertThrows(() => signInternalToken(privateKey, { sub: "n", appId: "" }));
});

Deno.test("integration - a session token as Bearer does not hide the API key in X-API-Key", async () => {
  const rig = await newRig();
  const { plaintext } = await rig.manager.create({
    appId: "app1",
    prefix: "pk",
    env: "live",
    scopes: ["data:read"],
    name: "Web",
    createdBy: "test",
  });
  const step = extractContext({
    configMasterKey: rig.configMasterKey,
    apiKeyManager: rig.manager,
    rateLimiter: rig.rateLimiter,
    audit: false,
  });
  // What the client SDK sends for a signed-in user: the session as Bearer and the key in its header.
  const ctx = await step(
    makeRequest({
      headers: { "authorization": `Bearer r:${"a".repeat(64)}`, "x-api-key": plaintext },
      socketIp: "203.0.113.42",
    }),
    PIPELINE_BASE_CTX,
  );
  assertExists(ctx.apiKey);
  assertEquals(ctx.apiKeyRejected, undefined);
});
