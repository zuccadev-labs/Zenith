/**
 * The admin piece (ADR-023): `/admin/…` runs a fixed list of master-only routes for users holding the admin role,
 * never for API keys, other users or addresses outside `admin.allowedIps`, and every call leaves an audit line.
 */
import { assert, assertEquals } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { ADMIN_ROUTES, AdminTrait, permissionOf } from "../../src/traits/admin/admin.trait.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";

type Seen = { path: string; master: boolean; params: Record<string, string>; adminUserId?: string };

function setup(config: Record<string, unknown> = {}, pieces = { tenant: true, crud: true }) {
  const seen: Seen[] = [];
  const echo = (path: string) => (_req: Request, ctx: any) => {
    seen.push({
      path,
      master: ctx.masterKey === true,
      params: ctx.params,
      adminUserId: ctx.adminUserId,
    });
    return Promise.resolve(Response.json({ ok: true, path }));
  };
  const traits: Record<string, unknown> = {};
  if (pieces.tenant) {
    traits["tenant-routes"] = [
      { method: "GET", path: "/tenants", handler: echo("/tenants") },
      { method: "PUT", path: "/tenants/:tenantId", handler: echo("/tenants/:tenantId") },
    ];
  }
  if (pieces.crud) {
    traits["crud-routes"] = [{
      method: "GET",
      path: "/classes/:className",
      handler: (_req: Request, ctx: any) => {
        seen.push({
          path: "/classes/:className",
          master: ctx.masterKey === true,
          params: ctx.params,
        });
        return Promise.resolve(Response.json({
          results: [{
            objectId: "u1",
            username: "ana",
            sessionToken: "r:secret",
            authData: { x: 1 },
          }],
        }));
      },
    }];
  }
  const caps = (AdminTrait as any).create({ traits });
  caps.admin.configure(config);
  const router = new ZenithRouter();
  for (const r of caps["admin-routes"]) router.on(r.method, r.path, r.handler, r.access, r.scope);
  const dispatch = router.dispatch();
  const call = async (ctx: ZenithRequestContext, method: string, path: string) => {
    const res = await dispatch(new Request(`http://api.test${path}`, { method }), ctx).catch(
      (e) => {
        if (!(e instanceof ZenithError)) throw e;
        return Response.json(e.toJSON(), { status: e.httpStatus });
      },
    );
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { seen, call };
}

const admin = (extra: Partial<ZenithRequestContext> = {}): ZenithRequestContext =>
  ({
    appId: "a",
    auth: { userId: "boss", roles: ["superadmin"] },
    clientIp: "203.0.113.5",
    ...extra,
  }) as never;

Deno.test("admin: a superadmin session runs the target route with master rights", async () => {
  const { seen, call } = setup();
  const lines: string[] = [];
  const log = console.log;
  console.log = (s: string) => void lines.push(s);
  try {
    const r = await call(admin(), "PUT", "/admin/tenants/acme");
    assertEquals(r.status, 200);
    assertEquals(seen, [{
      path: "/tenants/:tenantId",
      master: true,
      params: { tenantId: "acme" },
      adminUserId: "boss",
    }]);
  } finally {
    console.log = log;
  }
  const audit = lines.map((l) => JSON.parse(l)).find((l) => l["event.dataset"] === "zenith.admin");
  assertEquals(audit["event.action"], "admin.put");
  assertEquals(audit["user.id"], "boss");
  assertEquals(audit["url.path"], "/admin/tenants/acme");
});

Deno.test("admin: anonymous, API keys, users without the role and other addresses are refused", async () => {
  const { seen, call } = setup({ allowedIps: ["203.0.113.0/24"] });
  const log = console.log;
  console.log = () => {};
  try {
    assertEquals((await call({ appId: "a" } as never, "GET", "/admin/tenants")).status, 401);
    const key = await call(
      {
        appId: "a",
        apiKey: { id: "k", scopes: ["*"] },
        auth: { userId: "boss", roles: ["superadmin"] },
      } as never,
      "GET",
      "/admin/tenants",
    );
    assert(key.status === 401 || key.status === 403, `api key: ${key.status}`);
    const plain = await call(
      admin({ auth: { userId: "u2", roles: ["staff"] } } as never),
      "GET",
      "/admin/tenants",
    );
    assertEquals([plain.status, plain.body.code], [403, 119]);
    const far = await call(admin({ clientIp: "198.51.100.1" } as never), "GET", "/admin/tenants");
    assertEquals([far.status, far.body.code], [403, 119]);
    assertEquals(seen.length, 0, "no target route ran");
  } finally {
    console.log = log;
  }
});

Deno.test("admin: admin.role adds a full-access role; users come back without credentials; a piece that is off is 404", async () => {
  const log = console.log;
  console.log = () => {};
  try {
    const { call } = setup({ role: "ops" });
    // admin.role adds a role with every permission; superadmin keeps them all, a role without permissions none.
    assertEquals((await call(admin(), "GET", "/admin/tenants")).status, 200);
    const staff = admin({ auth: { userId: "s", roles: ["staff"] } } as never);
    assertEquals((await call(staff, "GET", "/admin/tenants")).status, 403);
    const ops = admin({ auth: { userId: "o", roles: ["ops"] } } as never);
    assertEquals((await call(ops, "GET", "/admin/tenants")).status, 200);
    const users = await call(ops, "GET", "/admin/users");
    assertEquals(users.status, 200);
    assertEquals(users.body.results, [{ objectId: "u1", username: "ana" }]);
    const off = setup({}, { tenant: false, crud: true });
    assertEquals((await off.call(admin(), "GET", "/admin/tenants")).status, 404);
  } finally {
    console.log = log;
  }
});

Deno.test("admin: the list never reaches schemas, API keys, hooks, config, Cloud Code or shell", () => {
  for (const r of ADMIN_ROUTES) {
    assert(r.path.startsWith("/admin/"), r.path);
    assert(
      [
        "tenant-routes",
        "ai-routes",
        "storage-routes",
        "licenses-routes",
        "metering-routes",
        "crud-routes",
        "user-routes",
      ].includes(r.target.capability),
      r.target.capability,
    );
    // From the ai piece only the customers' own services: never a call to a model.
    if (r.target.capability === "storage-routes") {
      assertEquals(r.target.path, "/zen/files/tenants/:tenantId/bucket");
    }
    if (r.target.capability === "ai-routes") {
      assert(r.target.path.startsWith("/ai/tenants/"), r.target.path);
      assertEquals(permissionOf(r), r.method === "GET" ? "tenants:read" : "tenants:manage");
    }
    if (r.target.capability === "crud-routes") {
      assertEquals(r.method, "GET");
      assertEquals(r.target.params?.className, "_User");
    }
    // From the user routes only other people's accounts and sessions: reading with users:read, ending sessions with
    // users:manage, and the account itself with a permission of its own.
    if (r.target.capability === "user-routes") {
      assert(/^\/account\/users(\/:objectId|$)/.test(r.target.path), r.target.path);
      const change = r.target.path.includes("/sessions") ? "users:manage" : "accounts:manage";
      assertEquals(permissionOf(r), r.method === "GET" ? "users:read" : change);
    }
  }
});

Deno.test("permissions: patterns and the no-escalation rule", async () => {
  const { grants, covers, validPermissions } = await import("../../src/security/permissions.ts");
  assert(
    grants("*", "apps:publish") && grants("apps:*", "apps:publish") &&
      grants("*:read", "users:read"),
  );
  assert(!grants("apps:read", "apps:publish") && !grants("*:read", "users:manage"));
  assert(covers(["tenants:*"], ["tenants:read", "tenants:manage", "tenants:*"]));
  assert(!covers(["tenants:read"], ["tenants:*"]) && !covers(["*:read"], ["*"]));
  assert(covers(["*"], ["*", "apps:*", "*:read"]));
  assertEquals(validPermissions(["users:read", "users:read", "apps:*"]), ["users:read", "apps:*"]);
  for (const bad of [["nope:thing"], ["Users:READ"], [42]]) {
    let threw = false;
    try {
      validPermissions(bad);
    } catch {
      threw = true;
    }
    assert(threw, JSON.stringify(bad));
  }
});

Deno.test("admin RBAC: base roles, custom roles, no escalation, superadmin only by the master key", async () => {
  const { RestCrudTrait } = await import("../../src/traits/rest/crud.trait.ts");
  const { RbacTrait } = await import("../../src/traits/rbac/rbac.trait.ts");
  const { queryDb, cloudStub, schemaOf } = await import("./_query_db.ts");
  const db = queryDb({
    _User: [
      { objectId: "u7", username: "dev7", email: "dev7@example.test", sessionToken: "x" },
      { objectId: "s1", username: "sup", email: "sup@example.test" },
    ],
  });
  const crudCaps = (RestCrudTrait as any).create({
    traits: { db, schema: schemaOf({}), cloud: cloudStub() },
  });
  const traits: Record<string, any> = { db, "crud-routes": crudCaps["crud-routes"] };
  traits.permissions = (RbacTrait as any).create({ traits }).permissions;
  await traits.permissions.seed();
  const caps = (AdminTrait as any).create({ traits });
  caps.admin.configure({});
  const router = new ZenithRouter();
  for (const r of caps["admin-routes"]) router.on(r.method, r.path, r.handler, r.access, r.scope);
  const dispatch = router.dispatch();
  const call = async (ctx: any, method: string, path: string, body?: unknown) => {
    const res = await dispatch(
      new Request(`http://api.test${path}`, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      ctx,
    ).catch((e) =>
      Response.json((e as ZenithError).toJSON(), { status: (e as ZenithError).httpStatus })
    );
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const as = (...roles: string[]) => admin({ auth: { userId: "x", roles } } as never);
  const log = console.log;
  console.log = () => {};
  try {
    // /admin/me: any signed-in user learns their own effective permissions; API keys and anonymous calls do not.
    const me = await call(
      admin({ auth: { userId: "u7", roles: ["billing"] } } as never),
      "GET",
      "/admin/me",
    );
    assertEquals([me.status, me.body.username, me.body.roles], [200, "dev7", ["billing"]]);
    assertEquals(me.body.permissions.sort(), [
      "licenses:*",
      "payments:refund",
      "tenants:read",
      "usage:read",
    ]);
    assertEquals((await call(as("superadmin"), "GET", "/admin/me")).body.permissions, ["*"]);
    assertEquals((await call({ appId: "a" } as never, "GET", "/admin/me")).status, 401);
    // The six base roles exist, with the catalogue of permissions for the dashboard.
    const listed = await call(as("superadmin"), "GET", "/admin/roles");
    assertEquals(
      listed.body.roles.map((r: any) => r.name),
      ["admin", "billing", "developer", "superadmin", "support", "viewer"],
    );
    assert(listed.body.permissions.some((p: any) => p.name === "roles:manage"));
    // viewer reads everything, changes nothing.
    assertEquals((await call(as("viewer"), "GET", "/admin/roles")).status, 200);
    assertEquals(
      (await call(as("viewer"), "POST", "/admin/roles", { name: "x1", permissions: [] })).status,
      403,
    );
    // An admin grants developer; support cannot manage roles at all.
    assertEquals(
      (await call(as("admin"), "POST", "/admin/roles/developer/users", { userId: "u7" })).status,
      201,
    );
    assertEquals(
      (await call(as("support"), "POST", "/admin/roles/developer/users", { userId: "s1" })).status,
      403,
    );
    // Custom roles: only with permissions the creator holds.
    const created = await call(as("admin"), "POST", "/admin/roles", {
      name: "soporte-n2",
      description: "Soporte de segundo nivel",
      permissions: ["tenants:read", "users:read", "licenses:read"],
    });
    assertEquals([created.status, created.body.permissions.length, created.body.base], [
      201,
      3,
      false,
    ]);
    const escalate = await call(as("billing"), "POST", "/admin/roles", {
      name: "x2",
      permissions: ["users:manage"],
    });
    assertEquals([escalate.status, escalate.body.code], [403, 119]);
    assertEquals(
      (await call(as("admin"), "POST", "/admin/roles", { name: "x3", permissions: ["*"] })).status,
      403,
    );
    assertEquals(
      (await call(as("admin"), "POST", "/admin/roles", { name: "x4", permissions: ["made:up"] }))
        .status,
      400,
    );
    // superadmin is never created, edited or handed out from the network.
    for (
      const [m, path, body] of [
        ["POST", "/admin/roles/superadmin/users", { userId: "u7" }],
        ["PUT", "/admin/roles/superadmin", { permissions: [] }],
        ["POST", "/admin/roles", { name: "superadmin", permissions: [] }],
      ] as const
    ) {
      assertEquals((await call(as("superadmin"), m, path, body)).status, 403, `${m} ${path}`);
    }
    // Editing and deleting: custom roles yes, base roles cannot be deleted.
    const edited = await call(as("admin"), "PUT", "/admin/roles/soporte-n2", {
      permissions: ["tenants:read"],
    });
    assertEquals(edited.body.permissions, ["tenants:read"]);
    assertEquals((await call(as("admin"), "DELETE", "/admin/roles/developer")).status, 400);
    assertEquals((await call(as("admin"), "DELETE", "/admin/roles/soporte-n2")).status, 200);
    // Permissions decide the other routes too: billing reads usage, not users.
    assertEquals((await call(as("billing"), "GET", "/admin/users")).status, 403);
    assertEquals(
      (await call(as("admin"), "DELETE", "/admin/roles/developer/users/u7")).status,
      200,
    );
    const dev = (await call(as("admin"), "GET", "/admin/roles")).body.roles.find((r: any) =>
      r.name === "developer"
    );
    assertEquals(dev.users, []);
  } finally {
    console.log = log;
  }
});
