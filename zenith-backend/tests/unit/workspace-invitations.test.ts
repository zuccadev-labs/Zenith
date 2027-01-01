import { assert, assertEquals, assertRejects } from "@std/assert";
import { sha256Hex } from "../../src/core/crypto.ts";
import { WorkspaceTrait } from "../../src/traits/workspace/workspace.trait.ts";
import { master, memDb, routerFor, user } from "./_route_harness.ts";

/** In-memory db with the subset of the adapter the trait uses. */
function fakeDb() {
  const rows: Record<string, Record<string, any>[]> = {};
  const matches = (r: Record<string, any>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) =>
      k.split(".").reduce<any>((o, part) => o?.[part], r) === v
    );
  return {
    rows,
    create: async (c: string, o: Record<string, any>) => {
      if (o.objectId && rows[c]?.some((r) => r.objectId === o.objectId)) {
        throw new Error("E11000 duplicate key");
      }
      const row = { objectId: crypto.randomUUID(), ...o };
      (rows[c] ??= []).push(row);
      return { ...row };
    },
    find: async (c: string, where: Record<string, unknown>) =>
      (rows[c] ?? []).filter((r) => matches(r, where)).map((r) => ({ ...r })),
    findOne: async (c: string, where: Record<string, unknown>) =>
      (rows[c] ?? []).find((r) => matches(r, where)) ?? null,
    read: async (c: string, id: string) => (rows[c] ?? []).find((r) => r.objectId === id) ?? null,
    update: async (c: string, where: Record<string, unknown>, patch: Record<string, unknown>) => {
      for (const r of (rows[c] ?? []).filter((x) => matches(x, where))) Object.assign(r, patch);
    },
    delete: async () => {},
  };
}

const setup = () => {
  const db = fakeDb();
  const { workspace, workspace_routes } = (WorkspaceTrait as any).create({ traits: { db } });
  return { db, api: workspace, routes: workspace_routes as Array<{ path: string }> };
};

Deno.test("workspace: the invitation token is returned once and stored only as its SHA-256", async () => {
  const { db, api } = setup();
  const inv = await api.invite("ws1", "ana@example.com", "member", {});
  const token = new URL(inv.inviteUrl, "http://x").searchParams.get("token")!;
  assertEquals(token.length, 64);
  assertEquals(inv.tokenHash, undefined, "not in the response");
  const [row] = db.rows.WorkspaceInvitation;
  assertEquals(row.token, undefined, "not stored in clear");
  assertEquals(row.tokenHash, await sha256Hex(token));
});

Deno.test("workspace: only the right token accepts an invitation, and only once", async () => {
  const { api } = setup();
  const inv = await api.invite("ws1", "ana@example.com", "admin", {});
  const token = new URL(inv.inviteUrl, "http://x").searchParams.get("token")!;
  await assertRejects(() => api.acceptInvitation("f".repeat(64), "u1"));
  await assertRejects(() => api.acceptInvitation(undefined, "u1"));
  const member = await api.acceptInvitation(token, "u1");
  assertEquals(member.role, "admin");
  assertEquals(member.workspaceId, "ws1");
  await assertRejects(
    () => api.acceptInvitation(token, "u2"),
    Error,
    undefined,
    "already accepted",
  );
});

Deno.test("workspace: API keys are not served here (one system: /zen/api-keys, ADR-015)", () => {
  const { api, routes } = setup();
  assert(!routes.some((r) => r.path.startsWith("/zen/apikeys")));
  assertEquals(api.createApiKey, undefined);
});

Deno.test("workspace: a user accepts only for themselves; the master key may name the member", async () => {
  const { db, api, routes } = setup();
  const accept = routes.find((r) => r.path === "/zen/workspace/invitations/accept") as any;
  assertEquals(accept.access, "user", "open to signed-in users");
  const tokenOf = async () => {
    const inv = await api.invite("ws1", "ana@example.com", "member", {});
    return new URL(inv.inviteUrl, "http://x").searchParams.get("token")!;
  };
  const post = (body: unknown, ctx: unknown) =>
    accept.handler(
      new Request("http://x", { method: "POST", body: JSON.stringify(body) }),
      ctx,
    ) as Promise<Response>;
  const ana = { user: { objectId: "u1" } };
  (db.rows._User ??= []).push({ objectId: "u1", email: "Ana@Example.com", emailVerified: true });

  const someoneElse = await post({ token: await tokenOf(), userId: "u2" }, ana);
  assertEquals(someoneElse.status, 403, "a token does not sign up someone else");
  assertEquals(db.rows.WorkspaceMember ?? [], []);

  const noSession = await post({ token: await tokenOf() }, {});
  assertEquals(noSession.status, 401);

  const self = await post({ token: await tokenOf() }, ana);
  assertEquals(self.status, 200);
  assertEquals((await self.json()).user.objectId, "u1");

  const byMaster = await post({ token: await tokenOf(), userId: "u3" }, { master: true });
  assertEquals(byMaster.status, 200);
  assertEquals((await byMaster.json()).user.objectId, "u3");

  const masterWithoutUser = await post({ token: await tokenOf() }, { master: true });
  assertEquals(masterWithoutUser.status, 400);
});

Deno.test("workspace: the invitation link is accepted only by the user with the invited email", async () => {
  const { db, api, routes } = setup();
  const accept = routes.find((r) => r.path === "/zen/workspace/invitations/accept") as any;
  db.rows._User = [
    { objectId: "u1", email: "ana@example.com", emailVerified: true },
    { objectId: "u2", email: "mallory@example.com", emailVerified: true },
    { objectId: "u3" },
    // The invited address, never verified: whoever signed up with it has not shown it is theirs.
    { objectId: "u4", email: "ana@example.com", emailVerified: false },
  ];
  const inv = await api.invite("ws1", "ana@example.com", "admin", {});
  const token = new URL(inv.inviteUrl, "http://x").searchParams.get("token")!;
  const post = (ctx: unknown) =>
    accept.handler(
      new Request("http://x", { method: "POST", body: JSON.stringify({ token }) }),
      ctx,
    ) as Promise<Response>;

  assertEquals((await post({ user: { objectId: "u2" } })).status, 403, "another address");
  assertEquals((await post({ user: { objectId: "u3" } })).status, 403, "no address on record");
  assertEquals((await post({ user: { objectId: "u4" } })).status, 403, "address not verified");
  assertEquals(db.rows.WorkspaceMember ?? [], []);
  const ok = await post({ user: { objectId: "u1" } });
  assertEquals(ok.status, 200, "still pending after the refusals");
  assertEquals((await ok.json()).role, "admin");
});

Deno.test("workspace: two invitations accepted at once make one membership", async () => {
  const { db, api } = setup();
  const tokens = await Promise.all(["member", "admin"].map(async (role) => {
    const inv = await api.invite("ws1", "ana@example.com", role, {});
    return new URL(inv.inviteUrl, "http://x").searchParams.get("token")!;
  }));
  const [a, b] = await Promise.all(tokens.map((t) => api.acceptInvitation(t, "u1")));
  assertEquals(db.rows.WorkspaceMember.length, 1);
  assertEquals(a.objectId, b.objectId);
  assertEquals(db.rows.WorkspaceInvitation.map((i) => i.status), ["accepted", "accepted"]);
});

Deno.test("workspace: its last administrator can neither stop being one nor leave", async () => {
  const db = memDb();
  const t = (WorkspaceTrait as any).create({ traits: { db } });
  const call = routerFor(t.workspace_routes);
  const member = async (id: string, role: string) =>
    `/zen/workspace/members/${(await t.workspace.team.add("ws1", id, role, "u0")).objectId}`;
  const ana = await member("ana", "admin");
  const bea = await member("bea", "member");

  for (const patch of [{ role: "member" }, { status: "inactive" }]) {
    assertEquals((await call(user("ana"), "PUT", ana, patch)).status, 409);
  }
  assertEquals((await call(user("ana"), "DELETE", ana)).status, 409);
  assertEquals((await call(user("ana"), "GET", ana)).body.role, "admin");
  assertEquals((await call(user("ana"), "PUT", ana, { avatarUrl: "/a.png" })).status, 200);

  // With another one it may; anybody else leaves when they like.
  assertEquals((await call(user("ana"), "PUT", bea, { role: "admin" })).status, 200);
  assertEquals((await call(user("ana"), "DELETE", ana)).status, 204);
  assertEquals((await call(user("bea"), "DELETE", bea)).status, 409);
  assertEquals((await call(master, "DELETE", bea)).status, 204);
});
