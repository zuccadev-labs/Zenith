/**
 * People's device keys (`dk_…`, docs/users/23-claves-de-dispositivo.md) on a real MongoDB, through a real app
 * (`createZenithApp` with the tenant piece and the MongoDB key store):
 *
 * - the TTL indexes MongoDB keeps for API keys: `purgeAt` deletes a device key 30 days after its expiry, and the
 *   `expiresAt` one never reaches a device key (its `expiresAt` is a string);
 * - an expired device key answers 401, code 212, `reason: "device_key_expired"`, while its record is still there;
 *   a wrong secret or a revoked key answers 212 without it;
 * - the key works only for its micro-app's functions, and stops at the tenant gate (403, 119) as soon as its owner
 *   leaves the customer.
 *
 * MongoDB's TTL monitor runs every 60 s, so nothing here waits for it: the index definitions are checked, and the
 * expiry is reached by moving the stored dates back, as time would.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp, Zen } from "../../src/mod.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { DEVICE_KEY_PURGE_AFTER_MS } from "../../src/security/api-keys/store.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
// The MongoDB key store's database and collection (security/api-keys/store.ts): one for every app.
const KEYS_DB = "zenith_api_keys";
const KEYS_COLLECTION = "api_keys";
const DAY = 86_400_000;

Deno.test({
  name: "device keys on MongoDB: TTL indexes, expiry reason, revocation and the tenant gate",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(MONGO!).connect();
    const appId = `dkm${Date.now()}`;
    const keys = client.db(KEYS_DB).collection(KEYS_COLLECTION);
    const { log, warn, info } = console;
    console.log = console.warn = console.info = () => {}; // boot and audit lines
    try {
      MICRO_APPS.clear();
      ZenApps.define({ id: `dkm-mem`, functions: "dkmmem_" });
      // `requireUser`: a function a key with its functions:invoke scope may call (without it, master only).
      Zen.Cloud.define("dkmmem_ping", () => "pong", { requireUser: true });
      Zen.Cloud.define("dkmother_ping", () => "other", { requireUser: true });
      const master = crypto.randomUUID() + crypto.randomUUID();
      const { engine, handler } = await createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { multiTenant: true },
      } as any);
      const tenant = (engine as any).tenant;
      assert(tenant?.deviceKeys, "the tenant piece offers device keys");
      const call = async (fn: string, key: string) => {
        const req = new Request(`http://zenith.test/functions/${fn}`, {
          method: "POST",
          headers: {
            "X-Parse-Application-Id": appId,
            "content-type": "application/json",
            Authorization: `Bearer ${key}`,
          },
          body: "{}",
        });
        (req as any).__socketAddr = { hostname: "198.51.100.23" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json().catch(() => null) };
      };

      await tenant.createTenant({ tenantId: "acme", name: "Acme" });
      await tenant.addMember("acme", "alice", "owner");
      await tenant.addMember("acme", "bob");
      const mint = async (userId: string, days = 90) =>
        await tenant.deviceKeys.mint(appId, "acme", {
          app: "dkm-mem",
          name: `Laptop de ${userId}`,
          platform: "linux",
          projects: ["*"],
          environments: ["*"],
          expiresAt: new Date(Date.now() + days * DAY).toISOString(),
        }, userId) as { key: string; record: { id: string; expiresAt: string } };

      // ── The indexes ────────────────────────────────────────────────────────────
      const alice = await mint("alice");
      assert(alice.key.startsWith("dk_"), alice.key.slice(0, 3));
      const indexes = await keys.indexes();
      const byName = (n: string) => indexes.find((i: any) => i.name === n) as any;
      const purge = byName("idx_purgeAt_ttl");
      assert(purge, `idx_purgeAt_ttl in ${JSON.stringify(indexes.map((i: any) => i.name))}`);
      assertEquals(purge.key, { purgeAt: 1 });
      assertEquals(purge.expireAfterSeconds, 0, "deleted at purgeAt itself");
      assertEquals(purge.sparse, true, "only the records that have purgeAt (device keys)");
      const exp = byName("idx_expiresAt_ttl");
      assertEquals([exp?.key, exp?.expireAfterSeconds], [{ expiresAt: 1 }, 0]);
      assertEquals(byName("idx_rotationExpiresAt_ttl"), undefined, "no TTL on rotated-out keys");

      // ── What is stored: purgeAt a Date 30 days after the expiry, expiresAt a string ──
      const doc = await keys.findOne({ id: alice.record.id });
      assert(doc, "the device key is in the MongoDB store");
      assertEquals(doc.appId, appId);
      assertEquals(doc.kind, "device");
      assertEquals(doc.ownerId, "alice");
      assertEquals(doc.tenantId, "acme");
      assertEquals(typeof doc.expiresAt, "string", "the expiresAt TTL index cannot delete it");
      assert(doc.purgeAt instanceof Date, "purgeAt is a Date, so the TTL index reads it");
      assertEquals(
        doc.purgeAt.getTime() - new Date(doc.expiresAt).getTime(),
        DEVICE_KEY_PURGE_AFTER_MS,
      );
      assertEquals(DEVICE_KEY_PURGE_AFTER_MS, 30 * DAY);
      assertEquals(doc.scopes, ["functions:invoke:dkmmem_*"], "the micro-app's functions only");

      // ── Its micro-app's functions, nothing else ───────────────────────────────
      const ok = await call("dkmmem_ping", alice.key);
      assertEquals([ok.status, ok.body?.result], [200, "pong"], JSON.stringify(ok.body));
      const other = await call("dkmother_ping", alice.key);
      assertEquals(other.status, 403, JSON.stringify(other.body));

      // ── Expiry: the record outlives it and the device hears why ─────────────────
      // As time would: the expiry a minute ago, purgeAt still 30 days after it (in the future).
      const expired = new Date(Date.now() - 60_000);
      await keys.updateOne({ id: alice.record.id }, {
        $set: {
          expiresAt: expired.toISOString(),
          purgeAt: new Date(expired.getTime() + DEVICE_KEY_PURGE_AFTER_MS),
        },
      });
      const late = await call("dkmmem_ping", alice.key);
      assertEquals(late.status, 401, JSON.stringify(late.body));
      assertEquals(late.body.code, 212);
      assertEquals(late.body.reason, "device_key_expired");
      // The holder of a wrong secret learns nothing about the key.
      const forged = alice.key.slice(0, -4) + (alice.key.endsWith("AAAA") ? "BBBB" : "AAAA");
      const wrong = await call("dkmmem_ping", forged);
      assertEquals([wrong.status, wrong.body?.code], [401, 212], JSON.stringify(wrong.body));
      assertEquals(wrong.body.reason, undefined);
      // Still stored: only purgeAt (30 days on) will delete it. A TTL pass now would not touch it either: its
      // purgeAt is in the future and its expiresAt is not a Date.
      const kept = await keys.findOne({ id: alice.record.id });
      assert(kept && kept.purgeAt.getTime() > Date.now());
      assertEquals(
        await keys.countDocuments({
          id: alice.record.id,
          $or: [{ purgeAt: { $lte: new Date() } }, {
            expiresAt: { $type: "date", $lte: new Date() },
          }],
        }),
        0,
        "nothing a TTL pass would delete now",
      );

      // ── Revocation ────────────────────────────────────────────────────────────
      const bob = await mint("bob", 30);
      assertEquals((await call("dkmmem_ping", bob.key)).status, 200);
      await tenant.deviceKeys.revokeOwned(appId, "bob", bob.record.id, "lost laptop");
      const revoked = await call("dkmmem_ping", bob.key);
      assertEquals([revoked.status, revoked.body?.code], [401, 212], JSON.stringify(revoked.body));
      assertEquals(revoked.body.reason, undefined, "a revoked key is not an expired one");
      assert((await keys.findOne({ id: bob.record.id }))?.revokedAt, "revokedAt stored");
      // Nobody revokes someone else's device key.
      const carol = await mint("alice", 30);
      let refused: any = null;
      await tenant.deviceKeys.revokeOwned(appId, "bob", carol.record.id, "not mine").catch((
        e: unknown,
      ) => (refused = e));
      assertEquals([refused?.status, refused?.code], [404, 101]);
      assertEquals((await call("dkmmem_ping", carol.key)).status, 200);

      // ── The tenant gate: the key stops when its owner leaves the customer ─────────
      await tenant.removeMember("acme", "alice");
      const gone = await call("dkmmem_ping", carol.key);
      assertEquals([gone.status, gone.body?.code], [403, 119], JSON.stringify(gone.body));
      // Back as a member, the same key works again: the gate reads the membership on every request.
      await tenant.addMember("acme", "alice");
      assertEquals((await call("dkmmem_ping", carol.key)).status, 200);
    } finally {
      Object.assign(console, { log, warn, info });
      MICRO_APPS.clear();
      await keys.deleteMany({ appId }).catch(() => {});
      await client.db(appId).dropDatabase().catch(() => {});
      await client.close();
    }
  },
});
