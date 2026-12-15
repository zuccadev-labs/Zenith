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

// deno-lint-ignore no-explicit-any
async function engine(extra: Record<string, any> = {}) {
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
    ...extra,
  };
  Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
  Object.assign(traits, (TenantTrait as any).create({ traits }));
  const log = console.log;
  console.log = () => {};
  const dispatch = buildDynamicRouter({ traits }).dispatch();
  console.log = log;
  const ctxStep = extractContext({
    apiKeyManager: keys,
    audit: false,
    appId: APP,
    configMasterKey: "unit-test-master-key-0000000000000000",
  });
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

const session = (userId: string) => ({ ctx: { auth: { userId, roles: [] } } });

Deno.test("tenant members: the admin key invites by email; the user accepts with its session; roles and removal", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  await e.db.update("_User", "eve", { emailVerified: true });
  const admin = await e.key("acme", ["tenant:admin"]);
  let r = await e.call("POST", "/t/acme/members", {
    key: admin,
    body: { email: " EVE@x.test ", role: "editor" },
  });
  assertEquals(r.status, 202);
  const inv = r.body.invitationId;
  assert(typeof inv === "string" && r.body.role === "editor" && r.body.expiresAt);
  assertEquals(
    await e.traits.tenant.memberRole("acme", "eve"),
    null,
    "nobody joins by invitation alone",
  );
  r = await e.call("GET", "/t/acme/invitations", { key: admin });
  assertEquals(r.body.results.map((i: any) => [i.invitationId, i.email, i.role]), [
    [inv, "eve@x.test", "editor"],
  ]);
  // Eve sees it and accepts it with her own session.
  r = await e.call("GET", "/zen/tenant-invitations", session("eve"));
  assertEquals(r.body.results.map((i: any) => [i.invitationId, i.tenantId, i.tenantName]), [
    [inv, "acme", "Acme"],
  ]);
  r = await e.call("POST", `/zen/tenant-invitations/${inv}/accept`, session("eve"));
  assertEquals([r.status, r.body], [200, { tenantId: "acme", tenantName: "Acme", role: "editor" }]);
  assertEquals(await e.traits.tenant.memberRole("acme", "eve"), "editor");
  r = await e.call("POST", `/zen/tenant-invitations/${inv}/accept`, session("eve"));
  assertEquals(r.status, 404, "an invitation is used once");
  // The master key may still add a user directly; that member did not consent, so no username nor email.
  r = await e.call("POST", "/t/acme/members", {
    ctx: { masterKey: true },
    body: { userId: "ana" },
  });
  assertEquals([r.status, r.body], [201, { userId: "ana", role: "member" }]);
  r = await e.call("GET", "/t/acme/members", { key: admin });
  const byId = Object.fromEntries(r.body.results.map((m: any) => [m.userId, m]));
  assertEquals([byId.eve.email, byId.eve.username, byId.eve.role], ["eve@x.test", "eve", "editor"]);
  assertEquals([byId.ana.email, byId.ana.username], [undefined, undefined]);
  r = await e.call("PUT", "/t/acme/members/eve", { key: admin, body: { role: "viewer" } });
  assertEquals([r.status, r.body], [200, { userId: "eve", role: "viewer" }]);
  r = await e.call("DELETE", "/t/acme/members/eve", { key: admin });
  assertEquals(r.status, 200);
  assertEquals(await e.traits.tenant.memberRole("acme", "eve"), null);
  // The removal reaches LiveQuery (and, through the fan-out, every replica).
  assertEquals(e.published.map((p) => [p.op, p.className, p.object.tenantId, p.object.userId]), [
    ["delete", "_TenantMember", "acme", "eve"],
  ]);
  // Audited: reads too; the role's from/to; the email only as its hash; never the key's secret.
  const line = (action: string) => e.audit.find((a) => a["event.action"] === action);
  assertEquals(line("tenant.member.list")?.["event.outcome"], "success");
  assertEquals(line("tenant.member.invitations")?.["event.outcome"], "success");
  assertEquals(line("tenant.member.invite")?.["zenith.role"], "editor");
  assertEquals(
    line("tenant.member.invite")?.["zenith.email_hmac"],
    await auditHmac(e.db, "eve@x.test"),
  );
  assert(
    line("tenant.member.invite")?.["zenith.email_hmac"] !== await sha256("eve@x.test"),
    "keyed: a plain hash of a guessed address does not match",
  );
  assertEquals(
    [
      line("tenant.member.role")?.["zenith.role.from"],
      line("tenant.member.role")?.["zenith.role.to"],
    ],
    ["editor", "viewer"],
  );
  assertEquals(line("tenant.member.remove")?.["zenith.role"], "viewer");
  assertEquals(line("tenant.member.add")?.["zenith.role"], "member");
  assertEquals(line("tenant.invitation.accept")?.["tenant.id"], "acme");
  assert(!JSON.stringify(e.audit).includes(admin), "the key's secret is never logged");
  assert(!JSON.stringify(e.audit).toLowerCase().includes("eve@x.test"), "nor the email");
});

/** The audit hash as the server computes it: HMAC-SHA256 under the key stored in `_AuditKey`. */
async function auditHmac(db: any, text: string): Promise<string> {
  const row = await db.read("_AuditKey", "tenant-email-hmac");
  const raw = Uint8Array.from(atob(row.key), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const d = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.test("tenant invitations: the same answer whether the email has an account, is a member, or nobody's", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  await e.traits.tenant.addMember("acme", "ana", "member");
  const admin = await e.key("acme", ["tenant:admin"]);
  const shape = (r: { status: number; body: any }) => [r.status, Object.keys(r.body).sort()];
  const answers = [];
  for (const email of ["bob@globex.test", "nobody@nowhere.test", "ana@acme.test"]) {
    answers.push(shape(await e.call("POST", "/t/acme/members", { key: admin, body: { email } })));
  }
  assertEquals(answers[0], [202, ["expiresAt", "invitationId", "role"]]);
  assertEquals(answers[1], answers[0]);
  assertEquals(answers[2], answers[0]);
  // A customer's key cannot add an existing user by id (bob of globex): it can only invite.
  const r = await e.call("POST", "/t/acme/members", { key: admin, body: { userId: "bob" } });
  assertEquals([r.status, r.body.code], [400, 142]);
  assertEquals(await e.traits.tenant.memberRole("acme", "bob"), null);
  const refused = e.audit.find((a) =>
    a["event.action"] === "tenant.member.invite" && a["event.outcome"] === "failure"
  );
  assert(refused, "the refused add is audited");
  // Unknown emails are audited by their hash only.
  const unknown = e.audit.find((a) =>
    a["zenith.email_hmac"] === undefined && a["event.action"] === "tenant.member.invite" &&
    a["event.outcome"] === "success"
  );
  assertEquals(unknown, undefined, "every invitation line carries the email's hash");
  assert(!JSON.stringify(e.audit).includes("nobody@nowhere.test"));
});

Deno.test("tenant invitations: only the invited user, with that email verified, before it expires, while valid", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  const admin = await e.key("acme", ["tenant:admin"]);
  const invite = async (email: string, key = admin) =>
    (await e.call("POST", "/t/acme/members", { key, body: { email } })).body.invitationId;
  const accept = (id: string, who: string) =>
    e.call("POST", `/zen/tenant-invitations/${id}/accept`, session(who));

  const forEve = await invite("eve@x.test");
  // Bob (another email) cannot take it, and does not learn it exists.
  await e.db.update("_User", "bob", { emailVerified: true });
  assertEquals((await accept(forEve, "bob")).status, 404);
  // Eve, with her email not verified yet: refused, and her list is empty.
  let r = await accept(forEve, "eve");
  assertEquals([r.status, r.body.code], [403, 119]);
  r = await e.call("GET", "/zen/tenant-invitations", session("eve"));
  assertEquals(r.body, { results: [], emailVerified: false });
  await e.db.update("_User", "eve", { emailVerified: true });
  // Revoked by the admin: gone.
  r = await e.call("DELETE", `/t/acme/invitations/${forEve}`, { key: admin });
  assertEquals(r.status, 200);
  assertEquals((await accept(forEve, "eve")).status, 404);
  // Expired: gone.
  const old = await invite("eve@x.test");
  await e.db.update("_TenantInvitation", old, {
    expiresAt: new Date(Date.now() - 1).toISOString(),
  });
  assertEquals((await accept(old, "eve")).status, 404);
  // Sent by a key revoked since: no longer valid.
  const temp = await e.key("acme", ["tenant:admin"]);
  const byTemp = await invite("eve@x.test", temp);
  const keys = e.traits["api-key-manager"]();
  const tempId = (await keys.listByApp(APP)).find((k: any) => k.id && temp.includes(k.id))?.id ??
    (await keys.verify(temp))?.id;
  await keys.revoke(tempId, "test", "test");
  r = await accept(byTemp, "eve");
  assertEquals([r.status, r.body.code], [403, 119]);
  // A suspended customer takes nobody in.
  const fresh = await invite("eve@x.test");
  await e.traits.tenant.updateTenant("acme", { status: "suspended" });
  assertEquals((await accept(fresh, "eve")).status, 403);
  await e.traits.tenant.updateTenant("acme", { status: "active" });
  // An API key is not a user: the user routes refuse it.
  r = await e.call("POST", `/zen/tenant-invitations/${fresh}/accept`, { key: admin });
  assert(r.status === 401 || r.status === 403, `a key cannot accept (${r.status})`);
  r = await accept(fresh, "eve");
  assertEquals(r.status, 200);
  // Declining: the invitation is gone and nobody joins.
  const another = await e.call("POST", "/t/globex/members", {
    key: await e.key("globex", ["tenant:admin"]),
    body: { email: "eve@x.test" },
  });
  r = await e.call(
    "POST",
    `/zen/tenant-invitations/${another.body.invitationId}/decline`,
    session("eve"),
  );
  assertEquals(r.status, 200);
  assertEquals(await e.traits.tenant.memberRole("globex", "eve"), null);
  // Another customer's admin cannot see nor revoke acme's invitations.
  const other = await e.key("globex", ["tenant:admin"]);
  const pending = await invite("x@y.test");
  r = await e.call("DELETE", `/t/acme/invitations/${pending}`, { key: other });
  assertEquals(r.status, 403);
  r = await e.call("DELETE", `/t/globex/invitations/${pending}`, { key: other });
  assertEquals(r.status, 404, "acme's invitation is not globex's");
});

Deno.test("tenant invitations: accepts at the same time get one 200 and 404s; an existing member gets 409", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  const admin = await e.key("acme", ["tenant:admin"]);
  await e.db.update("_User", "eve", { emailVerified: true });
  const invite = async () =>
    (await e.call("POST", "/t/acme/members", { key: admin, body: { email: "eve@x.test" } })).body
      .invitationId;
  const accept = (id: string) =>
    e.call("POST", `/zen/tenant-invitations/${id}/accept`, session("eve"));

  // The losers of the race always find the invitation used, never "already a member".
  const inv = await invite();
  const answers = await Promise.all([accept(inv), accept(inv), accept(inv), accept(inv)]);
  assertEquals(answers.map((r) => r.status).sort(), [200, 404, 404, 404]);
  assertEquals(await e.traits.tenant.memberRole("acme", "eve"), "member");

  // Already in: 409, and the invitation stays pending (nothing was taken).
  const again = await invite();
  const r = await accept(again);
  assertEquals([r.status, r.body.code], [409, 137]);
  assertEquals((await e.db.read("_TenantInvitation", again)).status, "pending");
});

Deno.test("tenant invitations: capped per customer (pending, and per hour)", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  const admin = await e.key("acme", ["tenant:admin"]);
  let last = 0;
  for (let i = 0; i < 31; i++) {
    last = (await e.call("POST", "/t/acme/members", {
      key: admin,
      body: { email: `u${i}@x.test` },
    })).status;
  }
  assertEquals(last, 429, "30 per hour");
  const refused = e.audit.filter((a) => a["event.outcome"] === "failure");
  assert(refused.length >= 1 && refused.every((a) => typeof a["zenith.email_hmac"] === "string"));
});

Deno.test("tenant invitations: the hourly cap counts the database (every replica), and refusals use no slot", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  const admin = await e.key("acme", ["tenant:admin"]);
  // 29 sent in the last hour by other replicas (only in the database), now revoked or replaced: they still count.
  for (let i = 0; i < 29; i++) {
    await e.db.create("_TenantInvitation", {
      tenantId: "acme",
      email: `r${i}@x.test`,
      role: "member",
      status: i % 2 ? "revoked" : "replaced",
      invitedBy: "other-replica",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
  }
  // Refused requests (a malformed email, a bad role) take no slot.
  for (let i = 0; i < 5; i++) {
    const r = await e.call("POST", "/t/acme/members", { key: admin, body: { email: "nope" } });
    assertEquals(r.status, 400);
  }
  let r = await e.call("POST", "/t/acme/members", { key: admin, body: { email: "a@x.test" } });
  assertEquals(r.status, 202, "the 30th of the hour");
  r = await e.call("POST", "/t/acme/members", { key: admin, body: { email: "b@x.test" } });
  assertEquals([r.status, r.body.code], [429, 155], "the 31st, counted across replicas");
  // Another customer has its own budget.
  const other = await e.key("globex", ["tenant:admin"]);
  r = await e.call("POST", "/t/globex/members", { key: other, body: { email: "a@x.test" } });
  assertEquals(r.status, 202);
});

Deno.test("tenant invitations: emails compare after NFKC, and addresses NFKC changes are refused (Kelvin sign)", async () => {
  MICRO_APPS.clear();
  const { emailOf } = await import("../../src/traits/tenant/tenant.trait.ts");
  assertEquals(emailOf("  Ana@ACME.test "), "ana@acme.test");
  // U+212A KELVIN SIGN lowercases to an ASCII "k": it must never match kim@…, so it is refused outright.
  assertEquals(emailOf("\u212Aim@acme.test"), undefined);
  assertEquals(emailOf("kim@\uFF41cme.test"), undefined, "full-width a");
  // Non-ASCII NFKC keeps stays as it is (no Unicode lowercasing): it only matches itself.
  assertEquals(emailOf("Jos\u00E9@acme.test"), "jos\u00E9@acme.test");
  assertEquals(emailOf("JOS\u00C9@acme.test"), "jos\u00C9@acme.test");
  const e = await engine();
  const admin = await e.key("acme", ["tenant:admin"]);
  let r = await e.call("POST", "/t/acme/members", {
    key: admin,
    body: { email: "\u212Aim@acme.test" },
  });
  assertEquals([r.status, r.body.code], [400, 142], "the Kelvin-sign address is not an email here");
  // An invitation to kim@acme.test is never seen by a profile whose (verified) email uses the Kelvin sign.
  r = await e.call("POST", "/t/acme/members", { key: admin, body: { email: "kim@acme.test" } });
  assertEquals(r.status, 202);
  await e.db.create("_User", {
    objectId: "kel",
    username: "kel",
    email: "\u212Aim@acme.test",
    emailVerified: true,
  });
  r = await e.call("GET", "/zen/tenant-invitations", session("kel"));
  assertEquals(r.body.results ?? [], [], "no invitation for the look-alike address");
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
        ["POST", "/t/acme/members", { email: "bob@globex.test" }],
        ["GET", "/t/acme/invitations", undefined],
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

Deno.test("tenant members: validation — email, role, and a new invitation replaces the pending one", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  const admin = await e.key("acme", ["tenant:admin"]);
  const post = (body: unknown) => e.call("POST", "/t/acme/members", { key: admin, body });
  assertEquals((await post({})).status, 400);
  assertEquals((await post({ email: "not-an-email" })).status, 400);
  assertEquals((await post({ email: "a@b.test", role: "has space" })).status, 400);
  assertEquals((await post({ email: "a@b.test", role: 7 })).status, 400);
  const first = (await post({ email: "a@b.test" })).body.invitationId;
  const second = (await post({ email: "A@b.test", role: "editor" })).body.invitationId;
  const r = await e.call("GET", "/t/acme/invitations", { key: admin });
  assertEquals(r.body.results.map((i: any) => [i.invitationId, i.role]), [[second, "editor"]]);
  assert(first !== second);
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

Deno.test("tenant members: the last owner holds when two owners are demoted or removed at once, and past 1000 members", async () => {
  MICRO_APPS.clear();
  ZenApps.define({ id: "inventory", ownerRoles: ["owner"] });
  try {
    const e = await engine();
    // More than 1000 members: the count has no cap (it used to read 1000 rows).
    for (let i = 0; i < 1100; i++) {
      await e.db.create("_TenantMember", { tenantId: "acme", userId: `m${i}`, role: "member" });
    }
    await e.traits.tenant.addMember("acme", "ana", "owner");
    await e.traits.tenant.addMember("acme", "eve", "owner");
    const admin = await e.key("acme", ["tenant:admin"]);
    const [a, b] = await Promise.all([
      e.call("PUT", "/t/acme/members/ana", { key: admin, body: { role: "member" } }),
      e.call("PUT", "/t/acme/members/eve", { key: admin, body: { role: "member" } }),
    ]);
    const owners = async () =>
      (await e.db.find("_TenantMember", { tenantId: "acme", role: "owner" })).length;
    assert(await owners() >= 1, "never left without an owner");
    assert(!(a.status === 200 && b.status === 200), "not both demoted");
    // Now removals at once.
    await e.traits.tenant.addMember("acme", "ana", "owner");
    await e.traits.tenant.addMember("acme", "eve", "owner");
    const [c, d] = await Promise.all([
      e.call("DELETE", "/t/acme/members/ana", { key: admin }),
      e.call("DELETE", "/t/acme/members/eve", { key: admin }),
    ]);
    assert(await owners() >= 1, "never left without an owner");
    assert(!(c.status === 200 && d.status === 200), "not both removed");
    // One owner among 1100 members: the last one, found without reading them all.
    const left = await e.db.find("_TenantMember", { tenantId: "acme", role: "owner" });
    for (const extra of left.slice(1)) {
      await e.db.update("_TenantMember", { objectId: extra.objectId }, { role: "member" });
    }
    const r = await e.call("DELETE", `/t/acme/members/${left[0].userId}`, { key: admin });
    assertEquals([r.status, r.body.code], [409, 119]);
    assertEquals(await owners(), 1);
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

Deno.test("tenant invitations: the audit key is its own random secret, stored once, or ZENITH_AUDIT_HMAC_KEY", async () => {
  MICRO_APPS.clear();
  const e = await engine();
  const admin = await e.key("acme", ["tenant:admin"]);
  await e.call("POST", "/t/acme/members", { key: admin, body: { email: "eve@x.test" } });
  const row = await e.db.read("_AuditKey", "tenant-email-hmac");
  assertEquals(atob(row.key).length, 32, "32 random bytes, created on first use");
  assertEquals(row.ACL, {}, "master key only");
  await e.call("POST", "/t/acme/members", { key: admin, body: { email: "eve2@x.test" } });
  assertEquals((await e.db.find("_AuditKey", {})).length, 1, "created once");
  assertEquals((await e.db.read("_AuditKey", "tenant-email-hmac")).key, row.key);
  const hashes = e.audit.filter((a) => a["event.action"] === "tenant.member.invite")
    .map((a) => a["zenith.email_hmac"]);
  assertEquals(hashes[0], await auditHmac(e.db, "eve@x.test"));
  assert(!JSON.stringify(e.audit).includes(row.key), "the key is never logged");
  // With ZENITH_AUDIT_HMAC_KEY, that key and no stored row.
  const secret = "audit-key-for-tests-0123456789abcdef";
  Deno.env.set("ZENITH_AUDIT_HMAC_KEY", secret);
  try {
    const f = await engine();
    const k = await f.key("acme", ["tenant:admin"]);
    await f.call("POST", "/t/acme/members", { key: k, body: { email: "eve@x.test" } });
    assertEquals(await f.db.read("_AuditKey", "tenant-email-hmac"), null);
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const d = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("eve@x.test"));
    const want = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
    assertEquals(
      f.audit.find((a) => a["event.action"] === "tenant.member.invite")?.["zenith.email_hmac"],
      want,
    );
  } finally {
    Deno.env.delete("ZENITH_AUDIT_HMAC_KEY");
  }
});

Deno.test("tenant delete: shreds the keys first, revokes keys, removes members and invitations, burns the id", async () => {
  MICRO_APPS.clear();
  const shreds: unknown[][] = [];
  const burnt = new Set<string>();
  let failShred = false;
  const fe = {
    shred: async (body: { tenantId: string }, by: unknown) => {
      if (failShred) throw new Error("keyring down");
      shreds.push([body, by]);
      burnt.add(body.tenantId);
      return { deleted: 2, already: false, keyring: "unsupported" };
    },
    isTenantShredded: async (t: string) => burnt.has(t),
  };
  const e = await engine({ "field-encryption": fe });
  const master = { ctx: { masterKey: true, actor: "master" } };
  const admin = await e.key("acme", ["tenant:admin"]);
  await e.traits.tenant.addMember("acme", "ana", "owner");
  await e.traits.tenant.addMember("globex", "bob", "owner");
  let r = await e.call("POST", "/t/acme/members", { key: admin, body: { email: "eve@x.test" } });
  assertEquals(r.status, 202);

  // Not without the master key, not even the customer's own admin.
  r = await e.call("DELETE", "/tenants/acme", { key: admin });
  assertEquals(r.status, 403);
  assertEquals(shreds.length, 0);

  // A failed shred deletes nothing.
  failShred = true;
  r = await e.call("DELETE", "/tenants/acme", master);
  assert(r.status >= 500, `status ${r.status}`);
  assert(await e.traits.tenant.getTenant("acme"));
  failShred = false;

  r = await e.call("DELETE", "/tenants/acme", master);
  assertEquals(r.status, 200);
  assertEquals([r.body.deleted, r.body.keysRevoked, r.body.members], [true, 1, 1]);
  assertEquals(r.body.shred, { deleted: 2, keyring: "unsupported" });
  assertEquals(shreds[0][0], { tenantId: "acme" });
  assertEquals(await e.traits.tenant.getTenant("acme"), null);
  assertEquals(await e.traits.tenant.memberRole("acme", "ana"), null);
  assertEquals(await e.db.find("_TenantInvitation", { tenantId: "acme" }), []);
  assertEquals(await e.traits.tenant.memberRole("globex", "bob"), "owner", "others untouched");
  assert(e.published.some((p) => p.op === "delete" && p.object.userId === "ana"));
  const line = e.audit.find((l) =>
    l["event.action"] === "tenant.delete" && l["event.outcome"] === "success"
  );
  assertEquals([line?.["tenant.id"], line?.["zenith.keys_shredded"]], ["acme", 2]);
  // The admin key no longer works; the id cannot be used again; an unknown tenant is 404.
  let refused = false;
  try {
    r = await e.call("GET", "/t/acme/members", { key: admin });
    refused = r.status >= 400;
  } catch (err) {
    refused = (err as { code?: number }).code === 401 || /revoked/.test(String(err));
  }
  assert(refused, "the customer's key was revoked");
  let code = 0;
  try {
    await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme again" });
  } catch (err) {
    code = (err as { code: number }).code;
  }
  assertEquals(code, 137);
  r = await e.call("DELETE", "/tenants/nobody", master);
  assertEquals(r.status, 404);
});
