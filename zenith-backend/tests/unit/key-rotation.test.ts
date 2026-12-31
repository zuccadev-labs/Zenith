/**
 * Changing a key of the environment without losing what the one before sealed or signed: `<NAME>_PREVIOUS` keeps
 * opening it, and at boot what is stored passes to the new one.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects } from "@std/assert";
import { previousKeyName, seal, unsealEither } from "../../src/core/crypto.ts";
import { ComplianceTrait } from "../../src/traits/compliance/compliance.trait.ts";
import {
  CHANNEL_SECRETS_KEY_ENV,
  channelCredentials,
} from "../../src/traits/rest/channel-credentials.ts";
import { signFile, verifyFileSignature } from "../../src/traits/storage/storage.trait.ts";
import { memDb } from "./_route_harness.ts";

const OLD = "o".repeat(40), NEW = "n".repeat(40);

/** Runs `fn` with these variables, and leaves the environment as it was. */
async function withEnv(vars: Record<string, string>, fn: () => Promise<void>) {
  const before = Object.keys(vars).map((k) => [k, Deno.env.get(k)] as const);
  for (const [k, v] of Object.entries(vars)) Deno.env.set(k, v);
  try {
    await fn();
  } finally {
    for (const [k, v] of before) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
}

Deno.test("key change: a sealed value opens with either key, and with no other", async () => {
  const sealed = await seal(OLD, "x", "ctx");
  assertEquals(await unsealEither(NEW, OLD, sealed, "ctx"), { text: "x", old: true });
  assertEquals(await unsealEither(OLD, undefined, sealed, "ctx"), { text: "x", old: false });
  await assertRejects(() => unsealEither(NEW, undefined, sealed, "ctx"));
  await assertRejects(() => unsealEither(NEW, OLD, sealed, "another"));
});

Deno.test("key change: channel credentials pass to the new key, at boot and on use", async () => {
  const db = memDb() as any;
  const at = (env: Record<string, string>) =>
    channelCredentials(db, "EmailChannel", { env: (n) => env[n], production: true });
  const secret = { password: "hunter2-hunter2" };
  const old = at({ [CHANNEL_SECRETS_KEY_ENV]: OLD });
  for (const objectId of ["a", "b"]) {
    await db.create("EmailChannel", { objectId, credentials: await old.protect(objectId, secret) });
  }
  const during = at({
    [CHANNEL_SECRETS_KEY_ENV]: NEW,
    [previousKeyName(CHANNEL_SECRETS_KEY_ENV)]: OLD,
  });
  const after = at({ [CHANNEL_SECRETS_KEY_ENV]: NEW });
  const row = async (id: string) => await db.read("EmailChannel", id);
  await assertRejects(async () => await after.open(await row("a")), Error, "do not open");
  assertEquals((await during.open(await row("a"))).credentials, secret);
  assertEquals((await after.open(await row("a"))).credentials, secret, "used: sealed again");
  assertEquals(await during.sealStored(), 1, "only the one that was left");
  assertEquals((await after.open(await row("b"))).credentials, secret);
  assertEquals(await during.sealStored(), 0);
});

Deno.test("key change: a file URL and an audit entry signed before stay valid", async () => {
  const db = memDb() as any;
  const { compliance } = (ComplianceTrait as any).create({ traits: { db } });
  const expires = Date.now() + 60_000;
  let sig = "", entry: any;
  await withEnv({ FILE_SIGNING_KEY: OLD, AUDIT_SIGNING_KEY: OLD }, async () => {
    sig = await signFile("f1", expires);
    entry = await compliance.recordAudit({ actor: "ana", action: "x", resource: "y" });
  });
  const check = async () => [
    await verifyFileSignature("f1", String(expires), sig),
    await compliance.verifyAudit(entry),
  ];
  await withEnv({ FILE_SIGNING_KEY: NEW, AUDIT_SIGNING_KEY: NEW }, async () => {
    assertEquals(await check(), [false, "altered"]);
    await withEnv(
      { FILE_SIGNING_KEY_PREVIOUS: OLD, AUDIT_SIGNING_KEY_PREVIOUS: OLD },
      async () => {
        assertEquals(await check(), [true, "valid"]);
        assertEquals(await compliance.verifyAudit({ ...entry, actor: "eva" }), "altered");
      },
    );
  });
});
