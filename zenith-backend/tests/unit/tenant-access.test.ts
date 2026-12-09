/**
 * Access around customers and keys, over the real router and pipeline step with an in-memory db and key store:
 * Zen.Tenants (Cloud Code), a micro-app's tenantRoles, the jobs:invoke scope, keys:manage on /zen/api-keys
 * (ADR-024) and the superadmin acting as operator in a customer. Refusals first: each feature is tested by what
 * it must not let through.
 */
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { buildDynamicRouter, scopeFor } from "../../src/core/router.ts";
import { extractContext } from "../../src/core/pipeline.ts";
import { MICRO_APPS, translateTenantRole, ZenApps } from "../../src/core/micro-apps.ts";
import { ApiKeyManager } from "../../src/security/api-keys/manager.ts";
import { InMemoryStore } from "../../src/security/api-keys/store.ts";
import { apiKeyRoutes } from "../../src/security/api-keys/routes.ts";
import { hasScope, unknownScope } from "../../src/security/api-keys/scopes.ts";
import {
  allowlistWithin,
  ApiKeyPolicyError,
  checkKeyPolicy,
} from "../../src/security/api-keys/policy.ts";
import { TenantTrait } from "../../src/traits/tenant/tenant.trait.ts";
import { LicensesTrait } from "../../src/traits/licenses/licenses.trait.ts";
import {
  MeteringTrait,
  OPERATOR_REQUESTS_PER_MINUTE,
  subjectOf,
} from "../../src/traits/metering/metering.trait.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";
import { Zen, ZenCloud, ZenCloudError, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { zenithContext } from "../../src/core/context.ts";
import { fakeDb } from "./_fake_db.ts";

const APP = "app1";
const IP = "203.0.113.5";
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

/** Console lines while `fn` runs (audit lines go to stdout/stderr as JSON). */
async function captured<T>(fn: () => Promise<T>): Promise<{ value: T; lines: string[] }> {
  const lines: string[] = [];
  const { log, warn } = console;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  console.warn = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    return { value: await fn(), lines };
  } finally {
    console.log = log;
    console.warn = warn;
  }
}
const events = (lines: string[], action: string) =>
  lines.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l)).filter((e) =>
    e["event.action"] === action
  );

/** Cloud Code, customers, licenses and the /zen/api-keys routes, over the router as the server mounts them. */
async function engine(opts: { superadmins?: string[] } = {}) {
  const db = fakeDb();
  const store = new InMemoryStore();
  const keys = new ApiKeyManager(store);
  // _Role membership, as the users piece resolves it (security/roles.ts).
  const authentication = {
    resolveUserRoles: (id: string) =>
      Promise.resolve((opts.superadmins ?? []).includes(id) ? ["superadmin"] : []),
  };
  // deno-lint-ignore no-explicit-any
  const traits: Record<string, any> = { db, "api-key-manager": () => keys, authentication };
  // deno-lint-ignore no-explicit-any
  Object.assign(traits, (CloudCodeTrait as any).create({ traits }));
  // deno-lint-ignore no-explicit-any
  Object.assign(traits, (TenantTrait as any).create({ traits }));
  // deno-lint-ignore no-explicit-any
  Object.assign(traits, (LicensesTrait as any).create({ traits }));
  const router =
    (await captured(() =>
      Promise.resolve(buildDynamicRouter({ traits }, apiKeyRoutes(APP, keys, store) as never))
    )).value;
  const dispatch = router.dispatch();
  const ctxStep = extractContext({ apiKeyManager: keys, audit: false, appId: APP });
  const call = async (
    method: string,
    path: string,
    init: {
      headers?: Record<string, string>;
      body?: unknown;
      ctx?: Record<string, unknown>;
      key?: string;
    } = {},
  ) => {
    const headers: Record<string, string> = {
      "X-Parse-Application-Id": APP,
      "content-type": "application/json",
      ...(init.key ? { Authorization: `Bearer ${init.key}` } : {}),
      ...(init.headers ?? {}),
    };
    const req = new Request(`http://localhost${path}`, {
      method,
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    const forCtx = req.clone();
    // deno-lint-ignore no-explicit-any
    (forCtx as any).__socketAddr = { hostname: IP };
    try {
      const base = await ctxStep(forCtx, { appId: APP } as never);
      const res = await dispatch(req, { ...base, ...(init.ctx ?? {}) } as never);
      return { status: res.status, body: await res.json().catch(() => null) };
    } catch (err) {
      // What the server's error handler answers for a ZenithError (pipeline or handler).
      if (!(err instanceof ZenithError)) throw err;
      return { status: err.httpStatus, body: { code: err.code, error: err.message } };
    }
  };
  const key = async (scopes: string[], extra: Record<string, unknown> = {}) =>
    (await keys.create({
      appId: APP,
      prefix: "sk",
      env: "live",
      scopes: scopes as never,
      name: "k",
      createdBy: "test",
      ...extra,
    })).plaintext;
  return { db, store, keys, traits, call, key };
}

const MASTER = { ctx: { masterKey: true } };
const user = (userId: string, roles: string[] = []) => ({ ctx: { auth: { userId, roles } } });

// ─── Z28: Zen.Tenants ─────────────────────────────────────────────────────────

Deno.test("Zen.Tenants: a member's role and a customer's members from Cloud Code; a clear error without the piece", async () => {
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.traits.tenant.addMember("acme", "u1", "admin");
  await e.traits.tenant.addMember("acme", "u2");
  await e.db.create("_User", { objectId: "u1", username: "ana", email: "ana@example.test" });
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = e.traits;
  try {
    assertEquals(await Zen.Tenants.memberRole("acme", "u1"), "admin");
    assertEquals(await Zen.Tenants.memberRole("acme", "u2"), "member");
    assertEquals(await Zen.Tenants.memberRole("acme", "stranger"), null);
    assertEquals(await Zen.Tenants.memberRole("globex", "u1"), null, "another customer");
    const all = (await Zen.Tenants.members("acme")).sort((a, b) =>
      a.userId.localeCompare(b.userId)
    );
    assertEquals(all.map((m) => [m.userId, m.role, m.username ?? null, m.missing ?? false]), [
      ["u1", "admin", "ana", false],
      ["u2", "member", null, true],
    ]);
    assertEquals((await Zen.Tenants.members("acme", { role: "admin" })).map((m) => m.userId), [
      "u1",
    ]);
    assertEquals(await Zen.Tenants.members("acme", { role: "owner" }), []);
    const bad = await Zen.Tenants.memberRole("", "u1").catch((x) => x);
    assert(bad instanceof ZenCloudError);
    assertEquals(bad.code, 142);
    ZENITH_ENGINE.current = { db: e.db };
    const off = await Zen.Tenants.members("acme").catch((x) => x);
    assertStringIncludes(off.message, "multiTenant piece is off");
    ZENITH_ENGINE.current = null;
    assertStringIncludes(
      (await Zen.Tenants.memberRole("acme", "u1").catch((x) => x)).message,
      "has not started",
    );
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

// ─── Z37: a micro-app's tenantRoles ───────────────────────────────────────────

Deno.test("tenantRoles: a micro-app's request sees its own role names; the raw role stays; unknown roles pass", async () => {
  MICRO_APPS.clear();
  ZenApps.define({
    id: "crm",
    functions: "crm_",
    plans: { pro: {} },
    tenantRoles: { owner: "org_admin", manager: "org_admin", member: "member" },
  });
  const e = await engine();
  // deno-lint-ignore no-explicit-any
  const who = (req: any) => req.principal;
  e.traits.cloud.define("crm_who", who, { requireUser: true });
  e.traits.cloud.define("plain_who", who, { requireUser: true });
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "crm", plan: "pro" },
  });
  await e.traits.tenant.addMember("acme", "u1", "owner");
  await e.traits.tenant.addMember("acme", "u2", "viewer");
  await e.traits.tenant.addMember("acme", "u3", "constructor");
  const as = async (id: string, fn: string) =>
    (await e.call("POST", `/functions/${fn}`, {
      headers: { "Zen-Tenant-Id": "acme" },
      body: {},
      ...user(id),
    })).body.result;

  const owner = await as("u1", "crm_who");
  assertEquals([owner.tenantRole, owner.tenantRoleRaw], ["org_admin", "owner"]);
  const viewer = await as("u2", "crm_who");
  assertEquals([viewer.tenantRole, viewer.tenantRoleRaw], ["viewer", "viewer"], "unknown passes");
  const proto = await as("u3", "crm_who");
  assertEquals(proto.tenantRole, "constructor", "no prototype key matches a role");
  // Outside the micro-app the stored role arrives as is.
  const plain = await as("u1", "plain_who");
  assertEquals([plain.tenantRole, plain.tenantRoleRaw], ["owner", "owner"]);

  assertEquals(translateTenantRole(undefined, "owner"), "owner");
  assertThrows(
    () => ZenApps.define({ id: "bad", tenantRoles: { owner: "" } }),
    Error,
    "tenantRoles",
  );
  assertThrows(
    () => ZenApps.define({ id: "bad", tenantRoles: ["owner"] as never }),
    Error,
    "tenantRoles",
  );
  MICRO_APPS.clear();
});

// ─── Z30: jobs:invoke ─────────────────────────────────────────────────────────

Deno.test("scopes: a granted scope covers its sub-levels, never the reverse; route parameters cannot forge one", () => {
  assert(hasScope(["jobs:invoke"], "jobs:invoke:nightly"));
  assert(hasScope(["jobs:*"], "jobs:invoke:nightly"));
  assert(hasScope(["*"], "jobs:invoke:nightly"));
  assert(hasScope(["jobs:invoke:nightly"], "jobs:invoke:nightly"));
  assert(!hasScope(["jobs:invoke:nightly"], "jobs:invoke"));
  assert(!hasScope(["jobs:invoke:nightly"], "jobs:invoke:other"));
  assert(!hasScope(["jobs:invoke:night"], "jobs:invoke:nightly"), "no prefix match");
  assert(!hasScope(["functions:invoke"], "jobs:invoke:nightly"));
  assertEquals(scopeFor("jobs:invoke:{jobName}", { jobName: "nightly" }), "jobs:invoke:nightly");
  // A job named "a:b" needs jobs:invoke:a%3Ab: the key of job "a" does not cover it.
  const forged = scopeFor("jobs:invoke:{jobName}", { jobName: "a:b" })!;
  assertEquals(forged, "jobs:invoke:a%3Ab");
  assert(!hasScope(["jobs:invoke:a"], forged as never));
  assertEquals(scopeFor("jobs:invoke:{jobName}", { jobName: "*" }), "jobs:invoke:%2A");
  assertEquals(scopeFor("data:read", {}), "data:read");
});

Deno.test("jobs: the master key or a key with jobs:invoke[:<job>] starts a job; other keys, sessions and customers' keys are refused", async () => {
  const e = await engine();
  const name = `nightly${crypto.randomUUID().slice(0, 6)}`;
  const runs: unknown[] = [];
  ZenCloud.job(name, (req) => void runs.push(req.params));
  ZenCloud.job(`${name}_other`, () => {});
  const job = (path: string, init = {}) => captured(() => e.call("POST", path, init));

  assertEquals((await job(`/jobs/${name}`, { ...MASTER, body: { a: 1 } })).value.status, 200);
  const all = await e.key(["jobs:invoke"]);
  const one = await e.key([`jobs:invoke:${name}`]);
  const { value: byKey, lines } = await job(`/jobs/${name}`, { key: all, body: { a: 2 } });
  assertEquals(byKey.status, 200);
  const invoked = events(lines, "key.job_invoked")[0];
  assertEquals(invoked["job.name"], name);
  assert(!JSON.stringify(invoked).includes(all), "never the key itself");
  assertEquals((await job(`/jobs/${name}`, { key: one, body: {} })).value.status, 200);

  for (
    const [what, init, status, code] of [
      ["a key for another job", { key: one }, 403, 119],
      ["a key with another scope", { key: await e.key(["functions:invoke"]) }, 403, 119],
      ["a session", user("u1"), 403, 119],
      ["anonymous", {}, 401, 209],
    ] as const
  ) {
    const path = what === "a key for another job" ? `/jobs/${name}_other` : `/jobs/${name}`;
    const r = (await job(path, { ...init, body: {} })).value;
    assertEquals([r.status, r.body.code], [status, code], what);
  }
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const tenantKey = await e.key(["jobs:invoke"], { tenantId: "acme" });
  const t = (await job(`/jobs/${name}`, { key: tenantKey, body: {} })).value;
  assertEquals([t.status, t.body.code], [403, 119], "a customer's key never runs a job");
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(runs.length, 3);
});

// ─── Z35: keys:manage ─────────────────────────────────────────────────────────

Deno.test("policy: a keys:manage key follows the rules of an unrestricted key; a stored one without allowlist is refused", async () => {
  const ok = {
    prefix: "sk" as const,
    scopes: ["keys:manage" as const],
    allowedIps: ["203.0.113.0/24"],
    expiresAt: inDays(30),
  };
  assertEquals(checkKeyPolicy(ok), ["203.0.113.0/24"]);
  assertThrows(() => checkKeyPolicy({ ...ok, prefix: "rk" }), ApiKeyPolicyError, "secret keys");
  assertThrows(() => checkKeyPolicy({ ...ok, allowedIps: [] }), ApiKeyPolicyError, "allowedIps");
  assertThrows(
    () => checkKeyPolicy({ ...ok, allowedIps: ["0.0.0.0/0"] }),
    ApiKeyPolicyError,
    "everywhere",
  );
  assertThrows(() => checkKeyPolicy({ ...ok, expiresAt: inDays(91) }), ApiKeyPolicyError, "90");
  assertThrows(
    () => checkKeyPolicy({ ...ok, scopes: ["keys:*"], expiresAt: undefined }),
    ApiKeyPolicyError,
    "expire",
  );
  assert(allowlistWithin(["203.0.113.7", "203.0.113.128/25"], ["203.0.113.0/24"]));
  assert(!allowlistWithin(["203.0.112.0/23"], ["203.0.113.0/24"]), "wider is not inside");
  assert(!allowlistWithin(["2001:db8::1"], ["203.0.113.0/24"]));
  assert(!allowlistWithin(["nope"], ["203.0.113.0/24"]));

  // Older data: a manager stored without an allowlist does not verify (fail closed).
  const store = new InMemoryStore();
  const keys = new ApiKeyManager(store);
  const made = await keys.create({
    appId: APP,
    prefix: "sk",
    env: "live",
    scopes: ["data:read"],
    name: "legacy",
    createdBy: "test",
  });
  await store.update(made.record.id, { scopes: ["keys:manage"] });
  const v = await keys.verify(made.plaintext, IP);
  assertEquals([v.valid, v.valid ? null : v.reason], [false, "policy_missing"]);
});

Deno.test("keys:manage: only the master key or a key naming keys:manage manages keys; scope * alone and sessions are refused", async () => {
  const e = await engine();
  const star = await e.key(["*"], { allowedIps: [IP], expiresIn: "30d" });
  const reader = await e.key(["data:read"]);
  for (
    const [what, init, status] of [
      ["scope * alone", { key: star }, 403],
      ["another scope", { key: reader }, 403],
      ["a session", user("u1"), 403],
      ["anonymous", {}, 401],
    ] as const
  ) {
    const { value: r } = await captured(() => e.call("GET", "/zen/api-keys", init));
    assertEquals(r.status, status, what);
  }
  assertEquals((await e.call("GET", "/zen/api-keys", MASTER)).status, 200);
});

Deno.test("keys:manage: mints narrower keys inside its allowlist and lifetime, sees only its own, and takes them with it", async () => {
  const e = await engine();
  const managerKey = await e.key(["keys:manage", "data:read", "data:write", "functions:invoke"], {
    allowedIps: ["203.0.113.0/24"],
    expiresIn: "30d",
    requestsPerMinute: 500,
  });
  const managerId = managerKey.split("_")[2];
  const other = await e.call("POST", "/zen/api-keys", {
    ...MASTER,
    body: { name: "made by the operator", scopes: ["data:read"] },
  });
  assertEquals(other.status, 201);
  const as = (method: string, path: string, body?: unknown) =>
    captured(() => e.call(method, path, { key: managerKey, body }));

  // Refusals: each audited as key.manage_denied with the manager's id.
  for (
    const [what, body, needle] of [
      ["a scope it lacks", { name: "x", scopes: ["data:delete"] }, "cannot grant data:delete"],
      ["*", { name: "x", scopes: ["*"] }, "cannot grant *"],
      ["keys:manage", { name: "x", scopes: ["keys:manage"] }, "cannot grant keys:manage"],
      ["keys:*", { name: "x", scopes: ["keys:*"] }, "cannot grant keys:*"],
      ["a tenant", { name: "x", scopes: ["data:read"], tenantId: "acme" }, "tenant"],
      ["a longer life", { name: "x", scopes: ["data:read"], expiresIn: "60d" }, "outlive"],
      ["IPs outside", { name: "x", scopes: ["data:read"], allowedIps: ["198.51.100.1"] }, "inside"],
      ["a higher rate", { name: "x", scopes: ["data:read"], requestsPerMinute: 501 }, "at most"],
    ] as const
  ) {
    const { value: r, lines } = await as("POST", "/zen/api-keys", body);
    assertEquals([r.status, r.body.code], [403, 119], what);
    assertStringIncludes(r.body.error, needle, what);
    const denied = events(lines, "key.manage_denied");
    assertEquals(denied.length, 1, what);
    assertEquals(denied[0]["actor.id"], `key:${managerId}`);
  }

  const { value: made, lines } = await as("POST", "/zen/api-keys", {
    name: "worker",
    scopes: ["data:read"],
  });
  assertEquals(made.status, 201);
  const child = made.body.record;
  assertEquals(child.createdBy, `manager:${managerId}`);
  assertEquals(child.allowedIps, ["203.0.113.0/24"], "its allowlist by default");
  const manager = (await e.store.get(managerId))!;
  assert(new Date(child.expiresAt) <= new Date(manager.expiresAt!), "never outlives it");
  assertEquals(child.rateLimit.requestsPerMinute, 500);
  const created = events(lines, "key.created")[0];
  assertEquals([created["actor.id"], created["key.id"]], [`key:${managerId}`, child.id]);
  assert(!lines.join("\n").includes(made.body.key), "the secret never reaches a log");
  // The child works from the allowlist.
  assertEquals((await e.keys.verify(made.body.key, IP)).valid, true);

  // It sees itself and what it made, not the operator's keys.
  const listed = (await as("GET", "/zen/api-keys")).value.body.results.map((k: { id: string }) =>
    k.id
  ).sort();
  assertEquals(listed, [managerId, child.id].sort());
  assertEquals(
    (await as("POST", `/zen/api-keys/${other.body.record.id}/revoke`, {})).value.status,
    404,
    "another's key does not exist for it",
  );
  assertEquals(
    (await as("POST", `/zen/api-keys/${managerId}/rotate`, {})).value.status,
    404,
    "it never renews itself",
  );
  const rotated = (await as("POST", `/zen/api-keys/${child.id}/rotate`, { graceHours: 0 })).value;
  assertEquals(rotated.status, 201);
  assert(new Date(rotated.body.record.expiresAt) <= new Date(manager.expiresAt!));
  assertEquals(rotated.body.record.createdBy, `manager:${managerId}`);

  // The operator revokes the manager: what it minted goes with it.
  const { value: rev } = await captured(() =>
    e.call("POST", `/zen/api-keys/${managerId}/revoke`, { ...MASTER, body: { reason: "leaked" } })
  );
  assertEquals(rev.status, 200);
  const newChild = (await e.store.get(rotated.body.record.id))!;
  assert(newChild.revokedAt, "the rotated child is revoked");
  assertEquals((await e.keys.verify(rotated.body.key, IP)).valid, false);
  assert(!(await e.store.get(other.body.record.id))!.revokedAt, "the operator's key stays");
  const after = (await captured(() => e.call("GET", "/zen/api-keys", { key: managerKey }))).value;
  assertEquals(after.status, 401, "the revoked manager no longer authenticates");
});

Deno.test("keys:manage: a customer's key can never hold it", async () => {
  const e = await engine();
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const r = await e.call("POST", "/zen/api-keys", {
    ...MASTER,
    body: {
      name: "x",
      tenantId: "acme",
      scopes: ["keys:manage"],
      allowedIps: [IP],
      expiresIn: "1d",
    },
  });
  assertEquals(r.status, 400);
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = e.traits;
  try {
    for (const scopes of [["keys:manage"], ["keys:*"], ["*"]]) {
      const err = await zenithContext.run(
        { appId: APP } as never,
        () => Zen.Keys.create("acme", { name: "x", scopes }).catch((x) => x),
      );
      assertEquals(err.code, 142, scopes.join());
    }
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

// ─── Z7: the operator ─────────────────────────────────────────────────────────

Deno.test("operator: a superadmin acts in a customer only when it asks; every request is audited and marked", async () => {
  MICRO_APPS.clear();
  ZenApps.define({ id: "crm", functions: "crm_", plans: { pro: {} } });
  const e = await engine({ superadmins: ["boss"] });
  // deno-lint-ignore no-explicit-any
  const who = (req: any) => ({ principal: req.principal, tenantId: req.tenantId ?? null });
  e.traits.cloud.define("who", who, { requireUser: true });
  e.traits.cloud.define("crm_who", who, { requireUser: true });
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  await e.traits.tenant.addMember("acme", "boss2", "admin");
  const ask = (
    fn: string,
    userId: string,
    headers: Record<string, string>,
    extra: Record<string, unknown> = {},
  ) =>
    captured(() =>
      e.call("POST", `/functions/${fn}`, {
        headers: { "Zen-Tenant-Id": "acme", ...headers },
        body: {},
        ctx: { auth: { userId, roles: [] }, ...extra },
      })
    );
  const OPT_IN = { "Zen-Act-As-Operator": "1" };

  // Without the opt-in nothing changes: not a member, refused, and nothing to audit.
  const plain = await ask("who", "boss", {});
  assertEquals([plain.value.status, plain.value.body.code], [403, 119]);
  assertEquals(events(plain.lines, "tenant.act_as_operator"), []);
  // An opt-in other than "1" is no opt-in.
  assertEquals((await ask("who", "boss", { "Zen-Act-As-Operator": "true" })).value.status, 403);

  // With it, in, marked, without a tenant role, audited with who, where and what.
  const op = await ask("who", "boss", OPT_IN);
  assertEquals(op.value.status, 200);
  const p = op.value.body.result.principal;
  assertEquals([p.kind, p.userId, p.tenantId, p.operator], ["user", "boss", "acme", true]);
  assertEquals([p.tenantRole, p.tenantRoleRaw], [undefined, undefined]);
  assertEquals(op.value.body.result.tenantId, "acme");
  const entry = events(op.lines, "tenant.act_as_operator")[0];
  assertEquals(
    [entry["event.outcome"], entry["user.id"], entry["tenant.id"], entry["function.name"]],
    ["success", "boss", "acme", "who"],
  );

  // Not a superadmin: refused like a stranger, and the attempt is audited.
  const nobody = await ask("who", "eve", OPT_IN);
  assertEquals([nobody.value.status, nobody.value.body.code], [403, 119]);
  assertEquals(events(nobody.lines, "tenant.act_as_operator")[0]["reason"], "not_superadmin");
  // A superadmin claimed by the token (identity provider), not by _Role: refused.
  const claimed = await e.call("POST", "/functions/who", {
    headers: { "Zen-Tenant-Id": "acme", ...OPT_IN },
    body: {},
    ctx: { auth: { userId: "eve", roles: ["superadmin"], groups: ["superadmin"] } },
  }).catch((x) => x);
  assertEquals(claimed.status, 403);

  // A member is a member: the opt-in changes nothing.
  const member = await ask("who", "boss2", OPT_IN);
  assertEquals(member.value.body.result.principal.tenantRole, "admin");
  assertEquals(member.value.body.result.principal.operator, undefined);

  // Licences are not bypassed: the operator sees what the customer can use.
  const noLicence = await ask("crm_who", "boss", OPT_IN);
  assertEquals([noLicence.value.status, noLicence.value.body.error], [
    403,
    "license required: crm",
  ]);
  await e.call("POST", "/licenses", {
    ...MASTER,
    body: { tenantId: "acme", app: "crm", plan: "pro" },
  });
  assertEquals((await ask("crm_who", "boss", OPT_IN)).value.status, 200);

  // Metered under its own subject (operator-metering test below), never as the customer's user.
  assertEquals(subjectOf({ principal: p }), "operator:boss");
  assertEquals(subjectOf({ principal: { kind: "user", userId: "boss2" } }), "user:boss2");

  // The customer's own paths are for the customer's credentials, never the operator's.
  for (const path of ["/t/acme/licenses", "/t/acme/keys"]) {
    const r = await captured(() =>
      e.call("GET", path, {
        headers: OPT_IN,
        ctx: { auth: { userId: "boss", roles: [] } },
      })
    );
    assertEquals(r.value.status, 403, path);
    assertEquals(events(r.lines, "tenant.act_as_operator")[0]?.["reason"], "tenant_path", path);
  }

  // A suspended customer stays closed.
  await e.traits.tenant.updateTenant("acme", { status: "suspended" });
  assertEquals((await ask("who", "boss", OPT_IN)).value.status, 403);
  MICRO_APPS.clear();
});

Deno.test("operator: never through an API key, and fails closed when roles cannot be read", async () => {
  const e = await engine({ superadmins: ["boss"] });
  e.traits.cloud.define("who", () => "in", { requireUser: true });
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const reader = await e.key(["functions:invoke"]);
  const withKey = await captured(() =>
    e.call("POST", "/functions/who", {
      key: reader,
      headers: { "Zen-Tenant-Id": "acme", "Zen-Act-As-Operator": "1" },
      body: {},
      ctx: { auth: { userId: "boss", roles: [] } },
    })
  );
  assertEquals(withKey.value.status, 403);
  e.traits.authentication.resolveUserRoles = () => Promise.reject(new Error("db down"));
  const down = await captured(() =>
    e.call("POST", "/functions/who", {
      headers: { "Zen-Tenant-Id": "acme", "Zen-Act-As-Operator": "1" },
      body: {},
      ctx: { auth: { userId: "boss", roles: [] } },
    })
  );
  assertEquals(down.value.status, 403);
  assertEquals(events(down.lines, "tenant.act_as_operator")[0]["reason"], "roles_unavailable");
});

// ─── Security review fixes ────────────────────────────────────────────────────

Deno.test("revocation is final: a revoked key within its rotation grace is refused; grace never skips expiry or IPs", async () => {
  const store = new InMemoryStore();
  const keys = new ApiKeyManager(store);
  const make = (extra: Record<string, unknown> = {}) =>
    keys.create({
      appId: APP,
      prefix: "sk",
      env: "live",
      scopes: ["data:read"],
      name: "k",
      createdBy: "test",
      allowedIps: [IP],
      expiresIn: "30d",
      ...extra,
    });
  // Rotated, then revoked during the grace: refused, and the grace is cleared.
  const a = await make();
  await keys.rotate(a.record.id, { createdBy: "test", gracePeriodMs: 3_600_000 });
  assertEquals((await keys.verify(a.plaintext, IP)).valid, true, "within grace");
  await keys.revoke(a.record.id, "test", "leaked");
  const revoked = await keys.verify(a.plaintext, IP);
  assertEquals([revoked.valid, revoked.valid ? null : revoked.reason], [false, "revoked"]);
  assertEquals((await store.get(a.record.id))!.rotationExpiresAt, undefined);

  // The old key of a rotation, within grace, still answers to its allowlist and its expiry.
  const b = await make();
  await keys.rotate(b.record.id, { createdBy: "test", gracePeriodMs: 3_600_000 });
  const far = await keys.verify(b.plaintext, "198.51.100.9");
  assertEquals([far.valid, far.valid ? null : far.reason], [false, "ip_not_allowed"]);
  await store.update(b.record.id, { expiresAt: new Date(Date.now() - 1000).toISOString() });
  const old = await keys.verify(b.plaintext, IP);
  assertEquals([old.valid, old.valid ? null : old.reason], [false, "expired"]);
});

Deno.test("keys:manage: the review's attack (mint, rotate with 720 h grace, revoke) leaves nothing usable", async () => {
  const e = await engine();
  const managerKey = await e.key(["keys:manage", "data:read"], {
    allowedIps: [IP],
    expiresIn: "2d",
  });
  const managerId = managerKey.split("_")[2];
  const as = (path: string, body: unknown) =>
    captured(() => e.call("POST", path, { key: managerKey, body }));
  const child = (await as("/zen/api-keys", { name: "c", scopes: ["data:read"] })).value.body;
  const rotated = (await as(`/zen/api-keys/${child.record.id}/rotate`, { graceHours: 720 })).value;
  assertEquals(rotated.status, 201);
  const manager = (await e.store.get(managerId))!;
  const oldChild = (await e.store.get(child.record.id))!;
  assert(
    new Date(oldChild.rotationExpiresAt!) <= new Date(manager.expiresAt!),
    "the grace never outlives the manager",
  );
  assertEquals((await as(`/zen/api-keys/${child.record.id}/revoke`, {})).value.status, 200);
  const v = await e.keys.verify(child.key, IP);
  assertEquals([v.valid, v.valid ? null : v.reason], [false, "revoked"]);
  // A revoked manager manages nothing, even inside a rotation grace someone gave it.
  await e.store.update(managerId, { rotationExpiresAt: inDays(1) });
  await e.keys.revoke(managerId, "test", "leaked");
  const after = (await captured(() => e.call("GET", "/zen/api-keys", { key: managerKey }))).value;
  assertEquals(after.status, 401);
});

Deno.test("scopes: only jobs:invoke covers sub-levels; unknown scopes are refused with 142 on every path", async () => {
  for (const bare of ["data", "users", "files", "functions", "keys"]) {
    assert(!hasScope([bare as never], `${bare}:delete` as never), bare);
  }
  assert(!hasScope(["data:read" as never], "data:read:x" as never));
  assert(hasScope(["jobs:invoke"], "jobs:invoke:nightly"));
  assertEquals(unknownScope(["data:read", "jobs:invoke:nightly", "keys:manage"]), undefined);
  assertEquals(unknownScope(["data:read", "data"]), "data");
  assertEquals(unknownScope(["jobs:invoke:a:b"]), "jobs:invoke:a:b");

  const e = await engine();
  for (const scopes of [["data"], ["data:read", "made:up"], ["jobs:invoke:"]]) {
    const r = await e.call("POST", "/zen/api-keys", { ...MASTER, body: { name: "x", scopes } });
    assertEquals([r.status, r.body.code], [400, 142], scopes.join());
  }
  await e.traits.tenant.createTenant({ tenantId: "acme", name: "Acme" });
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = e.traits;
  try {
    const err = await zenithContext.run(
      { appId: APP } as never,
      () => Zen.Keys.create("acme", { name: "x", scopes: ["data"] }).catch((x) => x),
    );
    assertEquals(err.code, 142);
  } finally {
    ZENITH_ENGINE.current = before;
  }
});

Deno.test("metadata: a manager's goes under minted; internal fields never come from a client and cannot forge a cascade", async () => {
  const e = await engine();
  const managerKey = await e.key(["keys:manage", "data:read"], {
    allowedIps: [IP],
    expiresIn: "2d",
  });
  const managerId = managerKey.split("_")[2];
  const child = (await captured(() =>
    e.call("POST", "/zen/api-keys", {
      key: managerKey,
      body: { name: "c", scopes: ["data:read"], metadata: { org: 1, rotatedFrom: "XXXXXXXX" } },
    })
  )).value.body.record;
  assertEquals(child.metadata, { minted: { org: 1 } });

  // The master's metadata stays as given, without internal fields.
  const victim = (await captured(() =>
    e.call("POST", "/zen/api-keys", {
      ...MASTER,
      body: { name: "v", scopes: ["data:read"], metadata: { org: 2, rotatedFrom: managerId } },
    })
  )).value.body.record;
  assertEquals(victim.metadata, { org: 2 });

  // A record whose metadata claims to come from the manager by rotation (older data): revoking it does not take
  // the manager's keys, because the manager's record does not point back at it.
  await e.store.update(victim.id, { metadata: { rotatedFrom: managerId } });
  await e.keys.revoke(victim.id, "test", "x");
  assert(!(await e.store.get(child.id))!.revokedAt, "no forged cascade");
});

Deno.test("keys:manage: the minted-keys cap holds when creations race", async () => {
  const e = await engine();
  const managerKey = await e.key(["keys:manage", "data:read"], {
    allowedIps: [IP],
    expiresIn: "2d",
  });
  const managerId = managerKey.split("_")[2];
  // 99 already minted, then 5 at once: at most 100 stay active.
  for (let i = 0; i < 99; i++) {
    await e.keys.create({
      appId: APP,
      prefix: "sk",
      env: "live",
      scopes: ["data:read"],
      name: `m${i}`,
      createdBy: `manager:${managerId}`,
      allowedIps: [IP],
      expiresIn: "1d",
    });
  }
  await captured(() =>
    Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        e.call("POST", "/zen/api-keys", {
          key: managerKey,
          body: { name: `r${i}`, scopes: ["data:read"] },
        })),
    )
  );
  const activeMinted = (await e.store.listByApp(APP)).filter((k) =>
    k.createdBy === `manager:${managerId}` && !k.revokedAt
  );
  assert(activeMinted.length <= 100, String(activeMinted.length));
});

Deno.test("operator metering: its own subject, never billed nor against the customer's quota, with a per-minute cap", async () => {
  const db = fakeDb();
  // deno-lint-ignore no-explicit-any
  const t = (MeteringTrait as any).create({ traits: { db } });
  t.metering.setQuotaPolicy(() => 1); // the customer may make 1 request a month and 1 a minute
  const gate = t["metering-gate"];
  const g = (principal: Record<string, unknown>) => ({
    req: new Request("http://localhost/functions/f", { method: "POST" }),
    ctx: { appId: APP, tenantId: "acme", principal },
    route: { method: "POST", path: "/functions/:functionName", access: "public" },
    functionName: "f",
  });
  const op = g({ kind: "user", userId: "boss", operator: true, tenantId: "acme" });
  let cut: Response | undefined;
  for (let i = 0; i <= OPERATOR_REQUESTS_PER_MINUTE; i++) {
    cut = await gate.before(op);
    if (i < OPERATOR_REQUESTS_PER_MINUTE) {
      assertEquals(cut, undefined, `request ${i + 1}: the customer's quota does not apply`);
      gate.after(op, { status: 200, result: "ok", durationMs: 1 });
    }
  }
  assertEquals(cut?.status, 429, "over its own per-minute cap");
  // The customer is untouched by the operator's requests.
  const customer = g({ kind: "user", userId: "u1", tenantId: "acme" });
  assertEquals(await gate.before(customer), undefined);
  const usage = await t.metering.usage(APP, new Date().toISOString().slice(0, 7), "acme");
  assertEquals(usage.totals.operator, OPERATOR_REQUESTS_PER_MINUTE);
  assertEquals(usage.totals.billable, 0);
  assertEquals(usage.bySubject["operator:boss"].ok, OPERATOR_REQUESTS_PER_MINUTE);
  const csv: string = await t.metering.csv(APP, new Date().toISOString().slice(0, 7));
  assert(csv.split("\n").some((l) => l.includes("operator:boss") && l.endsWith(",0")));
});
