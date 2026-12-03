/**
 * What an API key costs to check (src/security/api-keys/manager.ts, src/core/pipeline.ts): the secret is stored as
 * SHA-256, keys created with Argon2id still verify and move to SHA-256, and failed attempts count per address so a
 * flood of guesses stops before any verification.
 */
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { hash as argon2Hash } from "@node-rs/argon2";
import { extractContext, MAX_KEY_FAILURES_PER_MINUTE } from "../../src/core/pipeline.ts";
import { ApiKeyManager, hashSecret, verifySecret } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { memoryRateLimitStore } from "../../src/security/rate-limit-store.ts";
import { ZenithError } from "../../src/core/errors.ts";

function request(headers: Record<string, string>, socket: string): Request {
  const req = new Request("http://localhost/classes/Note", { headers });
  (req as unknown as { __socketAddr: { hostname: string } }).__socketAddr = { hostname: socket };
  return req;
}

const newKey = async (manager: ApiKeyManager) =>
  await manager.create({
    appId: "app1",
    prefix: "pk",
    env: "live",
    scopes: ["data:read"],
    name: "pub",
    createdBy: "test",
  });

Deno.test("api-keys: a new key stores the SHA-256 of its secret, bound to its id", async () => {
  const manager = new ApiKeyManager(new InMemoryStore());
  const { record, plaintext } = await newKey(manager);
  const secret = plaintext.split("_")[3];
  const stored = (await manager["store"].get(record.id))!.hash;
  assertStringIncludes(stored, "sha256$v1$");
  assertEquals(await verifySecret(record.id, secret, stored), true);
  // The same hash on another id does not verify: a hash copied onto another record is useless.
  assertEquals(await verifySecret("ZZZZZZZZ", secret, stored), false);
  assertEquals(await verifySecret(record.id, "x".repeat(32), stored), false);
  assertEquals(stored, await hashSecret(record.id, secret));
});

Deno.test("api-keys: a key created with Argon2id still verifies, once, and moves to SHA-256", async () => {
  const store = new InMemoryStore();
  const manager = new ApiKeyManager(store);
  const { record, plaintext } = await newKey(manager);
  const secret = plaintext.split("_")[3];
  const legacy = await argon2Hash(secret, { algorithm: 2, memoryCost: 4096, timeCost: 1 });
  await store.upgradeHash(record.id, (await store.get(record.id))!.hash, legacy);
  assertStringIncludes((await store.get(record.id))!.hash, "$argon2id$");

  assertEquals((await manager.verify(`pk_live_${record.id}_${"B".repeat(32)}`)).valid, false);
  assertStringIncludes((await store.get(record.id))!.hash, "$argon2id$");

  assertEquals((await manager.verify(plaintext)).valid, true);
  await new Promise((r) => setTimeout(r, 0));
  assertEquals((await store.get(record.id))!.hash, await hashSecret(record.id, secret));
  assertEquals((await manager.verify(plaintext)).valid, true);
});

Deno.test("api-keys: failed attempts count per address; over the limit, no key is verified (429)", async () => {
  const manager = new ApiKeyManager(new InMemoryStore());
  const { plaintext } = await newKey(manager);
  const id = plaintext.split("_")[2];
  const wrong = `pk_live_${id}_${"A".repeat(32)}`;
  let verified = 0;
  const verify = manager.verify.bind(manager);
  manager.verify = (p, ip) => {
    verified++;
    return verify(p, ip);
  };
  const store = memoryRateLimitStore();
  const step = extractContext({
    configMasterKey: "m".repeat(64),
    apiKeyManager: manager,
    audit: false,
    failureStore: () => store,
  });
  for (let i = 0; i < MAX_KEY_FAILURES_PER_MINUTE; i++) {
    const e = await assertRejects(
      () => step(request({ "X-API-Key": wrong }, "198.51.100.7"), { appId: "" }),
      ZenithError,
    );
    assertEquals(e.httpStatus, 401);
  }
  const limited = await assertRejects(
    () => step(request({ "X-API-Key": plaintext }, "198.51.100.7"), { appId: "" }),
    ZenithError,
  );
  assertEquals(limited.httpStatus, 429);
  assertEquals(verified, MAX_KEY_FAILURES_PER_MINUTE);
  // Another address is not affected, and a value that is not shaped like a key is not counted.
  const ok = await step(request({ "X-API-Key": plaintext }, "198.51.100.8"), { appId: "" });
  assertEquals(ok.apiKey?.prefix, "pk");
  const parse = await step(
    request({ "X-Parse-REST-API-Key": "parse-rest-key" }, "198.51.100.7"),
    { appId: "" },
  );
  assertEquals(parse.apiKey, undefined);
});
