/**
 * engine-push by its socket: the client, the `enginePush` capability and its consumers (ZenithPush,
 * ZenithNotifications), against an in-memory engine-push on a temporary Unix socket. Two more run
 * the real daemon when `ENGINE_PUSH_BIN` points to zutool's engine-push binary.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { composeZenith } from "../../src/core/compose.ts";
import { fakeDb } from "./_fake_db.ts";
import { fakeEnginePush } from "./_fake_engine_push.ts";
import {
  EnginePushClient,
  EnginePushError,
  enginePushSocketPath,
  ensureSubscription,
  targetFingerprint,
} from "../../src/traits/push/engine-push-client.ts";
import { createEnginePushApi, EnginePushTrait } from "../../src/traits/push/engine-push.trait.ts";
import { smsProvider, SmsProviderError } from "../../src/traits/sms/providers.ts";
import { PushTrait } from "../../src/traits/push/push.trait.ts";
import { NotificationsTrait } from "../../src/traits/notifications/notifications.trait.ts";

function boot(socket: string, opts: { enginePush?: boolean } = {}) {
  const db = fakeDb();
  const traits: unknown[] = [
    createTraitDescriptor({
      name: "Db",
      provides: ["db", "cloud"],
      consumes: [],
      state: [],
      runtimes: ["deno"],
      create: () => ({ db, cloud: {} }),
    }),
    PushTrait,
    NotificationsTrait,
  ];
  if (opts.enginePush !== false) traits.unshift(EnginePushTrait);
  const engine = composeZenith(traits).traits as Record<string, any>;
  engine.enginePush?.configure({ appId: "app1", socket, timeoutMs: 5000 });
  return { engine, db };
}

Deno.test("engine-push client: calls, error codes and the socket convention", async () => {
  const push = await fakeEnginePush();
  try {
    const c = new EnginePushClient({ socket: push.path });
    assert(await c.available());
    const { subscriptionId } = await c.subscribe("o:1", "ntfy", "https://ntfy.sh/x");
    assertEquals((await c.list("o:1")).map((s) => s.subscriptionId), [subscriptionId]);
    const e = await assertRejects(() => c.unsubscribe("o:1", "nope"), EnginePushError);
    assertEquals(e.code, "not_found");
    const u = await assertRejects(() => c.call("x/y"), EnginePushError);
    assertEquals(u.code, "unknown_operation");
    // ensure: same target, nothing new; a new target replaces the old one.
    await ensureSubscription(c, "o:2", "telegram", "42");
    await ensureSubscription(c, "o:2", "telegram", "42");
    assertEquals(push.subs.filter((s) => s.owner === "o:2").length, 1);
    await ensureSubscription(c, "o:2", "telegram", "43");
    const left = push.subs.filter((s) => s.owner === "o:2");
    assertEquals(left.map((s) => s.target), ["43"]);
    assertEquals(left[0].name, await targetFingerprint("telegram", "43"));
    await ensureSubscription(c, "o:2", "telegram", null);
    assertEquals(push.subs.filter((s) => s.owner === "o:2").length, 0);
  } finally {
    await push.close();
  }
  const gone = new EnginePushClient({ socket: "/nonexistent/engine-push.sock" });
  assertEquals(await gone.available(), false);
  assertEquals(
    (await assertRejects(() => gone.call("engine/status"), EnginePushError)).code,
    "unavailable",
  );

  const prev = Deno.env.get("ENGINE_PUSH_SOCKET");
  try {
    Deno.env.set("ENGINE_PUSH_SOCKET", "/run/x/engine-push.sock");
    assertEquals(enginePushSocketPath(), "/run/x/engine-push.sock");
    Deno.env.delete("ENGINE_PUSH_SOCKET");
    const xdg = Deno.env.get("XDG_RUNTIME_DIR");
    if (xdg) assertEquals(enginePushSocketPath(), `${xdg}/zutool/engine-push.sock`);
  } finally {
    if (prev) Deno.env.set("ENGINE_PUSH_SOCKET", prev);
  }
});

Deno.test("enginePush: owners, messages within limits, disabled", async () => {
  const api = createEnginePushApi({ appId: "my app", socket: "/nonexistent.sock" });
  assertEquals(await api.userOwner("u/1"), "zenith:my_app:u_1");
  assertEquals(await api.installationOwner("i-1"), "zenith:my_app:installation:i-1");
  const long = await api.userOwner("x".repeat(300));
  assert(long.length <= 128 && /^[A-Za-z0-9:_.@-]+$/.test(long));
  assertEquals(long, await api.userOwner("x".repeat(300)));
  const m = api.message({
    title: "t".repeat(300),
    body: "b".repeat(5000),
    kind: "a b",
    data: { title: "x", n: 1, o: {}, s: "v" },
  });
  assertEquals([m.title!.length, m.body!.length, m.kind], [200, 4000, "a-b"]);
  assertEquals(m.data, { n: "1", s: "v" });
  assertEquals(api.message({}).body, "…");
  api.configure({ enabled: false, socket: "/nonexistent.sock" });
  assertEquals(await api.available(), false);
  assertEquals(
    (await assertRejects(() => api.sendToUser("u", { body: "x" }), EnginePushError)).code,
    "unavailable",
  );
});

Deno.test("ZenithPush: /push delivers through engine-push, one subscription per installation", async () => {
  const push = await fakeEnginePush({ failProvider: "apns" });
  try {
    const { engine, db } = boot(push.path);
    const p = engine.push;
    await p.registerInstallation("i1", "fcm-token-1", "fcm", ["news"]);
    await p.registerInstallation("i2", "a".repeat(64), "apns", ["news"]);
    const r = await p.send({
      channels: ["news"],
      data: { alert: "Hola", title: "Zenith", badge: 1 },
    });
    assertEquals([r.targets, r.sent, r.failed, r.via], [2, 1, 1, "engine-push"]);
    // They go out in parallel: the log is in the order they finished.
    const log = r.deliveryLog.toSorted((x: any, y: any) =>
      x.installationId.localeCompare(y.installationId)
    );
    assertEquals(log.map((e: any) => [e.installationId, e.ok]), [["i1", true], ["i2", false]]);
    assertEquals(log[1].error, "fcm HTTP 404");
    assertEquals(
      push.subs.map((s) => [s.owner, s.provider, s.target]).sort(),
      [["zenith:app1:installation:i1", "fcm", "fcm-token-1"], [
        "zenith:app1:installation:i2",
        "apns",
        "a".repeat(64),
      ]],
    );
    const send = push.calls.find((c) => c.method === "push/send")!;
    assertEquals(send.params.message.title, "Zenith");
    assertEquals(send.params.message.body, "Hola");
    assertEquals(send.params.message.data, { alert: "Hola", badge: "1" });
    const status = db.rows["_PushStatus"][0];
    assertEquals([status.status, status.numSent, status.numFailed, status.count], [
      "succeeded",
      1,
      1,
      2,
    ]);
    assertEquals(status.errors, [{ error: "fcm HTTP 404", count: 1 }]);
    // A second send reuses the subscriptions.
    const subscribes = push.calls.filter((c) => c.method === "push/subscribe").length;
    await p.send({ channels: ["news"], data: { alert: "otra" } });
    assertEquals(push.calls.filter((c) => c.method === "push/subscribe").length, subscribes);
  } finally {
    await push.close();
  }
});

Deno.test("ZenithPush: without engine-push a push fails, and says so", async () => {
  for (const enginePush of [true, false]) {
    const { engine, db } = boot("/nonexistent/engine-push.sock", { enginePush });
    await engine.push.registerInstallation("i1", "fcm-token-1", "fcm", ["news"]);
    const e: any = await assertRejects(() =>
      engine.push.send({ channels: ["news"], data: { alert: "Hola" } })
    );
    assertEquals([e.httpStatus, e.code], [503, 115]);
    const [status] = db.rows["_PushStatus"];
    assertEquals([status.objectId, status.status, status.numSent], [
      e.extra.pushStatusId,
      "failed",
      0,
    ]);
  }
});

Deno.test("ZenithNotifications: a notification also reaches the user's engine-push subscriptions", async () => {
  const push = await fakeEnginePush();
  try {
    const { engine } = boot(push.path);
    await engine.enginePush.subscribe("u1", "telegram", "42");
    const n = await engine.notifications.create("u1", {
      type: "mention",
      title: "Te mencionaron",
      body: "@ana mira esto",
    });
    assert(n);
    const r = await engine.notifications.relayed;
    assertEquals(r.delivered, 1);
    const send = push.calls.find((c) => c.method === "push/send")!;
    assertEquals(send.params.owner, "zenith:app1:u1");
    assertEquals(send.params.message.kind, "zenith-mention");
    assertEquals(send.params.message.urgency, "high");
    assertEquals(send.params.message.data.notificationId, n.objectId);
  } finally {
    await push.close();
  }
  // Without engine-push the notification is still created (in-app only).
  const { engine } = boot("/nonexistent/engine-push.sock");
  const n = await engine.notifications.create("u1", { body: "hola" });
  assert(n);
  assertEquals(await engine.notifications.relayed, null);
});

const realBin = Deno.env.get("ENGINE_PUSH_BIN") ?? "";
const haveReal = (() => {
  try {
    return Deno.statSync(realBin).isFile;
  } catch {
    return false;
  }
})();

Deno.test({
  name: "with the real engine-push: a notification reaches a user's ntfy topic",
  ignore: !haveReal,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "zenith-push-real-" });
    const got: Array<Record<string, unknown>> = [];
    const http = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
      got.push(await req.json().catch(() => ({})));
      return new Response("{}");
    });
    const sock = `${dir}/engine-push.sock`;
    await Deno.writeTextFile(
      `${dir}/config.json`,
      JSON.stringify({ ntfy: { allowInsecure: true } }),
    );
    const child = new Deno.Command(realBin, {
      args: [
        "--socket",
        sock,
        "--state-dir",
        `${dir}/state`,
        "--config",
        `${dir}/config.json`,
        "daemon",
      ],
      stdout: "null",
      stderr: "null",
    }).spawn();
    try {
      const { engine } = boot(sock);
      for (let i = 0; i < 100 && !(await engine.enginePush.available()); i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      assert(await engine.enginePush.available(), "engine-push did not start");
      await engine.enginePush.subscribe(
        "u1",
        "ntfy",
        `http://127.0.0.1:${http.addr.port}/zenith-u1`,
      );
      await engine.notifications.create("u1", { title: "Hola", body: "desde Zenith" });
      const r = await engine.notifications.relayed;
      assertEquals(r.delivered, 1, JSON.stringify(r));
      assertStringIncludes(JSON.stringify(got), "desde Zenith");
      assertEquals((await engine.enginePush.purgeUser("u1")).deleted, 1);
    } finally {
      try {
        child.kill("SIGTERM");
      } catch { /* exited */ }
      await child.status;
      await http.shutdown();
      await Deno.remove(dir, { recursive: true });
    }
  },
});

Deno.test("ZenithPush: targets come from _Installation (Parse SDK rows, restarts), by channel or where", async () => {
  const push = await fakeEnginePush();
  try {
    const { engine, db } = boot(push.path);
    // Rows as a Parse SDK leaves them through /classes/_Installation: no pushType, deviceType instead.
    await db.create("_Installation", {
      installationId: "ios-1",
      deviceType: "ios",
      deviceToken: "b".repeat(64),
      channels: ["news", "sport"],
    });
    await db.create("_Installation", {
      installationId: "and-1",
      deviceType: "android",
      deviceToken: "fcm-token-2",
      channels: ["sport"],
    });
    // The Parse Android SDK still writes pushType "gcm": it is FCM.
    await db.create("_Installation", {
      installationId: "gcm-1",
      deviceType: "android",
      pushType: "gcm",
      deviceToken: "fcm-token-3",
      channels: ["legacy"],
    });
    await db.create("_Installation", {
      installationId: "web-1",
      deviceType: "web",
      channels: ["news"],
    });
    const byChannel = await engine.push.send({ channels: ["news"], data: { alert: "a" } });
    assertEquals(byChannel.sent, 1);
    assertEquals(byChannel.deliveryLog.map((e: any) => [e.installationId, e.pushType]), [[
      "ios-1",
      "apns",
    ]]);
    const byWhere = await engine.push.send({
      where: { deviceType: "android" },
      data: { alert: "b" },
    });
    assertEquals(byWhere.deliveryLog.map((e: any) => e.installationId).sort(), ["and-1", "gcm-1"]);
    const legacy = await engine.push.send({ channels: ["legacy"], data: { alert: "g" } });
    assertEquals(legacy.deliveryLog.map((e: any) => [e.installationId, e.pushType]), [[
      "gcm-1",
      "fcm",
    ]]);
    const both = await engine.push.send({ channels: ["news", "sport"], data: { alert: "c" } });
    assertEquals(both.sent, 2);
    await assertRejects(
      () => engine.push.send({ data: { alert: "d" } }),
      Error,
      "requires channels",
    );
    await engine.push.subscribe("and-1", "news");
    assertEquals((await engine.push.send({ channels: ["news"], data: { alert: "e" } })).sent, 2);
  } finally {
    await push.close();
  }
});

Deno.test({
  name:
    "with the real engine-push: an SMS reaches the project's own service, and a cut one is not known",
  ignore: !haveReal,
  async fn() {
    const dir = await Deno.makeTempDir({ prefix: "zenith-sms-real-" });
    const got: unknown[] = [];
    let status = 200;
    const http = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
      got.push([req.headers.get("authorization"), await req.json()]);
      return Response.json({ id: "m1" }, { status });
    });
    const origin = `http://127.0.0.1:${http.addr.port}`;
    await Deno.writeTextFile(`${dir}/key`, "Bearer own-service", { mode: 0o600 });
    await Deno.writeTextFile(
      `${dir}/config.json`,
      JSON.stringify({
        sms: {
          connection: { service: "http", url: `${origin}/send` },
          keyFile: `${dir}/key`,
          allowHosts: [origin],
          countries: { "+34": 2 },
        },
      }),
    );
    const socket = `${dir}/engine-push.sock`;
    const child = new Deno.Command(realBin, {
      args: [
        "--socket",
        socket,
        "--state-dir",
        `${dir}/state`,
        "--config",
        `${dir}/config.json`,
        "daemon",
      ],
      stdout: "null",
      stderr: "null",
    }).spawn();
    try {
      const client = new EnginePushClient({ socket });
      for (let i = 0; i < 100 && !(await client.available()); i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const sms = smsProvider({ type: "engine-push" }, { push: { client, scope: "app" } });
      const to = "+34600000001";
      assertEquals(await sms.send({ to, text: "hola" }), { id: "m1" });
      assertEquals(got, [["Bearer own-service", { to, text: "hola" }]]);
      status = 500;
      const kind = async (number: string) =>
        (await assertRejects(() => sms.send({ to: number, text: "x" }), SmsProviderError)).kind;
      assertEquals(await kind(to), "unknown");
      // The engine's own limit, and a country it has closed: nothing goes out.
      assertEquals([await kind("+34600000002"), await kind("+447700900100")], [
        "provider",
        "provider",
      ]);
      assertEquals(got.length, 2);
    } finally {
      try {
        child.kill("SIGTERM");
      } catch { /* exited */ }
      await child.status;
      await http.shutdown();
      await Deno.remove(dir, { recursive: true });
    }
  },
});
