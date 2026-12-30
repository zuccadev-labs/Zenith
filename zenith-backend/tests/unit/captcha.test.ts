/**
 * The captcha piece through the real router and Cloud Code: which requests ask for an answer, what makes one valid,
 * and what happens when the provider does not respond. The provider is a double here; the real ones are in
 * tests/integration/captcha.test.ts.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { buildDynamicRouter } from "../../src/core/router.ts";
import { AuthFunctionsTrait } from "../../src/traits/auth/auth-functions.trait.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { McpTrait } from "../../src/traits/mcp/mcp.trait.ts";
import {
  type CaptchaConfig,
  captchaSettings,
  CaptchaTrait,
} from "../../src/traits/captcha/captcha.trait.ts";
import {
  builtInProvider,
  type CaptchaAnswer,
  type CaptchaCheck,
  readAnswer,
} from "../../src/traits/captcha/providers.ts";
import { fakeDb } from "./_fake_db.ts";
import { anon, keyOnly, master, user } from "./_route_harness.ts";

const PASS: CaptchaAnswer = { result: "passed", hostname: "www.example.com" };

/** The piece with a provider that answers `answer`, over routes that say they ran. */
function app(
  config: Partial<CaptchaConfig> = {},
  answer: CaptchaAnswer | (() => Promise<CaptchaAnswer>) = PASS,
  opts: { actions?: boolean; db?: ReturnType<typeof fakeDb> } = {},
) {
  const asked: CaptchaCheck[] = [];
  const ran: string[] = [];
  const ok = (method: string, path: string) => ({
    method,
    path,
    access: "public" as const,
    handler: () => {
      ran.push(path);
      return Promise.resolve(Response.json({}));
    },
  });
  // deno-lint-ignore no-explicit-any
  const traits: Record<string, any> = {
    db: opts.db ?? fakeDb(),
    "user-routes": [
      ok("POST", "/users"),
      ok("POST", "/login"),
      ok("POST", "/verifyPassword"),
      ok("POST", "/login/mfa"),
      ok("POST", "/requestPasswordReset"),
      ok("POST", "/verificationEmailRequest"),
    ],
    "user-manager": {
      logIn: () => Promise.resolve({ objectId: "u1", sessionToken: "r:1" }),
      isAccountConfigured: () => true,
      requestPasswordReset: () => Promise.resolve({}),
    },
  };
  for (const t of [CloudCodeTrait, AuthFunctionsTrait, CaptchaTrait, McpTrait]) {
    // deno-lint-ignore no-explicit-any
    Object.assign(traits, (t as any).create({ traits }));
  }
  Deno.env.set("CAPTCHA_UNIT_SECRET", "s3cret");
  traits.captcha.configure({
    provider: {
      name: "double",
      actions: opts.actions,
      verify: (c: CaptchaCheck) => {
        asked.push(c);
        return typeof answer === "function" ? answer() : Promise.resolve(answer);
      },
    },
    hostnames: ["www.example.com"],
    routes: ["signup", "login", "password_reset", "email_verification"],
    functions: ["contact.send"],
    secretEnv: "CAPTCHA_UNIT_SECRET",
    ...config,
  }, { production: false });
  traits.cloud.define("contact.send", () => {
    ran.push("contact.send");
    return "sent";
  }, { public: true, mcp: { description: "Sends", inputSchema: { type: "object" } } });
  traits.cloud.define("open", () => "open", { public: true });
  const dispatch = buildDynamicRouter({ traits }).dispatch();
  let n = 0;
  const call = async (
    path: string,
    o: { token?: string | null; ctx?: unknown; body?: unknown } = {},
  ) => {
    const token = o.token === undefined ? `t${++n}` : o.token;
    const res = await dispatch(
      new Request(`http://x${path}`, {
        method: "POST",
        headers: token === null ? {} : { "Zen-Captcha-Token": token },
        body: JSON.stringify(o.body ?? {}),
      }),
      (o.ctx ?? { ...anon, clientIp: "203.0.113.5", clientIpSource: "socket" }) as never,
    );
    return { status: res.status, body: await res.json() };
  };
  return { call, asked, ran, traits };
}

const PROTECTED = [
  "/users",
  // The sign-up of Parse's Dart SDK.
  "/classes/_User",
  "/login",
  // It tells whether a password is right.
  "/verifyPassword",
  "/requestPasswordReset",
  "/verificationEmailRequest",
  "/functions/contact.send",
  // The same function, spelled another way.
  "/functions/contact%2Esend",
  // What /login and /requestPasswordReset do, as functions (authFunctions piece).
  "/functions/loginUser",
  "/functions/requestPasswordReset",
];

Deno.test("captcha: every protected way in refuses a request without an answer, and none of them runs", async () => {
  const a = app();
  for (const path of PROTECTED) {
    const r = await a.call(path, { token: null });
    assertEquals([path, r.status, r.body.code, r.body.reason], [path, 400, 450, "missing"]);
    assertEquals((await a.call(path)).status, 200, `${path} with an answer`);
  }
  assertEquals(a.asked.length, PROTECTED.length, "the provider is asked only with an answer");
});

Deno.test("captcha: what the project does not protect asks for nothing", async () => {
  const a = app({ routes: ["signup"], functions: [] });
  for (const path of ["/login", "/login/mfa", "/functions/open", "/functions/loginUser"]) {
    assertEquals((await a.call(path, { token: null })).status, 200, path);
  }
  assertEquals((await a.call("/users", { token: null })).status, 400);
  assertEquals(a.asked, []);
});

Deno.test("captcha: sessions and API keys solve it too; only master access skips it", async () => {
  const a = app();
  for (const ctx of [user("u1"), keyOnly]) {
    assertEquals((await a.call("/functions/contact.send", { token: null, ctx })).status, 400);
  }
  assertEquals(
    (await a.call("/functions/contact.send", { token: null, ctx: master })).status,
    200,
  );
});

Deno.test("captcha: an answer opens one request; a second one with it is refused, on another replica too", async () => {
  const db = fakeDb();
  const [a, b] = [app({}, PASS, { db }), app({}, PASS, { db })];
  assertEquals((await a.call("/login", { token: "once" })).status, 200);
  const again = await a.call("/login", { token: "once" });
  assertEquals([again.status, again.body.reason], [400, "rejected"]);
  assertEquals((await b.call("/users", { token: "once" })).body.reason, "rejected");
  assert(!JSON.stringify(db.rows).includes("once"), "the answer itself is not stored");
});

Deno.test("captcha: another site's, another form's or a low-score answer is refused", async () => {
  const other = app({}, { ...PASS, hostname: "evil.example.net" });
  assertEquals((await other.call("/login")).body.reason, "rejected");
  assertEquals((await app({}, { result: "passed" }).call("/login")).body.reason, "rejected");

  const forLogin = app({}, { ...PASS, action: "login" }, { actions: true });
  assertEquals((await forLogin.call("/login")).status, 200);
  assertEquals((await forLogin.call("/functions/loginUser")).status, 200);
  assertEquals((await forLogin.call("/users")).body.reason, "rejected");
  const forFn = app({}, { ...PASS, action: "contact_send" }, { actions: true });
  assertEquals((await forFn.call("/functions/contact.send")).status, 200);

  const low = { ...PASS, score: 0.4 };
  assertEquals((await app({}, low).call("/login")).body.reason, "rejected");
  assertEquals((await app({ minScore: 0.3 }, low).call("/login")).status, 200);
});

Deno.test("captcha: without the provider it refuses (503), or lets through only if the project chose so", async () => {
  const down: CaptchaAnswer = { result: "unavailable", detail: "TimeoutError" };
  const shut = await app({}, down).call("/login");
  assertEquals([shut.status, shut.body.code, shut.body.reason], [503, 450, "unavailable"]);
  assertEquals((await app({ onUnavailable: "allow" }, down).call("/login")).status, 200);
  const throws = app({}, () => Promise.reject(new Error("boom")));
  assertEquals((await throws.call("/login")).status, 503);

  // Neither a refused answer nor a wrong secret is an outage.
  const allow = { onUnavailable: "allow" } as const;
  const refused = await app(allow, { result: "refused", codes: [] }).call("/login");
  assertEquals(refused.status, 400);
  const secret = await app(allow, { result: "misconfigured", detail: "invalid-input-secret" })
    .call("/login");
  assertEquals(secret.status, 503);
  assertEquals((await app(allow, down).call("/login", { token: null })).status, 400);
});

Deno.test("captcha: an MCP client does not reach a protected function without an answer", async () => {
  const a = app();
  const key = { ...keyOnly.apiKey!, scopes: ["functions:invoke"] };
  const rpc = (token: string | null) =>
    a.call("/mcp", {
      token,
      ctx: { ...keyOnly, apiKey: key },
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "contact.send", arguments: {} },
      },
    });
  const r = await rpc(null);
  assertEquals(r.body.result.isError, true);
  assertEquals(a.ran, []);
  assertEquals((await rpc("solved")).body.result.isError ?? false, false);
  assertEquals(a.ran, ["contact.send"]);
});

Deno.test("captcha: the client's address goes to the provider only when the server knows it", async () => {
  const a = app();
  const from = (clientIpSource: string) => ({
    appId: "a",
    clientIp: "203.0.113.9",
    clientIpSource,
  });
  await a.call("/login", { ctx: from("forwarded") });
  await a.call("/login", { ctx: from("relayed") });
  assertEquals(a.asked.map((c) => c.remoteIp), ["203.0.113.9", undefined]);
  const no = app({ sendClientIp: false });
  await no.call("/login", { ctx: from("socket") });
  assertEquals(no.asked[0].remoteIp, undefined);
});

Deno.test("captcha: a configuration that would protect nothing, or accept anything, stops the boot", () => {
  const good: CaptchaConfig = {
    provider: "turnstile",
    hostnames: ["www.example.com"],
    routes: ["login"],
  };
  const read = (c: Partial<CaptchaConfig> | undefined, secret = "real", production = true) => () =>
    captchaSettings(c && { ...good, ...c }, { production, env: () => secret });
  read({})();
  assertThrows(read(undefined), Error, "no `captcha`");
  assertThrows(read({ provider: "other" as never }), Error, "provider");
  assertThrows(read({ hostnames: [] }), Error, "hostnames");
  assertThrows(read({ hostnames: ["https://www.example.com"] }), Error, "hostnames");
  assertThrows(read({ routes: ["logout" as never] }), Error, "unknown route");
  assertThrows(read({ routes: [] }), Error, "at least one");
  assertThrows(read({ onUnavailable: "maybe" as never }), Error, "onUnavailable");
  assertThrows(read({ minScore: 2 }), Error, "minScore");
  assertThrows(read({}, ""), Error, "ZENITH_CAPTCHA_SECRET");
  const test = "1x0000000000000000000000000000000AA";
  assertThrows(read({}, test), Error, "test secrets");
  read({}, test, false)();
});

Deno.test("captcha: providers' answers are read as passed, refused, unavailable or misconfigured", async () => {
  assertEquals(readAnswer(200, { success: true, hostname: "h", action: "login", score: 0.9 }), {
    result: "passed",
    hostname: "h",
    action: "login",
    score: 0.9,
  });
  const failed = (code: string) => readAnswer(200, { success: false, "error-codes": [code] });
  assertEquals(failed("timeout-or-duplicate").result, "refused");
  assertEquals(failed("sitekey-secret-mismatch").result, "refused", "a client can cause this one");
  assertEquals(failed("internal-error").result, "unavailable");
  assertEquals(failed("invalid-input-secret").result, "misconfigured");
  assertEquals(readAnswer(502, null).result, "unavailable");
  assertEquals(readAnswer(429, null).result, "unavailable");
  // A client that sends rubbish must not turn it into an outage.
  assertEquals(readAnswer(413, null).result, "refused");

  let sent: Request | undefined;
  const provider = builtInProvider("hcaptcha", (url, init) => {
    sent = new Request(url as string, init);
    return Promise.resolve(Response.json({ success: true }));
  });
  await provider.verify({ token: "t", secret: "s", remoteIp: "203.0.113.9", timeoutMs: 1000 });
  assertEquals(sent!.url, "https://api.hcaptcha.com/siteverify");
  assertEquals(await sent!.text(), "secret=s&response=t&remoteip=203.0.113.9");
  const offline = builtInProvider("turnstile", () => Promise.reject(new TypeError("offline")));
  assertEquals(
    (await offline.verify({ token: "t", secret: "s", timeoutMs: 1000 })).result,
    "unavailable",
  );
});
