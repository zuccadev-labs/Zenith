/**
 * `Zen.Events` and `Zen.Notifications` (core/cloud-events.ts): asynchronous delivery in the emitter's customer,
 * isolated handlers, the durable path through a queue, and every refusal (names, payloads, other customers, depth,
 * notifications to non-members and unsafe links).
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import {
  createZenEvents,
  createZenNotifications,
  EVENT_JOB_TYPE,
  MAX_EVENT_DEPTH,
  type ZenEvent,
} from "../../src/core/cloud-events.ts";
import { zenithContext } from "../../src/core/context.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { Zen, zenEventsEngine, ZENITH_ENGINE } from "../../src/core/cloud.ts";
import { NotificationsTrait } from "../../src/traits/notifications/notifications.trait.ts";
import { fakeDb } from "./_fake_db.ts";

const inRequest = <T>(ctx: Record<string, unknown>, fn: () => Promise<T>) =>
  zenithContext.run({ appId: "app", ...ctx } as never, fn);

function events(engine: Record<string, unknown> | null = null) {
  const errors: string[] = [];
  const ev = createZenEvents({
    engine: () => engine as never,
    defaultAppId: () => "app",
    log: (m) => void errors.push(m),
  });
  return { ev, errors };
}

Deno.test("Zen.Events: handlers run after emit returns, in the emitter's customer, with a copy of the payload", async () => {
  const { ev } = events();
  const seen: Array<{ event: ZenEvent; tenantId?: string; userId?: string }> = [];
  ev.on("inventory.item.low", (event) => {
    const ctx = zenithContext.getStore();
    seen.push({ event, tenantId: ctx?.tenantId, userId: ctx?.auth?.userId });
  });
  const payload = { itemId: "i1", qty: 2 };
  const out = await inRequest(
    { tenantId: "acme", auth: { userId: "ana", roles: [] } },
    () => ev.emit("inventory.item.low", payload),
  );
  assertEquals(seen.length, 0, "nothing runs before emit returns");
  payload.qty = 99; // the emitter's object is not what handlers get
  await ev.idle();
  assertEquals(seen.length, 1);
  assertEquals(seen[0].event.id, out.id);
  assertEquals(seen[0].event.payload, { itemId: "i1", qty: 2 });
  assertEquals(seen[0].event.tenantId, "acme");
  assertEquals(seen[0].tenantId, "acme", "the handler runs in the emitter's customer");
  assertEquals(seen[0].userId, "ana");
  assertEquals(seen[0].event.durable, false);
});

Deno.test("Zen.Events: one failing handler affects neither the emitter nor the other handlers", async () => {
  const { ev, errors } = events();
  const ran: string[] = [];
  ev.on("support.ticket.opened", () => {
    throw new Error("boom");
  });
  ev.on("support.ticket.opened", async () => {
    await Promise.resolve();
    ran.push("second");
  });
  ev.on("support.ticket.opened", (e) => {
    (e.payload as any).mutated = true; // each handler gets its own copy
  });
  ev.on("support.ticket.opened", (e) => void ran.push(String((e.payload as any).mutated)));
  await ev.emit("support.ticket.opened", { id: 1 });
  await ev.idle();
  assertEquals(ran.sort(), ["second", "undefined"]);
  assertEquals(errors.length, 1);
});

Deno.test("Zen.Events: unsubscribe; names are <app>.<entity>.<action>; payloads are JSON up to 64 KiB", async () => {
  const { ev } = events();
  let n = 0;
  const off = ev.on("crm.contact.created", () => void n++);
  await ev.emit("crm.contact.created", {});
  await ev.idle();
  off();
  await ev.emit("crm.contact.created", {});
  await ev.idle();
  assertEquals(n, 1);
  for (
    const bad of ["crm.contact", "Crm.contact.created", "crm..created", "a.b.c.d", "", "crm.$x.y"]
  ) {
    assertThrows(() => ev.on(bad, () => {}), ZenithError);
    await assertRejects(() => ev.emit(bad, {}), ZenithError);
  }
  await assertRejects(() => ev.emit("crm.contact.created", { x: 1n }), ZenithError, "JSON");
  await assertRejects(
    () => ev.emit("crm.contact.created", { big: "x".repeat(70 * 1024) }),
    ZenithError,
    "bytes",
  );
});

Deno.test("Zen.Events: a request cannot emit for another customer; a job may name one that exists and is active", async () => {
  const tenants: Record<string, { status: string }> = {
    acme: { status: "active" },
    frozen: { status: "suspended" },
  };
  const { ev } = events({ tenantManager: { getTenant: async (t: string) => tenants[t] ?? null } });
  const seen: Array<string | undefined> = [];
  ev.on("billing.invoice.paid", (e) => void seen.push(e.tenantId));
  const refused = await inRequest(
    { tenantId: "acme" },
    () => ev.emit("billing.invoice.paid", {}, { tenantId: "globex" }).then(() => null, (e) => e),
  );
  assertEquals((refused as ZenithError).code, 119);
  const noTenant = await inRequest(
    {},
    () => ev.emit("billing.invoice.paid", {}, { tenantId: "acme" }).then(() => null, (e) => e),
  );
  assertEquals((noTenant as ZenithError).code, 119, "a request without a customer cannot pick one");
  // A job (or code outside a request) may name a customer.
  await zenithContext.run(
    { appId: "app", job: "nightly" },
    () => ev.emit("billing.invoice.paid", {}, { tenantId: "acme" }),
  );
  await ev.emit("billing.invoice.paid", {}, { tenantId: "acme" });
  await assertRejects(() => ev.emit("billing.invoice.paid", {}, { tenantId: "nope" }), ZenithError);
  await assertRejects(
    () => ev.emit("billing.invoice.paid", {}, { tenantId: "frozen" }),
    ZenithError,
    "suspended",
  );
  await assertRejects(() => ev.emit("billing.invoice.paid", {}, { tenantId: "../x" }), ZenithError);
  await ev.idle();
  assertEquals(seen, ["acme", "acme"]);
});

Deno.test("Zen.Events: naming a customer needs the multiTenant piece", async () => {
  const { ev } = events();
  await assertRejects(
    () => ev.emit("billing.invoice.paid", {}, { tenantId: "acme" }),
    ZenithError,
    "multiTenant",
  );
});

Deno.test("Zen.Events: emits nested deeper than the limit are refused", async () => {
  const { ev, errors } = events();
  let depth = 0;
  ev.on("loop.item.again", async () => {
    depth++;
    await ev.emit("loop.item.again", {});
  });
  await ev.emit("loop.item.again", {});
  for (let i = 0; i < MAX_EVENT_DEPTH + 2; i++) await ev.idle();
  assertEquals(depth, MAX_EVENT_DEPTH);
  assert(errors.length >= 1, "the handler whose emit was refused is logged");
});

Deno.test("Zen.Events: durable events are queue jobs; the worker runs every handler and fails if one did", async () => {
  const jobs: Array<{ type: string; data: any; opts: any }> = [];
  const queue = {
    enqueue: async (type: string, data: unknown, opts: unknown) => {
      jobs.push({ type, data: structuredClone(data), opts });
      return {};
    },
  };
  const { ev } = events({ queue });
  const seen: Array<{ tenantId?: string; user?: string; attempt: number }> = [];
  let fail = true;
  ev.on("orders.order.placed", () => {
    const ctx = zenithContext.getStore();
    seen.push({ tenantId: ctx?.tenantId, user: ctx?.auth?.userId, attempt: seen.length });
  });
  ev.on("orders.order.placed", () => {
    if (fail) throw new Error("not yet");
  });
  const out = await inRequest(
    { tenantId: "acme", auth: { userId: "ana", roles: ["staff"] } },
    () => ev.emit("orders.order.placed", { orderId: 7 }, { durable: true }),
  );
  assertEquals(out.durable, true);
  assertEquals(seen.length, 0, "nothing runs in process");
  assertEquals(jobs.length, 1);
  assertEquals(jobs[0].type, EVENT_JOB_TYPE);
  assertEquals(jobs[0].opts, { maxAttempts: 5, idempotencyKey: out.id });
  assertEquals(jobs[0].data.tenantId, "acme");
  // The worker: a failed handler fails the job (retried), and every handler runs again: at least once.
  await assertRejects(() => ev.runStored(jobs[0].data), Error, "1 of 2");
  fail = false;
  assertEquals(await ev.runStored(jobs[0].data), { handlers: 2 });
  assertEquals(seen.map((s) => [s.tenantId, s.user]), [["acme", "ana"], ["acme", "ana"]]);
  // Malformed jobs are refused.
  await assertRejects(() => ev.runStored({ name: "x" }), Error, "malformed");
  await assertRejects(
    () => ev.runStored({ ...jobs[0].data, tenantId: "../x" }),
    Error,
    "malformed",
  );
  // Without the queue piece, durable is an error, never a silent in-process event.
  const { ev: noQueue } = events();
  await assertRejects(
    () => noQueue.emit("orders.order.placed", {}, { durable: true }),
    Error,
    "queue",
  );
  await assertRejects(
    () => ev.emit("orders.order.placed", {}, { durable: true, maxAttempts: 0 }),
    ZenithError,
  );
});

Deno.test("Zen.Events: the namespace is on Zen, backed by the engine's instance", async () => {
  let got: unknown;
  const off = Zen.Events.on("test.zen.events", (e) => void (got = e.payload));
  await Zen.Events.emit("test.zen.events", { ok: true });
  await zenEventsEngine.idle();
  off();
  assertEquals(got, { ok: true });
});

// ─── Zen.Notifications ────────────────────────────────────────────────────────

function notifications(members: Set<string>) {
  const db = fakeDb();
  // deno-lint-ignore no-explicit-any
  const traits: Record<string, any> = { db };
  Object.assign(traits, (NotificationsTrait as any).create({ traits }));
  const engine = {
    notifications: traits.notifications,
    tenantManager: { isMember: async (t: string, u: string) => members.has(`${t}:${u}`) },
  };
  return { db, traits, api: createZenNotifications({ engine: () => engine as never }) };
}

Deno.test("Zen.Notifications: stores and streams at once; in a customer's request, only to its members", async () => {
  const n = notifications(new Set(["acme:ana"]));
  const stream = n.traits.notifications.createStream("ana");
  const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
  await reader.read(); // heartbeat
  const created = await inRequest(
    { tenantId: "acme" },
    () => n.api.send("ana", { title: "Low stock", body: "Bolts: 2 left", link: "/items/i1" }),
  );
  assertEquals(created.tenantId, "acme");
  assertEquals(created.source, "cloud");
  const { value } = await reader.read();
  assert(value!.includes("Bolts: 2 left"), "delivered on the user's SSE stream");
  assert(value!.includes('"tenantId":"acme"'));
  await reader.cancel();
  assertEquals((n.db.rows.Notification ?? []).length, 1);

  const refused = await inRequest(
    { tenantId: "acme" },
    () => n.api.send("bob", { body: "hi" }).then(() => null, (e) => e),
  );
  assertEquals((refused as ZenithError).code, 119, "bob is not a member of acme");
  assertEquals((n.db.rows.Notification ?? []).length, 1, "nothing stored for him");
  // Outside a customer's request (a job, the server), any user.
  const out = await n.api.send("bob", { body: "hi" });
  assertEquals(out.tenantId, undefined);
});

Deno.test("Zen.Notifications: validation — body, lengths, type and links a client may open", async () => {
  const n = notifications(new Set());
  const bad: Array<[string, unknown]> = [
    ["", { body: "x" }],
    ["a/b", { body: "x" }],
    ["ana", {}],
    ["ana", { body: "   " }],
    ["ana", { body: "x".repeat(2001) }],
    ["ana", { body: "x", title: "t".repeat(201) }],
    ["ana", { body: "x", type: "alert" }],
    ["ana", { body: "x", link: "javascript:alert(1)" }],
    ["ana", { body: "x", link: "//evil.test/x" }],
    ["ana", { body: "x", link: "data:text/html,hi" }],
    ["ana", { body: "x", link: "/\\evil.test" }],
  ];
  for (const [userId, draft] of bad) {
    await assertRejects(() => n.api.send(userId, draft as never), ZenithError);
  }
  for (const link of ["/orders/42", "https://app.test/x", "http://localhost:3000/y"]) {
    assertEquals((await n.api.send("ana", { body: "x", link })).link, link);
  }
});

Deno.test("Zen.Notifications: without the notifications piece it says so", async () => {
  const before = ZENITH_ENGINE.current;
  ZENITH_ENGINE.current = {};
  try {
    await assertRejects(() => Zen.Notifications.send("ana", { body: "x" }), Error, "notifications");
  } finally {
    ZENITH_ENGINE.current = before;
  }
});
