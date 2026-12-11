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
  const { ev } = events({ queue, authentication: { userExists: async () => true } });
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

Deno.test("Zen.Events: a durable event's handlers run with the rights its emitter has now, not at emit time", async () => {
  const jobs: any[] = [];
  const members = new Map([["acme:ana", "admin"]]);
  const roles = new Map<string, string[]>([["ana", ["staff"]]]);
  const keysActive = new Set(["k1"]);
  const tenants: Record<string, { status: string }> = { acme: { status: "active" } };
  const users = new Set(["ana", "op"]);
  const { ev } = events({
    queue: { enqueue: async (_t: string, data: unknown) => void jobs.push(structuredClone(data)) },
    tenantManager: {
      getTenant: async (t: string) => tenants[t] ?? null,
      memberRole: async (t: string, u: string) => members.get(`${t}:${u}`) ?? null,
    },
    authentication: {
      resolveUserRoles: async (u: string) => roles.get(u) ?? [],
      userExists: async (u: string) => users.has(u),
    },
    "api-key-manager": () => ({ isActive: async (id: string) => keysActive.has(id) }),
  });
  const seen: any[] = [];
  ev.on("orders.order.placed", (e) => {
    const ctx = zenithContext.getStore();
    seen.push({ principal: e.principal, ctxPrincipal: ctx?.principal, roles: ctx?.auth?.roles });
  });
  const user = {
    kind: "user",
    userId: "ana",
    roles: ["staff", "admin"],
    tenantId: "acme",
    tenantRole: "admin",
    tenantRoleRaw: "admin",
  };
  await inRequest(
    { tenantId: "acme", auth: { userId: "ana", roles: ["staff", "admin"] }, principal: user },
    () => ev.emit("orders.order.placed", {}, { durable: true }),
  );
  // Since: ana left acme and lost the admin role.
  members.delete("acme:ana");
  await ev.runStored(jobs[0]);
  assertEquals(seen[0].roles, ["staff"], "roles come from _Role again");
  assertEquals(seen[0].ctxPrincipal.tenantRole, undefined, "no tenant:<id> for a former member");
  assertEquals(seen[0].ctxPrincipal.tenantId, undefined);
  assertEquals(seen[0].principal.roles, ["staff"]);
  // A member still: the role it has now.
  members.set("acme:ana", "viewer");
  await ev.runStored(jobs[0]);
  assertEquals([seen[1].ctxPrincipal.tenantId, seen[1].ctxPrincipal.tenantRole], [
    "acme",
    "viewer",
  ]);
  // A key revoked since: its principal is dropped.
  await inRequest(
    {
      tenantId: "acme",
      principal: { kind: "apiKey", keyId: "k1", tenantId: "acme", scopes: [], metadata: {} },
    },
    () => ev.emit("orders.order.placed", {}, { durable: true }),
  );
  keysActive.delete("k1");
  await ev.runStored(jobs[1]);
  assertEquals(seen[2].ctxPrincipal, undefined, "a revoked key's principal is gone");
  // An operator who is no longer superadmin loses the operator mark.
  await inRequest(
    {
      tenantId: "acme",
      principal: { kind: "user", userId: "op", roles: [], tenantId: "acme", operator: true },
    },
    () => ev.emit("orders.order.placed", {}, { durable: true }),
  );
  await ev.runStored(jobs[2]);
  assertEquals(seen[3].ctxPrincipal.operator, undefined);
  // A user deleted since: its handlers run without it (no user, no session roles), never as it.
  users.delete("ana");
  members.set("acme:ana", "admin");
  await ev.runStored(jobs[0]);
  assertEquals(seen[4].ctxPrincipal, undefined, "a deleted user's principal is gone");
  assertEquals(seen[4].roles, undefined, "and so is its auth");
  assertEquals(seen[4].principal, undefined);
  users.add("ana");
  // A customer suspended since: the job fails with the reason, and nothing runs.
  tenants.acme.status = "suspended";
  await assertRejects(() => ev.runStored(jobs[0]), Error, "suspended");
  assertEquals(seen.length, 5);
});

Deno.test("Zen.Events: a micro-app's code emits only its own names, and the event says which app", async () => {
  const { ev } = events();
  const seen: ZenEvent[] = [];
  ev.on("inventory.item.low", (e) => void seen.push(e));
  const refused = await inRequest(
    { microApp: "crm" },
    () => ev.emit("inventory.item.low", {}).then(() => null, (e) => e),
  );
  assertEquals((refused as ZenithError).code, 119, "crm cannot emit inventory's events");
  await inRequest({ microApp: "inventory" }, () => ev.emit("inventory.item.low", {}));
  await ev.idle();
  assertEquals(seen.map((e) => e.app), ["inventory"]);
  // Code of no micro-app (platform code) is not restricted.
  await ev.emit("inventory.item.low", {});
  await ev.idle();
  assertEquals(seen.length, 2);
  assertEquals(seen[1].app, undefined);
});

Deno.test("Zen.Events: a micro-app's Cloud function runs as that app (Zen.Cloud.run)", async () => {
  const { ZenApps, MICRO_APPS } = await import("../../src/core/micro-apps.ts");
  MICRO_APPS.clear();
  ZenApps.define({ id: "crm", functions: "crm_" });
  try {
    let app: string | undefined;
    Zen.Cloud.define("crm_probe", () => {
      app = zenithContext.getStore()?.microApp;
      return Zen.Events.emit("inventory.item.low", {}).then(() => "emitted", (e) => e.code);
    });
    const r = await inRequest(
      { masterKey: true },
      () => Zen.Cloud.run("crm_probe", {}, { master: true } as never),
    );
    assertEquals(app, "crm");
    assertEquals(r, 119);
  } finally {
    MICRO_APPS.clear();
  }
});

Deno.test("Zen.Events: a declared micro-app's names come only from its code; handlers run as the app that registered them", async () => {
  const { ZenApps, MICRO_APPS } = await import("../../src/core/micro-apps.ts");
  MICRO_APPS.clear();
  ZenApps.define({ id: "inventory", functions: "inventory_" });
  try {
    const { ev } = events();
    // Platform code (no micro-app) cannot emit a name a declared micro-app claims; unclaimed names it can.
    const platform = await ev.emit("inventory.item.low", {}).then(() => null, (e) => e);
    assertEquals((platform as ZenithError).code, 119, "inventory.* belongs to inventory");
    await ev.emit("billing.invoice.paid", {});
    // A handler registered by inventory's code runs as inventory, so it may emit inventory's events…
    const ran: Array<string | undefined> = [];
    await inRequest({ microApp: "inventory" }, async () => {
      ev.on("billing.invoice.paid", async () => {
        ran.push(zenithContext.getStore()?.microApp);
        await ev.emit("inventory.item.restock", {});
      });
    });
    // …and one registered by platform code runs as none, whoever emitted.
    ev.on("billing.invoice.paid", () => void ran.push(zenithContext.getStore()?.microApp));
    const restocked: Array<string | undefined> = [];
    ev.on("inventory.item.restock", (e) => void restocked.push(e.app));
    await ev.emit("billing.invoice.paid", {});
    for (let i = 0; i < 3; i++) await ev.idle();
    assertEquals(ran.sort(), ["inventory", undefined].sort());
    assertEquals(restocked, ["inventory"]);
  } finally {
    MICRO_APPS.clear();
  }
});

Deno.test("Zen.API.defineRoute: a route under a micro-app's path prefix runs as that app; others as none", async () => {
  const { ZenApps, MICRO_APPS } = await import("../../src/core/micro-apps.ts");
  const { customRouteTable } = await import("../../src/core/cloud.ts");
  MICRO_APPS.clear();
  ZenApps.define({ id: "memory", functions: "memory_", routes: ["/memory/"] });
  try {
    const seen: Array<string | undefined> = [];
    const probe = async () => {
      seen.push(zenithContext.getStore()?.microApp);
      return new Response("{}");
    };
    Zen.API.defineRoute({ method: "GET", path: "/memory/probe", access: "master", handler: probe });
    Zen.API.defineRoute({ method: "GET", path: "/plain/probe", access: "master", handler: probe });
    const call = (path: string) =>
      inRequest({ microApp: "crm" }, () =>
        customRouteTable.find((r) => r.path === path)!.handler(
          new Request(`http://x${path}`),
          { master: true } as never,
        ));
    await call("/memory/probe");
    await call("/plain/probe");
    assertEquals(seen, ["memory", undefined], "never the caller's app");
  } finally {
    MICRO_APPS.clear();
    for (const path of ["/memory/probe", "/plain/probe"]) {
      const at = customRouteTable.findIndex((r) => r.path === path);
      if (at >= 0) customRouteTable.splice(at, 1);
    }
  }
});

Deno.test("Zen.Apps.define: two micro-apps cannot claim the same functions", async () => {
  const { ZenApps, MICRO_APPS } = await import("../../src/core/micro-apps.ts");
  MICRO_APPS.clear();
  try {
    ZenApps.define({ id: "mem", functions: "memory_" });
    assertThrows(() => ZenApps.define({ id: "mem2", functions: "memory_x" }), Error, "overlap");
    assertThrows(() => ZenApps.define({ id: "mem3", functions: "mem" }), Error, "overlap");
    assertThrows(() => ZenApps.define({ id: "mem4", functions: ["memory_get"] }), Error, "overlap");
    ZenApps.define({ id: "crm", functions: ["crm_a", "crm_b"] });
    assertThrows(() => ZenApps.define({ id: "crm2", functions: ["crm_b"] }), Error, "overlap");
    assertThrows(() => ZenApps.define({ id: "crm3", functions: "crm_" }), Error, "overlap");
    // Redefining the same app, and disjoint ones, are fine.
    ZenApps.define({ id: "mem", functions: "memory_" });
    ZenApps.define({ id: "notes", functions: "notes_" });
    assertEquals(MICRO_APPS.size, 3);
  } finally {
    MICRO_APPS.clear();
  }
});

Deno.test("micro-app routes: prefixes claim whole segments, and two apps cannot claim one path", async () => {
  const { ZenApps, MICRO_APPS, appOfPath, pathUnder } = await import(
    "../../src/core/micro-apps.ts"
  );
  MICRO_APPS.clear();
  try {
    assert(pathUnder("/memory/x", "/memory/") && pathUnder("/memory/x", "/memory"));
    assert(!pathUnder("/memoryx/y", "/memory") && !pathUnder("/memory/x", "/mem"));
    ZenApps.define({ id: "memory", routes: ["/memory/"] });
    assertEquals(appOfPath("/memory/search")?.id, "memory");
    ZenApps.define({ id: "mem", routes: ["/mem"] }); // a sibling segment: no overlap
    assertEquals(appOfPath("/memory/search")?.id, "memory", "/mem does not claim /memory/…");
    assertEquals(appOfPath("/mem/x")?.id, "mem");
    assertThrows(() => ZenApps.define({ id: "m2", routes: ["/memory/sub/"] }), Error, "overlaps");
    assertThrows(() => ZenApps.define({ id: "m3", routes: ["/memory"] }), Error, "overlaps");
  } finally {
    MICRO_APPS.clear();
  }
});

Deno.test("inbound routes: app must own the path or define the route from its own code", async () => {
  const { ZenApps, MICRO_APPS } = await import("../../src/core/micro-apps.ts");
  const { customRouteTable } = await import("../../src/core/cloud.ts");
  MICRO_APPS.clear();
  const route = (path: string, app: string) => ({
    method: "POST" as const,
    path,
    access: "public" as const,
    app,
    tenantFrom: async () => null,
    handler: () => new Response("{}"),
  });
  const log = console.log;
  console.log = () => {};
  try {
    ZenApps.define({ id: "support", routes: ["/support/"] });
    ZenApps.define({ id: "billing", routes: ["/billing/"] });
    Zen.API.defineRoute(route("/support/hooks/a", "support"));
    assertThrows(
      () => Zen.API.defineRoute(route("/support/hooks/b", "billing")),
      Error,
      "belongs to support",
    );
    assertThrows(() => Zen.API.defineRoute(route("/elsewhere/hook", "billing")), Error, "own");
    // From billing's own code (a function of billing defining it), a path of no app is fine.
    await inRequest({ microApp: "billing" }, async () => {
      Zen.API.defineRoute(route("/elsewhere/hook", "billing"));
    });
  } finally {
    console.log = log;
    MICRO_APPS.clear();
    for (const p of ["/support/hooks/a", "/elsewhere/hook"]) {
      const at = customRouteTable.findIndex((r) => r.path === p);
      if (at >= 0) customRouteTable.splice(at, 1);
    }
  }
});

Deno.test("Zen.Events.on: top-level code runs as no app unless { app } names the event's declared app", async () => {
  const { ZenApps, MICRO_APPS } = await import("../../src/core/micro-apps.ts");
  MICRO_APPS.clear();
  ZenApps.define({ id: "inventory", functions: "inventory_" });
  try {
    const { ev } = events();
    const ran: Array<string | undefined> = [];
    ev.on("billing.invoice.paid", () => void ran.push(zenithContext.getStore()?.microApp));
    ev.on(
      "inventory.item.low",
      () => void ran.push(zenithContext.getStore()?.microApp),
      { app: "inventory" },
    );
    // Refused: another app's name, an undeclared app, or from another app's code.
    assertThrows(() => ev.on("billing.invoice.paid", () => {}, { app: "inventory" }), ZenithError);
    assertThrows(() => ev.on("ghost.item.x", () => {}, { app: "ghost" }), ZenithError);
    await inRequest({ microApp: "crm" }, async () => {
      assertThrows(() => ev.on("inventory.item.low", () => {}, { app: "inventory" }), ZenithError);
    });
    await ev.emit("billing.invoice.paid", {});
    await inRequest({ microApp: "inventory" }, () => ev.emit("inventory.item.low", {}));
    await ev.idle();
    assertEquals(ran, [undefined, "inventory"]);
  } finally {
    MICRO_APPS.clear();
  }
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
  // Without a customer, with customers on: only when the code says it means any user, and audited.
  const noTenant = await n.api.send("bob", { body: "hi" }).then(() => null, (e) => e);
  assertEquals((noTenant as ZenithError).code, 119, "no customer and no anyUser: refused");
  // anyUser in the draft (a draft built from a client's input) is dropped, not obeyed: only the options say it.
  const inDraft = await n.api.send("bob", { body: "hi", anyUser: true } as never).then(
    () => null,
    (e) => e,
  );
  assertEquals((inDraft as ZenithError).code, 119, "anyUser in the draft is not obeyed");
  assertEquals((n.db.rows.Notification ?? []).length, 1, "nothing stored for him");
  const lines: string[] = [];
  const log = console.log;
  console.log = (l: string) => void lines.push(l);
  let out: Record<string, unknown>;
  try {
    out = await n.api.send("bob", { body: "hi", extra: "dropped" } as never, { anyUser: true });
  } finally {
    console.log = log;
  }
  assertEquals(out.tenantId, undefined);
  assertEquals(out.extra, undefined, "unknown draft keys are dropped");
  assertEquals(out.anyUser, undefined);
  const audit = lines.map((l) => JSON.parse(l)).find((j) =>
    j["event.action"] === "notifications.send_any_user"
  );
  assertEquals(audit?.["user.target.id"], "bob", "the send to any user is audited");
});

Deno.test("Zen.Notifications: without the multiTenant piece, any user as before (no anyUser needed)", async () => {
  const db = fakeDb();
  // deno-lint-ignore no-explicit-any
  const traits: Record<string, any> = { db };
  Object.assign(traits, (NotificationsTrait as any).create({ traits }));
  const api = createZenNotifications({
    engine: () => ({ notifications: traits.notifications }) as never,
  });
  assertEquals((await api.send("bob", { body: "hi" })).userId, "bob");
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
    ["ana", { body: "x", link: "http:evil.test" }],
    ["ana", { body: "x", link: "https:/evil.test" }],
    ["ana", { body: "x", link: "https:/\\evil.test" }],
    ["ana", { body: "x", link: "java\tscript:alert(1)" }],
    ["ana", { body: "x", link: "/ok\u0000" }],
    ["ana", { body: "x", link: "/a b" }],
    ["ana", { body: "x", link: "\u0001https://evil.test" }],
    ["ana", { body: "x", link: "/\t/evil.test" }],
    ["ana", { body: "x", link: "https:///evil.test" }],
  ];
  for (const [userId, draft] of bad) {
    await assertRejects(
      () => n.api.send(userId, draft as never, { anyUser: true }),
      ZenithError,
      undefined,
      JSON.stringify(draft),
    );
  }
  for (const link of ["/orders/42", "https://app.test/x", "http://localhost:3000/y"]) {
    assertEquals((await n.api.send("ana", { body: "x", link }, { anyUser: true })).link, link);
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
