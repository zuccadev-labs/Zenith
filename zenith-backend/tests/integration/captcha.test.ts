/**
 * The captcha piece on a real server (createZenithApp on MongoDB) and against the real providers, with the keys they
 * publish for tests: no account is needed.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999
 *   ZENITH_TEST_CAPTCHA=1   # also calls Cloudflare, hCaptcha and Google
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import type { CaptchaConfig } from "../../src/traits/captcha/captcha.trait.ts";
import { builtInProvider, type CaptchaProviderName } from "../../src/traits/captcha/providers.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const LIVE = Deno.env.get("ZENITH_TEST_CAPTCHA") === "1";

// deno-lint-ignore no-explicit-any
const boot = (appId: string, captcha: CaptchaConfig | undefined): Promise<any> =>
  createZenithApp({
    appId,
    masterKey: crypto.randomUUID() + crypto.randomUUID(),
    serverURL: "http://localhost:1/parse",
    port: 1,
    databaseURI: `${MONGO}/?directConnection=true`,
    features: { captcha: true, authFunctions: true },
    captcha,
    // deno-lint-ignore no-explicit-any
  } as any);

Deno.test({
  name:
    "captcha on MongoDB: two servers share the answers already used, and the boot needs a configuration",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    Deno.env.set("CAPTCHA_IT_SECRET", "s");
    const appId = `captcha${Date.now()}`;
    const config: CaptchaConfig = {
      provider: {
        name: "double",
        verify: () => Promise.resolve({ result: "passed", hostname: "www.example.com" }),
      },
      hostnames: ["www.example.com"],
      routes: ["login"],
      secretEnv: "CAPTCHA_IT_SECRET",
    };
    const servers = [await boot(appId, config), await boot(appId, config)];
    const login = async (i: number, token?: string) => {
      const req = new Request("http://zenith.test/login", {
        method: "POST",
        headers: {
          "X-Parse-Application-Id": appId,
          "Content-Type": "application/json",
          ...(token ? { "Zen-Captcha-Token": token } : {}),
        },
        body: JSON.stringify({ username: "ana", password: "x" }),
      });
      // deno-lint-ignore no-explicit-any
      (req as any).__socketAddr = { hostname: "203.0.113.7" };
      return await (await servers[i].handler(req)).json();
    };
    assertEquals((await login(0)).reason, "missing");
    // Past the CAPTCHA: this server has no engine-auth, which is the route's own answer.
    assertEquals((await login(0, "a")).reason, undefined);
    assertEquals((await login(1, "a")).reason, "rejected");
    // Both at once: one wins.
    const both = await Promise.all([login(0, "b"), login(1, "b")]);
    assertEquals(both.filter((r) => r.reason === "rejected").length, 1);

    await assertRejects(() => boot(`${appId}x`, undefined), Error, "captcha");

    // A misspelled function protects nothing: the boot says it, and only for that one.
    const { engine } = await boot(`${appId}y`, config);
    await engine.db.create("_Hooks", {
      functionName: "billing.pay",
      url: "https://example.com/pay",
    });
    const said: string[] = [];
    const { warn } = console;
    console.warn = (...a: unknown[]) => said.push(a.join(" "));
    try {
      await boot(`${appId}y`, {
        ...config,
        functions: ["loginUser", "billing.pay", "contact.sned"],
      });
    } finally {
      console.warn = warn;
    }
    const about = said.filter((m) => m.includes("[captcha] no function is called"));
    assertEquals(about.length, 1);
    assert(about[0].includes('called "contact.sned":'), about[0]);
  },
});

const KEYS: Array<[CaptchaProviderName, string, string, string]> = [
  [
    "turnstile",
    "1x0000000000000000000000000000000AA",
    "XXXX.DUMMY.TOKEN.XXXX",
    "example.com",
  ],
  [
    "hcaptcha",
    "0x0000000000000000000000000000000000000000",
    "10000000-aaaa-bbbb-cccc-000000000001",
    "dummy-key-pass",
  ],
  ["recaptcha", "6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe", "anything", "testkey.google.com"],
];

for (const [name, secret, token, hostname] of KEYS) {
  Deno.test({
    name: `captcha: ${name} answers its test key`,
    ignore: !LIVE,
    fn: async () => {
      const answer = await builtInProvider(name).verify({ token, secret, timeoutMs: 10_000 });
      assertEquals(answer.result, "passed");
      assertEquals(answer.result === "passed" && answer.hostname, hostname);
    },
  });
}

Deno.test({
  name: "captcha: turnstile's test secrets that refuse, refuse; an unknown secret is never a pass",
  ignore: !LIVE,
  fn: async () => {
    const ask = async (secret: string) =>
      (await builtInProvider("turnstile").verify({
        token: "XXXX.DUMMY.TOKEN.XXXX",
        secret,
        timeoutMs: 10_000,
      })).result;
    assertEquals(await ask("2x0000000000000000000000000000000AA"), "refused");
    assertEquals(await ask("3x0000000000000000000000000000000AA"), "refused");
    assertEquals(await ask("0x4AAAAAAAnotARealSecretAtAll0000000"), "misconfigured");
  },
});
