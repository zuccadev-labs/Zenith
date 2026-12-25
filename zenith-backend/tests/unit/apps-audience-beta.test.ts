/**
 * The roles/segments contract of the apps pieces: the `beta` channel only for holders of `apps.betaRole` (in
 * `getLatestRelease`, by session or by device token, and in the releases update orders deliver), and audiences by
 * role or segment for `requestAppUpdate` and `/push`.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { AppsTrait } from "../../src/traits/apps/apps.trait.ts";
import { DevicesTrait } from "../../src/traits/apps/devices.trait.ts";
import { PushTrait } from "../../src/traits/push/push.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { RbacTrait } from "../../src/traits/rbac/rbac.trait.ts";
import { resolveAudience } from "../../src/traits/users/audience.ts";
import { fakeDb } from "./_fake_db.ts";
import { memDb } from "./_route_harness.ts";

const SHA = "a".repeat(64);
const ptr = (objectId: string) => ({ __type: "Pointer", className: "_User", objectId });

async function setup(appsConfig: Record<string, unknown> = {}) {
  const db = fakeDb();
  const fns = new Map<string, (req: any) => unknown>();
  const cloud = { define: (n: string, fn: any) => void fns.set(n, fn) };
  const roles: Record<string, string[]> = {
    boss: ["superadmin"],
    dev: ["developer"],
    tess: ["beta-tester"],
    quinn: ["qa"],
  };
  const authentication = { resolveUserRoles: (id: string) => Promise.resolve(roles[id] ?? []) };
  // A stand-in for the segmentation piece: segment "early" holds ana.
  const segmentation = {
    usersInSegments: (names: string[]) => Promise.resolve(names.includes("early") ? ["ana"] : []),
  };
  const traits: Record<string, any> = { db, cloud, authentication, segmentation };
  traits["permissions"] = (RbacTrait as any).create({ traits })["permissions"];
  await traits["permissions"].seed();
  traits["apps-catalog"] = (AppsTrait as any).create({ traits })["apps-catalog"];
  traits["apps-catalog"].configure(appsConfig);
  traits["devices"] = (DevicesTrait as any).create({ traits })["devices"];
  const as = (uid: string | null) => (name: string, params: Record<string, unknown> = {}) =>
    (async () =>
      await fns.get(name)!({ params, user: uid ? { objectId: uid } : undefined }))() as Promise<
        any
      >;
  const asMaster = (uid: string) => (name: string, params: Record<string, unknown> = {}) =>
    (async () =>
      await fns.get(name)!({ params, user: { objectId: uid }, master: true }))() as Promise<any>;
  const dev = as("dev");
  await dev("createApp", { appId: "app", name: "App", kind: "desktop" });
  const releases: Record<string, string> = {};
  for (const [version, channel] of [["1.0.0", "stable"], ["1.1.0-beta.1", "beta"]]) {
    releases[channel] = (await dev("createAppRelease", {
      appId: "app",
      version,
      platform: "any",
      channel,
      artifactUrl: `https://dl.example.test/app-${version}`,
      sha256: SHA,
      publish: true,
    })).release.releaseId;
  }
  // Roles as the role readers see them (security/roles.ts): tess holds beta-tester, quinn holds qa.
  await db.create("_Role", { name: "beta-tester", users: [ptr("tess")] });
  await db.create("_Role", { name: "qa", users: [ptr("quinn")] });
  return { db, as, asMaster, releases, catalog: traits["apps-catalog"] };
}

const code = async (p: Promise<unknown>) => (await assertRejects(() => p, ZenithError)).code;

const register = (as: any, uid: string, deviceId: string) =>
  as(uid)("registerDevice", {
    deviceId,
    name: `${uid}-pc`,
    platform: "linux",
    arch: "x86_64",
    apps: [{ appId: "app", version: "0.9.0" }],
  });

Deno.test("beta channel: only apps.betaRole holders; others, the master aside, are served stable", async () => {
  const { as, catalog } = await setup();
  const beta = (uid: string | null) =>
    as(uid)("getLatestRelease", { appId: "app", channel: "beta" });
  assertEquals((await beta("tess")).release.version, "1.1.0-beta.1");
  assertEquals((await beta("ana")).release.version, "1.0.0");
  assertEquals((await beta("ana")).channel, "stable");
  assertEquals(catalog.betaRole(), "beta-tester");
  assertEquals(await catalog.channelFor("tess", "beta"), "beta");
  assertEquals(await catalog.channelFor("ana", "beta"), "stable");
  assertEquals(await catalog.channelFor("tess", "stable"), "stable");
  assertEquals(await catalog.channelFor(undefined, "beta"), "stable");
});

Deno.test("beta channel: apps.betaRole names another role; a bad name stops the boot", async () => {
  const { as, catalog } = await setup({ betaRole: "qa" });
  const beta = (uid: string) => as(uid)("getLatestRelease", { appId: "app", channel: "beta" });
  assertEquals((await beta("quinn")).release.version, "1.1.0-beta.1");
  assertEquals((await beta("tess")).release.version, "1.0.0");
  let threw = false;
  try {
    catalog.configure({ betaRole: "not a role" });
  } catch {
    threw = true;
  }
  assert(threw);
});

Deno.test("beta channel: a computer's token decides by its owner, for getLatestRelease and update orders", async () => {
  const { as } = await setup();
  const tessPc = await register(as, "tess", "pc_tess");
  const anaPc = await register(as, "ana", "pc_ana");
  const latest = (token: string) =>
    as(null)("getLatestRelease", { appId: "app", channel: "beta", deviceToken: token });
  assertEquals((await latest(tessPc.deviceToken)).release.version, "1.1.0-beta.1");
  assertEquals((await latest(anaPc.deviceToken)).release.version, "1.0.0");
  // An order on beta resolves on stable for a computer whose owner is not a beta tester.
  await as("tess")("requestAppUpdate", { appId: "app", channel: "beta" });
  await as("ana")("requestAppUpdate", { appId: "app", channel: "beta" });
  const hb = async (token: string) =>
    (await as(null)("deviceHeartbeat", { deviceToken: token })).commands[0].release.version;
  assertEquals(await hb(tessPc.deviceToken), "1.1.0-beta.1");
  assertEquals(await hb(anaPc.deviceToken), "1.0.0");
  // A beta-only version by number is not served to a non-beta owner.
  await as("ana")("requestAppUpdate", { appId: "app", channel: "beta", version: "1.1.0-beta.1" });
  const cmds = (await as(null)("deviceHeartbeat", { deviceToken: anaPc.deviceToken })).commands;
  assertEquals(cmds.length, 0, "the order failed instead of serving beta");
});

Deno.test("requestAppUpdate: roles and segments target their users' computers; managers only", async () => {
  const { as } = await setup();
  await register(as, "tess", "pc_tess");
  await register(as, "ana", "pc_ana");
  await register(as, "quinn", "pc_quinn");
  const boss = as("boss");
  const byRole = await boss("requestAppUpdate", { appId: "app", roles: ["beta-tester"] });
  assertEquals(byRole.targeted, 1);
  assertEquals(byRole.commands[0].deviceName, "tess-pc");
  const bySegment = await boss("requestAppUpdate", { appId: "app", segments: ["early"] });
  assertEquals(bySegment.commands.map((c: any) => c.deviceName), ["ana-pc"]);
  const both = await boss("requestAppUpdate", {
    appId: "app",
    roles: ["qa"],
    segments: ["early"],
  });
  assertEquals(both.commands.map((c: any) => c.deviceName).sort(), ["ana-pc", "quinn-pc"]);
  assertEquals((await boss("requestAppUpdate", { appId: "app", roles: ["nobody"] })).targeted, 0);
  assertEquals(await code(as("ana")("requestAppUpdate", { appId: "app", roles: ["qa"] })), 119);
  assertEquals(await code(boss("requestAppUpdate", { appId: "app", roles: [] })), 142);
  assertEquals(await code(boss("requestAppUpdate", { appId: "app", roles: ["bad name"] })), 142);
});

Deno.test("audience: segments need the segmentation piece", async () => {
  const db = fakeDb();
  assertEquals(await code(resolveAudience(db as any, undefined, undefined, ["early"])), 142);
  assertEquals(await resolveAudience(db as any, undefined, ["nobody"], undefined), []);
});

Deno.test("/push: roles and segments narrow the installations to their users", async () => {
  const db = memDb();
  db.rows["_Installation"] = [
    {
      objectId: "i1",
      installationId: "i1",
      deviceToken: "t1",
      pushType: "fcm",
      user: ptr("tess"),
      channels: ["news"],
    },
    {
      objectId: "i2",
      installationId: "i2",
      deviceToken: "t2",
      pushType: "fcm",
      user: ptr("ana"),
      channels: ["news"],
    },
    {
      objectId: "i3",
      installationId: "i3",
      deviceToken: "t3",
      pushType: "apns",
      channels: ["news"],
    },
  ];
  db.rows["_Role"] = [{ objectId: "r1", name: "beta-tester", users: [ptr("tess")] }];
  const segmentation = { usersInSegments: () => Promise.resolve(["ana"]) };
  const enginePush = {
    available: () => Promise.resolve(true),
    installationOwner: (id: string) => Promise.resolve(id),
    message: (m: unknown) => m,
    deliver: () => Promise.resolve({ delivered: 1, failed: 0, results: [] }),
  };
  const push = (PushTrait as any).create({ traits: { db, segmentation, enginePush } }).push;
  const ids = (r: any) => r.deliveryLog.map((e: any) => e.installationId).sort();
  assertEquals(ids(await push.send({ roles: ["beta-tester"], data: { alert: "hi" } })), ["i1"]);
  assertEquals(ids(await push.send({ segments: ["early"], data: { alert: "hi" } })), ["i2"]);
  assertEquals(
    ids(
      await push.send({
        channels: ["news"],
        roles: ["beta-tester"],
        segments: ["early"],
        data: { alert: "hi" },
      }),
    ),
    ["i1", "i2"],
  );
  assertEquals(ids(await push.send({ channels: ["news"], data: { alert: "hi" } })), [
    "i1",
    "i2",
    "i3",
  ]);
  assertEquals((await push.send({ roles: ["nobody"], data: { alert: "hi" } })).sent, 0);
});

Deno.test("beta channel: an explicit beta releaseId reaches only beta testers' computers; the master bypasses", async () => {
  const { as, asMaster, releases } = await setup();
  const tessPc = await register(as, "tess", "pc_tess");
  const anaPc = await register(as, "ana", "pc_ana");
  const beta = releases["beta"];
  assert(beta);
  await as("tess")("requestAppUpdate", { appId: "app", releaseId: beta });
  await as("ana")("requestAppUpdate", { appId: "app", releaseId: beta });
  const commands = async (token: string) =>
    (await as(null)("deviceHeartbeat", { deviceToken: token })).commands;
  assertEquals((await commands(tessPc.deviceToken))[0].release.version, "1.1.0-beta.1");
  assertEquals(await commands(anaPc.deviceToken), [], "not delivered to a non-beta owner");
  const failed = (await as("ana")("listUpdateCommands", { appId: "app" })).results;
  assertEquals(failed[0].status, "failed");
  assert(String(failed[0].error).includes("beta"), failed[0].error);
  // A stable release by id is delivered to anyone.
  await as("ana")("requestAppUpdate", { appId: "app", releaseId: releases["stable"] });
  assertEquals((await commands(anaPc.deviceToken))[0].release.version, "1.0.0");
  // The master key gets what it asks for, by releaseId and by channel.
  await asMaster("ana")("requestAppUpdate", { appId: "app", releaseId: beta });
  assertEquals((await commands(anaPc.deviceToken))[0].release.version, "1.1.0-beta.1");
  await asMaster("ana")("requestAppUpdate", { appId: "app", channel: "beta" });
  assertEquals((await commands(anaPc.deviceToken))[0].release.version, "1.1.0-beta.1");
});
