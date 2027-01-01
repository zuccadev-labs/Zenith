/**
 * CRM routes open to users: the server sets the owner and the ACL, the body is an allowlist, lists filter in the
 * query, a record shared to a workspace is read by its members and changed by its admins and members, another
 * user's record is a 404, and API keys without a session are refused.
 */
import { assertEquals } from "@std/assert";
import { CRMTrait } from "../../src/traits/crm/crm.trait.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

function setup() {
  const db = memDb();
  const t = (CRMTrait as any).create({ traits: { db } });
  return { db, call: routerFor(t.crm_routes), crm: t.crm };
}

const member = (db: any, userId: string, workspaceId: string, role = "member") =>
  db.create("WorkspaceMember", {
    user: { __type: "Pointer", className: "_User", objectId: userId },
    workspaceId,
    role,
    status: "active",
  });

const contact = (name = "Ana") => ({ name, email: `${name.toLowerCase()}@example.test` });

Deno.test("crm: the owner and the ACL are the server's; derived fields are refused", async () => {
  const { call, db } = setup();
  const res = await call(user("u1"), "POST", "/zen/crm/contacts", contact());
  assertEquals(res.status, 201);
  assertEquals(res.body.owner.objectId, "u1");
  assertEquals(res.body.ACL, { u1: { read: true, write: true } });

  for (
    const forged of [
      { ...contact(), owner: { __type: "Pointer", className: "_User", objectId: "u2" } },
      { ...contact(), ownerId: "u2" },
      { ...contact(), score: 99 },
      { ...contact(), ACL: { "*": { read: true } } },
    ]
  ) {
    assertEquals((await call(user("u1"), "POST", "/zen/crm/contacts", forged)).status, 400);
  }
  assertEquals(db.rows.Contact.length, 1);

  // A user shares with another user, and still keeps its own access.
  const shared = await call(user("u1"), "POST", "/zen/crm/contacts", {
    ...contact("Bea"),
    ACL: { u2: { read: true } },
  });
  assertEquals(shared.body.ACL, { u2: { read: true }, u1: { read: true, write: true } });
  assertEquals(
    (await call(user("u2"), "GET", `/zen/crm/contacts/${shared.body.objectId}`)).status,
    200,
  );
  assertEquals(
    (await call(user("u2"), "PUT", `/zen/crm/contacts/${shared.body.objectId}`, { title: "x" }))
      .status,
    403,
  );

  // The master key names the owner.
  const byMaster = await call(master, "POST", "/zen/crm/deals", {
    title: "Big",
    stage: "proposal",
    ownerId: "u3",
  });
  assertEquals(byMaster.status, 201);
  assertEquals(byMaster.body.ACL, { u3: { read: true, write: true } });
  assertEquals(
    (await call(user("u3"), "GET", `/zen/crm/deals/${byMaster.body.objectId}`)).status,
    200,
  );
});

Deno.test("crm: another user's record is a 404 everywhere; lists and the pipeline only show readable ones", async () => {
  const { call, db } = setup();
  const mine =
    (await call(user("u1"), "POST", "/zen/crm/deals", { title: "A", stage: "won", amount: 10 }))
      .body;
  const theirs = (await call(user("u2"), "POST", "/zen/crm/deals", {
    title: "B",
    stage: "won",
    amount: 99,
  })).body;
  // A record written before the routes were open (no ACL) is the master key's.
  await db.create("Deal", { title: "Legacy", stage: "won", amount: 5 });

  for (const [method, body] of [["GET"], ["PUT", { title: "hacked" }], ["DELETE"]] as const) {
    assertEquals(
      (await call(user("u1"), method, `/zen/crm/deals/${theirs.objectId}`, body)).status,
      404,
    );
  }
  assertEquals((await call(user("u1"), "GET", "/zen/crm/deals/nope")).status, 404);

  const list = await call(user("u1"), "GET", "/zen/crm/deals?count=1&limit=1");
  assertEquals(list.body.results.map((d: any) => d.objectId), [mine.objectId]);
  assertEquals(list.body.count, 1);
  // A client `where` cannot widen the filter.
  const widened = await call(
    user("u1"),
    "GET",
    `/zen/crm/deals?where=${
      encodeURIComponent(JSON.stringify({ $or: [{ title: "B" }, { title: "Legacy" }] }))
    }`,
  );
  assertEquals(widened.body.results, []);
  assertEquals(
    (await call(user("u1"), "GET", `/zen/crm/deals?where=${encodeURIComponent('{"$where":"1"}')}`))
      .status,
    400,
  );

  const summary = await call(user("u1"), "GET", "/zen/crm/pipeline/summary");
  assertEquals([summary.body.totalDeals, summary.body.grandTotal], [1, 10]);
  assertEquals((await call(master, "GET", "/zen/crm/pipeline/summary")).body.totalDeals, 3);
  assertEquals((await call(master, "GET", "/zen/crm/deals")).body.results.length, 3);
});

Deno.test("crm: a record shared to a workspace: members read it, admins and members change it, guests only read", async () => {
  const { call, db } = setup();
  await member(db, "u1", "W1");
  await member(db, "u2", "W1", "member");
  await member(db, "u3", "W1", "guest");
  await member(db, "u4", "W2");

  // Only a writer of the workspace shares to it.
  assertEquals(
    (await call(user("u4"), "POST", "/zen/crm/contacts", { ...contact(), workspaceId: "W1" }))
      .status,
    404,
  );
  assertEquals(
    (await call(user("u3"), "POST", "/zen/crm/contacts", { ...contact(), workspaceId: "W1" }))
      .status,
    404,
  );
  const c =
    (await call(user("u1"), "POST", "/zen/crm/contacts", { ...contact(), workspaceId: "W1" }))
      .body;
  const path = `/zen/crm/contacts/${c.objectId}`;
  assertEquals((await call(user("u2"), "GET", path)).status, 200);
  assertEquals((await call(user("u3"), "GET", path)).status, 200);
  assertEquals((await call(user("u4"), "GET", path)).status, 404);
  assertEquals((await call(user("u2"), "PUT", path, { title: "CEO" })).status, 200);
  assertEquals((await call(user("u3"), "PUT", path, { title: "x" })).status, 403);
  // Who sees it is the owner's decision.
  assertEquals((await call(user("u2"), "PUT", path, { workspaceId: null })).status, 403);
  assertEquals((await call(user("u2"), "GET", "/zen/crm/contacts")).body.results.length, 1);
  assertEquals((await call(user("u1"), "PUT", path, { workspaceId: null })).status, 200);
  assertEquals((await call(user("u2"), "GET", path)).status, 404);
});

Deno.test("crm: a lead points at a readable contact; qualify and convert need write access to the lead", async () => {
  const { call } = setup();
  const theirContact = (await call(user("u2"), "POST", "/zen/crm/contacts", contact("Bob"))).body;
  assertEquals(
    (await call(user("u1"), "POST", "/zen/crm/leads", { contactId: theirContact.objectId }))
      .status,
    404,
  );
  const c = (await call(user("u1"), "POST", "/zen/crm/contacts", contact())).body;
  const lead = await call(user("u1"), "POST", "/zen/crm/leads", {
    contactId: c.objectId,
    value: 50_000,
    stage: "qualified",
  });
  assertEquals(lead.status, 201);
  assertEquals(lead.body.contact.objectId, c.objectId);
  const id = lead.body.objectId;

  assertEquals((await call(user("u2"), "POST", `/zen/crm/leads/${id}/qualify`)).status, 404);
  const q = await call(user("u1"), "POST", `/zen/crm/leads/${id}/qualify`);
  assertEquals(q.status, 200);
  assertEquals(q.body.score, 30);
  assertEquals((await call(user("u1"), "PUT", `/zen/crm/leads/${id}`, { score: 100 })).status, 400);

  assertEquals((await call(user("u2"), "POST", `/zen/crm/leads/${id}/convert`, {})).status, 404);
  assertEquals(
    (await call(user("u1"), "POST", `/zen/crm/leads/${id}/convert`, { owner: "u2" })).status,
    400,
  );
  const conv = await call(user("u1"), "POST", `/zen/crm/leads/${id}/convert`, { dealTitle: "Won" });
  assertEquals(conv.status, 200);
  assertEquals(conv.body.deal.ACL, { u1: { read: true, write: true } });
  assertEquals((await call(user("u1"), "GET", `/zen/crm/leads/${id}`)).body.stage, "won");
  assertEquals(
    (await call(user("u2"), "GET", `/zen/crm/deals/${conv.body.deal.objectId}`)).status,
    404,
  );
});

Deno.test("crm: anonymous callers and API keys without a session are refused", async () => {
  const { call } = setup();
  assertEquals((await call(anon, "GET", "/zen/crm/contacts")).status, 401);
  assertEquals((await call(keyOnly, "GET", "/zen/crm/contacts")).status, 403);
  assertEquals(
    (await call(keyOnly, "POST", "/zen/crm/deals", { title: "x", stage: "y" })).status,
    403,
  );
});

Deno.test("crm: wonAt and lostAt follow the stage of the deal, also backwards", async () => {
  const { call } = setup();
  const u = user("u1");
  const isNow = (v: string) => Math.abs(Date.now() - Date.parse(v)) < 5000;
  const made = (await call(u, "POST", "/zen/crm/deals", { title: "A", stage: "proposal" })).body;
  assertEquals([made.wonAt, made.lostAt], [null, null]);
  const move = async (body: Record<string, unknown>, who: any = u) =>
    (await call(who, "PUT", `/zen/crm/deals/${made.objectId}`, body)).body;

  const won = await move({ stage: "won" });
  assertEquals([isNow(won.wonAt), won.lostAt], [true, null]);
  // Saving it again, with the same stage or without one, keeps the date.
  await new Promise((r) => setTimeout(r, 5));
  assertEquals((await move({ stage: "won", title: "B" })).wonAt, won.wonAt);
  assertEquals((await move({ amount: 5 })).wonAt, won.wonAt);
  const lost = await move({ stage: "lost" });
  assertEquals([lost.wonAt, isNow(lost.lostAt)], [null, true]);
  const open = await move({ stage: "negotiation" });
  assertEquals([open.wonAt, open.lostAt], [null, null]);
  // The master key may write the real date; a user may not.
  const dated = await move({ stage: "won", wonAt: "2026-01-02T00:00:00.000Z" }, master);
  assertEquals(dated.wonAt, "2026-01-02T00:00:00.000Z");
  assertEquals(
    (await call(u, "PUT", `/zen/crm/deals/${made.objectId}`, { wonAt: null })).status,
    400,
  );

  const born = await call(u, "POST", "/zen/crm/deals", { title: "C", stage: "won" });
  assertEquals(isNow(born.body.wonAt), true);
  const contact =
    (await call(u, "POST", "/zen/crm/contacts", { name: "N", email: "n@x.test" })).body;
  const lead = (await call(u, "POST", "/zen/crm/leads", { contactId: contact.objectId })).body;
  const converted = await call(u, "POST", `/zen/crm/leads/${lead.objectId}/convert`, {
    stage: "won",
  });
  assertEquals(isNow(converted.body.deal.wonAt), true);
});

Deno.test("crm: a lead makes one deal, converted twice at once or again after a conversion that was cut", async () => {
  const { call, db } = setup();
  const u = user("u1");
  const newLead = async () => {
    const c = (await call(u, "POST", "/zen/crm/contacts", contact())).body;
    return (await call(u, "POST", "/zen/crm/leads", { contactId: c.objectId })).body.objectId;
  };
  const convert = (id: string) => call(u, "POST", `/zen/crm/leads/${id}/convert`, {});
  const stageOf = async (id: string) => (await db.read("Lead", id))!.stage;

  const first = await newLead();
  const both = await Promise.all([convert(first), convert(first)]);
  assertEquals(db.rows.Deal.length, 1);
  for (const r of both.filter((r) => r.status < 400)) {
    assertEquals(r.body.deal.objectId, db.rows.Deal[0].objectId);
  }
  assertEquals(await stageOf(first), "won");
  assertEquals((await convert(first)).status, 400);

  // Without its deal it is still open.
  const second = await newLead();
  const { create, updateIf } = db;
  db.create = () => Promise.reject(new Error("gone"));
  assertEquals((await convert(second)).status, 500);
  db.create = create;
  assertEquals(await stageOf(second), "new");

  // With the deal made and the lead not closed, the next one ends it with that deal.
  db.updateIf = (c, id, cond, data) =>
    data.stage === "won" ? Promise.reject(new Error("gone")) : updateIf(c, id, cond, data);
  assertEquals((await convert(second)).status, 500);
  db.updateIf = updateIf;
  const made = db.rows.Deal[1].objectId;
  assertEquals((await convert(second)).body.deal.objectId, made);
  assertEquals([db.rows.Deal.length, await stageOf(second)], [2, "won"]);
});
