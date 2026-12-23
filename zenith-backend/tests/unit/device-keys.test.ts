/**
 * Device keys (prefix `dk`, kind `device`) below the flow: the manager's rules, the verification reason of an
 * expired one, the principal they produce, the pipeline never resolving a session next to one, and how MongoDB keeps
 * them past their expiry (serialization only; the TTL itself needs a real MongoDB).
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { ApiKeyManager, parseKey } from "../../src/security/api-keys/manager.ts";
import {
  DEVICE_KEY_PURGE_AFTER_MS,
  InMemoryStore,
  MongoDBStore,
} from "../../src/security/api-keys/store.ts";
import { ApiKeyPolicyError } from "../../src/security/api-keys/policy.ts";
import type { ApiKeyCreateOptions, ApiKeyRecord } from "../../src/security/api-keys/types.ts";
import { actorOf, principalOf } from "../../src/core/router.ts";
import { resolveAuthentication } from "../../src/core/pipeline.ts";
import { isRedactedKey } from "../../src/security/sanitize.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";

const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
const device = (extra: Partial<ApiKeyCreateOptions> = {}): ApiKeyCreateOptions => ({
  appId: "a",
  prefix: "dk",
  env: "live",
  kind: "device",
  scopes: ["functions:invoke:mem_*"],
  name: "Laptop (linux)",
  createdBy: "user:alice",
  expiresIn: inDays(90),
  tenantId: "acme",
  ownerId: "alice",
  device: { name: "Laptop", platform: "linux" },
  app: "memory",
  ...extra,
});

Deno.test("device keys: dk is only for device keys, which need an owner, app, tenant and an expiry within 365 days", async () => {
  const m = new ApiKeyManager(new InMemoryStore());
  const ok = await m.create(device());
  assert(parseKey(ok.plaintext)?.prefix === "dk");
  assertEquals([ok.record.kind, ok.record.ownerId, ok.record.app], ["device", "alice", "memory"]);
  for (
    const bad of [
      device({ expiresIn: undefined }),
      device({ expiresIn: inDays(400) }),
      device({ ownerId: undefined }),
      device({ tenantId: undefined }),
      device({ app: undefined }),
      device({ prefix: "sk" }),
      device({ kind: undefined }),
    ]
  ) {
    await assertRejects(() => m.create(bad), ApiKeyPolicyError);
  }
});

Deno.test("device keys: an expired one verifies as device_key_expired, only with the right secret", async () => {
  const store = new InMemoryStore();
  const m = new ApiKeyManager(store);
  const { plaintext, record } = await m.create(device());
  await store.update(record.id, { expiresAt: new Date(Date.now() - 1).toISOString() });
  const r = await m.verify(plaintext);
  assertEquals(r.valid ? null : r.reason, "device_key_expired");
  const wrong = await m.verify(plaintext.slice(0, -1) + (plaintext.endsWith("x") ? "y" : "x"));
  assertEquals(wrong.valid ? null : wrong.reason, "wrong_secret");
  // A server key that expires is still plain `expired`.
  const sk = await m.create({ ...device(), prefix: "sk", kind: undefined });
  await store.update(sk.record.id, { expiresAt: new Date(Date.now() - 1).toISOString() });
  const v = await m.verify(sk.plaintext);
  assertEquals(v.valid ? null : v.reason, "expired");
});

Deno.test("device keys: rotation keeps the owner, device, app and tenant", async () => {
  const m = new ApiKeyManager(new InMemoryStore());
  const { record } = await m.create(device());
  const next = await m.rotate(record.id, { createdBy: "master" });
  assertEquals(
    [
      next.record.prefix,
      next.record.kind,
      next.record.ownerId,
      next.record.app,
      next.record.tenantId,
    ],
    ["dk", "device", "alice", "memory", "acme"],
  );
});

Deno.test("device keys: the principal is the device, never the owner; the pipeline drops a session sent along", async () => {
  const apiKey = {
    id: "ABCDEFGH",
    prefix: "dk" as const,
    env: "live" as const,
    appId: "a",
    name: "Laptop (linux)",
    scopes: ["functions:invoke:mem_*"],
    rateLimit: { requestsPerMinute: 600 },
    tenantId: "acme",
    metadata: { device: { projects: ["*"], environments: ["*"] } },
    kind: "device" as const,
    ownerId: "alice",
    app: "memory",
    device: { name: "Laptop", platform: "linux" },
    expiresAt: inDays(90),
  };
  const ctx: ZenithRequestContext = { appId: "a", apiKey, auth: { userId: "alice", roles: [] } };
  const p = principalOf(ctx)!;
  assertEquals(p.kind, "device");
  assertEquals(actorOf(p), "device:ABCDEFGH");

  let asked = false;
  const step = resolveAuthentication({
    verifySession: () => {
      asked = true;
      return Promise.resolve({ sub: "alice" });
    },
  });
  const req = new Request("http://x/functions/mem_ping", {
    headers: { "X-Parse-Session-Token": "r:alice" },
  });
  const out = await step(req, { appId: "a", apiKey, sessionToken: "r:alice" });
  assertEquals([out.auth, asked], [undefined, false]);
});

Deno.test("device keys: MongoDB keeps them 30 days past their expiry (purgeAt), other keys go at expiresAt", () => {
  const store = new MongoDBStore({ uri: "mongodb://127.0.0.1:1" });
  // deno-lint-ignore no-explicit-any
  const ser = (r: Partial<ApiKeyRecord>) => (store as any).serialize(r) as Record<string, unknown>;
  const expiresAt = inDays(10);
  const dk = ser({ id: "D", kind: "device", expiresAt });
  assertEquals(dk.expiresAt, expiresAt, "a string: out of the expiresAt TTL index");
  assert(dk.purgeAt instanceof Date);
  assertEquals((dk.purgeAt as Date).getTime(), Date.parse(expiresAt) + DEVICE_KEY_PURGE_AFTER_MS);
  const sk = ser({ id: "S", expiresAt });
  assert(sk.expiresAt instanceof Date && sk.purgeAt === undefined);
  // deno-lint-ignore no-explicit-any
  const back = (store as any).deserialize({ _id: 1, ...dk }) as Record<string, unknown>;
  assertEquals([back.expiresAt, "purgeAt" in back], [expiresAt, false]);
});

Deno.test("device keys: the flow's codes are redacted from logs", () => {
  for (const k of ["device_code", "user_code", "deviceCode", "userCode"]) {
    assert(isRedactedKey(k, [], "x"), k);
  }
});
