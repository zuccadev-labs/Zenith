/**
 * Inbound routes of a micro-app (core/inbound.ts): a webhook another service signs, served by `Zen.API.defineRoute`
 * with `app` and `tenantFrom`. The route verifies the signature over the raw body, the customer comes from the
 * integration whose secret signed it, and the licenses and metering gates then apply to that customer. Every
 * refusal is here: bad or missing signature, another customer's secret, a re-serialized body, no license, a
 * suspended customer, an oversize body, credentials or a tenant header the route must ignore.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { buildDynamicRouter } from "../../src/core/router.ts";
import { extractContext } from "../../src/core/pipeline.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { MeteringTrait } from "../../src/traits/metering/metering.trait.ts";
import { LICENSE_CLASS, LicensesTrait } from "../../src/traits/licenses/licenses.trait.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { customRouteTable, Zen } from "../../src/core/cloud.ts";
import { zenithContext } from "../../src/core/context.ts";
import {
  forTenantId,
  type TenantGrant,
  tenantTransit,
} from "../../src/security/secrets/tenant-transit.ts";
import { ServerTrait } from "../../src/core/server.trait.ts";
import { RateLimitTrait } from "../../src/traits/security/ratelimit.trait.ts";
import { signHmac } from "../../src/security/inbound-signature.ts";
import { fakeDb } from "./_fake_db.ts";

const APP = "app1";
const PATH = "/support/hooks/github/:integrationId";
const INTEGRATIONS: Record<string, { tenantId: string; secret: string }> = {
  "int-acme": { tenantId: "acme", secret: "acme-webhook-secret" },
  "int-globex": { tenantId: "globex", secret: "globex-webhook-secret" },
};

const quiet = <T>(fn: () => T): T => {
  const log = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
  }
};

let handlerRuns = 0;
let verifications = 0;
let verifyStore: Record<string, unknown> | undefined;
let handlerStore: Record<string, unknown> | undefined;
const BIG_PATH = "/support/hooks/big/:integrationId";

/** The webhook routes, as OmniSoporte would declare them: one at 4 KiB, one at 2 MiB. */
function defineWebhook() {
  for (const [path, maxBodyBytes] of [[PATH, 4096], [BIG_PATH, 2 * 1024 * 1024]] as const) {
    quiet(() =>
      Zen.API.defineRoute({
        method: "POST",
        path,
        access: "public",
        app: "support",
        maxBodyBytes,
        tenantFrom: async (req, ctx) => {
          verifications++;
          verifyStore = { ...(zenithContext.getStore() ?? {}) };
          // Reading the body here leaves the handler's untouched (it gets a copy).
          await req.arrayBuffer();
          const integration = INTEGRATIONS[ctx.params.integrationId];
          if (!integration) return null;
          const ok = await Zen.Crypto.verifyHmac(
            "sha256",
            integration.secret,
            req.rawBody,
            req.headers.get("x-hub-signature-256"),
          );
          return ok
            ? {
              tenantId: integration.tenantId,
              context: { integrationId: ctx.params.integrationId },
            }
            : null;
        },
        handler: async (req, ctx) => {
          handlerRuns++;
          handlerStore = { ...(zenithContext.getStore() ?? {}) };
          let body: Record<string, unknown> = {};
          try {
            body = await req.json();
          } catch { /* not JSON: the raw bytes still count */ }
          return Response.json({
            tenant: ctx.inbound.tenantId,
            app: ctx.inbound.app,
            integration: ctx.inbound.context.integrationId,
            action: body.action,
            sessionTokenInBody: body._SessionToken ?? null,
            method: req.method,
            rawBytes: req.rawBody.length,
            principal: ctx.principal,
            master: ctx.master,
            user: ctx.user ?? null,
            apiKey: ctx.apiKey ?? null,
            license: ctx.license?.plan,
          });
        },
      })
    );
  }
}

async function engine(opts: { licenses?: boolean; routes?: () => void } = {}) {
  MICRO_APPS.clear();
  customRouteTable.length = 0;
  ZenApps.define({
    id: "support",
    routes: ["/support/"],
    plans: { basic: { requestsPerMonth: 3 } },
  });
  defineWebhook();
  opts.routes?.();
  const db = fakeDb();
  const keys = new ApiKeyManager(new InMemoryStore());
  // deno-lint-ignore no-explicit-any
  const traits: Record<string, any> = { db, "api-key-manager": () => keys };
  Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
  Object.assign(traits, (TenantTrait as any).create({ traits }));
  Object.assign(traits, (MeteringTrait as any).create({ traits }));
  if (opts.licenses !== false) Object.assign(traits, (LicensesTrait as any).create({ traits }));
  const dispatch = quiet(() => buildDynamicRouter({ traits })).dispatch();
  const ctxStep = extractContext({
    configMasterKey: "test-master-key",
    apiKeyManager: keys,
    audit: false,
    appId: APP,
  });
  await traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await traits.tenant.createTenant({ tenantId: "globex", name: "Globex" });

  const call = async (
    path: string,
    body: Uint8Array | string,
    headers: Record<string, string> = {},
    extraCtx: Record<string, unknown> = {},
  ) => {
    const req = new Request(`http://localhost${path}`, {
      method: "POST",
      headers: {
        "X-Parse-Application-Id": APP,
        "content-type": "application/json",
        ...headers,
      },
      body: body as BodyInit,
    });
    (req as any).__socketAddr = { hostname: "203.0.113.5" };
    const base = await ctxStep(req.clone(), { appId: APP } as never);
    const res = await dispatch(req, { ...base, ...extraCtx } as never);
    return { status: res.status, body: await res.json() };
  };
  const license = (tenantId: string, extra: Record<string, unknown> = {}) =>
    db.create(LICENSE_CLASS, {
      tenantId,
      app: "support",
      plan: "basic",
      status: "active",
      ...extra,
    });
  /** The whole server (pipeline, Parse JS body handling, router), with a request as a sender makes it. */
  const server = () => {
    Object.assign(traits, (RateLimitTrait as any).create({ traits: {} }));
    return quiet(() =>
      (ServerTrait as any).create({ traits }).getHandler({
        appId: APP,
        masterKey: "test-master-key",
        serverURL: "http://localhost/parse",
      })
    ) as (req: Request) => Promise<Response>;
  };
  return { db, traits, call, license, server };
}

const payload = (action = "opened") =>
  JSON.stringify({ action, issue: { number: 7, title: "ñandú €" } });
const sign = async (secret: string, body: string | Uint8Array) => ({
  "x-hub-signature-256": `sha256=${await signHmac("sha256", secret, body)}`,
});

Deno.test("inbound route: a signed webhook runs as its integration's customer, licensed and metered", async () => {
  const e = await engine();
  await e.license("acme");
  const body = payload();
  handlerRuns = 0;
  const r = await e.call(
    "/support/hooks/github/int-acme",
    body,
    await sign("acme-webhook-secret", body),
  );
  assertEquals(r.status, 200);
  assertEquals(r.body.tenant, "acme");
  assertEquals(r.body.app, "support");
  assertEquals(r.body.integration, "int-acme");
  assertEquals(r.body.action, "opened");
  assertEquals(r.body.rawBytes, new TextEncoder().encode(body).length);
  assertEquals(r.body.principal, { kind: "inbound", app: "support", tenantId: "acme" });
  assertEquals([r.body.master, r.body.user, r.body.apiKey], [false, null, null]);
  assertEquals(r.body.license, "basic");
  assertEquals(handlerRuns, 1);

  const usage = await e.traits.metering.usage(APP, new Date().toISOString().slice(0, 7), "acme");
  assertEquals(Object.keys(usage.bySubject), ["inbound:support"]);
  assertEquals(usage.byOperation[`POST ${PATH}`], { ok: 1, error: 0, denied: 0 });
  assertEquals(usage.byMicroApp.support.ok, 1);
});

Deno.test("inbound route: bad, missing, foreign or re-serialized signatures are 401 and never reach the handler", async () => {
  const e = await engine();
  await e.license("acme");
  await e.license("globex");
  const body = payload();
  handlerRuns = 0;
  const cases: Array<[string, string, Record<string, string>]> = [
    ["no header", body, {}],
    ["empty header", body, { "x-hub-signature-256": "" }],
    ["garbage", body, { "x-hub-signature-256": "sha256=not-hex" }],
    ["wrong digest", body, { "x-hub-signature-256": `sha256=${"0".repeat(64)}` }],
    ["globex's secret on acme's integration", body, await sign("globex-webhook-secret", body)],
    ["tampered body", payload("closed"), await sign("acme-webhook-secret", body)],
    // The same JSON serialized again with spaces: the signature covers the raw bytes, not the value.
    [
      "re-serialized body",
      JSON.stringify(JSON.parse(body), null, 2),
      await sign("acme-webhook-secret", body),
    ],
    [
      "sha1 signature where sha256 is expected",
      body,
      { "x-hub-signature-256": `sha1=${await signHmac("sha1", "acme-webhook-secret", body)}` },
    ],
  ];
  for (const [why, sent, headers] of cases) {
    const r = await e.call("/support/hooks/github/int-acme", sent, headers);
    assertEquals([r.status, r.body.code], [401, 209], why);
  }
  const unknown = await e.call("/support/hooks/github/int-nope", body, await sign("x", body));
  assertEquals(unknown.status, 401);
  assertEquals(handlerRuns, 0);
  // Unverified requests are nobody's: nothing is metered under any customer.
  const month = new Date().toISOString().slice(0, 7);
  assertEquals((await e.traits.metering.usage(APP, month)).totals.billable, 0);
  assertEquals((await e.traits.metering.usage(APP, month)).totals.denied, 0);
});

Deno.test("inbound route: without a license in force the customer is refused with 403 (119)", async () => {
  const e = await engine();
  const body = payload();
  const headers = await sign("acme-webhook-secret", body);
  handlerRuns = 0;
  const none = await e.call("/support/hooks/github/int-acme", body, headers);
  assertEquals([none.status, none.body.code], [403, 119]);
  assertEquals(none.body.error, "license required: support");
  assertEquals(none.body.reason, "license_required");

  await e.license("acme", { status: "suspended" });
  e.traits.licenses.invalidate();
  const suspended = await e.call("/support/hooks/github/int-acme", body, headers);
  assertEquals([suspended.status, suspended.body.code], [403, 119]);

  await e.license("globex", { expiresAt: new Date(Date.now() - 1000).toISOString() });
  const gBody = payload();
  const expired = await e.call(
    "/support/hooks/github/int-globex",
    gBody,
    await sign("globex-webhook-secret", gBody),
  );
  assertEquals([expired.status, expired.body.code], [403, 119]);
  assertEquals(handlerRuns, 0);

  // Refusals of a verified customer are recorded as denied, never billed.
  const usage = await e.traits.metering.usage(APP, new Date().toISOString().slice(0, 7), "acme");
  assertEquals(usage.totals, { ok: 0, error: 0, denied: 2, billable: 0 });
});

Deno.test("inbound route: a suspended customer is refused even with a license", async () => {
  const e = await engine();
  await e.license("acme");
  await e.db.update(
    "_Tenant",
    (await e.db.findOne("_Tenant", { tenantId: "acme" }))!.objectId,
    { status: "suspended" },
  );
  e.traits.tenant.invalidate?.();
  const body = payload();
  const r = await e.call(
    "/support/hooks/github/int-acme",
    body,
    await sign("acme-webhook-secret", body),
  );
  assertEquals([r.status, r.body.code], [403, 119]);
});

Deno.test("inbound route: without the licenses piece it is never served", async () => {
  const e = await engine({ licenses: false });
  const body = payload();
  handlerRuns = 0;
  const r = await e.call(
    "/support/hooks/github/int-acme",
    body,
    await sign("acme-webhook-secret", body),
  );
  assertEquals([r.status, r.body.code], [403, 119]);
  assertEquals(handlerRuns, 0);
});

Deno.test("inbound route: the license's monthly quota applies to the customer's webhooks", async () => {
  const e = await engine();
  await e.license("acme");
  const body = payload();
  const headers = await sign("acme-webhook-secret", body);
  for (let i = 0; i < 3; i++) {
    assertEquals((await e.call("/support/hooks/github/int-acme", body, headers)).status, 200);
  }
  const over = await e.call("/support/hooks/github/int-acme", body, headers);
  assertEquals([over.status, over.body.code], [429, 155]);
});

Deno.test("inbound route: a body over the route's limit is 413 (116) before any verification", async () => {
  const e = await engine();
  await e.license("acme");
  const big = JSON.stringify({ action: "x".repeat(5000) });
  verifications = 0;
  handlerRuns = 0;
  const r = await e.call(
    "/support/hooks/github/int-acme",
    big,
    await sign("acme-webhook-secret", big),
  )
    .catch((err) => ({ status: err.httpStatus, body: { code: err.code } }));
  assertEquals([r.status, r.body.code], [413, 116]);
  assertEquals([verifications, handlerRuns], [0, 0]);
});

Deno.test("inbound route: the caller's credentials and tenant header count for nothing", async () => {
  const e = await engine();
  await e.license("acme");
  await e.license("globex");
  const body = payload();
  // A valid acme signature with a header naming globex: acme, from the signature.
  const r = await e.call("/support/hooks/github/int-acme", body, {
    ...(await sign("acme-webhook-secret", body)),
    "Zen-Tenant-Id": "globex",
  });
  assertEquals([r.status, r.body.tenant], [200, "acme"]);
  // The master key does not replace the signature, and the handler never sees it.
  const master = await e.call("/support/hooks/github/int-acme", body, {}, { masterKey: true });
  assertEquals([master.status, master.body.code], [401, 209]);
  const withMaster = await e.call(
    "/support/hooks/github/int-acme",
    body,
    await sign("acme-webhook-secret", body),
    { masterKey: true, auth: { userId: "u1", roles: [] } },
  );
  assertEquals(withMaster.status, 200);
  assertEquals([withMaster.body.master, withMaster.body.user], [false, null]);
  assertEquals(withMaster.body.principal.kind, "inbound");
});

Deno.test("defineRoute: inbound routes are declared explicitly and completely", () => {
  const handler = () => new Response("");
  const tenantFrom = () => null;
  const base = { method: "POST" as const, path: "/support/hooks/x", handler };
  assertThrows(
    () => Zen.API.defineRoute({ ...base, access: "public", app: "support" }),
    Error,
    "tenantFrom",
  );
  assertThrows(() => Zen.API.defineRoute({ ...base, access: "public", tenantFrom }), Error, "app");
  assertThrows(
    () => Zen.API.defineRoute({ ...base, app: "support", tenantFrom }),
    Error,
    'access: "public"',
  );
  assertThrows(
    () => Zen.API.defineRoute({ ...base, access: "user", app: "support", tenantFrom }),
    Error,
    'access: "public"',
  );
  assertThrows(
    () =>
      Zen.API.defineRoute({
        ...base,
        access: "public",
        app: "support",
        tenantFrom,
        security: { requireApiKey: true },
      }),
    Error,
    "security",
  );
  assertThrows(
    () => Zen.API.defineRoute({ ...base, access: "public", app: "Bad App", tenantFrom }),
    Error,
    "micro-app id",
  );
  // At most 50 MiB: the body is held in memory.
  for (const maxBodyBytes of [0, -1, 1.5, "own" as unknown as number, 50 * 1024 * 1024 + 1]) {
    assertThrows(
      () => Zen.API.defineRoute({ ...base, maxBodyBytes }),
      Error,
      "maxBodyBytes",
    );
  }
});

Deno.test("defineRoute: req.rawBody is the body byte for byte, and req.json() still works", async () => {
  customRouteTable.length = 0;
  let seen: Uint8Array | undefined;
  quiet(() => {
    Zen.API.defineRoute({
      method: "POST",
      path: "/custom/raw",
      access: "public",
      handler: (req) => {
        seen = req.rawBody;
        return new Response("ok");
      },
    });
    Zen.API.defineRoute({
      method: "POST",
      path: "/custom/raw-json",
      access: "public",
      handler: async (req) => Response.json({ len: req.rawBody.length, value: await req.json() }),
    });
  });
  const traits: Record<string, any> = {
    db: fakeDb(),
    ...(CloudCodeTrait as any).create({ traits: {} }),
  };
  const dispatch = quiet(() => buildDynamicRouter({ traits })).dispatch();
  // Bytes that are not valid UTF-8: text() would replace them, rawBody keeps them.
  const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x41, 0xc3, 0x28]);
  const r = await dispatch(
    new Request("http://x/custom/raw", { method: "POST", body: bytes }),
    {} as never,
  );
  assertEquals(r.status, 200);
  assertEquals(seen, bytes);
  const json = '{"a": 1,  "b": "ñ"}';
  const j = await dispatch(
    new Request("http://x/custom/raw-json", { method: "POST", body: json }),
    {} as never,
  );
  assertEquals(await j.json(), {
    len: new TextEncoder().encode(json).length,
    value: { a: 1, b: "ñ" },
  });
  assert(seen instanceof Uint8Array);
});

Deno.test("inbound route: Cloud Code it reaches never runs with the caller's session; tenantFrom runs in the app, as nobody", async () => {
  const e = await engine();
  await e.license("acme");
  const body = payload();
  verifyStore = handlerStore = undefined;
  const r = await e.call(
    "/support/hooks/github/int-acme",
    body,
    await sign("acme-webhook-secret", body),
    { auth: { userId: "attacker", roles: ["admins"] }, sessionToken: "r:stolen" },
  );
  assertEquals(r.status, 200);
  // The handler could still read the body that tenantFrom had read.
  assertEquals(r.body.action, "opened");
  // Assigned in the route's callbacks: TypeScript cannot see it.
  const hs = handlerStore as Record<string, unknown> | undefined;
  const vs = verifyStore as Record<string, unknown> | undefined;
  assertEquals(hs?.auth, undefined);
  assertEquals(hs?.tenantId, "acme");
  assertEquals((hs?.principal as { kind: string }).kind, "inbound");
  assertEquals(vs?.appId, APP);
  assertEquals(vs?.auth, undefined);
  assertEquals(vs?.job, undefined);
  // No ambient leave to name a customer: only the restricting marker.
  assertEquals(vs?.inboundUnverified, true);
});

Deno.test({
  name:
    "inbound route through the whole server: no app header, its own body limit, raw bytes kept, Parse JS fields inert",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const e = await engine();
    await e.license("acme", { limits: { requestsPerMonth: 1000 } });
    const handler = e.server();
    const send = async (
      path: string,
      body: Uint8Array | string,
      headers: Record<string, string>,
    ) => {
      const req = new Request(`http://localhost${path}`, {
        method: "POST",
        body: body as BodyInit,
        headers,
      });
      (req as any).__socketAddr = { hostname: "140.82.112.1", transport: "tcp", port: 4000 };
      const res = await handler(req);
      return { status: res.status, body: await res.json() };
    };

    // GitHub sends no X-Parse-Application-Id.
    const body = payload();
    const plain = await send("/support/hooks/github/int-acme", body, {
      "content-type": "application/json",
      ...(await sign("acme-webhook-secret", body)),
    });
    assertEquals([plain.status, plain.body.tenant], [200, "acme"], JSON.stringify(plain.body));

    // Over the server's 1 MiB, within the route's 2 MiB.
    const big = JSON.stringify({ action: "big", pad: "x".repeat(1_500_000) });
    const large = await send("/support/hooks/big/int-acme", big, {
      "content-type": "application/json",
      ...(await sign("acme-webhook-secret", big)),
    });
    assertEquals([large.status, large.body.action], [200, "big"]);
    // Over the route's own limit: 413.
    const huge = "x".repeat(2 * 1024 * 1024 + 1);
    const tooBig = await send("/support/hooks/big/int-acme", huge, {
      ...(await sign("acme-webhook-secret", huge)),
    });
    assertEquals([tooBig.status, tooBig.body.code], [413, 116]);

    // A BOM and bytes that are not UTF-8 reach the signature check as sent.
    const enc = new TextEncoder();
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode(payload("bom"))]);
    const withBom = await send("/support/hooks/github/int-acme", bom, {
      "content-type": "text/plain",
      ...(await sign("acme-webhook-secret", bom)),
    });
    assertEquals([withBom.status, withBom.body.rawBytes], [200, bom.length]);
    const binary = new Uint8Array([0xff, 0xfe, 0x7b, 0x7d]);
    assertEquals(
      (await send("/support/hooks/github/int-acme", binary, {
        ...(await sign("acme-webhook-secret", binary)),
      })).status,
      200,
    );

    // Parse JS SDK fields in the body are data: no session, no method override, no app switch.
    const sdk = JSON.stringify({
      _ApplicationId: APP,
      _SessionToken: "r:someone",
      _MasterKey: "test-master-key",
      _method: "GET",
      action: "sdk",
    });
    const asSdk = await send("/support/hooks/github/int-acme", sdk, {
      "content-type": "text/plain",
      ...(await sign("acme-webhook-secret", sdk)),
    });
    assertEquals(asSdk.status, 200);
    assertEquals(
      [asSdk.body.method, asSdk.body.sessionTokenInBody, asSdk.body.user, asSdk.body.master],
      ["POST", "r:someone", null, false],
    );
    assertEquals(asSdk.body.rawBytes, enc.encode(sdk).length);

    // Unsigned, it is still refused without the header.
    assertEquals((await send("/support/hooks/github/int-acme", body, {})).status, 401);
  },
});

Deno.test({
  name:
    "tenantFrom: naming a customer for Vault needs its grant; nested runs, triggers and timers it starts cannot",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const seen: Record<string, string> = {};
    const attempt = (label: string, fn: () => unknown) => {
      try {
        fn();
        seen[label] = "allowed";
      } catch (err) {
        seen[label] = (err as Error).message;
      }
    };
    const victim = () => forTenantId(zenithContext.getStore(), "globex");
    let grant: TenantGrant | undefined;
    // deno-lint-ignore no-explicit-any
    let cloud: any;
    let later: Promise<void> | undefined;
    const { promise: returned, resolve: tenantFromReturned } = Promise.withResolvers<void>();
    const routes = () => {
      Zen.Cloud.define("probe_nested", () => {
        attempt("nested run", victim);
        return true;
      });
      Zen.API.defineRoute({
        method: "POST",
        path: "/support/hooks/probe/:integrationId",
        access: "public",
        app: "support",
        tenantFrom: async (req, ctx) => {
          grant = ctx.tenantGrant;
          // With the grant, tenantFrom may name the customer it is resolving.
          attempt("grant", () => forTenantId(zenithContext.getStore(), "acme", { grant }));
          attempt("ambient", victim);
          await Zen.Cloud.run("probe_nested", {});
          // A trigger fired by a write tenantFrom makes runs in tenantFrom's context.
          await cloud.runBeforeSave("ProbeRow", { object: { n: 1 }, master: true });
          later = new Promise((r) =>
            setTimeout(async () => {
              await returned; // however slow this computer is
              attempt("timer", victim);
              attempt("timer with grant", () =>
                forTenantId(zenithContext.getStore(), "globex", { grant }));
              r();
            }, 10)
          );
          const ok = await Zen.Crypto.verifyHmac(
            "sha256",
            "acme-webhook-secret",
            req.rawBody,
            req.headers.get("x-hub-signature-256"),
          );
          return ok ? "acme" : null;
        },
        handler: () => {
          tenantFromReturned();
          return Response.json({ ok: true });
        },
      });
    };
    const e = await engine({ routes: () => quiet(routes) });
    cloud = e.traits.cloud;
    cloud.beforeSave("ProbeRow", () => {
      attempt("trigger", victim);
    });
    await e.license("acme");
    const body = payload();
    const r = await e.call(
      "/support/hooks/probe/int-acme",
      body,
      await sign("acme-webhook-secret", body),
    );
    assertEquals(r.status, 200);
    await later;
    // After tenantFrom returned, its grant is closed, and a transit client taken with it stops working.
    attempt("grant after return", () => forTenantId(undefined, "globex", { grant }));
    const t = tenantTransit(
      () => {
        throw new Error("no Vault call expected");
      },
      "k",
      "acme",
      grant,
    );
    const late = await t.encrypt("x").then(() => "allowed", (err) => (err as Error).message);
    assertEquals(seen.grant, "allowed");
    for (const k of ["ambient", "nested run", "trigger", "timer"]) {
      assert(seen[k].includes("own customer"), `${k}: ${seen[k]}`);
    }

    for (const k of ["timer with grant", "grant after return"]) {
      assert(seen[k].includes("closed"), `${k}: ${seen[k]}`);
    }
    assert(late.includes("closed"), late);
  },
});
