/**
 * The apps catalogue and the devices registry: publishing rules, channels and rollout, computers with their own
 * token, and update orders from request to report.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { AppsTrait } from "../../src/traits/apps/apps.trait.ts";
import { DevicesTrait, MAX_DEVICES_PER_USER } from "../../src/traits/apps/devices.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { RbacTrait } from "../../src/traits/rbac/rbac.trait.ts";
import { fakeDb } from "./_fake_db.ts";

const SHA = "a".repeat(64);

async function setup() {
  const db = fakeDb();
  const fns = new Map<string, (req: any) => unknown>();
  const cloud = { define: (n: string, fn: any) => void fns.set(n, fn) };
  const roles: Record<string, string[]> = {
    boss: ["superadmin"],
    dev: ["developer"],
    tess: ["beta-tester"],
  };
  const authentication = { resolveUserRoles: (id: string) => Promise.resolve(roles[id] ?? []) };
  const traits: Record<string, any> = { db, cloud, authentication };
  traits["permissions"] = (RbacTrait as any).create({ traits })["permissions"];
  await traits["permissions"].seed(); // the six base roles: developer publishes, superadmin does everything
  traits["apps-catalog"] = (AppsTrait as any).create({ traits })["apps-catalog"];
  traits["devices"] = (DevicesTrait as any).create({ traits })["devices"];
  const as = (uid: string | null) => (name: string, params: Record<string, unknown> = {}) =>
    (async () =>
      await fns.get(name)!({ params, user: uid ? { objectId: uid } : undefined }))() as Promise<
        any
      >;
  return { db, as };
}

const code = async (p: Promise<unknown>) => (await assertRejects(() => p, ZenithError)).code;

Deno.test("apps: only publishers create apps and releases; references and versions are validated", async () => {
  const { as } = await setup();
  const ana = as("ana"), dev = as("dev");
  assertEquals(
    await code(ana("createApp", { appId: "engines/engine-x", name: "X", kind: "engine" })),
    119,
  );
  await dev("createApp", { appId: "engines/engine-x", name: "X", kind: "engine", tags: ["voz"] });
  assertEquals(
    await code(dev("createApp", { appId: "engines/engine-x", name: "X", kind: "engine" })),
    137,
  );
  assertEquals(await code(dev("createApp", { appId: "Bad/ID", name: "X", kind: "engine" })), 142);
  const rel = (extra: Record<string, unknown>) =>
    dev("createAppRelease", {
      appId: "engines/engine-x",
      version: "1.0.0",
      platform: "linux-x86_64",
      channel: "stable",
      artifactUrl: "registry.zucca.dev/engines/engine-x:1.0.0",
      sha256: SHA,
      publish: true,
      ...extra,
    });
  assertEquals(await code(rel({ artifactUrl: "http://insecure/x" })), 142);
  assertEquals(await code(rel({ sha256: "zz" })), 142);
  const ok = await rel({});
  assertEquals([ok.success, ok.release.artifactKind, ok.release.status], [
    true,
    "oci",
    "published",
  ]);
  assertEquals(await code(rel({})), 137);
  assertEquals((await ana("listApps", { q: "VOZ" })).total, 1);
  assertEquals((await ana("listApps", { kind: "cli" })).total, 0);
  assertEquals(await code(ana("getApp", { appId: "engines/nope" })), 101);
});

Deno.test("apps: stable sees stable, beta sees both; rollout needs a computer's bucket; minVersion is mandatory", async () => {
  const { as } = await setup();
  const dev = as("dev"), ana = as("ana");
  await dev("createApp", { appId: "app", name: "App", kind: "desktop" });
  const make = (version: string, channel: string, extra: Record<string, unknown> = {}) =>
    dev("createAppRelease", {
      appId: "app",
      version,
      platform: "any",
      channel,
      artifactUrl: `https://dl.example.test/app-${version}`,
      sha256: SHA,
      publish: true,
      ...extra,
    });
  await make("1.0.0", "stable");
  await make("1.1.0-beta.1", "beta");
  await make("1.2.0", "stable", { rolloutPercent: 0, minVersion: "1.0.0" });
  const stable = await ana("getLatestRelease", { appId: "app", currentVersion: "0.9.0" });
  assertEquals([stable.release.version, stable.updateAvailable], ["1.0.0", true]);
  // beta only for holders of apps.betaRole (beta-tester by default); anyone else falls back to stable.
  const tess = await as("tess")("getLatestRelease", { appId: "app", channel: "beta" });
  assertEquals([tess.release.version, tess.channel], ["1.1.0-beta.1", "beta"]);
  const notBeta = await ana("getLatestRelease", { appId: "app", channel: "beta" });
  assertEquals([notBeta.release.version, notBeta.channel], ["1.0.0", "stable"]);
  const app = await ana("getApp", { appId: "app" });
  assertEquals(Object.keys(app.latest).sort(), ["beta:any", "stable:any"]);
  assertEquals(await code(as(null)("getLatestRelease", { appId: "app" })), 209);
});

Deno.test("devices: a computer gets a token once; it alone runs heartbeats; revocation ends it", async () => {
  const { as, db } = await setup();
  const ana = as("ana");
  const reg = await ana("registerDevice", {
    deviceId: "dev_1",
    name: "pc",
    platform: "linux",
    arch: "x86_64",
  });
  assert(reg.deviceToken.startsWith("dvt_"));
  const stored = (await db.find("_Device", {}))[0];
  assert(
    stored.tokenHash && !JSON.stringify(stored).includes(reg.deviceToken),
    "only the hash is kept",
  );
  const hb = await as(null)("deviceHeartbeat", {
    deviceToken: reg.deviceToken,
    apps: [{ appId: "app", version: "1.0.0" }],
    status: "idle",
  });
  assertEquals([hb.device.online, hb.device.apps.length, hb.commands], [true, 1, []]);
  assertEquals(await code(as(null)("deviceHeartbeat", { deviceToken: "dvt_nope" })), 209);
  // Registering the same deviceId again rotates the token.
  const again = await ana("registerDevice", {
    deviceId: "dev_1",
    name: "pc",
    platform: "linux",
    arch: "x86_64",
  });
  assertEquals(await code(as(null)("deviceHeartbeat", { deviceToken: reg.deviceToken })), 209);
  assertEquals(
    await code(as("eve")("revokeDevice", { deviceObjectId: again.device.objectId })),
    101,
  );
  await ana("revokeDevice", { deviceObjectId: again.device.objectId });
  assertEquals(await code(as(null)("deviceHeartbeat", { deviceToken: again.deviceToken })), 209);
  // engine-hub asks this to know whether a computer is still trusted: the token is judged before the app.
  assertEquals(
    await code(
      as(null)("getLatestRelease", { deviceToken: again.deviceToken, appId: "no-such-app" }),
    ),
    209,
  );
  assertEquals((await ana("listMyDevices", {})).total, 0);
  // Only the token the revocation ended says so: not a replaced one, nor one that never existed.
  const reason = (deviceToken: string, fn = "getLatestRelease") =>
    as(null)(fn, { deviceToken, appId: "no-such-app" }).then(
      () => "accepted",
      (e: { extra?: { reason?: string }; message: string }) => {
        const marked = e.message === "device_revoked: Invalid device token.";
        assertEquals([marked, e.message.endsWith("Invalid device token.")], [!!e.extra, true]);
        return e.extra?.reason ?? "none";
      },
    );
  await ana("revokeDevice", { deviceObjectId: again.device.objectId }); // twice changes nothing
  assertEquals(await reason(again.deviceToken), "device_revoked");
  assertEquals(await reason(again.deviceToken, "deviceHeartbeat"), "device_revoked");
  assertEquals(await reason(reg.deviceToken), "none");
  assertEquals(await reason("dvt_nope"), "none");
  const back = await ana("registerDevice", {
    deviceId: "dev_1",
    name: "pc",
    platform: "linux",
    arch: "x86_64",
  });
  assertEquals(await reason(again.deviceToken), "none");
  assertEquals("revokedTokenHash" in back.device, false);
});

Deno.test("devices: an order is requested, superseded, delivered with its release, reported, and listed per owner", async () => {
  const { as } = await setup();
  const dev = as("dev"), ana = as("ana"), boss = as("boss");
  await dev("createApp", { appId: "engine-x", name: "X", kind: "engine" });
  await dev("createAppRelease", {
    appId: "engine-x",
    version: "2.0.0",
    platform: "linux-x86_64",
    channel: "stable",
    artifactUrl: "registry.zucca.dev/engines/engine-x:2.0.0",
    sha256: SHA,
    publish: true,
    rolloutPercent: 0, // an explicit order ignores the rollout
  });
  const pc = await ana("registerDevice", {
    deviceId: "dev_1",
    name: "pc",
    platform: "linux",
    arch: "x86_64",
    apps: [{ appId: "engine-x", version: "1.0.0" }],
  });
  await ana("registerDevice", {
    deviceId: "dev_2",
    name: "other",
    platform: "linux",
    arch: "x86_64",
  });
  const first = await ana("requestAppUpdate", { appId: "engine-x" });
  assertEquals([first.targeted, first.superseded], [1, 0]);
  const second = await ana("requestAppUpdate", { appId: "engine-x", note: "again" });
  assertEquals(second.superseded, 1);
  assertEquals(
    await code(as("eve")("requestAppUpdate", { appId: "engine-x", userId: "ana" })),
    119,
  );

  const hb = await as(null)("deviceHeartbeat", { deviceToken: pc.deviceToken });
  assertEquals(hb.commands.length, 1);
  const cmd = hb.commands[0];
  assertEquals([cmd.status, cmd.release.version, cmd.release.artifactKind, cmd.note], [
    "delivered",
    "2.0.0",
    "oci",
    "again",
  ]);

  const done = await as(null)("reportUpdateCommand", {
    deviceToken: pc.deviceToken,
    commandId: cmd.commandId,
    status: "succeeded",
    installedVersion: "2.0.0",
  });
  assertEquals([done.command.status, done.command.progress, done.command.deviceName], [
    "succeeded",
    100,
    "pc",
  ]);
  assert(done.command.finishedAt);
  assertEquals(
    await code(
      as(null)("reportUpdateCommand", {
        deviceToken: pc.deviceToken,
        commandId: cmd.commandId,
        status: "running",
      }),
    ),
    142,
  );
  const me = await ana("listMyDevices", {});
  assertEquals(me.results.find((d: any) => d.deviceId === "dev_1").apps[0].version, "2.0.0");

  assertEquals((await ana("listUpdateCommands", {})).total, 2);
  assertEquals((await ana("listUpdateCommands", { status: ["cancelled"] })).total, 1);
  assertEquals((await as("eve")("listUpdateCommands", {})).total, 0);
  assertEquals((await boss("listUpdateCommands", {})).total, 2);
});

Deno.test("devices: a yanked release fails at delivery; an unstarted order can be cancelled; getLatestRelease by token", async () => {
  const { as } = await setup();
  const dev = as("dev"), ana = as("ana");
  await dev("createApp", { appId: "app", name: "App", kind: "desktop" });
  const r = await dev("createAppRelease", {
    appId: "app",
    version: "1.0.0",
    platform: "any",
    channel: "stable",
    artifactUrl: "https://dl.example.test/app",
    sha256: SHA,
    publish: true,
  });
  const pc = await ana("registerDevice", {
    deviceId: "dev_9",
    name: "pc",
    platform: "darwin",
    arch: "aarch64",
    apps: [{ appId: "app", version: "0.9.0" }],
  });
  const latest = await as(null)("getLatestRelease", {
    deviceToken: pc.deviceToken,
    appId: "app",
    currentVersion: "0.9.0",
  });
  assertEquals([latest.release.version, latest.updateAvailable], ["1.0.0", true]);

  const pinned = await ana("requestAppUpdate", { appId: "app", releaseId: r.release.releaseId });
  await dev("yankAppRelease", { releaseId: r.release.releaseId, reason: "broken" });
  assertEquals((await as(null)("deviceHeartbeat", { deviceToken: pc.deviceToken })).commands, []);
  const failed = (await ana("listUpdateCommands", { batchId: pinned.batchId })).results[0];
  assertEquals([failed.status, failed.error], ["failed", "The release was yanked."]);

  const open = await ana("requestAppUpdate", { appId: "app" });
  const cancelled = await ana("cancelUpdateCommand", { commandId: open.commands[0].objectId });
  assertEquals(cancelled.command.status, "cancelled");
  assertEquals(
    await code(ana("cancelUpdateCommand", { commandId: open.commands[0].objectId })),
    142,
  );
});

Deno.test("apps: the audit trail names who created, published, changed and yanked, and only publishers read it", async () => {
  const { as } = await setup();
  const dev = as("dev"), boss = as("boss"), ana = as("ana");
  await dev("createApp", { appId: "engines/engine-a", name: "A", kind: "engine" });
  const { release } = await dev("createAppRelease", {
    appId: "engines/engine-a",
    version: "1.0.0",
    platform: "any",
    artifactUrl: "registry.zucca.dev/engines/engine-a:1.0.0",
    sha256: SHA,
  });
  assertEquals([release.createdBy, release.publishedBy], ["dev", null]);
  const published = (await boss("publishAppRelease", { releaseId: release.releaseId })).release;
  assertEquals(published.publishedBy, "boss");
  await boss("publishAppRelease", { releaseId: release.releaseId, rolloutPercent: 50 });
  const yanked =
    (await dev("yankAppRelease", { releaseId: release.releaseId, reason: "bad build" })).release;
  assertEquals([yanked.publishedBy, yanked.yankedBy], ["boss", "dev"]);

  const { events } = await boss("listAppEvents", { appId: "engines/engine-a" });
  // The store orders by createdAt; the fake one keeps insertion order, so compare as a set.
  const trail = events.map((e: any) => `${e.action}:${e.by}`).sort();
  assertEquals(trail, [
    "app.create:dev",
    "release.create:dev",
    "release.publish:boss",
    "release.update:boss",
    "release.yank:dev",
  ]);
  const byAction = Object.fromEntries(events.map((e: any) => [e.action, e]));
  assertEquals(byAction["release.yank"].changes, { reason: "bad build" });
  assertEquals(byAction["release.update"].changes, { rolloutPercent: 50 });
  assertEquals(byAction["release.publish"].releaseId, release.releaseId);
  assertEquals(await code(ana("listAppEvents", {})), 119);
});

Deno.test("devices: orders that ended long ago do not hide the open ones", async () => {
  const { db, as } = await setup();
  const ana = as("ana");
  const { device, deviceToken } = await ana("registerDevice", {
    deviceId: "pc-1",
    name: "PC",
    platform: "linux",
    arch: "x86_64",
    apps: [{ appId: "app", version: "1.0.0" }],
  });
  for (let i = 0; i < 600; i++) {
    await db.create("_UpdateCommand", {
      owner: "ana",
      deviceObjectId: device.objectId,
      appId: "app",
      channel: "stable",
      status: "succeeded",
    });
  }
  const order = () => ana("requestAppUpdate", { appId: "app" });
  await order();
  assertEquals((await order()).superseded, 1);
  const open = await ana("listUpdateCommands", { status: ["pending"] });
  assertEquals([open.total, open.results.length], [1, 1]);
  // It reaches the computer, which has no release to install.
  await as(null)("deviceHeartbeat", { deviceToken });
  assertEquals((await ana("listUpdateCommands", { status: ["pending"] })).total, 0);
  await order();
  await ana("revokeDevice", { deviceObjectId: device.objectId });
  assertEquals((await ana("listUpdateCommands", { status: ["pending"] })).total, 0);
});

Deno.test("devices: many registrations at once do not pass the limit", async () => {
  const { db, as } = await setup();
  for (let i = 0; i < MAX_DEVICES_PER_USER - 1; i++) {
    await db.create("_Device", { owner: "ana", deviceId: `old-${i}`, revoked: false });
  }
  const back = await db.create("_Device", { owner: "ana", deviceId: "back", revoked: true });
  const register = (deviceId: string) =>
    as("ana")("registerDevice", { deviceId, name: "PC", platform: "linux", arch: "x86_64" });
  await Promise.allSettled(["new-1", "new-2", "back"].map(register));
  const active = () => db.count("_Device", { owner: "ana", revoked: { $ne: true } });
  assert(await active() <= MAX_DEVICES_PER_USER);
  assertEquals((await db.read("_Device", back.objectId))!.deviceId, "back");
  await register("new-3").catch(() => {});
  assertEquals(await active(), MAX_DEVICES_PER_USER);
});
