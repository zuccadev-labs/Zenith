/**
 * Tags open to users: personal tags are their owner's, workspace tags are read and assigned by active members and
 * managed by admins, global (and legacy) tags are the master key's. Assignments only touch records the caller
 * can read through /classes. The migration marks old tags global, idempotently, and rolls back.
 */
import { assertEquals } from "@std/assert";
import { FavoritesTagsTrait, scopeOf } from "../../src/traits/favtags/favtags.trait.ts";
import {
  scopeLegacyTags,
  tagScopeMigration,
  unscopeLegacyTags,
} from "../../src/traits/favtags/favtags-migrations.ts";
import { master, memDb, routerFor, user } from "./_route_harness.ts";

type Doc = Record<string, any>;

function setup() {
  const db = memDb();
  const registered: any[] = [];
  const schema = {
    resolve: async (c: string) =>
      c === "Project"
        ? { className: c, clp: {} }
        : c === "Vault"
        ? { className: c, clp: { get: {} } }
        : null,
  };
  const f = (FavoritesTagsTrait as any).create({
    traits: { db, schema, migrations: { register: (m: any) => registered.push(m) } },
  });
  const call = routerFor(f.favtags_routes);
  return { db, call, registered };
}

async function seed(db: ReturnType<typeof memDb>) {
  // ws1: u1 admin, u2 member, u4 suspended. u3 outside.
  for (
    const [u, role, status] of [["u1", "admin", "active"], ["u2", "member", "active"], [
      "u4",
      "member",
      "suspended",
    ]]
  ) {
    await db.create("WorkspaceMember", {
      workspaceId: "ws1",
      user: { __type: "Pointer", className: "_User", objectId: u },
      role,
      status,
    });
  }
  const pub = await db.create("Project", { name: "public project" });
  const priv = await db.create("Project", { name: "u1 only", ACL: { u1: { r: true, w: true } } });
  const vault = await db.create("Vault", { name: "closed by CLP" });
  return { pub: pub.objectId, priv: priv.objectId, vault: vault.objectId };
}

Deno.test("tags: a personal tag is its owner's; others get a 404", async () => {
  const { call, db } = setup();
  const t = await call(user("u3"), "POST", "/zen/tags", { name: "mine", color: "#ff0000" });
  assertEquals(t.status, 201);
  assertEquals(t.body.scope, "personal");
  assertEquals(t.body.owner.objectId, "u3");

  assertEquals((await call(user("u3"), "GET", "/zen/tags")).body.results.map((x: Doc) => x.name), [
    "mine",
  ]);
  assertEquals((await call(user("u2"), "GET", "/zen/tags")).body.results, []);
  for (
    const [m, path, body] of [
      ["PUT", `/zen/tags/${t.body.objectId}`, { name: "x" }],
      ["DELETE", `/zen/tags/${t.body.objectId}`, undefined],
      ["GET", `/zen/tags/${t.body.objectId}/records`, undefined],
    ] as const
  ) {
    assertEquals((await call(user("u2"), m, path, body)).status, 404, `${m} ${path}`);
  }
  assertEquals(db.rows.Tag[0].name, "mine");

  // The server sets scope, owner and createdBy; a client cannot.
  assertEquals(
    (await call(user("u3"), "POST", "/zen/tags", { name: "x", owner: "u2" })).status,
    400,
  );
  assertEquals(
    (await call(user("u3"), "POST", "/zen/tags", { name: "x", scope: "global" })).status,
    400,
  );
  assertEquals(
    (await call(user("u3"), "POST", "/zen/tags", { name: "x", color: "red;}" })).status,
    400,
  );
});

Deno.test("tags: workspace tags are read by active members and managed by admins", async () => {
  const { call, db } = setup();
  await seed(db);
  assertEquals(
    (await call(user("u2"), "POST", "/zen/tags", { name: "team", workspaceId: "ws1" })).status,
    403,
    "a member does not create workspace tags",
  );
  assertEquals(
    (await call(user("u3"), "POST", "/zen/tags", { name: "team", workspaceId: "ws1" })).status,
    404,
    "an outsider does not learn the workspace exists",
  );
  const t = await call(user("u1"), "POST", "/zen/tags", { name: "team", workspaceId: "ws1" });
  assertEquals(t.body.scope, "workspace");
  const id = t.body.objectId;

  const names = async (u: string, q = "") =>
    (await call(user(u), "GET", `/zen/tags${q}`)).body?.results?.map((x: Doc) => x.name);
  assertEquals(await names("u2"), ["team"]);
  assertEquals(await names("u2", "?workspaceId=ws1"), ["team"]);
  assertEquals(await names("u3"), []);
  assertEquals((await call(user("u3"), "GET", "/zen/tags?workspaceId=ws1")).status, 404);
  assertEquals(await names("u4"), [], "a suspended member reads nothing");

  assertEquals((await call(user("u2"), "PUT", `/zen/tags/${id}`, { name: "x" })).status, 403);
  assertEquals((await call(user("u3"), "PUT", `/zen/tags/${id}`, { name: "x" })).status, 404);
  assertEquals((await call(user("u1"), "PUT", `/zen/tags/${id}`, { name: "crew" })).status, 200);
  assertEquals((await call(user("u2"), "DELETE", `/zen/tags/${id}`)).status, 403);
  assertEquals((await call(user("u1"), "DELETE", `/zen/tags/${id}`)).status, 200);
});

Deno.test("tags: assignments only touch records the caller can read", async () => {
  const { call, db } = setup();
  const r = await seed(db);
  const t =
    (await call(user("u1"), "POST", "/zen/tags", { name: "team", workspaceId: "ws1" })).body;
  const assign = (u: string, targetClassName: string, targetId: unknown) =>
    call(user(u), "POST", `/zen/tags/${t.objectId}/assign`, { targetClassName, targetId });

  assertEquals((await assign("u2", "Project", r.pub)).status, 201);
  assertEquals((await assign("u2", "Project", r.priv)).status, 404, "u2 cannot read it");
  assertEquals((await assign("u1", "Project", r.priv)).status, 201);
  assertEquals((await assign("u1", "Vault", r.vault)).status, 404, "CLP get closed");
  assertEquals((await assign("u1", "_User", "u1")).status, 404, "server class");
  assertEquals((await assign("u1", "Project", { $ne: null })).status, 400);
  assertEquals((await assign("u3", "Project", r.pub)).status, 404, "u3 cannot read the tag");

  const records = async (u: string) =>
    (await call(user(u), "GET", `/zen/tags/${t.objectId}/records`)).body.results
      .map((a: Doc) => a.targetId).sort();
  assertEquals(await records("u1"), [r.pub, r.priv].sort());
  assertEquals(await records("u2"), [r.pub], "the private project is filtered out");
  assertEquals(
    (await call(master, "GET", `/zen/tags/${t.objectId}/records`)).body.results.length,
    2,
  );

  // Tags of a record: only if the record is readable, and only the tags the caller may read.
  const personal = (await call(user("u2"), "POST", "/zen/tags", { name: "u2 private" })).body;
  await call(user("u2"), "POST", `/zen/tags/${personal.objectId}/assign`, {
    targetClassName: "Project",
    targetId: r.pub,
  });
  const on = async (
    u: string,
    id: string,
  ) => (await call(user(u), "GET", `/zen/tags/record/Project/${id}`));
  assertEquals((await on("u1", r.pub)).body.results.map((x: Doc) => x.name), ["team"]);
  assertEquals(
    (await on("u2", r.pub)).body.results.map((x: Doc) => x.name).sort(),
    ["team", "u2 private"],
  );
  assertEquals((await on("u2", r.priv)).status, 404);

  assertEquals(
    (await call(user("u2"), "POST", `/zen/tags/${t.objectId}/unassign`, {
      targetClassName: "Project",
      targetId: r.priv,
    })).status,
    404,
    "nor can it unassign from a record it cannot read",
  );
  assertEquals(db.rows.TagAssignment.length, 3);
});

Deno.test("tags: global and legacy tags are the master key's", async () => {
  const { call, db } = setup();
  const legacy = await db.create("Tag", { name: "old", workspaceId: "ws1" });
  await seed(db);
  const g = await call(master, "POST", "/zen/tags", { name: "global" });
  assertEquals(g.body.scope, "global");
  assertEquals(scopeOf(legacy), "global");
  for (const id of [legacy.objectId, g.body.objectId]) {
    assertEquals((await call(user("u1"), "PUT", `/zen/tags/${id}`, { name: "x" })).status, 404);
  }
  assertEquals(await (await call(user("u1"), "GET", "/zen/tags?workspaceId=ws1")).body.results, []);
  assertEquals((await call(master, "GET", "/zen/tags")).body.results.length, 2);
});

Deno.test("tags migration: old tags become global, idempotent, and roll back", async () => {
  const { db, registered } = setup();
  assertEquals(registered.map((m) => m.name), ["favtags_001_tag_scope"]);
  await db.create("Tag", { name: "a" });
  await db.create("Tag", { name: "b", workspaceId: "ws1" });
  await db.create("Tag", { name: "c", scope: "personal", owner: { objectId: "u1" } });
  const find = async (c: string, w: Doc = {}, o: { limit?: number; skip?: number } = {}) =>
    (await db.find(c, w)).slice(o.skip ?? 0, (o.skip ?? 0) + (o.limit ?? 1e9));
  const mdb = {
    find,
    update: async (c: string, f: Doc, data: Doc) => {
      const r = db.rows[c].find((x) => x.objectId === f.objectId)!;
      for (const [k, v] of Object.entries(data)) {
        if (v?.__op === "Delete") delete r[k];
        else r[k] = v;
      }
    },
  };
  assertEquals(await scopeLegacyTags(mdb), { scoped: 2 });
  assertEquals(await scopeLegacyTags(mdb), { scoped: 0 }, "idempotent");
  assertEquals(db.rows.Tag.map((t) => t.scope), ["global", "global", "personal"]);
  assertEquals(await unscopeLegacyTags(mdb), { restored: 2 });
  assertEquals(db.rows.Tag.map((t) => t.scope), [undefined, undefined, "personal"]);
  assertEquals(db.rows.Tag.some((t) => "legacyScope" in t), false);
  await tagScopeMigration.up(mdb, null);
  assertEquals(db.rows.Tag[0].legacyScope, true);
});

Deno.test("favorites and tags: twice at once leave one, and taking it off takes the repeated ones too", async () => {
  const { call, db } = setup();
  const fav = { targetClassName: "Project", targetId: "p1" };
  const toggle = () => call(user("u1"), "POST", "/zen/favorites/toggle", fav);
  await Promise.all([toggle(), toggle()]);
  assertEquals(db.rows.Favorite.length, 1);

  // A project may have repeated ones from before.
  const { objectId: _id, ...same } = db.rows.Favorite[0];
  await db.create("Favorite", same);
  await toggle();
  assertEquals(db.rows.Favorite.length, 0);
  await toggle();
  assertEquals(db.rows.Favorite.length, 1);

  const p = await db.create("Project", { name: "p" });
  const tag = (await call(user("u1"), "POST", "/zen/tags", { name: "t" })).body;
  const assign = () =>
    call(user("u1"), "POST", `/zen/tags/${tag.objectId}/assign`, {
      targetClassName: "Project",
      targetId: p.objectId,
    });
  const both = await Promise.all([assign(), assign()]);
  assertEquals(both.map((r) => r.status < 300), [true, true]);
  assertEquals(db.rows.TagAssignment.length, 1);
});
