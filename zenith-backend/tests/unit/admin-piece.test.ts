/**
 * The admin piece (ADR-023): `/admin/…` runs a fixed list of master-only routes for users holding the admin role,
 * never for API keys, other users or addresses outside `admin.allowedIps`, and every call leaves an audit line.
 */
import { assert, assertEquals } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { ADMIN_ROUTES, AdminTrait } from "../../src/traits/admin/admin.trait.ts";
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

Deno.test("admin: the role is configurable; users come back without credentials; a piece that is off is 404", async () => {
  const log = console.log;
  console.log = () => {};
  try {
    const { call } = setup({ role: "ops" });
    assertEquals((await call(admin(), "GET", "/admin/tenants")).status, 403);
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
      ["tenant-routes", "licenses-routes", "metering-routes", "crud-routes"].includes(
        r.target.capability,
      ),
      r.target.capability,
    );
    if (r.target.capability === "crud-routes") {
      assertEquals(r.method, "GET");
      assertEquals(r.target.params?.className, "_User");
    }
  }
});

Deno.test("admin roles: a superadmin grants and takes away developer, never superadmin; members are listed", async () => {
  const { RestCrudTrait } = await import("../../src/traits/rest/crud.trait.ts");
  const { queryDb, cloudStub, schemaOf } = await import("./_query_db.ts");
  const db = queryDb({
    _User: [{ objectId: "u7", username: "dev7", email: "dev7@example.test", sessionToken: "x" }],
  });
  const crudCaps = (RestCrudTrait as any).create({
    traits: { db, schema: schemaOf({}), cloud: cloudStub() },
  });
  const caps = (AdminTrait as any).create({ traits: { "crud-routes": crudCaps["crud-routes"] } });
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
  const log = console.log;
  console.log = () => {};
  try {
    assertEquals(
      (await call(admin(), "POST", "/admin/roles/developer/users", { userId: "u7" })).status,
      201,
    );
    const listed = await call(admin(), "GET", "/admin/roles");
    assertEquals(listed.body.results, [{
      name: "developer",
      users: [{ objectId: "u7", username: "dev7", email: "dev7@example.test" }],
    }]);
    const escalate = await call(admin(), "POST", "/admin/roles/superadmin/users", { userId: "u7" });
    assertEquals([escalate.status, escalate.body.code], [403, 119]);
    assertEquals(
      (await call(admin(), "POST", "/admin/roles/developer/users", { userId: "nadie" })).status,
      404,
    );
    const plain = admin({ auth: { userId: "u2", roles: ["developer"] } } as never);
    assertEquals(
      (await call(plain, "POST", "/admin/roles/developer/users", { userId: "u2" })).status,
      403,
    );
    assertEquals((await call(admin(), "DELETE", "/admin/roles/developer/users/u7")).status, 200);
    assertEquals((await call(admin(), "GET", "/admin/roles")).body.results[0].users, []);
  } finally {
    console.log = log;
  }
});
