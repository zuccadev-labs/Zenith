/**
 * Saved views open to users: the server sets the owner, the body is an allowlist, a user reads its own views
 * and those shared to a workspace where it is an active member, and only the owner (or the master key) changes
 * or deletes one. Another user's private view is a 404.
 */
import { assertEquals } from "@std/assert";
import { ViewsTrait } from "../../src/traits/views/views.trait.ts";
import { anon, keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

function setup() {
  const db = memDb();
  const v = (ViewsTrait as any).create({ traits: { db } });
  return { db, call: routerFor(v.views_routes) };
}

const member = (db: any, userId: string, workspaceId: string, status = "active") =>
  db.create("WorkspaceMember", {
    user: { __type: "Pointer", className: "_User", objectId: userId },
    workspaceId,
    role: "member",
    status,
  });

Deno.test("views: the owner is the session user, never the body", async () => {
  const { call, db } = setup();
  const res = await call(user("u1"), "POST", "/zen/views", {
    name: "Mine",
    objectType: "Deal",
    filters: [{ fieldName: "stage", operator: "eq", value: "won" }],
  });
  assertEquals(res.status, 201);
  assertEquals(res.body.owner.objectId, "u1");
  assertEquals(res.body.filters.length, 1);

  // `owner` (or `ownerId`) from a user is refused, not stored.
  const forged = await call(user("u1"), "POST", "/zen/views", {
    name: "x",
    objectType: "Deal",
    owner: { __type: "Pointer", className: "_User", objectId: "u2" },
  });
  assertEquals(forged.status, 400);
  assertEquals(
    (await call(user("u1"), "POST", "/zen/views", { name: "x", objectType: "Deal", ownerId: "u2" }))
      .status,
    400,
  );
  // Sub-items are allowlisted too.
  assertEquals(
    (await call(user("u1"), "POST", "/zen/views", {
      name: "x",
      objectType: "Deal",
      sorts: [{ fieldName: "a", view: "evil" }],
    })).status,
    400,
  );
  assertEquals(db.rows.ZenithView.length, 1);

  // The master key may name the owner.
  const byMaster = await call(master, "POST", "/zen/views", {
    name: "Assigned",
    objectType: "Deal",
    ownerId: "u2",
  });
  assertEquals(byMaster.body.owner.objectId, "u2");
});

Deno.test("views: another user's private view is a 404 everywhere; lists only show what the caller may read", async () => {
  const { call } = setup();
  const mine = (await call(user("u1"), "POST", "/zen/views", { name: "A", objectType: "Deal" }))
    .body;
  const theirs = (await call(user("u2"), "POST", "/zen/views", { name: "B", objectType: "Deal" }))
    .body;

  assertEquals((await call(user("u1"), "GET", `/zen/views/${theirs.objectId}`)).status, 404);
  assertEquals(
    (await call(user("u1"), "PUT", `/zen/views/${theirs.objectId}`, { name: "hacked" })).status,
    404,
  );
  assertEquals((await call(user("u1"), "DELETE", `/zen/views/${theirs.objectId}`)).status, 404);

  const list = await call(user("u1"), "GET", "/zen/views?objectType=Deal");
  assertEquals(list.body.results.map((x: any) => x.objectId), [mine.objectId]);
  const all = await call(master, "GET", "/zen/views?objectType=Deal");
  assertEquals(all.body.results.length, 2);

  assertEquals(
    (await call(user("u1"), "PUT", `/zen/views/${mine.objectId}`, { name: "renamed" })).body.name,
    "renamed",
  );
  assertEquals((await call(user("u1"), "DELETE", `/zen/views/${mine.objectId}`)).status, 204);
});

Deno.test("views: shared to a workspace, its active members read it and only the owner changes it", async () => {
  const { call, db } = setup();
  await member(db, "u1", "w1");
  await member(db, "u2", "w1");
  await member(db, "u3", "w1", "suspended");

  // Sharing needs a workspace the owner belongs to.
  assertEquals(
    (await call(user("u1"), "POST", "/zen/views", {
      name: "S",
      objectType: "Deal",
      isShared: true,
    }))
      .status,
    400,
  );
  assertEquals(
    (await call(user("u1"), "POST", "/zen/views", {
      name: "S",
      objectType: "Deal",
      isShared: true,
      workspaceId: "w9",
    })).status,
    404,
  );
  const shared = (await call(user("u1"), "POST", "/zen/views", {
    name: "S",
    objectType: "Deal",
    isShared: true,
    workspaceId: "w1",
  })).body;

  assertEquals((await call(user("u2"), "GET", `/zen/views/${shared.objectId}`)).status, 200);
  assertEquals(
    (await call(user("u2"), "GET", "/zen/views?objectType=Deal")).body.results.length,
    1,
  );
  assertEquals(
    (await call(user("u2"), "PUT", `/zen/views/${shared.objectId}`, { name: "x" })).status,
    403,
  );
  assertEquals((await call(user("u2"), "DELETE", `/zen/views/${shared.objectId}`)).status, 403);
  // A suspended member or an outsider does not see it.
  assertEquals((await call(user("u3"), "GET", `/zen/views/${shared.objectId}`)).status, 404);
  assertEquals((await call(user("u4"), "GET", `/zen/views/${shared.objectId}`)).status, 404);

  // A view shared without a workspace (only the master key makes those) is read by every user.
  const global = (await call(master, "POST", "/zen/views", {
    name: "G",
    objectType: "Deal",
    isShared: true,
  })).body;
  assertEquals((await call(user("u4"), "GET", `/zen/views/${global.objectId}`)).status, 200);
  assertEquals(
    (await call(user("u4"), "PUT", `/zen/views/${global.objectId}`, { name: "x" })).status,
    403,
  );
});

Deno.test("views: anonymous callers and API keys without a session are refused", async () => {
  const { call } = setup();
  assertEquals((await call(anon, "GET", "/zen/views?objectType=Deal")).status, 401);
  assertEquals(
    (await call(keyOnly, "POST", "/zen/views", { name: "x", objectType: "Deal" })).status,
    403,
  );
});

Deno.test("views: a list reads from the database only what the caller may see", async () => {
  const { call, db } = setup();
  await member(db, "u1", "ws1");
  const view = (name: string, owner: string, extra = {}) =>
    db.create("ZenithView", {
      name,
      objectType: "Deal",
      owner: { __type: "Pointer", className: "_User", objectId: owner },
      isShared: false,
      ...extra,
    });
  await view("theirs", "u2");
  await view("b mine", "u1", { position: 2 });
  await view("a shared", "u2", { isShared: true, workspaceId: "ws1", position: 1 });
  await view("another team's", "u2", { isShared: true, workspaceId: "ws2" });
  await view("for all", "u2", { isShared: true, position: 3 });
  const read: string[] = [];
  const find = db.find;
  db.find = async (c, where, opts) => {
    const rows = await find(c, where, opts);
    if (c === "ZenithView") read.push(...rows.map((r) => r.name));
    return rows;
  };
  const { body } = await call(user("u1"), "GET", "/zen/views?objectType=Deal");
  assertEquals(body.results.map((v: any) => v.name), ["a shared", "b mine", "for all"]);
  assertEquals(read.length, 3);
});
