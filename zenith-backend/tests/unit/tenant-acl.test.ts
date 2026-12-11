/**
 * ACL and CLP entries `tenant:<id>` (security/tenant-acl.ts, crud.guard.ts): who holds one, what it grants, and every
 * caller that must not hold it (anonymous, another customer, the operator, a member that chose no customer).
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  aclAllows,
  aclReadQuery,
  callerPrincipals,
  clpAllows,
  normalizeAcl,
} from "../../src/traits/rest/crud.guard.ts";
import { callerOf } from "../../src/traits/rest/crud.trait.ts";
import { tenantMemberOf } from "../../src/security/tenant-acl.ts";
import { ZenithError } from "../../src/core/errors.ts";

const member = (tenantId: string, extra: Record<string, unknown> = {}) => ({
  kind: "user" as const,
  userId: "u1",
  roles: [],
  tenantId,
  tenantRole: "member",
  tenantRoleRaw: "member",
  ...extra,
});

Deno.test("tenant ACL: normalizeAcl accepts tenant:<id> and refuses malformed ones", () => {
  assertEquals(normalizeAcl({ "tenant:acme": { read: true, write: false } }), {
    "tenant:acme": { r: true },
  });
  for (const bad of ["tenant:", "tenant:../x", "tenant:a b", `tenant:${"x".repeat(65)}`]) {
    assertThrows(() => normalizeAcl({ [bad]: { read: true } }), ZenithError, "Invalid ACL entry");
  }
});

Deno.test("tenant ACL: tenantMemberOf — a gate-checked member or the customer's key, never anyone else", () => {
  assertEquals(tenantMemberOf("acme", member("acme")), "acme");
  assertEquals(tenantMemberOf("acme", member("globex")), undefined, "another customer");
  assertEquals(
    tenantMemberOf("acme", member("acme", { tenantRole: undefined, tenantRoleRaw: undefined })),
    undefined,
    "no membership found by the gate",
  );
  assertEquals(
    tenantMemberOf("acme", member("acme", { operator: true })),
    undefined,
    "the operator acting in a customer is not a member",
  );
  const key = { kind: "apiKey" as const, keyId: "k", scopes: [], metadata: {} };
  assertEquals(tenantMemberOf("acme", { ...key, tenantId: "acme" }), "acme");
  assertEquals(tenantMemberOf("acme", { ...key, tenantId: "globex" }), undefined);
  assertEquals(tenantMemberOf("acme", key), undefined, "a key of no customer");
  assertEquals(tenantMemberOf("acme", { kind: "master" }), undefined);
  assertEquals(tenantMemberOf(undefined, member("acme")), undefined, "no customer chosen");
  assertEquals(tenantMemberOf("../x", member("../x")), undefined, "a malformed id");
});

Deno.test("tenant ACL: callerOf gives tenant:<id> to members and the customer's keys, never to the anonymous", () => {
  const userCtx = {
    user: { objectId: "u1", roles: [] },
    tenantId: "acme",
    principal: member("acme"),
  };
  assertEquals(callerOf(userCtx).tenantId, "acme");
  assert(callerPrincipals(callerOf(userCtx)).includes("tenant:acme"));
  const keyCtx = {
    apiKey: { id: "k", scopes: ["data:read"], tenantId: "acme" },
    tenantId: "acme",
    principal: { kind: "apiKey", keyId: "k", scopes: [], metadata: {}, tenantId: "acme" },
  };
  assertEquals(callerPrincipals(callerOf(keyCtx)), ["*", "tenant:acme"]);
  // An anonymous request never holds one, whatever its context says.
  assertEquals(callerOf({ tenantId: "acme", principal: member("acme") }).tenantId, undefined);
  assertEquals(callerPrincipals({ master: false, user: null, anonymous: true, tenantId: "acme" }), [
    "*",
  ]);
});

Deno.test("tenant ACL: aclAllows and the read query follow tenant:<id>", () => {
  const acl = { "tenant:acme": { r: true } };
  const inAcme = { master: false, user: { objectId: "u1", roles: [] }, tenantId: "acme" };
  const inGlobex = { ...inAcme, tenantId: "globex" };
  const noTenant = { master: false, user: { objectId: "u1", roles: [] } };
  assert(aclAllows(acl, "r", inAcme));
  assert(!aclAllows(acl, "w", inAcme), "read only");
  assert(!aclAllows(acl, "r", inGlobex));
  assert(!aclAllows(acl, "r", noTenant));
  assert(!aclAllows(acl, "r", { master: false, user: null, anonymous: true, tenantId: "acme" }));
  assert(
    aclAllows(acl, "r", { master: false, user: null, tenantId: "acme" }),
    "the customer's key",
  );
  assert(aclReadQuery(inAcme).some((q) => q["ACL.tenant:acme.r"] === true));
  assert(!aclReadQuery(inGlobex).some((q) => "ACL.tenant:acme.r" in q));
});

Deno.test("tenant ACL: CLP entries tenant:<id> grant that customer's members and keys", () => {
  const clp = { find: { "tenant:acme": true }, create: { "tenant:acme": true } };
  const keyAcme = { master: false, user: null, tenantId: "acme" };
  const userAcme = { master: false, user: { objectId: "u1", roles: [] }, tenantId: "acme" };
  assert(clpAllows(clp, "find", keyAcme));
  assert(clpAllows(clp, "create", userAcme));
  assert(!clpAllows(clp, "find", { ...keyAcme, tenantId: "globex" }));
  assert(!clpAllows(clp, "find", { master: false, user: null }), "a key of no customer");
  assert(
    !clpAllows(clp, "find", { master: false, user: null, anonymous: true, tenantId: "acme" }),
    "the anonymous never",
  );
  assert(
    !clpAllows(clp, "create", { master: false, user: null, anonymous: true }),
    "nor writes as anonymous",
  );
  // requiresAuthentication still needs a user, not a key.
  assert(!clpAllows({ find: { requiresAuthentication: true } }, "find", keyAcme));
});

Deno.test("stampTenant: a tenant-scoped write takes the request's customer and never names another", async () => {
  const { stampTenant } = await import("../../src/security/tenant-acl.ts");
  const d1: Record<string, unknown> = { title: "x" };
  stampTenant(d1, { create: true, requestTenant: "acme", master: false });
  assertEquals(d1.tenantId, "acme");
  const code = (fn: () => void) => {
    try {
      fn();
      return 0;
    } catch (e) {
      return (e as ZenithError).code;
    }
  };
  assertEquals(
    code(() =>
      stampTenant({ tenantId: "globex" }, { create: true, requestTenant: "acme", master: false })
    ),
    119,
  );
  assertEquals(code(() => stampTenant({ tenantId: "acme" }, { create: true, master: false })), 119);
  assertEquals(
    code(() =>
      stampTenant({ tenantId: { __op: "Delete" } }, {
        create: false,
        requestTenant: "acme",
        master: false,
      })
    ),
    119,
  );
  const upd: Record<string, unknown> = { title: "y" };
  stampTenant(upd, { create: false, requestTenant: "acme", master: false });
  assertEquals(upd.tenantId, undefined, "an update without tenantId leaves it as it is");
  const m: Record<string, unknown> = { tenantId: "globex" };
  stampTenant(m, { create: true, requestTenant: "acme", master: true });
  assertEquals(m.tenantId, "globex", "the master key writes any customer");
});

Deno.test("normalizeCloudAcl: Zen.DB reads an ACL as Parse does; only what Parse refuses is 123", async () => {
  const { normalizeCloudAcl } = await import("../../src/traits/rest/crud.guard.ts");
  assertEquals(
    normalizeCloudAcl({
      "role:Content Editors": { read: true },
      "legacy@id": { write: true },
      ana: { r: true, w: true },
      "*": { read: "yes" },
      skip: null,
    }),
    { "role:Content Editors": { r: true }, "legacy@id": { w: true }, ana: { r: true, w: true } },
  );
  for (
    const bad of ["x", [], { "*unresolved": { read: true } }, { "a.b": { read: true } }, { $x: {} }]
  ) {
    assertThrows(() => normalizeCloudAcl(bad), ZenithError, undefined, JSON.stringify(bad));
  }
});
