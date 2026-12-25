/**
 * `/push` as Parse defines it: refusals, scheduling, expiry, languages, badges, audiences, and a push that goes on where
 * another process left it. Delivery is an engine-push double.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { PushTrait } from "../../src/traits/push/push.trait.ts";
import { localized, readPushRequest } from "../../src/traits/push/push-request.ts";
import { fakeDb } from "./_fake_db.ts";
import { anon, keyOnly, master, routerFor, user } from "./_route_harness.ts";

// deno-lint-ignore no-explicit-any
type Any = any;

function daemon() {
  const sent: Any[] = [];
  const d = {
    sent,
    up: true,
    /** Goes down after this many deliveries. */
    dieAfter: Infinity,
    available: () => Promise.resolve(d.up),
    installationOwner: (id: string) => Promise.resolve(id),
    message: (m: Any) => m,
    deliver: (owner: string, provider: string, _token: string, message: Any) => {
      if (sent.length >= d.dieAfter) d.up = false;
      if (!d.up) return Promise.reject(Object.assign(new Error("gone"), { code: "unavailable" }));
      if (owner.startsWith("bad")) {
        return Promise.resolve({ delivered: 0, results: [{ ok: false, error: "fcm HTTP 404" }] });
      }
      sent.push({ owner, provider, message });
      return Promise.resolve({ delivered: 1, results: [{ ok: true }] });
    },
  };
  return d;
}
function replica(db: Any = fakeDb(), enginePush: Any = daemon()) {
  const caps = (PushTrait as Any).create({ traits: { db, enginePush } });
  return { db, enginePush, push: caps.push, call: routerFor(caps["push-routes"]) };
}
const device = (db: Any, installationId: string, more: Any = {}) =>
  db.create("_Installation", {
    installationId,
    deviceType: "android",
    deviceToken: `token-${installationId}`,
    channels: ["news"],
    ...more,
  });
const soon = (ms: number) => new Date(Date.now() + ms).toISOString();
const news = (more: Any = {}) => ({ channels: ["news"], data: { alert: "hi" }, ...more });

Deno.test("push routes: only the master key", async () => {
  const { call } = replica();
  for (const ctx of [anon, user("u"), keyOnly]) {
    for (
      const [m, p] of [
        ["POST", "/push"],
        ["GET", "/push_statuses"],
        ["GET", "/push_statuses/x"],
        ["DELETE", "/push_statuses/x"],
        ["GET", "/push_audiences"],
        ["POST", "/push_audiences"],
        ["GET", "/push_audiences/x"],
        ["PUT", "/push_audiences/x"],
        ["DELETE", "/push_audiences/x"],
      ]
    ) {
      const { status } = await call(ctx, m, p, m === "GET" ? undefined : {});
      assert(status === 401 || status === 403, `${m} ${p}: ${status}`);
    }
  }
});

Deno.test("push: what Parse refuses is refused with its code, and nothing is stored", async () => {
  const { call, db } = replica();
  for (
    const body of [
      { data: { alert: "nobody" } },
      { channels: ["news"] },
      { channels: ["news"], data: "hi" },
      { channels: [], data: { alert: "x" } },
      { where: "all", data: { alert: "x" } },
      news({ expiration_time: soon(60_000), expiration_interval: 60 }),
      news({ expiration_time: soon(-60_000) }),
      news({ expiration_interval: -1 }),
      news({ push_time: "tomorrow" }),
      news({ push_time: "2100-01-01T09:00:00" }), // each device's local time
      news({ push_time: soon(120_000), expiration_time: soon(60_000) }),
      { channels: ["news"], data: { badge: "more" } },
    ]
  ) {
    const r = await call(master, "POST", "/push", body);
    assertEquals([r.status, r.body.code], [400, 115], JSON.stringify(body));
  }
  assertEquals(db.rows._PushStatus ?? [], []);
});

Deno.test("push: times are ISO or seconds; an interval counts from the push time", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  const at = (more: Any) => {
    const r = readPushRequest(news(more), now);
    return [r.scheduled, r.at - now, r.expiry && r.expiry - now];
  };
  assertEquals(at({}), [false, 0, null]);
  assertEquals(at({ push_time: "2026-01-01T02:00:00+01:00" }), [true, 3_600_000, null]);
  assertEquals(at({ push_time: now / 1000 + 60, expiration_interval: 10 }), [true, 60_000, 70_000]);
  assertEquals(at({ push_time: "2025-01-01T00:00:00Z", expiration_interval: 10 }), [
    false,
    0,
    10_000,
  ]);
});

Deno.test("push: a scheduled one waits in the database and goes out once, from another process", async () => {
  const { db, call, push, enginePush } = replica();
  await device(db, "i1");
  const r = await call(master, "POST", "/push", news({ push_time: soon(3_600_000) }));
  assertEquals([r.status, r.body.status, r.body.sent], [200, "scheduled", 0]);
  await push.processDue();
  assertEquals(enginePush.sent.length, 0);

  // The time comes in two new processes. Who is in the channel then is who gets it.
  await device(db, "i2");
  db.rows._PushStatus[0].nextAttemptAt = soon(-1000);
  const [a, b] = [replica(db), replica(db)];
  await Promise.all([a.push.processDue(), b.push.processDue()]);
  assertEquals([...a.enginePush.sent, ...b.enginePush.sent].map((s) => s.owner).sort(), [
    "i1",
    "i2",
  ]);
  const { body } = await call(master, "GET", `/push_statuses/${r.body.pushStatusId}`);
  assertEquals([body.status, body.numSent, body.count, body.sentPerType, body.source], [
    "succeeded",
    2,
    2,
    { android: 2 },
    "rest",
  ]);
  assertEquals((await call(master, "GET", "/push_statuses?status=scheduled")).body.count, 0);
});

Deno.test("push: a scheduled one can be cancelled; one that went out cannot", async () => {
  const { db, call } = replica();
  await device(db, "i1");
  const later = await call(master, "POST", "/push", news({ push_time: soon(3_600_000) }));
  const path = `/push_statuses/${later.body.pushStatusId}`;
  assertEquals((await call(master, "DELETE", path)).status, 200);
  assertEquals((await call(master, "DELETE", path)).status, 404);
  const now = await call(master, "POST", "/push", news());
  assertEquals(
    (await call(master, "DELETE", `/push_statuses/${now.body.pushStatusId}`)).status,
    409,
  );
});

Deno.test("push: an expired one is not sent; one with time left carries it", async () => {
  const { db, push, enginePush } = replica();
  await device(db, "i1");
  await push.send(news({ expiration_interval: 3600 }));
  const ttl = enginePush.sent[0].message.ttlS;
  assert(ttl > 3590 && ttl <= 3600, String(ttl));
  const { pushStatusId } = await push.send(news({
    push_time: soon(3_600_000),
    expiration_interval: 60,
  }));
  // The server was off until after its expiry.
  const row = db.rows._PushStatus.find((p: Any) => p.objectId === pushStatusId);
  Object.assign(row, { nextAttemptAt: soon(-120_000), expiry: Date.now() - 60_000 });
  await push.processDue();
  const s = await push.status(pushStatusId);
  assertEquals([s.status, s.numSent], ["failed", 0]);
  assert(s.errorMessage.includes("expired"));
  assertEquals(enginePush.sent.length, 1);
});

Deno.test("push: when engine-push goes away halfway, it goes on with the devices left", async () => {
  const { db, push, enginePush } = replica();
  for (let i = 0; i < 230; i++) await device(db, `i${i}`);
  enginePush.dieAfter = 140;
  const r = await push.send(news());
  assertEquals([r.status, r.sent, r.errorMessage !== undefined], ["running", 140, true]);
  const row = db.rows._PushStatus[0];
  assert(Date.parse(row.nextAttemptAt) > Date.now(), "tried again later, not at once");
  row.nextAttemptAt = soon(-1000);
  const other = replica(db);
  await other.push.processDue();
  const all = [...enginePush.sent, ...other.enginePush.sent].map((s) => s.owner);
  assertEquals([all.length, new Set(all).size], [230, 230]);
  const s = await push.status(r.pushStatusId);
  assertEquals([s.status, s.numSent, s.errorMessage], ["succeeded", 230, null]);
});

Deno.test("push: failures are counted with their reason; all failed is failed", async () => {
  const { db, push } = replica();
  await device(db, "bad1", { channels: ["b"] });
  await device(db, "bad2", { channels: ["b"] });
  await device(db, "web", { channels: ["b"], deviceType: "web" });
  const r = await push.send({ channels: ["b"], data: { alert: "x" } });
  assertEquals([r.status, r.sent, r.failed, r.errorMessage], ["failed", 0, 3, "fcm HTTP 404"]);
  assertEquals((await push.status(r.pushStatusId)).errors, [
    { error: "fcm HTTP 404", count: 2 },
    { error: "no push provider for this device type", count: 1 },
  ]);
});

Deno.test("push: each device gets its language, and its own badge", async () => {
  const data = { alert: "Hello", "alert-es": "Hola", "alert-es-MX": "Qué onda", "title-fr": "T" };
  assertEquals(localized(data, "es-ES"), { alert: "Hola" });
  assertEquals(localized(data, "es_MX"), { alert: "Qué onda" });
  assertEquals(localized(data, "est"), { alert: "Hello" });
  assertEquals(localized(data, "fr"), { alert: "Hello", title: "T" });
  assertEquals(localized({ "alert-es": "Hola", alert: "Hello" }, "es"), { alert: "Hola" });
  assertEquals(localized(data, undefined), { alert: "Hello" });

  const { db, push, enginePush } = replica();
  await device(db, "i1", { localeIdentifier: "es-ES", badge: 4 });
  await device(db, "i2", { localeIdentifier: "en-US" });
  await push.send(news({ data: { ...data, badge: "Increment" } }));
  assertEquals(
    enginePush.sent.map((s: Any) => [s.owner, s.message.body, s.message.data.badge]).sort(),
    [["i1", "Hola", 5], ["i2", "Hello", 1]],
  );
  assertEquals(db.rows._Installation.map((i: Any) => i.badge), [5, 1]);
  await push.send(news({ data: { alert: "x", badge: 0 } }));
  assertEquals(db.rows._Installation.map((i: Any) => i.badge), [0, 0]);
});

Deno.test("push_audiences: Parse's shapes, and a push to one counts its use", async () => {
  const { db, call, enginePush } = replica();
  await device(db, "i1", { appVersion: "1" });
  await device(db, "i2", { appVersion: "2" });
  const made = await call(master, "POST", "/push_audiences", {
    name: "old",
    query: JSON.stringify({ appVersion: "1" }),
  });
  assertEquals([made.status, Object.keys(made.body)], [201, ["objectId", "createdAt"]]);
  const { objectId } = made.body;
  const [listed] = (await call(master, "GET", "/push_audiences")).body.results;
  assertEquals([listed.name, listed.query, listed.timesUsed], ["old", { appVersion: "1" }, 0]);
  await call(master, "POST", "/push", { audience_id: objectId, data: { alert: "x" } });
  assertEquals(enginePush.sent.map((s: Any) => s.owner), ["i1"]);
  const used = (await call(master, "GET", `/push_audiences/${objectId}`)).body;
  assertEquals([used.timesUsed, used.lastUsed.__type], [1, "Date"]);
  const put = await call(master, "PUT", `/push_audiences/${objectId}`, { query: {} });
  assertEquals(Object.keys(put.body), ["updatedAt"]);
  assertEquals((await call(master, "GET", `/push_audiences/${objectId}`)).body.query, {});
  for (const bad of [{ name: "x" }, { name: "x", query: "{" }, { name: "x", query: [] }]) {
    assertEquals((await call(master, "POST", "/push_audiences", bad)).status, 400);
  }
  assertEquals((await call(master, "DELETE", `/push_audiences/${objectId}`)).body, {});
  assertEquals((await call(master, "GET", `/push_audiences/${objectId}`)).status, 404);
  const gone = await call(master, "POST", "/push", { audience_id: objectId, data: { alert: "x" } });
  assertEquals([gone.status, gone.body.code], [404, 101]);
});

Deno.test("push: a schedule is refused too when nothing can deliver it", async () => {
  const d = daemon();
  d.up = false;
  const { push } = replica(fakeDb(), d);
  const e: Any = await assertRejects(() => push.send(news({ push_time: soon(60_000) })));
  assertEquals([e.httpStatus, e.code], [503, 115]);
});
