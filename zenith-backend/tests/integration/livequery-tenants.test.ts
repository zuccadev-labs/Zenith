/**
 * LiveQuery and customers (multiTenant, ADR-022) over real WebSockets (Deno.serve on a free port), with a fake schema,
 * sessions, members and API keys: events of an object with `tenantId` reach only that customer's subscribers, the
 * `tenant:<id>` ACL entries, `connect {tenantId}` checked against membership, API keys with `data:subscribe`, and a
 * removed member's sockets closing. Every refusal has its test.
 */
import { assert, assertEquals } from "@std/assert";
import { createLiveQueryServer, type LiveQueryDeps } from "../../src/traits/realtime/livequery.ts";
import type { SocketCaller } from "../../src/core/ws.ts";
import { serve, wsClient } from "./_ws.ts";
import { defineSchema } from "../../src/core/cloud-schema.ts";

// Note is declared tenant-scoped: its objects reach only their customer's connections. Memo is not (ACL only).
defineSchema("Note", {}, { tenantScoped: true });

const ANA: SocketCaller = { master: false, user: { objectId: "ana", roles: [] } };
const BOB: SocketCaller = { master: false, user: { objectId: "bob", roles: [] } };
const EVE: SocketCaller = { master: false, user: { objectId: "eve", roles: [] } };
const SESSIONS: Record<string, SocketCaller> = { "t-ana": ANA, "t-bob": BOB, "t-eve": EVE };
const SCHEMAS: Record<string, any> = {
  Note: { className: "Note" },
  Memo: { className: "Memo" },
};

/** ana: acme (owner); bob: globex; eve: acme and globex. */
function membersRig() {
  const members = new Map<string, string>([
    ["acme:ana", "owner"],
    ["globex:bob", "member"],
    ["acme:eve", "member"],
    ["globex:eve", "member"],
  ]);
  const tenants: Record<string, { status: string }> = {
    acme: { status: "active" },
    globex: { status: "active" },
    frozen: { status: "suspended" },
  };
  return {
    members,
    api: {
      getTenant: async (t: string) => tenants[t] ?? null,
      memberRole: async (t: string, u: string) => members.get(`${t}:${u}`) ?? null,
    },
  };
}

/** API keys by query parameter `key`: their scopes and customer, as the pipeline leaves them on ctx.apiKey. */
const KEYS: Record<string, { id: string; scopes: string[]; tenantId?: string }> = {
  agent: { id: "k-agent", scopes: ["data:subscribe", "data:read"], tenantId: "acme" },
  subOnly: { id: "k-sub", scopes: ["data:subscribe"], tenantId: "acme" },
  reader: { id: "k-reader", scopes: ["data:read"], tenantId: "acme" },
  free: { id: "k-free", scopes: ["data:*"] },
};

function rig(extra: Partial<LiveQueryDeps> = {}, opts: { tenants?: boolean } = {}) {
  const m = membersRig();
  const active = new Set(Object.values(KEYS).map((k) => k.id));
  const lq = createLiveQueryServer({
    schema: { resolve: async (c) => SCHEMAS[c] ?? null },
    authenticate: async (t) => SESSIONS[t] ?? null,
    runTrigger: async () => ({ ran: false }),
    tenants: () => (opts.tenants === false ? null : m.api),
    apiKeyActive: async (id) => active.has(id),
    log: () => {},
    ...extra,
  });
  const srv = serve((req) => {
    const q = new URL(req.url).searchParams;
    const key = q.get("key") ? KEYS[q.get("key")!] : undefined;
    const tenantId = key?.tenantId ?? q.get("tenant") ?? undefined;
    return lq.handleUpgrade(req, {
      appId: "app",
      clientIp: "203.0.113.9",
      ...(q.get("master") === "1" ? { masterKey: true } : {}),
      ...(key
        ? {
          apiKey: { ...key, prefix: "sk", env: "live", appId: "app", name: "k" },
          principal: {
            kind: "apiKey",
            keyId: key.id,
            scopes: key.scopes,
            metadata: {},
            ...(key.tenantId ? { tenantId: key.tenantId } : {}),
          },
        }
        : {}),
      ...(tenantId ? { tenantId } : {}),
    } as any);
  });
  return {
    lq,
    members: m.members,
    revoke: (id: string) => active.delete(id),
    async client(connect: Record<string, unknown>, query = "") {
      const c = await wsClient(srv.url(`/livequery?appId=app${query}`));
      c.send({ op: "connect", applicationId: "app", ...connect });
      return c;
    },
    async stop() {
      lq.closeAll();
      await srv.server.shutdown();
    },
  };
}

const note = (id: string, fields: Record<string, unknown>) => ({
  objectId: id,
  createdAt: "2026-12-11T00:00:00.000Z",
  ...fields,
});

const subscribe = async (
  c: Awaited<ReturnType<ReturnType<typeof rig>["client"]>>,
  id = 1,
  className = "Note",
) => {
  c.send({ op: "subscribe", requestId: id, query: { className, where: {} } });
  return await c.next();
};

Deno.test("livequery tenants: an object with tenantId reaches only that customer's subscribers", async () => {
  const r = rig();
  try {
    const ana = await r.client({ sessionToken: "t-ana", tenantId: "acme" });
    await ana.nextOf("connected");
    assertEquals((await subscribe(ana)).op, "subscribed");
    const bob = await r.client({ sessionToken: "t-bob", tenantId: "globex" });
    await bob.nextOf("connected");
    assertEquals((await subscribe(bob)).op, "subscribed");
    // eve is in both, but this connection acts in globex: acme's objects never reach it.
    const eve = await r.client({ sessionToken: "t-eve", tenantId: "globex" });
    await eve.nextOf("connected");
    assertEquals((await subscribe(eve)).op, "subscribed");

    await r.lq.publish(
      "create",
      "Note",
      note("n1", { tenantId: "acme", ACL: { "*": { r: true } } }),
    );
    assertEquals((await ana.nextOf("create")).object.objectId, "n1");
    assert(
      await bob.silent(),
      "another customer's subscriber hears nothing, even with a public ACL",
    );
    assert(await eve.silent(), "a member of both acting in globex hears nothing of acme");

    // Without tenantId, in a tenant-scoped class: no customer's connection hears it.
    await r.lq.publish("create", "Note", note("n2", { ACL: { "*": { r: true } } }));
    assert(await ana.silent());
    assert(await bob.silent());
    assert(await eve.silent());

    // A tenantId that is not a string matches nobody (fail closed).
    await r.lq.publish("create", "Note", note("n3", { tenantId: 7, ACL: { "*": { r: true } } }));
    assert(await ana.silent());
    await Promise.all([ana.close(), bob.close(), eve.close()]);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery tenants: tenant:<id> ACL entries are read by that customer's members only", async () => {
  const r = rig();
  try {
    const ana = await r.client({ sessionToken: "t-ana", tenantId: "acme" });
    await ana.nextOf("connected");
    await subscribe(ana, 1, "Memo");
    const eveAcme = await r.client({ sessionToken: "t-eve", tenantId: "acme" });
    await eveAcme.nextOf("connected");
    await subscribe(eveAcme, 1, "Memo");
    const eveNoTenant = await r.client({ sessionToken: "t-eve" });
    await eveNoTenant.nextOf("connected");
    await subscribe(eveNoTenant, 1, "Memo");
    const bob = await r.client({ sessionToken: "t-bob", tenantId: "globex" });
    await bob.nextOf("connected");
    await subscribe(bob, 1, "Memo");

    await r.lq.publish("create", "Memo", note("s1", { ACL: { "tenant:acme": { r: true } } }));
    assertEquals((await ana.nextOf("create")).object.objectId, "s1");
    assertEquals((await eveAcme.nextOf("create")).object.objectId, "s1");
    assert(await eveNoTenant.silent(), "a member that chose no customer holds no tenant:<id>");
    assert(await bob.silent(), "another customer's member does not hold tenant:acme");
    await Promise.all([ana.close(), eveAcme.close(), eveNoTenant.close(), bob.close()]);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery tenants: connect refuses a customer the caller is not in, unknown, suspended, malformed or off", async () => {
  const r = rig();
  try {
    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ sessionToken: "t-bob", tenantId: "acme" }, 119, "not a member"],
      [{ sessionToken: "t-ana", tenantId: "nope" }, 101, "Tenant not found"],
      [{ sessionToken: "t-ana", tenantId: "frozen" }, 119, "suspended"],
      [{ sessionToken: "t-ana", tenantId: "../x" }, 102, "tenant id"],
      [{ tenantId: "acme" }, 209, "Authentication required"],
    ];
    for (const [msg, code, text] of cases) {
      const c = await r.client(msg);
      const err = await c.nextOf("error");
      assertEquals(err.code, code, JSON.stringify(msg));
      assert(String(err.error).includes(text), err.error);
      assertEquals((await c.closed).code, 4003);
    }
  } finally {
    await r.stop();
  }
  // Without the multiTenant piece no customer can be named.
  const off = rig({}, { tenants: false });
  try {
    const c = await off.client({ sessionToken: "t-ana", tenantId: "acme" });
    assertEquals((await c.nextOf("error")).code, 119);
    assertEquals((await c.closed).code, 4003);
  } finally {
    await off.stop();
  }
});

Deno.test("livequery tenants: a second session in a customer's connection must be a member too", async () => {
  const r = rig();
  try {
    const ana = await r.client({ sessionToken: "t-ana", tenantId: "acme" });
    await ana.nextOf("connected");
    ana.send({
      op: "subscribe",
      requestId: 2,
      sessionToken: "t-bob",
      query: { className: "Note", where: {} },
    });
    const err = await ana.nextOf("error");
    assertEquals([err.requestId, err.code], [2, 119]);
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery keys: data:subscribe opens subscriptions without a session, in its customer only", async () => {
  const r = rig();
  try {
    const agent = await r.client({}, "&key=agent");
    await agent.nextOf("connected");
    assertEquals((await subscribe(agent)).op, "subscribed");
    await r.lq.publish("create", "Note", note("a1", { tenantId: "acme" }));
    assertEquals((await agent.nextOf("create")).object.objectId, "a1");
    await r.lq.publish("create", "Note", note("a2", { tenantId: "globex" }));
    assert(await agent.silent(), "a key never hears another customer's objects");
    await r.lq.publish(
      "create",
      "Note",
      note("a3", { tenantId: "acme", ACL: { ana: { r: true } } }),
    );
    assert(await agent.silent(), "nor objects whose ACL does not name it");
    await r.lq.publish(
      "create",
      "Note",
      note("a4", { tenantId: "acme", ACL: { "tenant:acme": { r: true } } }),
    );
    assertEquals((await agent.nextOf("create")).object.objectId, "a4");

    // A key cannot name another customer.
    const other = await r.client({ tenantId: "globex" }, "&key=agent");
    const err = await other.nextOf("error");
    assertEquals(err.code, 119);
    assertEquals((await other.closed).code, 4003);
    await agent.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery keys: a key without data:subscribe, or no credential, cannot subscribe", async () => {
  const r = rig();
  try {
    // data:subscribe alone reads nothing: it needs data:read too.
    const subOnly = await r.client({}, "&key=subOnly");
    await subOnly.nextOf("connected");
    const e0 = await subscribe(subOnly);
    assertEquals([e0.op, e0.code], ["error", 119]);
    assert(String(e0.error).includes("data:read"));
    await subOnly.close();
    const reader = await r.client({}, "&key=reader");
    await reader.nextOf("connected");
    const err = await subscribe(reader);
    assertEquals([err.op, err.code], ["error", 119]);
    assert(String(err.error).includes("data:subscribe"));
    const anon = await r.client({});
    await anon.nextOf("connected");
    const err2 = await subscribe(anon);
    assertEquals([err2.op, err2.code], ["error", 209]);
    await Promise.all([reader.close(), anon.close()]);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery keys: data:* covers data:subscribe; a key without a customer sees no customer's objects", async () => {
  const r = rig();
  try {
    const free = await r.client({}, "&key=free");
    await free.nextOf("connected");
    assertEquals((await subscribe(free)).op, "subscribed");
    await r.lq.publish("create", "Note", note("f1", { tenantId: "acme" }));
    assert(await free.silent());
    // Nor untagged ones of a tenant-scoped class: without a customer, it sees none of the class.
    await r.lq.publish("create", "Note", note("f2", {}));
    assert(await free.silent());
    // A class that is not tenant-scoped: the key sees what its ACL lets it.
    await subscribe(free, 2, "Memo");
    await r.lq.publish("create", "Memo", note("f3", {}));
    assertEquals((await free.nextOf("create")).object.objectId, "f3");
    await free.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery keys: a revoked key closes its socket at the recheck", async () => {
  const r = rig({ limits: { sessionRecheckMs: 50 } });
  try {
    const agent = await r.client({}, "&key=agent");
    await agent.nextOf("connected");
    await subscribe(agent);
    r.revoke("k-agent");
    const err = await agent.nextOf("error", 3000);
    assertEquals(err.code, 209);
    assertEquals((await agent.closed).code, 4001);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery tenants: removing a member (a _TenantMember delete) closes its sockets in that customer only", async () => {
  const r = rig();
  try {
    const eveAcme = await r.client({ sessionToken: "t-eve", tenantId: "acme" });
    await eveAcme.nextOf("connected");
    await subscribe(eveAcme);
    const eveGlobex = await r.client({ sessionToken: "t-eve", tenantId: "globex" });
    await eveGlobex.nextOf("connected");
    await subscribe(eveGlobex);
    // ana's connection carries a subscription of eve's session: only that one goes.
    const ana = await r.client({ sessionToken: "t-ana", tenantId: "acme" });
    await ana.nextOf("connected");
    await subscribe(ana, 1);
    ana.send({
      op: "subscribe",
      requestId: 2,
      sessionToken: "t-eve",
      query: { className: "Note", where: {} },
    });
    assertEquals((await ana.nextOf("subscribed")).requestId, 2);

    r.members.delete("acme:eve");
    await r.lq.publish("delete", "_TenantMember", {
      objectId: "m1",
      tenantId: "acme",
      userId: "eve",
    });
    const err = await eveAcme.nextOf("error");
    assertEquals(err.code, 119);
    assertEquals((await eveAcme.closed).code, 4003);
    const dropped = await ana.nextOf("error");
    assertEquals([dropped.requestId, dropped.code], [2, 119]);

    await r.lq.publish("create", "Note", note("x1", { tenantId: "acme" }));
    const ev = await ana.nextOf("create");
    assertEquals(ev.requestId, 1, "only ana's own subscription remains");
    assert(await ana.silent());
    await r.lq.publish("create", "Note", note("x2", { tenantId: "globex" }));
    assertEquals((await eveGlobex.nextOf("create")).object.objectId, "x2");
    await Promise.all([ana.close(), eveGlobex.close()]);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery: a deleted _User (the auth purge sync) closes its sockets everywhere and ends its subscriptions on others' sockets", async () => {
  const r = rig();
  try {
    const eveAcme = await r.client({ sessionToken: "t-eve", tenantId: "acme" });
    await eveAcme.nextOf("connected");
    await subscribe(eveAcme);
    const eveGlobex = await r.client({ sessionToken: "t-eve", tenantId: "globex" });
    await eveGlobex.nextOf("connected");
    const ana = await r.client({ sessionToken: "t-ana", tenantId: "acme" });
    await ana.nextOf("connected");
    await subscribe(ana, 1);
    ana.send({
      op: "subscribe",
      requestId: 2,
      sessionToken: "t-eve",
      query: { className: "Note", where: {} },
    });
    assertEquals((await ana.nextOf("subscribed")).requestId, 2);

    await r.lq.publish("delete", "_User", { objectId: "eve" });
    assertEquals((await eveAcme.nextOf("error")).code, 209);
    assertEquals((await eveAcme.closed).code, 4001);
    assertEquals((await eveGlobex.closed).code, 4001);
    const dropped = await ana.nextOf("error");
    assertEquals([dropped.requestId, dropped.code], [2, 209]);
    await r.lq.publish("create", "Note", note("x1", { tenantId: "acme" }));
    assertEquals((await ana.nextOf("create")).requestId, 1, "only ana's own subscription remains");
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery tenants: a member removed on another replica loses its socket at the recheck", async () => {
  const r = rig({ limits: { sessionRecheckMs: 50 } });
  try {
    const eve = await r.client({ sessionToken: "t-eve", tenantId: "acme" });
    await eve.nextOf("connected");
    await subscribe(eve);
    r.members.delete("acme:eve");
    const err = await eve.nextOf("error", 3000);
    assertEquals(err.code, 119);
    assertEquals((await eve.closed).code, 4003);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery tenants: an object moved to another customer leaves without its new fields", async () => {
  const r = rig();
  try {
    const ana = await r.client({ sessionToken: "t-ana", tenantId: "acme" });
    await ana.nextOf("connected");
    await subscribe(ana);
    const before = note("m1", { tenantId: "acme", secret: "old", ACL: { "*": { r: true } } });
    const after = { ...before, tenantId: "globex", secret: "globex data" };
    await r.lq.publish("update", "Note", after, before);
    const ev = await ana.nextOf("leave");
    assertEquals(ev.object.objectId, "m1");
    assertEquals(ev.object.secret, undefined, "the new customer's fields never reach the old one");
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery tenants: the master key sees every customer unless it chose one", async () => {
  const r = rig();
  try {
    const all = await r.client({}, "&master=1");
    await all.nextOf("connected");
    await subscribe(all);
    const acme = await r.client({ tenantId: "acme" }, "&master=1");
    await acme.nextOf("connected");
    await subscribe(acme);
    await r.lq.publish("create", "Note", note("g1", { tenantId: "globex" }));
    assertEquals((await all.nextOf("create")).object.objectId, "g1");
    assert(await acme.silent(), "a master connection that chose acme hears only acme");
    await Promise.all([all.close(), acme.close()]);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery tenants: without the multiTenant piece, tenantId is an ordinary field; scoped classes stay closed", async () => {
  const r = rig({}, { tenants: false });
  try {
    const ana = await r.client({ sessionToken: "t-ana" });
    await ana.nextOf("connected");
    await subscribe(ana, 1, "Memo");
    await subscribe(ana, 2, "Note");
    await r.lq.publish(
      "create",
      "Memo",
      note("o1", { tenantId: "acme", ACL: { ana: { r: true } } }),
    );
    assertEquals((await ana.nextOf("create")).object.objectId, "o1");
    await r.lq.publish("create", "Memo", note("o2", { ACL: { "tenant:acme": { r: true } } }));
    assert(await ana.silent(), "and nobody holds tenant:<id>");
    // A tenant-scoped class with no customer to act in: no connection hears it (fail closed), as /classes.
    await r.lq.publish(
      "create",
      "Note",
      note("o3", { tenantId: "acme", ACL: { "*": { r: true } } }),
    );
    await r.lq.publish("create", "Note", note("o4", { ACL: { "*": { r: true } } }));
    assert(await ana.silent());
    await ana.close();
  } finally {
    await r.stop();
  }
});

Deno.test("livequery tenants: a class not declared tenant-scoped keeps the ACL as its only filter", async () => {
  const r = rig();
  try {
    const ana = await r.client({ sessionToken: "t-ana", tenantId: "acme" });
    await ana.nextOf("connected");
    await subscribe(ana, 1, "Memo");
    const bob = await r.client({ sessionToken: "t-bob" });
    await bob.nextOf("connected");
    await subscribe(bob, 1, "Memo");
    // A field named tenantId means nothing in Memo: the public ACL lets both see it, as before customers.
    await r.lq.publish(
      "create",
      "Memo",
      note("p1", { tenantId: "globex", ACL: { "*": { r: true } } }),
    );
    assertEquals((await ana.nextOf("create")).object.objectId, "p1");
    assertEquals((await bob.nextOf("create")).object.objectId, "p1");
    // In the tenant-scoped Note, a subscriber without a customer hears nothing, with or without a tenantId.
    await subscribe(bob, 2, "Note");
    await r.lq.publish("create", "Note", note("p2", { ACL: { "*": { r: true } } }));
    await r.lq.publish(
      "create",
      "Note",
      note("p3", { tenantId: "globex", ACL: { "*": { r: true } } }),
    );
    assert(await bob.silent(), "a connection without a customer sees none of a scoped class");
    await Promise.all([ana.close(), bob.close()]);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery tenants: a customer suspended since closes its sockets at the recheck, key-only ones too", async () => {
  const tenants: Record<string, { status: string }> = { acme: { status: "active" } };
  const r = rig({
    limits: { sessionRecheckMs: 50 },
    tenants: () => ({
      getTenant: async (t: string) => tenants[t] ?? null,
      memberRole: async (t: string, u: string) => (t === "acme" && u === "ana" ? "owner" : null),
    }),
  });
  try {
    const agent = await r.client({}, "&key=agent");
    await agent.nextOf("connected");
    await subscribe(agent);
    const ana = await r.client({ sessionToken: "t-ana", tenantId: "acme" });
    await ana.nextOf("connected");
    await subscribe(ana);
    tenants.acme.status = "suspended";
    assertEquals((await agent.nextOf("error", 3000)).code, 119);
    assertEquals((await agent.closed).code, 4003);
    assertEquals((await ana.nextOf("error", 3000)).code, 119);
    assertEquals((await ana.closed).code, 4003);
  } finally {
    await r.stop();
  }
});

Deno.test("livequery tenants: the operator watches a customer when it asks, audited; not a superadmin is refused", async () => {
  const supers = new Set(["bob"]);
  const r = rig({
    limits: { sessionRecheckMs: 50 },
    isOperator: async (u: string) => supers.has(u),
  });
  const lines: string[] = [];
  const log = console.log;
  console.log = (l: string) => void lines.push(l);
  try {
    // eve is no superadmin: refused, and audited.
    const eve = await r.client({ sessionToken: "t-eve", tenantId: "frozen", actAsOperator: true });
    assertEquals((await eve.nextOf("error")).code, 119);
    const notMember = await r.client({
      sessionToken: "t-ana",
      tenantId: "globex",
      actAsOperator: true,
    });
    assertEquals((await notMember.nextOf("error")).code, 119);
    assertEquals((await notMember.closed).code, 4003);
    // Without asking, bob (superadmin, not a member of acme) is refused as before.
    const plain = await r.client({ sessionToken: "t-bob", tenantId: "acme" });
    assertEquals((await plain.nextOf("error")).code, 119);
    const op = await r.client({ sessionToken: "t-bob", tenantId: "acme", actAsOperator: true });
    await op.nextOf("connected");
    assertEquals((await subscribe(op)).op, "subscribed");
    await r.lq.publish(
      "create",
      "Note",
      note("op1", { tenantId: "acme", ACL: { "*": { r: true } } }),
    );
    assertEquals((await op.nextOf("create")).object.objectId, "op1");
    await r.lq.publish(
      "create",
      "Note",
      note("op2", { tenantId: "globex", ACL: { "*": { r: true } } }),
    );
    assert(await op.silent(), "only the customer it watches");
    await r.lq.publish(
      "create",
      "Note",
      note("op3", { tenantId: "acme", ACL: { "tenant:acme": { r: true } } }),
    );
    assert(await op.silent(), "the operator does not hold the customer's tenant:<id>");
    const audit = lines.map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    }).filter((j) => j?.["event.action"] === "tenant.act_as_operator");
    assert(audit.some((a) => a["user.id"] === "bob" && a["event.outcome"] === "success"));
    assert(audit.every((a) => a["client.ip"] === "203.0.113.9"), "with the client's address");
    assert(audit.some((a) => a["user.id"] === "ana" && a["event.outcome"] === "failure"));
    // No longer superadmin: closed at the recheck.
    supers.delete("bob");
    assertEquals((await op.nextOf("error", 3000)).code, 119);
    assertEquals((await op.closed).code, 4003);
  } finally {
    console.log = log;
    await r.stop();
  }
});
