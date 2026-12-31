/**
 * Changing WEBHOOK_SECRETS_KEY and ZENITH_CHANNEL_SECRETS_KEY on a real MongoDB: the stored secrets pass to the new
 * key, so the one before can be taken away.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27017
 */
// deno-lint-ignore-file no-explicit-any
import { assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createMongoAdapter } from "../../src/adapters/database/mongo.adapter.ts";
import { unseal } from "../../src/core/crypto.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { channelCredentials } from "../../src/traits/rest/channel-credentials.ts";
import { ENDPOINT_CLASS } from "../../src/traits/webhooks/webhook.delivery.ts";
import { createWebhookManagerTrait } from "../../src/traits/webhooks/webhook.manager.trait.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const OLD = "o".repeat(40), NEW = "n".repeat(40);

Deno.test({
  name: "key change on MongoDB: webhook and channel secrets pass to the new key",
  ignore: !MONGO,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    const database = client.db(`keychange${Date.now()}`);
    try {
      const db = createDb(() => createMongoAdapter(database) as never) as any;
      const hooks = (secretsKey: string, formerSecretsKey?: string) =>
        (createWebhookManagerTrait({
          secretsKey,
          formerSecretsKey,
          requireVerification: false,
        }) as any)
          .create({ traits: { db } }).webhookManager;
      const made = await hooks(OLD).create({
        name: "a",
        url: "https://example.com/",
        events: ["*"],
      });
      const sealed = async () =>
        (await db.read(ENDPOINT_CLASS, made.objectId)).secrets[0].value as string;
      const before = await sealed();
      const next = hooks(NEW, OLD);
      next.startBackground();
      for (let i = 0; i < 400 && await sealed() === before; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      await next.stopBackground();
      assertEquals(await unseal(NEW, await sealed(), `webhook:${made.objectId}`), made.secret);

      const at = (env: Record<string, string>) =>
        channelCredentials(db, "EmailChannel", { env: (n) => env[n], production: true });
      const secret = { user: "ana", password: "hunter2-hunter2" };
      await db.create("EmailChannel", {
        objectId: "c1",
        credentials: await at({ ZENITH_CHANNEL_SECRETS_KEY: OLD }).protect("c1", secret),
      });
      const during = at({
        ZENITH_CHANNEL_SECRETS_KEY: NEW,
        ZENITH_CHANNEL_SECRETS_KEY_PREVIOUS: OLD,
      });
      assertEquals([await during.sealStored(), await during.sealStored()], [1, 0]);
      const row = await db.read("EmailChannel", "c1");
      const opened = await at({ ZENITH_CHANNEL_SECRETS_KEY: NEW }).open(row);
      assertEquals(opened.credentials, secret);
    } finally {
      await database.dropDatabase();
      await client.close();
    }
  },
});
