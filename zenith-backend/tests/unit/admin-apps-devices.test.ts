/**
 * The admin piece over the apps catalogue and the computers: `/admin/apps…` and `/admin/devices…` need their
 * permission, run the apps and devices pieces' own functions with the caller as the user, and answer 404 when the
 * piece is off.
 */
import { assert, assertEquals } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { AdminTrait } from "../../src/traits/admin/admin.trait.ts";
import { AppsTrait } from "../../src/traits/apps/apps.trait.ts";
import { DevicesTrait } from "../../src/traits/apps/devices.trait.ts";
import { RbacTrait } from "../../src/traits/rbac/rbac.trait.ts";
import { fakeDb } from "./_fake_db.ts";

const SHA = "b".repeat(64);

async function setup(pieces = { apps: true, devices: true }) {
  const db = fakeDb();
  const fns = new Map<string, (req: any) => unknown>();
  const cloud = {
    define: (n: string, fn: any) => void fns.set(n, fn),
    run: async (n: string, params: Record<string, unknown>, c: Record<string, any> = {}) => {
      const f = fns.get(n);
      if (!f) throw new Error(`Invalid function: "${n}"`);
      return await f({ params: { ...params }, user: c.user, master: c.master === true });
    },
  };
  const roles: Record<string, string[]> = {};
  const authentication = { resolveUserRoles: (id: string) => Promise.resolve(roles[id] ?? []) };
  const members: Record<string, string[]> = { acme: ["ana"] };
  const traits: Record<string, any> = {
    db,
    cloud,
    authentication,
    tenantManager: {
      listMembers: (t: string) => Promise.resolve((members[t] ?? []).map((userId) => ({ userId }))),
    },
  };
  traits.permissions = (RbacTrait as any).create({ traits }).permissions;
  await traits.permissions.seed();
  if (pieces.apps) traits["apps-catalog"] = (AppsTrait as any).create({ traits })["apps-catalog"];
  if (pieces.devices) traits.devices = (DevicesTrait as any).create({ traits }).devices;
  await db.create("_User", { objectId: "ana", username: "ana", email: "ana@example.test" });
  const caps = (AdminTrait as any).create({ traits });
  caps.admin.configure({});
  const router = new ZenithRouter();
  for (const r of caps["admin-routes"]) router.on(r.method, r.path, r.handler, r.access, r.scope);
  const dispatch = router.dispatch();
  const call = async (role: string, method: string, path: string, body?: unknown) => {
    const ctx = {
      appId: "a",
      auth: { userId: `u-${role}`, roles: [role] },
      clientIp: "203.0.113.5",
    };
    const res = await dispatch(
      new Request(`http://api.test${path}`, {
        method,
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      ctx as never,
    ).catch((e) => {
      if (!(e instanceof ZenithError)) throw e;
      return Response.json(e.toJSON(), { status: e.httpStatus });
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  // A user's own computer, registered through the devices piece.
  const fn = (name: string, params: Record<string, unknown>, uid = "ana") =>
    fns.get(name)!({ params, user: { objectId: uid } }) as Promise<any>;
  return { call, fn };
}

const quiet = async (f: () => Promise<void>) => {
  const log = console.log;
  console.log = () => {};
  try {
    await f();
  } finally {
    console.log = log;
  }
};

Deno.test("admin apps: developer creates and publishes, viewer and support read or are refused", () =>
  quiet(async () => {
    const { call } = await setup();
    const app = { appId: "engines/engine-x", name: "X", kind: "engine" };
    assertEquals((await call("viewer", "POST", "/admin/apps", app)).status, 403);
    assertEquals((await call("support", "GET", "/admin/apps")).status, 403);
    const created = await call("developer", "POST", "/admin/apps", app);
    assertEquals([created.status, created.body.app.appId, created.body.app.createdBy], [
      201,
      "engines/engine-x",
      "u-developer",
    ]);
    const rel = await call("developer", "POST", "/admin/apps/releases", {
      appId: "engines/engine-x",
      version: "1.0.0",
      platform: "linux-x86_64",
      artifactUrl: "registry.zucca.dev/engines/engine-x:1.0.0",
      sha256: SHA,
      notes: "First.",
    });
    assertEquals([rel.status, rel.body.release.status], [201, "draft"]);
    const id = rel.body.release.releaseId;
    const pub = await call("developer", "PUT", `/admin/apps/releases/${id}`, {
      rolloutPercent: 50,
    });
    assertEquals([pub.body.release.status, pub.body.release.rolloutPercent], ["published", 50]);
    const list = await call("viewer", "GET", "/admin/apps?releases=5");
    assertEquals(list.status, 200);
    assertEquals(list.body.total, 1);
    assertEquals(list.body.results[0].releasesTotal, 1);
    assertEquals(list.body.results[0].releases[0].notes, "First.");
    const yank = await call("developer", "DELETE", `/admin/apps/releases/${id}?reason=broken`);
    assertEquals(yank.body.release.yanked, true);
    assertEquals((await call("viewer", "DELETE", `/admin/apps/releases/${id}`)).status, 403);
    const upd = await call("developer", "PUT", "/admin/apps", {
      appId: "engines/engine-x",
      description: "Voz",
    });
    assertEquals(upd.body.app.description, "Voz");
  }));

Deno.test("admin devices: support lists by tenant and app and sends an update; developer cannot", () =>
  quiet(async () => {
    const { call, fn } = await setup();
    await call("developer", "POST", "/admin/apps", { appId: "app", name: "App", kind: "desktop" });
    await call("developer", "POST", "/admin/apps/releases", {
      appId: "app",
      version: "2.0.0",
      platform: "any",
      artifactUrl: "https://example.test/app-2.0.0.tar.gz",
      sha256: SHA,
      publish: true,
    });
    const { device } = await fn("registerDevice", {
      deviceId: "pc-0001",
      name: "PC",
      platform: "linux",
      arch: "x86_64",
      apps: [{ appId: "app", version: "1.0.0" }],
    });
    await fn("registerDevice", {
      deviceId: "pc-0002",
      name: "Other",
      platform: "linux",
      arch: "x86_64",
    }, "bob");
    assertEquals((await call("developer", "GET", "/admin/devices")).status, 403);
    const all = await call("support", "GET", "/admin/devices");
    assertEquals(all.body.total, 2);
    const acme = await call("support", "GET", "/admin/devices?tenantId=acme&appId=app");
    assertEquals(acme.body.total, 1);
    const row = acme.body.results[0];
    assertEquals([row.objectId, row.installedVersion, row.channel, row.owner.username], [
      device.objectId,
      "1.0.0",
      "stable",
      "ana",
    ]);
    assertEquals(
      (await call("viewer", "GET", "/admin/devices?pageSize=1&page=2")).body.results.length,
      1,
    );
    assertEquals(
      (await call("viewer", "POST", `/admin/devices/${device.objectId}/update`, { appId: "app" }))
        .status,
      403,
    );
    const order = await call("support", "POST", `/admin/devices/${device.objectId}/update`, {
      appId: "app",
      allDevices: true,
      note: "Hotfix",
    });
    assertEquals(order.status, 201);
    assertEquals([order.body.targeted, order.body.commands[0].note], [1, "Hotfix"]);
    assert(order.body.batchId);
    assertEquals(
      (await call("support", "POST", "/admin/devices/nope/update", { appId: "app" })).status,
      404,
    );
  }));

Deno.test("admin apps/devices: a piece that is off answers 404", () =>
  quiet(async () => {
    const { call } = await setup({ apps: false, devices: false });
    assertEquals((await call("superadmin", "GET", "/admin/apps")).status, 404);
    assertEquals((await call("superadmin", "GET", "/admin/devices")).status, 404);
  }));
