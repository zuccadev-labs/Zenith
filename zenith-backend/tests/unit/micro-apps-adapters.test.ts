/**
 * The adapters of micro-apps (ADR-022): a customer's OAuth tokens (security/oidc-jwt.ts, and through the tenant
 * gate on /t/:tenantId/mcp), the OpenAI-compatible embedder (TEI) and the SurrealDB client. Fake servers only.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { encodeBase64Url } from "@std/encoding/base64url";
import { claimList, OidcVerifier } from "../../src/security/oidc-jwt.ts";
import {
  createOpenAICompatibleEmbedProvider,
  embedderFromConfig,
} from "../../src/traits/vectordb/vectordb.trait.ts";
import { SurrealStore } from "../../src/traits/stores/surrealdb.ts";
import { buildStores, storeEnv } from "../../src/traits/stores/external-stores.trait.ts";

const ISSUER = "https://login.acme.test/realms/acme";
const AUD = "https://zenith.test/t/acme/mcp";

async function idp() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = {
    ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
    kid: "k1",
    alg: "RS256",
  };
  const other = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  let fetches = 0;
  const fetchFn = ((url: string) => {
    fetches++;
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Promise.resolve(Response.json({ issuer: ISSUER, jwks_uri: `${ISSUER}/certs` }));
    }
    if (url === `${ISSUER}/certs`) return Promise.resolve(Response.json({ keys: [jwk] }));
    return Promise.resolve(new Response("no", { status: 404 }));
  }) as typeof fetch;
  const enc = (o: unknown) => encodeBase64Url(new TextEncoder().encode(JSON.stringify(o)));
  const sign = async (
    claims: Record<string, unknown>,
    opts: { key?: CryptoKey; alg?: string } = {},
  ) => {
    const head = enc({ alg: opts.alg ?? "RS256", kid: "k1", typ: "JWT" });
    const body = enc(claims);
    const sig = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      opts.key ?? pair.privateKey,
      new TextEncoder().encode(`${head}.${body}`),
    );
    return `${head}.${body}.${encodeBase64Url(new Uint8Array(sig))}`;
  };
  const now = Math.floor(Date.now() / 1000);
  const good = {
    iss: ISSUER,
    aud: AUD,
    sub: "ana",
    exp: now + 300,
    scope: "openid memory",
    groups: ["marketing"],
    realm_access: { roles: ["analyst"] },
  };
  return { fetchFn, sign, good, other, fetches: () => fetches };
}

Deno.test("oidc: a token of the customer's issuer verifies; wrong audience, issuer, signature, expiry, scope, alg and no subject do not", async () => {
  const p = await idp();
  const v = new OidcVerifier(p.fetchFn);
  const want = { issuer: ISSUER, audience: AUD, scopes: ["memory"] };
  const ok = await v.verify(await p.sign(p.good), want);
  assert(ok.ok);
  assertEquals(ok.ok && ok.scopes, ["openid", "memory"]);
  assertEquals(ok.ok && claimList(ok.claims, "realm_access.roles"), ["analyst"]);
  const reason = async (claims: Record<string, unknown>, opts = {}) => {
    const r = await v.verify(await p.sign(claims, opts), want);
    return r.ok ? "ok" : r.reason;
  };
  assertEquals(await reason({ ...p.good, aud: "https://other" }), "wrong_audience");
  assertEquals(await reason({ ...p.good, iss: "https://evil.test" }), "wrong_issuer");
  assertEquals(await reason({ ...p.good, exp: 1 }), "expired");
  assertEquals(await reason({ ...p.good, scope: "openid" }), "missing_scope");
  assertEquals(await reason(p.good, { key: p.other.privateKey }), "bad_signature");
  assertEquals(await reason(p.good, { alg: "HS256" }), "bad_alg");
  assertEquals(await reason(p.good, { alg: "none" }), "bad_alg");
  // Without a subject every such token would be the same empty identity.
  const { sub: _sub, ...noSub } = p.good;
  assertEquals(await reason(noSub), "missing_subject");
  assertEquals(await reason({ ...p.good, sub: "" }), "missing_subject");
  assertEquals(await reason({ ...p.good, sub: 42 }), "missing_subject");
  const fetched = p.fetches();
  await v.verify(await p.sign(p.good), want);
  assertEquals(p.fetches(), fetched, "keys are cached");
});

Deno.test("oidc: an issuer that is down is asked once, and the keys already known keep working", async () => {
  const p = await idp();
  let down = true, asked = 0;
  const v = new OidcVerifier(
    ((url: string) => {
      asked++;
      return down ? Promise.reject(new Error("down")) : p.fetchFn(url);
    }) as typeof fetch,
  );
  const want = { issuer: ISSUER, audience: AUD };
  const token = await p.sign(p.good);
  const all = await Promise.all(Array.from({ length: 20 }, () => v.verify(token, want)));
  assert(all.every((r) => !r.ok && r.reason === "jwks_unavailable"));
  assertEquals(asked, 2, "one try of its two metadata addresses, whatever the number of tokens");
  await v.verify(token, want);
  assertEquals(asked, 2, "the failure is remembered");
  const real = Date.now;
  try {
    down = false;
    Date.now = () => real() + 31_000;
    assert((await v.verify(token, want)).ok);
    down = true;
    Date.now = () => real() + 31_000 + 301_000;
    const late = await p.sign({ ...p.good, exp: Math.floor(Date.now() / 1000) + 300 });
    assert(
      (await v.verify(late, want)).ok,
      "down past the cache time: the known keys still verify",
    );
  } finally {
    Date.now = real;
  }
});

Deno.test("oidc: issuer metadata that names another issuer is refused", async () => {
  const fetchFn = ((url: string) =>
    Promise.resolve(
      url.endsWith("openid-configuration")
        ? Response.json({ issuer: "https://evil.test", jwks_uri: "https://evil.test/certs" })
        : Response.json({ keys: [] }),
    )) as typeof fetch;
  const p = await idp();
  const r = await new OidcVerifier(fetchFn).verify(await p.sign(p.good), {
    issuer: ISSUER,
    audience: AUD,
  });
  assertEquals(r.ok ? "ok" : r.reason, "jwks_unavailable");
});

Deno.test("embeddings: any OpenAI-compatible server (TEI) at a configurable base URL", async () => {
  let seen: { url: string; auth: string | null; body: any } | undefined;
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, async (req) => {
    seen = {
      url: new URL(req.url).pathname,
      auth: req.headers.get("authorization"),
      body: await req.json(),
    };
    if (seen.body.input === "boom") return new Response("down", { status: 503 });
    return Response.json({ data: [{ embedding: [0.1, 0.2, 0.3] }] });
  });
  try {
    const base = `http://127.0.0.1:${server.addr.port}`;
    const embed = createOpenAICompatibleEmbedProvider({
      baseURL: `${base}/v1/`,
      model: "BAAI/bge-m3",
    });
    assertEquals(await embed("hola"), [0.1, 0.2, 0.3]);
    assertEquals(seen?.url, "/v1/embeddings");
    assertEquals(seen?.body, { input: "hola", model: "BAAI/bge-m3" });
    assertEquals(seen?.auth, null);
    await assertRejects(() => embed("boom"), Error, "HTTP 503");
    const env: Record<string, string> = {
      ZENITH_EMBEDDINGS_URL: base,
      ZENITH_EMBEDDINGS_MODEL: "BAAI/bge-m3",
      ZENITH_EMBEDDINGS_API_KEY: "secret",
    };
    const fromEnv = embedderFromConfig(undefined, (k) => env[k])!;
    await fromEnv("x");
    assertEquals(seen?.auth, "Bearer secret");
    assertEquals(embedderFromConfig(undefined, () => undefined), null);
    assertThrows(() => embedderFromConfig({ baseURL: base }, () => undefined), Error, "model");
  } finally {
    await server.shutdown();
  }
});

Deno.test("surrealdb: signs in once, sends namespace and database per request, retries once after a 401", async () => {
  const calls: Array<{ path: string; headers: Headers; body: any }> = [];
  let expireNext = false;
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const token = `x.${btoa(JSON.stringify({ exp })).replace(/=+$/, "")}.y`;
  const fetchFn = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(String(init.body));
    calls.push({ path, headers: new Headers(init.headers), body });
    if (path === "/signin") return Response.json({ code: 200, token });
    if (expireNext) {
      expireNext = false;
      return new Response("expired", { status: 401 });
    }
    return Response.json({
      id: body.id,
      result: [{ status: "OK", result: [{ n: 1 }], time: "1ms" }],
    });
  }) as typeof fetch;
  const store = new SurrealStore(
    { url: "http://surreal:8000", namespace: "memory", user: "memory_svc", pass: "p" },
    fetchFn,
  );
  await store.connect();
  const a = store.query("SELECT * FROM m WHERE o = $o", { o: "x" }, { db: "t_acme" });
  const b = store.query("DEFINE DATABASE IF NOT EXISTS t_globex");
  assertEquals((await a)[0].result, [{ n: 1 }]);
  await b;
  const rpc = calls.filter((c) => c.path === "/rpc");
  assertEquals(calls.filter((c) => c.path === "/signin").length, 1);
  assertEquals(calls[0].body, { ns: "memory", user: "memory_svc", pass: "p" });
  assertEquals(rpc[0].headers.get("surreal-db"), "t_acme");
  assertEquals(rpc[0].headers.get("surreal-ns"), "memory");
  assertEquals(rpc[0].body.params, ["SELECT * FROM m WHERE o = $o", { o: "x" }]);
  assertEquals(rpc[1].headers.get("surreal-db"), null, "namespace level");
  expireNext = true;
  assertEquals(await store.one("SELECT 1", {}, { db: "t_acme" }), [{ n: 1 }]);
  assertEquals(
    calls.filter((c) => c.path === "/signin").length,
    2,
    "signed in again after the 401",
  );
  await assertRejects(
    () => store.query("x", {}, { db: "bad db;" }),
    Error,
    "invalid database name",
  );
});

Deno.test("external stores: credentials only from the environment, never root; unknown kinds refused", () => {
  assertEquals(storeEnv("memory", "USER"), "ZENITH_STORE_MEMORY_USER");
  const cfg = { memory: { kind: "surrealdb" as const, url: "http://s:8000", namespace: "memory" } };
  assertThrows(() => buildStores(cfg, () => undefined), Error, "ZENITH_STORE_MEMORY_USER");
  assertThrows(
    () => buildStores(cfg, (k) => (k.endsWith("USER") ? "root" : "p")),
    Error,
    "not root",
  );
  assertThrows(
    () => buildStores({ m: { kind: "mysql" } } as never, () => "x"),
    Error,
    "unknown kind",
  );
  const built = buildStores(cfg, (k) => (k.endsWith("USER") ? "memory_svc" : "p"));
  assertEquals(built.get("memory")?.namespace, "memory");
});

Deno.test("customers' OAuth on /t/:tenantId/mcp: the token becomes the principal; RFC 9728 metadata names the issuer", async () => {
  const { buildDynamicRouter } = await import("../../src/core/router.ts");
  const { fakeDb } = await import("./_fake_db.ts");
  const { TenantTrait } = await import("../../src/traits/tenant/tenant.trait.ts");
  const { McpTrait } = await import("../../src/traits/mcp/mcp.trait.ts");
  const { CloudCodeTrait } = await import("../../src/traits/cloud/cloudcode.trait.ts");
  const p = await idp();
  // deno-lint-ignore no-explicit-any
  const traits: Record<string, any> = { db: fakeDb() };
  Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
  Object.assign(traits, (TenantTrait as any).create({ traits }));
  Object.assign(traits, (McpTrait as any).create({ traits }));
  traits.tenant.configure({ publicServerURL: "https://zenith.test", fetch: p.fetchFn });
  await traits.tenant.createTenant({
    tenantId: "acme",
    name: "Acme",
    oauth: { issuer: ISSUER, scopes: ["memory"], claims: { roles: "realm_access.roles" } },
  });
  let seen: any;
  traits.cloud.define("whoami", (req: any) => (seen = req.principal, "ok"), {
    requireUser: true,
    mcp: { description: "who" },
  });
  const log = console.log;
  console.log = () => {};
  const dispatch = buildDynamicRouter({ traits }).dispatch();
  console.log = log;
  const call = (path: string, headers: Record<string, string>, body?: unknown) =>
    dispatch(
      new Request(`http://internal${path}`, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json", ...headers },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      { appId: "a" } as never,
    );
  const meta = await (await call("/.well-known/oauth-protected-resource/t/acme/mcp", {})).json();
  assertEquals(meta.resource, AUD);
  assertEquals(meta.authorization_servers, [ISSUER]);
  const rpc = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "whoami", arguments: {} },
  };
  const token = await p.sign(p.good);
  const r = await (await call("/t/acme/mcp", { Authorization: `Bearer ${token}` }, rpc)).json();
  assertEquals(r.result.isError, false);
  assertEquals(seen.kind, "oauth");
  assertEquals(seen.tenantId, "acme");
  assertEquals(seen.sub, "ana");
  assertEquals(seen.groups, ["marketing"]);
  assertEquals(seen.roles, ["analyst"]);
  // A wrong token is a 401; a token of acme is useless on another customer's path.
  const bad = await call("/t/acme/mcp", {
    Authorization: `Bearer ${await p.sign({ ...p.good, aud: "x" })}`,
  }, rpc);
  assertEquals(bad.status, 401);
  await traits.tenant.createTenant({ tenantId: "globex", name: "Globex" });
  const cross = await call("/t/globex/mcp", { Authorization: `Bearer ${token}` }, rpc);
  assertEquals(cross.status, 401);
});

Deno.test("Zen.Stores.get before the engine starts: a handle that finds the store on its first query", async () => {
  const { ZenStores, ZENITH_ENGINE } = await import("../../src/core/cloud.ts");
  const before = ZENITH_ENGINE.current;
  try {
    ZENITH_ENGINE.current = null;
    const handle = ZenStores.get("memory"); // at import time of Cloud Code
    const calls: string[] = [];
    ZENITH_ENGINE.current = {
      "external-stores": {
        get: (n: string) => ({
          query: (sql: string) => (calls.push(`${n}:${sql}`), Promise.resolve([])),
        }),
      },
    };
    await handle.query("INFO FOR NS");
    assertEquals(calls, ["memory:INFO FOR NS"]);
    ZENITH_ENGINE.current = {};
    assertThrows(() => ZenStores.get("memory"), Error, "externalStores piece is off");
  } finally {
    ZENITH_ENGINE.current = before;
  }
});
