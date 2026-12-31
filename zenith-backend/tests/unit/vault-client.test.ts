/**
 * Tests del VaultClient (HTTP API).
 *
 * Estrategia:
 *   - **Unit tests**: mockean `globalThis.fetch` para validar paths,
 *     headers, parsing de responses, retry+backoff. Corren siempre.
 *   - **Integration tests**: requieren un Vault real (Docker: `vault dev`).
 *     Se skipean si `VAULT_TEST_ADDR` no está configurado.
 *
 * Para correr los integration tests:
 *   docker run -d --name zenith-test-vault -p 8200:8200 \
 *     -e VAULT_DEV_ROOT_TOKEN_ID=root -e VAULT_DEV_LISTEN_ADDRESS=0.0.0.0:8200 \
 *     hashicorp/vault:1.16
 *   VAULT_TEST_ADDR=https://localhost:8200 VAULT_TEST_TOKEN=root \
 *     deno test --allow-all tests/unit/vault-client.test.ts
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { VaultClient, type VaultLogger } from "../../src/security/secrets/vault-client.ts";
import {
  DERIVED_CHECK_TTL_MS,
  forTenantId,
  openTenantGrant,
  tenantContext,
  tenantTransit,
} from "../../src/security/secrets/tenant-transit.ts";

const silent: VaultLogger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

// ── Constructor validation ─────────────────────────────────────────────────

Deno.test("VaultClient: requires HTTPS", () => {
  assertThrows(() => new VaultClient({ address: "http://vault:8200" }), Error, "HTTPS");
});

Deno.test("VaultClient: requires address", () => {
  assertThrows(() => new VaultClient({ address: "" }), Error, "address is required");
});

Deno.test("VaultClient: rejects invalid URL", () => {
  assertThrows(() => new VaultClient({ address: "not-a-url" }), Error, "not a valid URL");
});

// ── Mock fetch helper ──────────────────────────────────────────────────────

interface MockRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

function makeMockFetch(handler: (req: MockRequest) => Response | Promise<Response>) {
  const calls: MockRequest[] = [];
  const fetchImpl = async (url: any, init: any = {}): Promise<Response> => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const req: MockRequest = {
      url: String(url),
      method: init.method ?? "GET",
      headers: (init.headers as Record<string, string>) ?? {},
      body,
    };
    calls.push(req);
    return await handler(req);
  };
  return { fetchImpl, calls };
}

// ── KV v2 ──────────────────────────────────────────────────────────────────

Deno.test("VaultClient: kvGet constructs correct path", async () => {
  const { fetchImpl, calls } = makeMockFetch(() =>
    new Response(
      JSON.stringify({
        data: {
          data: { foo: "bar" },
          metadata: { version: 1, created_time: "2026-06-06", deletion_time: "", destroyed: false },
        },
      }),
      { status: 200 },
    )
  );

  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl,
    logger: silent,
  });
  const res = await client.kvGet("zenith/jwt-keys");

  assert(res);
  assertEquals((res!.data as any).foo, "bar");
  assertEquals(res!.metadata.version, 1);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].url, "https://vault:8200/v1/secret/data/zenith/jwt-keys");
  assertEquals(calls[0].method, "GET");
  assertEquals(calls[0].headers["X-Vault-Token"], "tok");
});

Deno.test("VaultClient: kvGet with version param", async () => {
  const { fetchImpl, calls } = makeMockFetch(() => new Response("{}", { status: 200 }));
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl,
    logger: silent,
  });
  await client.kvGet("zenith/jwt-keys", 3);
  assertEquals(calls[0].url, "https://vault:8200/v1/secret/data/zenith/jwt-keys?version=3");
});

Deno.test("VaultClient: kvGet returns null on 404", async () => {
  const fetchImpl = async () => new Response('{"errors":["not found"]}', { status: 404 });
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl: fetchImpl as any,
    logger: silent,
  });
  const res = await client.kvGet("missing");
  assertEquals(res, null);
});

Deno.test("VaultClient: kvPut sends data and returns version", async () => {
  const { fetchImpl, calls } = makeMockFetch(() =>
    new Response(
      JSON.stringify({
        data: { version: 7 },
      }),
      { status: 200 },
    )
  );
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl,
    logger: silent,
  });
  const { version } = await client.kvPut("zenith/key", { foo: "bar" });
  assertEquals(version, 7);
  assertEquals(calls[0].method, "POST");
  assertEquals(calls[0].url, "https://vault:8200/v1/secret/data/zenith/key");
  assertEquals(calls[0].body.data.foo, "bar");
});

Deno.test("VaultClient: kvList uses LIST method", async () => {
  const { fetchImpl, calls } = makeMockFetch(() =>
    new Response(
      JSON.stringify({
        data: { keys: ["a", "b", "c"] },
      }),
      { status: 200 },
    )
  );
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl,
    logger: silent,
  });
  const keys = await client.kvList("zenith");
  assertEquals(keys, ["a", "b", "c"]);
  assertEquals(calls[0].method, "LIST");
  assertEquals(calls[0].url, "https://vault:8200/v1/secret/metadata/zenith");
});

Deno.test("VaultClient: kvList returns [] on 404", async () => {
  const fetchImpl = async () => new Response("not found", { status: 404 });
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl: fetchImpl as any,
    logger: silent,
  });
  const keys = await client.kvList("missing");
  assertEquals(keys, []);
});

// ── Auth ───────────────────────────────────────────────────────────────────

Deno.test("VaultClient: loginAppRole sends correct body and stores token", async () => {
  const { fetchImpl, calls } = makeMockFetch(() =>
    new Response(
      JSON.stringify({
        auth: {
          client_token: "hvs.newtoken",
          accessor: "acc",
          ttl: 3600,
          policies: ["default", "zenith"],
          renewable: true,
          expire_time: 9999999999,
        },
      }),
      { status: 200 },
    )
  );
  const client = new VaultClient({ address: "https://vault:8200", fetchImpl, logger: silent });
  const info = await client.loginAppRole("role-1", "secret-1");
  assertEquals(info.ttl, 3600);
  assertEquals(info.renewable, true);
  // Login request must NOT include token header
  assertEquals(calls[0].headers["X-Vault-Token"], undefined);
  assertEquals(calls[0].url, "https://vault:8200/v1/auth/approle/login");
  assertEquals(calls[0].body.role_id, "role-1");
  assertEquals(calls[0].body.secret_id, "secret-1");
  // Subsequent request should use the new token
  const fetch2 = makeMockFetch((req) => {
    if (req.url.includes("/auth/approle/login")) {
      return new Response(
        JSON.stringify({
          auth: {
            client_token: "hvs.tok2",
            accessor: "a2",
            ttl: 3600,
            policies: [],
            renewable: true,
            expire_time: 0,
          },
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        data: { accessor: "a2", ttl: 3600, policies: [], renewable: true, expire_time: 0 },
      }),
      { status: 200 },
    );
  });
  const client2 = new VaultClient({
    address: "https://vault:8200",
    fetchImpl: fetch2.fetchImpl,
    logger: silent,
  });
  await client2.loginAppRole("r", "s");
  await client2.lookupSelf();
  assertEquals(fetch2.calls[1].headers["X-Vault-Token"], "hvs.tok2");
});

Deno.test("VaultClient: loginUserpass uses PUT method", async () => {
  const { fetchImpl, calls } = makeMockFetch(() =>
    new Response(
      JSON.stringify({
        auth: { client_token: "tok", ttl: 60, policies: [], renewable: false, expire_time: 0 },
      }),
      { status: 200 },
    )
  );
  const client = new VaultClient({ address: "https://vault:8200", fetchImpl, logger: silent });
  await client.loginUserpass("alice", "pass");
  assertEquals(calls[0].method, "PUT");
  assertEquals(calls[0].url, "https://vault:8200/v1/auth/userpass/login/alice");
  assertEquals(calls[0].body.password, "pass");
});

Deno.test("VaultClient: requires auth header on protected endpoints", async () => {
  const client = new VaultClient({ address: "https://vault:8200", logger: silent });
  await assertRejects(() => client.kvGet("path"), Error, "No token set");
});

// ── PKI ────────────────────────────────────────────────────────────────────

Deno.test("VaultClient: pkiIssue constructs correct request", async () => {
  const { fetchImpl, calls } = makeMockFetch(() =>
    new Response(
      JSON.stringify({
        data: {
          certificate: "-----BEGIN CERTIFICATE-----\n...",
          issuing_ca: "-----BEGIN CERTIFICATE-----\n...",
          ca_chain: ["c1", "c2"],
          private_key: "-----BEGIN RSA PRIVATE KEY-----\n...",
          private_key_type: "rsa",
          serial_number: "00:11:22",
          expiration: 9999999999,
        },
      }),
      { status: 200 },
    )
  );
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl,
    logger: silent,
  });
  const res = await client.pkiIssue("internal", "zenith.example.com", {
    altNames: ["api.zenith.example.com"],
    ipSans: ["10.0.0.1"],
    ttl: "720h",
  });
  assert(res.certificate.startsWith("-----BEGIN"));
  assertEquals(calls[0].url, "https://vault:8200/v1/pki/issue/internal");
  assertEquals(calls[0].body.common_name, "zenith.example.com");
  assertEquals(calls[0].body.alt_names, "api.zenith.example.com");
  assertEquals(calls[0].body.ip_sans, "10.0.0.1");
  assertEquals(calls[0].body.ttl, "720h");
  assertEquals(calls[0].body.format, "pem");
});

// ── Transit ────────────────────────────────────────────────────────────────

Deno.test("VaultClient: transitEncrypt base64-encodes plaintext", async () => {
  const { fetchImpl, calls } = makeMockFetch(() =>
    new Response(
      JSON.stringify({
        data: { ciphertext: "vault:v1:abc123" },
      }),
      { status: 200 },
    )
  );
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl,
    logger: silent,
  });
  const ct = await client.transitEncrypt("my-key", "hello world");
  assertEquals(ct, "vault:v1:abc123");
  assertEquals(calls[0].url, "https://vault:8200/v1/transit/encrypt/my-key");
  // plaintext="hello world" → base64="aGVsbG8gd29ybGQ="
  assertEquals(calls[0].body.plaintext, "aGVsbG8gd29ybGQ=");
});

Deno.test("VaultClient: transitDecrypt returns decoded plaintext", async () => {
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        data: { plaintext: "aGVsbG8gd29ybGQ=" }, // base64("hello world")
      }),
      { status: 200 },
    );
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl: fetchImpl as any,
    logger: silent,
  });
  const pt = await client.transitDecrypt("my-key", "vault:v1:abc");
  assertEquals(pt, "hello world");
});

Deno.test("VaultClient: Transit with a per-tenant context, UTF-8 text and bytes", async () => {
  const { fetchImpl, calls } = makeMockFetch((r) =>
    new Response(
      JSON.stringify({
        data: r.url.includes("/decrypt/")
          ? { plaintext: btoa(String.fromCharCode(...new TextEncoder().encode("ñandú €"))) }
          : { ciphertext: "vault:v2:xyz" },
      }),
      { status: 200 },
    )
  );
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "t",
    fetchImpl,
    logger: silent,
  });
  // Text outside Latin-1 (btoa alone threw on it before).
  assertEquals(
    await client.transitEncrypt("tenant-data", "ñandú €", {
      context: "tenant:acme",
      keyVersion: 2,
    }),
    "vault:v2:xyz",
  );
  assertEquals(calls[0].body.context, btoa("tenant:acme"));
  assertEquals(calls[0].body.key_version, 2);
  assertEquals(
    new TextDecoder().decode(
      Uint8Array.from(atob(calls[0].body.plaintext), (c) => c.charCodeAt(0)),
    ),
    "ñandú €",
  );
  assertEquals(
    await client.transitDecrypt("tenant-data", "vault:v2:xyz", { context: "tenant:acme" }),
    "ñandú €",
  );
  assertEquals(calls[1].body, { ciphertext: "vault:v2:xyz", context: btoa("tenant:acme") });
  await client.transitEncrypt("k", new Uint8Array([0, 255, 1]));
  assertEquals(calls[2].body.plaintext, "AP8B");
});

Deno.test("VaultClient: Transit key create, rotate, info, rewrap and datakey paths", async () => {
  const { fetchImpl, calls } = makeMockFetch((r) => {
    if (r.url.endsWith("/datakey/plaintext/k1")) {
      return Response.json({
        data: { ciphertext: "vault:v1:dk", plaintext: "AAEC", key_version: 1 },
      });
    }
    if (r.method === "GET") {
      return Response.json({
        data: {
          name: "k1",
          type: "aes256-gcm96",
          derived: true,
          latest_version: 3,
          keys: { 1: 1 },
        },
      });
    }
    if (r.url.includes("/rewrap/")) return Response.json({ data: { ciphertext: "vault:v3:new" } });
    return new Response(null, { status: 204 });
  });
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "t",
    fetchImpl,
    logger: silent,
  });
  await client.transitCreateKey("k1", { derived: true });
  assertEquals(calls[0].url, "https://vault:8200/v1/transit/keys/k1");
  assertEquals(calls[0].body, {
    type: "aes256-gcm96",
    derived: true,
    exportable: false,
    allow_plaintext_backup: false,
  });
  // The key is read back after creating it.
  assertEquals([calls[1].method, calls[1].url], ["GET", "https://vault:8200/v1/transit/keys/k1"]);
  await client.transitRotateKey("k1");
  assertEquals([calls[2].method, calls[2].url], [
    "POST",
    "https://vault:8200/v1/transit/keys/k1/rotate",
  ]);
  const info = await client.transitKeyInfo("k1");
  assertEquals(info, {
    name: "k1",
    type: "aes256-gcm96",
    derived: true,
    latestVersion: 3,
    minDecryptionVersion: 0,
    minEncryptionVersion: 0,
    exportable: false,
    allowPlaintextBackup: false,
  });
  assertEquals(await client.transitRewrap("k1", "vault:v1:old", { context: "c" }), "vault:v3:new");
  const dk = await client.transitDataKey("k1", { context: "tenant:acme" });
  assertEquals(dk, {
    ciphertext: "vault:v1:dk",
    plaintext: new Uint8Array([0, 1, 2]),
    keyVersion: 1,
  });
  assertEquals(calls[5].body, { bits: 256, context: btoa("tenant:acme") });
  await client.transitDataKey("k1", { wrappedOnly: true, bits: 512 }).catch(() => {});
  assertEquals(calls[6].url, "https://vault:8200/v1/transit/datakey/wrapped/k1");
});

Deno.test("VaultClient: Transit refuses bad key names, contexts, ciphertexts and key types before any request", async () => {
  const { fetchImpl, calls } = makeMockFetch(() => new Response("{}", { status: 200 }));
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "t",
    fetchImpl,
    logger: silent,
  });
  for (const name of ["", "..", "a/b", "../sys/mounts", "a b", "k%2F", ".hidden"]) {
    await assertRejects(() => client.transitEncrypt(name, "x"), Error, "key name", name);
  }
  await assertRejects(() => client.transitEncrypt("k", "x", { context: "" }), Error, "context");
  await assertRejects(
    () => client.transitDecrypt("k", "not-ciphertext"),
    Error,
    "Transit ciphertext",
  );
  await assertRejects(
    () => client.transitCreateKey("k", { type: "rsa-4096" as never }),
    Error,
    "key type",
  );
  await assertRejects(() => client.transitDataKey("k", { bits: 64 as never }), Error, "bits");
  await assertRejects(
    () => client.transitEncrypt("k", "x", { keyVersion: 0 }),
    Error,
    "key version",
  );
  assertEquals(calls.length, 0);
});

/** A fake Transit server: key metadata by name, ciphertext and plaintext canned. */
function fakeTransit(keys: Record<string, Record<string, unknown>>, decrypted = btoa("hi")) {
  return makeMockFetch((r) => {
    const name = r.url.split("/").pop()!;
    if (r.method === "GET") {
      return keys[name]
        ? Response.json({ data: { name, ...keys[name] } })
        : Response.json({ errors: [] }, { status: 404 });
    }
    if (r.url.includes("/keys/")) return new Response(null, { status: 204 });
    return Response.json({
      data: r.url.includes("/decrypt/") ? { plaintext: decrypted } : { ciphertext: "vault:v1:c" },
    });
  });
}
const clientOf = (fetchImpl: any) =>
  new VaultClient({ address: "https://vault:8200", token: "t", fetchImpl, logger: silent });

Deno.test("tenantTransit: binds every operation to tenant:<id> on a derived key, checked once", async () => {
  const { fetchImpl, calls } = fakeTransit({
    "tenant-data": { type: "aes256-gcm96", derived: true },
  });
  const client = clientOf(fetchImpl);
  const t = tenantTransit(() => client, "tenant-data", "acme");
  await t.encrypt("hi");
  assertEquals(await t.decrypt("vault:v1:c"), "hi");
  await t.rewrap("vault:v1:c");
  const ops = calls.filter((c) => c.method === "POST");
  assertEquals(ops.length, 3);
  for (const c of ops) assertEquals(c.body.context, btoa(tenantContext("acme")));
  assertEquals(calls.filter((c) => c.method === "GET").length, 1, "the key is checked once");
  assertEquals(tenantContext("acme"), "tenant:acme");
  for (const bad of ["", "a/b", "x".repeat(200)]) {
    assertThrows(() => tenantTransit(() => client, "k", bad), Error, "customer id");
  }
});

Deno.test("tenantTransit: a key that is not derived is refused before any encryption (no isolation)", async () => {
  const { fetchImpl, calls } = fakeTransit({ shared: { type: "aes256-gcm96", derived: false } });
  const client = clientOf(fetchImpl);
  const t = tenantTransit(() => client, "shared", "acme");
  await assertRejects(() => t.encrypt("secret"), Error, "not derived");
  await assertRejects(() => t.decrypt("vault:v1:c"), Error, "not derived");
  await assertRejects(() => t.dataKey(), Error, "not derived");
  assertEquals(calls.filter((c) => c.method === "POST").length, 0);
  // A key that does not exist is refused too (Vault's 404).
  await assertRejects(() => tenantTransit(() => client, "missing", "acme").encrypt("x"));
});

Deno.test("forTenantId: a request uses only its own customer; a job or tenantFrom names one; nothing else does", () => {
  assertEquals(forTenantId({ tenantId: "acme" }), "acme");
  assertEquals(forTenantId({ tenantId: "acme" }, "acme"), "acme");
  // A function forwarding params.org cannot reach another customer's key.
  assertThrows(() => forTenantId({ tenantId: "acme" }, "globex"), Error, "own customer");
  assertThrows(() => forTenantId({}, "globex"), Error, "own customer");
  assertThrows(() => forTenantId({}), Error, "no customer");
  // A job (or a schedule) names the customer it works for.
  assertEquals(forTenantId({ job: "nightly" }, "globex"), "globex");
  assertEquals(forTenantId({ job: "nightly", tenantId: "acme" }), "acme");
  // tenantFrom decides the customer: with its grant, open while it runs, it may name one.
  const g = openTenantGrant();
  assertEquals(forTenantId({}, "acme", { grant: g.grant }), "acme");
  assertThrows(() => forTenantId({}, undefined, { grant: g.grant }), Error, "no customer");
  g.close();
  assertThrows(() => forTenantId({}, "acme", { grant: g.grant }), Error, "closed");
  // Nothing in the context store grants it.
  assertThrows(
    () => forTenantId({ resolvingTenant: true } as never, "acme"),
    Error,
    "own customer",
  );
  // With no context at all, only when the caller says it is system code.
  assertThrows(() => forTenantId(undefined, "globex"), Error, "system: true");
  assertThrows(() => forTenantId(undefined), Error, "system: true");
  assertEquals(forTenantId(undefined, "globex", { system: true }), "globex");
  assertThrows(() => forTenantId(undefined, undefined, { system: true }), Error, "no customer");
  assertThrows(() => forTenantId(undefined, "a/b", { system: true }), Error, "no customer");
});

Deno.test("tenantTransit: a derived key is trusted for a minute, then read again", async () => {
  const keys: Record<string, Record<string, unknown>> = {
    k: { type: "aes256-gcm96", derived: true },
  };
  const { fetchImpl, calls } = fakeTransit(keys);
  const client = clientOf(fetchImpl);
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    const t = tenantTransit(() => client, "k", "acme");
    await t.encrypt("a");
    await t.encrypt("b");
    assertEquals(calls.filter((c) => c.method === "GET").length, 1);
    // The key is replaced in Vault by a plain one: within a minute it is not seen, after it is.
    keys.k = { type: "aes256-gcm96", derived: false };
    now += DERIVED_CHECK_TTL_MS + 1;
    await assertRejects(() => t.encrypt("c"), Error, "not derived");
    assertEquals(calls.filter((c) => c.method === "GET").length, 2);
  } finally {
    Date.now = realNow;
  }
});

Deno.test("transitCreateKey: an existing key with other settings throws instead of passing for what was asked", async () => {
  for (
    const [existing, asked, why] of [
      [{ type: "aes256-gcm96", derived: false }, { derived: true }, "not derived"],
      [{ type: "aes256-gcm96", derived: true }, {}, "derived"],
      [{ type: "chacha20-poly1305", derived: true }, { derived: true }, "type"],
      [{ type: "aes256-gcm96", derived: true, exportable: true }, { derived: true }, "exportable"],
    ] as const
  ) {
    const { fetchImpl } = fakeTransit({ k: existing as Record<string, unknown> });
    await assertRejects(
      () => clientOf(fetchImpl).transitCreateKey("k", asked as never),
      Error,
      why,
    );
  }
  const { fetchImpl } = fakeTransit({ k: { type: "aes256-gcm96", derived: true } });
  await clientOf(fetchImpl).transitCreateKey("k", { derived: true });
});

Deno.test("transitDecrypt: ciphertexts written before 0.3.9 (Latin-1 through btoa) still decrypt", async () => {
  // "ñandú" as btoa encoded it: one byte per character (Latin-1), not valid UTF-8.
  const legacy = btoa("ñandú");
  const { fetchImpl } = fakeTransit({}, legacy);
  assertEquals(await clientOf(fetchImpl).transitDecrypt("k", "vault:v1:old"), "ñandú");
  const utf8 = btoa(String.fromCharCode(...new TextEncoder().encode("ñandú €")));
  const { fetchImpl: f2 } = fakeTransit({}, utf8);
  assertEquals(await clientOf(f2).transitDecrypt("k", "vault:v1:new"), "ñandú €");
});

// ── Retry / backoff ────────────────────────────────────────────────────────

Deno.test("VaultClient: 5xx triggers retry with backoff", async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts++;
    if (attempts < 3) return new Response("server error", { status: 503 });
    return new Response(
      JSON.stringify({
        data: {
          data: { foo: "bar" },
          metadata: { version: 1, created_time: "", deletion_time: "", destroyed: false },
        },
      }),
      { status: 200 },
    );
  };
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl: fetchImpl as any,
    maxRetries: 5,
    logger: silent,
  });
  const res = await client.kvGet("path");
  assert(res);
  assertEquals(attempts, 3);
});

Deno.test("VaultClient: 4xx (non-429) drops without retry", async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts++;
    return new Response("forbidden", { status: 403 });
  };
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl: fetchImpl as any,
    logger: silent,
  });
  await assertRejects(() => client.kvGet("path"), Error, "403");
  assertEquals(attempts, 1);
});

Deno.test("VaultClient: 429 triggers retry", async () => {
  let attempts = 0;
  const fetchImpl = async () => {
    attempts++;
    if (attempts < 2) return new Response("", { status: 429 });
    return new Response(
      JSON.stringify({
        data: { accessor: "a", ttl: 60, policies: [], renewable: false, expire_time: 0 },
      }),
      { status: 200 },
    );
  };
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl: fetchImpl as any,
    logger: silent,
  });
  await client.lookupSelf();
  assertEquals(attempts, 2);
});

// ── Headers ────────────────────────────────────────────────────────────────

Deno.test("VaultClient: namespace header set when configured", async () => {
  const { fetchImpl, calls } = makeMockFetch(() => new Response("{}", { status: 200 }));
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    namespace: "my-ns",
    fetchImpl,
    logger: silent,
  });
  await client.kvGet("path");
  assertEquals(calls[0].headers["X-Vault-Namespace"], "my-ns");
});

Deno.test("VaultClient: User-Agent set", async () => {
  const { fetchImpl, calls } = makeMockFetch(() => new Response("{}", { status: 200 }));
  const client = new VaultClient({
    address: "https://vault:8200",
    token: "tok",
    fetchImpl,
    logger: silent,
  });
  await client.kvGet("path");
  assert(calls[0].headers["User-Agent"]?.startsWith("zenith-core/"));
});

Deno.test("VaultClient: a login is renewed before it expires, again after a failure, and never at once", async () => {
  const real = globalThis.setTimeout;
  const waits: { ms: number; run: () => Promise<void> }[] = [];
  // Only the renewals wait longer than the 10 s limit of a request.
  globalThis.setTimeout = ((run: () => Promise<void>, ms = 0) => {
    if (ms <= 10_000) return real(run, ms);
    waits.push({ ms, run });
    return 0;
  }) as unknown as typeof setTimeout;
  try {
    let down = false;
    const { fetchImpl } = makeMockFetch((req) =>
      down ? new Response("{}", { status: 400 }) : Response.json({
        // What Vault really answers to a login and to a renewal: no `ttl`.
        auth: {
          client_token: "hvs.t",
          lease_duration: req.url.endsWith("renew-self") ? 2_764_800 : 100,
          renewable: true,
        },
      })
    );
    const client = new VaultClient({ address: "https://vault:8200", fetchImpl, logger: silent });
    assertEquals((await client.loginAppRole("r", "s")).ttl, 100);
    down = true;
    await waits[0].run();
    down = false;
    await waits[1].run();
    // 32 days: 80% of it is more than a timer holds, and it would fire at once.
    assertEquals(waits.map((w) => w.ms), [80_000, 30_000, 2 ** 31 - 1]);
    client.stop();
  } finally {
    globalThis.setTimeout = real;
  }
});

Deno.test("VaultClient: tokenFile is read on every request and nobody here renews it", async () => {
  const tokenFile = await Deno.makeTempFile();
  try {
    const { fetchImpl, calls } = makeMockFetch(() =>
      Response.json({ data: { ttl: 100, renewable: true } })
    );
    const client = new VaultClient({
      address: "https://vault:8200",
      token: "old",
      tokenFile,
      fetchImpl,
      logger: silent,
    });
    for (const token of ["hvs.one", "hvs.two"]) {
      await Deno.writeTextFile(tokenFile, `${token}\n`);
      await client.lookupSelf(); // a timer left behind would fail this test
    }
    assertEquals(calls.map((c) => c.headers["X-Vault-Token"]), ["hvs.one", "hvs.two"]);
  } finally {
    await Deno.remove(tokenFile);
  }
});

// ── Integration tests (requieren Vault real) ───────────────────────────────

const TEST_ADDR = Deno.env.get("VAULT_TEST_ADDR");
const TEST_TOKEN = Deno.env.get("VAULT_TEST_TOKEN");
const HAS_VAULT = !!TEST_ADDR;

if (!HAS_VAULT) {
  Deno.test({
    name:
      "VaultClient: integration tests SKIPPED (set VAULT_TEST_ADDR + VAULT_TEST_TOKEN to enable)",
    ignore: true,
    fn: () => {},
  });
} else {
  Deno.test("VaultClient: roundtrip kvPut → kvGet with real Vault", async () => {
    const client = new VaultClient({ address: TEST_ADDR!, token: TEST_TOKEN!, logger: silent });
    const path = `zenith/test/${Date.now()}/kv`;
    const { version } = await client.kvPut(path, { greeting: "hello", n: 42 });
    assertEquals(version, 1);
    const got = await client.kvGet(path);
    assert(got);
    assertEquals((got!.data as any).greeting, "hello");
    assertEquals((got!.data as any).n, 42);
    await client.kvDelete(path);
  });

  Deno.test("VaultClient: kvCreate writes once, also with several at a time, on real Vault", async () => {
    const client = new VaultClient({ address: TEST_ADDR!, token: TEST_TOKEN!, logger: silent });
    const path = `zenith/test/${Date.now()}/create`;
    const won = await Promise.all([1, 2, 3].map((n) => client.kvCreate(path, { n })));
    assertEquals(won.filter(Boolean).length, 1);
    assertEquals((await client.kvGet(path))!.data, { n: won.indexOf(true) + 1 });
    await client.kvDelete(path);
    assertEquals(await client.kvCreate(path, { n: 9 }), false, "its versions remain");
    await client.kvPut(path, { n: 9 });
    assertEquals((await client.kvGet(path))!.data, { n: 9 });
  });

  Deno.test("VaultClient: lookupSelf returns valid token info", async () => {
    // The dev root token never expires (ttl 0, no expire_time): a child token with a TTL shows that
    // the expiry is parsed. Before, the test asserted a TTL on the root token and could never pass.
    const created = await fetch(`${TEST_ADDR}/v1/auth/token/create`, {
      method: "POST",
      headers: { "X-Vault-Token": TEST_TOKEN!, "content-type": "application/json" },
      body: JSON.stringify({ ttl: "1h", policies: ["default"] }),
    });
    const child = (await created.json()).auth.client_token as string;
    const info = await new VaultClient({ address: TEST_ADDR!, token: child, logger: silent })
      .lookupSelf();
    assert(info.ttl > 3000 && info.ttl <= 3600, `ttl ${info.ttl}`);
    const root = await new VaultClient({ address: TEST_ADDR!, token: TEST_TOKEN!, logger: silent })
      .lookupSelf();
    assertEquals(root.ttl, 0, "the root token does not expire");
  });

  Deno.test("VaultClient: a short token outlives its first term on real Vault", async () => {
    const created = await fetch(`${TEST_ADDR}/v1/auth/token/create`, {
      method: "POST",
      headers: { "X-Vault-Token": TEST_TOKEN!, "content-type": "application/json" },
      body: JSON.stringify({ ttl: "4s", policies: ["default"] }),
    });
    const child = (await created.json()).auth.client_token as string;
    const client = new VaultClient({ address: TEST_ADDR!, token: child, logger: silent });
    await client.lookupSelf();
    await new Promise((r) => setTimeout(r, 7_000));
    assert((await client.lookupSelf()).ttl > 0);
    client.stop();
  });

  Deno.test("VaultClient: kvList returns keys", async () => {
    const client = new VaultClient({ address: TEST_ADDR!, token: TEST_TOKEN!, logger: silent });
    const prefix = `zenith/test/${Date.now()}`;
    await client.kvPut(`${prefix}/a`, { x: 1 });
    await client.kvPut(`${prefix}/b`, { x: 2 });
    const keys = await client.kvList(prefix);
    assert(keys.length >= 2);
    for (const k of keys) {
      await client.kvDelete(`${prefix}/${k.replace(/\/$/, "")}`);
    }
  });

  /** Mounts Transit once (a dev server has only KV); an existing mount is fine. */
  const transitMounted = (async () => {
    const res = await fetch(`${TEST_ADDR}/v1/sys/mounts/transit`, {
      method: "POST",
      headers: { "X-Vault-Token": TEST_TOKEN!, "content-type": "application/json" },
      body: JSON.stringify({ type: "transit" }),
    });
    await res.body?.cancel();
  })();

  Deno.test("VaultClient: Transit derived keys per tenant, rotation, rewrap and datakey with real Vault", async () => {
    await transitMounted;
    const client = new VaultClient({ address: TEST_ADDR!, token: TEST_TOKEN!, logger: silent });
    const key = `zenith-test-${Date.now()}`;
    await client.transitCreateKey(key, { derived: true });
    const info = await client.transitKeyInfo(key);
    assertEquals([info.derived, info.latestVersion, info.type], [true, 1, "aes256-gcm96"]);

    const acme = tenantTransit(() => client, key, "acme");
    const globex = tenantTransit(() => client, key, "globex");
    const ct = await acme.encrypt("ñandú € secret");
    assert(ct.startsWith("vault:v1:"));
    assertEquals(await acme.decrypt(ct), "ñandú € secret");
    // Another customer's context does not decrypt it, and a derived key needs a context.
    await assertRejects(() => globex.decrypt(ct));
    await assertRejects(() => client.transitDecrypt(key, ct));
    await assertRejects(() => client.transitEncrypt(key, "x"));

    // Rotation: new encryptions use v2, v1 still decrypts, rewrap moves it to v2.
    await client.transitRotateKey(key);
    assertEquals((await client.transitKeyInfo(key)).latestVersion, 2);
    assert((await acme.encrypt("again")).startsWith("vault:v2:"));
    assertEquals(await acme.decrypt(ct), "ñandú € secret");
    const rewrapped = await acme.rewrap(ct);
    assert(rewrapped.startsWith("vault:v2:"));
    assertEquals(await acme.decrypt(rewrapped), "ñandú € secret");

    // Bytes round-trip, and a data key whose wrapped form decrypts to its plaintext.
    const bytes = new Uint8Array([0, 255, 1, 128]);
    assertEquals(await acme.decryptBytes(await acme.encrypt(bytes)), bytes);
    const dk = await acme.dataKey();
    assertEquals(dk.plaintext?.length, 32);
    assertEquals(await acme.decryptBytes(dk.ciphertext), dk.plaintext);
    const wrapped = await acme.dataKey({ wrappedOnly: true });
    assertEquals(wrapped.plaintext, undefined);
    await assertRejects(() => globex.decryptBytes(dk.ciphertext));
  });

  Deno.test("VaultClient: a non-derived key gives no isolation, so forTenant refuses it and create does not pass it off as derived", async () => {
    await transitMounted;
    const client = new VaultClient({ address: TEST_ADDR!, token: TEST_TOKEN!, logger: silent });
    const key = `zenith-test-flat-${Date.now()}`;
    await client.transitCreateKey(key);
    // What the review saw: with a plain key the context is ignored and one customer decrypts another's data.
    const flat = await client.transitEncrypt(key, "acme secret");
    assertEquals(await client.transitDecrypt(key, flat), "acme secret");
    // forTenant refuses it on first use, before anything is encrypted.
    await assertRejects(
      () => tenantTransit(() => client, key, "acme").encrypt("x"),
      Error,
      "not derived",
    );
    await assertRejects(
      () => tenantTransit(() => client, key, "globex").decrypt(flat),
      Error,
      "not derived",
    );
    // Asking for a derived key with that name does not silently succeed.
    await assertRejects(
      () => client.transitCreateKey(key, { derived: true }),
      Error,
      "other settings",
    );
    // Creating the same derived key again is fine.
    const derived = `zenith-test-derived-${Date.now()}`;
    await client.transitCreateKey(derived, { derived: true });
    await client.transitCreateKey(derived, { derived: true });
  });
}
