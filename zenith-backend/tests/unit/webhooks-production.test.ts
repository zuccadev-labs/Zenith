// Production rules of outgoing webhooks and hooks: no plaintext secrets, no private destinations from the dev flag,
// no tokens of a URL in the logs, and the per-request log line off by default.
import { assert, assertEquals, assertRejects } from "@std/assert";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { composeZenith } from "../../src/core/compose.ts";
import { fakeDb } from "./_fake_db.ts";
import { isSealed } from "../../src/core/crypto.ts";
import { createWebhookManagerTrait } from "../../src/traits/webhooks/webhook.manager.trait.ts";
import { ENDPOINT_CLASS } from "../../src/traits/webhooks/webhook.delivery.ts";
import { redactUrlForLog, webhookOutboundPolicy } from "../../src/security/outbound-http.ts";
import { requestLogEnabled } from "../../src/core/pipeline.ts";

function manager(opts: { production: boolean; secretsKey?: string }) {
  const db = fakeDb();
  const caps = composeZenith([
    createTraitDescriptor({
      name: "Db",
      provides: ["db"],
      consumes: [],
      state: [],
      runtimes: ["deno"],
      create: () => ({ db }),
    }),
    createWebhookManagerTrait({
      policy: {},
      requireVerification: false,
      production: opts.production,
      secretsKey: opts.secretsKey,
    }),
  ]).traits as any;
  return { api: caps.webhookManager, db };
}

const ep = { name: "x", url: "https://8.8.8.8/hook", events: ["*"] };

Deno.test("webhooks: production refuses to store an endpoint secret without WEBHOOK_SECRETS_KEY", async () => {
  const { api, db } = manager({ production: true });
  await assertRejects(() => api.create(ep), Error, "WEBHOOK_SECRETS_KEY");
  // Refused before anything is written: no endpoint without a usable secret is left behind.
  assertEquals((await db.find(ENDPOINT_CLASS, {})).length, 0);
  await assertRejects(() => api.rotateSecret("missing"), Error, "WEBHOOK_SECRETS_KEY");
});

Deno.test("webhooks: production with WEBHOOK_SECRETS_KEY seals the secret; development keeps plaintext", async () => {
  const sealed = manager({ production: true, secretsKey: "k".repeat(32) });
  const created = await sealed.api.create(ep);
  const [row] = await sealed.db.find(ENDPOINT_CLASS, { objectId: created.objectId });
  assert(isSealed(row.secrets[0].value));
  const dev = manager({ production: false });
  const plain = await dev.api.create(ep);
  const [devRow] = await dev.db.find(ENDPOINT_CLASS, { objectId: plain.objectId });
  assertEquals(devRow.secrets[0].value, plain.secret);
});

Deno.test("webhooks: ZENITH_WEBHOOKS_ALLOW_PRIVATE is ignored in production, ALLOW_HOSTS is not", () => {
  const env = (vars: Record<string, string>) => (name: string) => vars[name];
  const warnings: string[] = [];
  const warn = (m: string) => warnings.push(m);
  assertEquals(
    webhookOutboundPolicy(false, env({ ZENITH_WEBHOOKS_ALLOW_PRIVATE: "1" }), warn),
    { allowHttp: true, allowPrivate: true },
  );
  assertEquals(webhookOutboundPolicy(true, env({ ZENITH_WEBHOOKS_ALLOW_PRIVATE: "1" }), warn), {});
  assert(warnings.some((w) => w.includes("ignored in production")));
  assertEquals(
    webhookOutboundPolicy(
      true,
      env({ ZENITH_WEBHOOKS_ALLOW_HOSTS: "http://10.0.0.5:8080, hooks.internal" }),
      warn,
    ),
    { allowHosts: ["http://10.0.0.5:8080", "hooks.internal"] },
  );
  assertEquals(webhookOutboundPolicy(false, env({}), warn), {});
});

Deno.test("webhooks: a URL in a log loses its userinfo, query string and fragment", () => {
  assertEquals(
    redactUrlForLog("https://user:pw@hooks.example.com:8443/in/abc?token=s3cret#x"),
    "https://***@hooks.example.com:8443/in/abc?…",
  );
  assertEquals(redactUrlForLog("https://hooks.example.com/in"), "https://hooks.example.com/in");
  assertEquals(redactUrlForLog("not a url ?token=x"), "<invalid url>");
  assertEquals(redactUrlForLog(undefined), "<invalid url>");
});

Deno.test("request log: on in development, off in production, ZENITH_REQUEST_LOG decides", () => {
  assertEquals(requestLogEnabled(undefined, false), true);
  assertEquals(requestLogEnabled(undefined, true), false);
  assertEquals(requestLogEnabled("on", true), true);
  assertEquals(requestLogEnabled("off", false), false);
  assertEquals(requestLogEnabled(" 1 ", true), true);
});
