/**
 * `/t/:tenantId/members` (tenant.trait.ts): a customer's admin key manages that customer's members over the real
 * router and pipeline (in-memory db and key store). One test per caller that must be refused, the last owner, the
 * audit lines and the LiveQuery removal.
 */
import { assert, assertEquals } from "@std/assert";
import { buildDynamicRouter } from "../../src/core/router.ts";
import { extractContext } from "../../src/core/pipeline.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { fakeDb } from "./_fake_db.ts";

const APP = "app1";

async function engine() {
  const db = fakeDb();
  const keys = new ApiKeyManager(new InMemoryStore());
  const published: Array<{ op: string; className: string; object: any }> = [];
  // deno-lint-ignore no-explicit-any
  const traits: Record<string, any> = {
    db,
    "api-key-manager": () => keys,
    liveQuery: {
      publish: async (op: string, className: string, object: unknown) =>
        void published.push({ op, className, object }),
    },
  };
  Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
  Object.assign(traits, (TenantTrait as any).create({ traits }));
  const log = console.log;
  console.log = () => {};
  const dispatch = buildDynamicRouter({ traits }).dispatch();
  console.log = log;
  const ctxStep = extractContext({ apiKeyManager: keys, audit: false, appId: APP });
  const audit: any[] = [];
  const call = async (
    method: string,
    path: string,
    init: { key?: string; body?: unknown; ctx?: Record<string, unknown> } = {},
  ) => {
    const req = new Request(`http://localhost${path}`, {
      method,
      headers: {
        "X-Parse-Application-Id": APP,
        "content-type": "application/json",
        ...(init.key ? { Authorization: `Bearer ${init.key}` } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    (req as any).__socketAddr = { hostname: "203.0.113.5" };
    const base = await ctxStep(req.clone(), { appId: APP } as never);
    const orig = console.log;
    console.log = (line: string) => {
      try {
        const j = JSON.parse(line);
        if (j["event.dataset"] === "zenith.tenant") audit.push(j);
      } catch { /* not ours */ }
    };
    try {
      const res = await dispatch(req, { ...base, ...(init.ctx ?? {}) } as never);
      return { status: res.status, body: await res.json().catch(() => null) };
    } finally {
      console.log = orig;
    }
  };
  const key = async (tenantId: string | undefined, scopes: string[]) =>
    (await keys.create({
      appId: APP,
      prefix: "sk",
      env: "live",
      scopes: scopes as never,
      name: "k",
      createdBy: "test",
      ...(tenantId ? { tenantId } : {}),
    })).plaintext;
  await traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await traits.tenant.createTenant({ tenantId: "globex", name: "Globex" });
  await db.create("_User", { objectId: "ana", username: "ana", email: "ana@acme.test" });
  await db.create("_User", { objectId: "bob", username: "bob", email: "bob@globex.test" });
  await db.create("_User", { objectId: "eve", username: "eve", email: "eve@x.test" });
  return { db, traits, call, key, audit, published };
}

Deno.test("tenant members: the customer's admin key lists, adds (by userId or email), changes roles and removes", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  const admin = await e.key("acme", ["tenant:admin"]);
  let r = await e.call("POST", "/t/acme/members", { key: admin, body: { userId: "ana" } });
  assertEquals([r.status, r.body], [201, { userId: "ana", role: "member" }]);
  r = await e.call("POST", "/t/acme/members", {
    key: admin,
    body: { email: " EVE@x.test ", role: "editor" },
  });
  assertEquals([r.status, r.body], [201, { userId: "eve", role: "editor" }]);
  r = await e.call("GET", "/t/acme/members", { key: admin });
  assertEquals(r.status, 200);
  assertEquals(r.body.results.map((m: any) => [m.userId, m.role]).sort(), [
    ["ana", "member"],
    ["eve", "editor"],
  ]);
  r = await e.call("PUT", "/t/acme/members/eve", { key: admin, body: { role: "viewer" } });
  assertEquals([r.status, r.body], [200, { userId: "eve", role: "viewer" }]);
  r = await e.call("DELETE", "/t/acme/members/eve", { key: admin });
  assertEquals(r.status, 200);
  assertEquals(await e.traits.tenant.memberRole("acme", "eve"), null);
  // The removal reaches LiveQuery (and, through the fan-out, every replica).
  assertEquals(e.published.map((p) => [p.op, p.className, p.object.tenantId, p.object.userId]), [
    ["delete", "_TenantMember", "acme", "eve"],
  ]);
  // Audited: who (the key, never its secret), which customer, which user, the outcome.
  const actions = e.audit.map((a) => [a["event.action"], a["event.outcome"], a["user.target.id"]]);
  assertEquals(actions, [
    ["tenant.member.add", "success", "ana"],
    ["tenant.member.add", "success", "eve"],
    ["tenant.member.role", "success", "eve"],
    ["tenant.member.remove", "success", "eve"],
  ]);
  assert(e.audit.every((a) => a["tenant.id"] === "acme" && /^key:/.test(a["zenith.actor"])));
  assert(!JSON.stringify(e.audit).includes(admin), "the key's secret is never logged");
  assert(!JSON.stringify(e.audit).includes("eve@x.test"), "nor the email looked up");
});

Deno.test("tenant members: refused to a user session, the anonymous, keys without tenant:admin and other customers' keys", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  await e.traits.tenant.addMember("acme", "ana", "owner");
  const plain = await e.key("acme", ["functions:invoke"]);
  const other = await e.key("globex", ["tenant:admin"]);
  const noTenant = await e.key(undefined, ["tenant:admin"]);
  const session = { ctx: { auth: { userId: "ana", roles: [] } } };
  const cases: Array<[string, Record<string, unknown>]> = [
    ["anonymous", {}],
    ["a member's session", session],
    ["a key without tenant:admin", { key: plain }],
    ["another customer's admin key", { key: other }],
    ["a key of no customer", { key: noTenant }],
  ];
  for (const [who, init] of cases) {
    for (
      const [method, path, body] of [
        ["GET", "/t/acme/members", undefined],
        ["POST", "/t/acme/members", { userId: "bob" }],
        ["PUT", "/t/acme/members/ana", { role: "member" }],
        ["DELETE", "/t/acme/members/ana", undefined],
      ] as const
    ) {
      const r = await e.call(method, path, { ...init, ...(body ? { body } : {}) } as never);
      assertEquals(r.status, 403, `${who}: ${method} ${path}`);
      assertEquals(r.body.code, 119);
    }
  }
  assertEquals(await e.traits.tenant.memberRole("acme", "ana"), "owner", "nothing changed");
  assertEquals(await e.traits.tenant.memberRole("acme", "bob"), null);
  assert(e.audit.some((a) => a["event.outcome"] === "failure"), "refusals are audited");
});

Deno.test("tenant members: never touches another customer's rows", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  await e.traits.tenant.addMember("globex", "bob", "member");
  const admin = await e.key("acme", ["tenant:admin"]);
  let r = await e.call("PUT", "/t/acme/members/bob", { key: admin, body: { role: "owner" } });
  assertEquals([r.status, r.body.code], [404, 101], "bob is globex's, not acme's: not found");
  r = await e.call("DELETE", "/t/acme/members/bob", { key: admin });
  assertEquals(r.status, 404);
  assertEquals(await e.traits.tenant.memberRole("globex", "bob"), "member");
  r = await e.call("GET", "/t/acme/members", { key: admin });
  assertEquals(r.body.results, []);
});

Deno.test("tenant members: validation — unknown user, both or neither of userId and email, bad role, duplicate", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  const admin = await e.key("acme", ["tenant:admin"]);
  const post = (body: unknown) => e.call("POST", "/t/acme/members", { key: admin, body });
  assertEquals((await post({ userId: "nobody" })).status, 404);
  assertEquals((await post({ email: "nobody@x.test" })).status, 404);
  assertEquals((await post({})).status, 400);
  assertEquals((await post({ userId: "ana", email: "ana@acme.test" })).status, 400);
  assertEquals((await post({ userId: "a/b" })).status, 400);
  assertEquals((await post({ email: "not-an-email" })).status, 400);
  assertEquals((await post({ userId: "ana", role: "has space" })).status, 400);
  assertEquals((await post({ userId: "ana", role: 7 })).status, 400);
  assertEquals((await post({ userId: "ana" })).status, 201);
  const dup = await post({ email: "ana@acme.test" });
  assertEquals([dup.status, dup.body.code], [409, 137]);
  const noRole = await e.call("PUT", "/t/acme/members/ana", { key: admin, body: {} });
  assertEquals(noRole.status, 400);
});

Deno.test("tenant members: the last member with a micro-app's ownerRoles cannot be removed nor demoted", async () => {
  MICRO_APPS.clear();
  ZenApps.define({ id: "inventory", ownerRoles: ["owner"] });
  try {
    const e = await engine();
    await e.traits.tenant.addMember("acme", "ana", "owner");
    await e.traits.tenant.addMember("acme", "eve", "member");
    const admin = await e.key("acme", ["tenant:admin"]);
    let r = await e.call("DELETE", "/t/acme/members/ana", { key: admin });
    assertEquals([r.status, r.body.code], [409, 119]);
    r = await e.call("PUT", "/t/acme/members/ana", { key: admin, body: { role: "member" } });
    assertEquals([r.status, r.body.code], [409, 119]);
    // With a second owner, either can go.
    r = await e.call("PUT", "/t/acme/members/eve", { key: admin, body: { role: "owner" } });
    assertEquals(r.status, 200);
    r = await e.call("PUT", "/t/acme/members/ana", { key: admin, body: { role: "member" } });
    assertEquals(r.status, 200);
    r = await e.call("DELETE", "/t/acme/members/eve", { key: admin });
    assertEquals(r.status, 409, "eve is now the last owner");
  } finally {
    MICRO_APPS.clear();
  }
});

Deno.test("tenant members: the master key manages any customer; the master route's removal reaches LiveQuery too", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  const master = { ctx: { masterKey: true } };
  let r = await e.call("POST", "/t/globex/members", { ...master, body: { userId: "bob" } });
  assertEquals(r.status, 201);
  r = await e.call("DELETE", "/tenants/globex/members/bob", master);
  assertEquals(r.status, 200);
  assertEquals(e.published.length, 1);
  assertEquals(e.published[0].object.userId, "bob");
});

Deno.test("micro-apps: ownerRoles must be a list of role names", () => {
  for (const bad of [["" as string], "owner" as unknown as string[], [7 as unknown as string]]) {
    let threw = false;
    try {
      ZenApps.define({ id: "x", ownerRoles: bad });
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
  MICRO_APPS.clear();
});
