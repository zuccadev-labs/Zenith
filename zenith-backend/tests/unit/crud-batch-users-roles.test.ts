/**
 * `/batch` operations on `/users/:objectId` and `/roles[/:objectId]` (with or without the `/parse` mount prefix): each
 * one takes the same access path as the route it stands for. A user reads and saves only its own profile, roles stay
 * master, sign-up and `/users/me` are refused per operation, API key scopes apply to each operation, and `_Role`
 * writes clear the role caches.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import { batchTarget, RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { roleCacheGeneration } from "../../src/security/roles.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { cloudStub, queryDb, schemaOf } from "./_query_db.ts";

type Doc = Record<string, any>;

const PROFILE = { objectId: "u1", username: "ana", email: "ana@example.test", nickname: "a" };

function setup(seed: Record<string, Doc[]> = {}) {
  const db = queryDb(seed);
  const caps = (RestCrudTrait as any).create({
    traits: { db, schema: schemaOf({ Post: {} }), cloud: cloudStub() },
  });
  const router = new ZenithRouter();
  for (const r of caps["crud-routes"]) router.on(r.method, r.path, r.handler, r.access, r.scope);
  const dispatch = router.dispatch();
  const batch = async (ctx: ZenithRequestContext, requests: Doc[]) => {
    const res = await dispatch(
      new Request("http://api.test/batch", {
        method: "POST",
        body: JSON.stringify({ requests }),
      }),
      ctx,
    ).catch((e) => {
      if (!(e instanceof ZenithError)) throw e;
      return Response.json(e.toJSON(), { status: e.httpStatus });
    });
    return { status: res.status, body: await res.json() };
  };
  return { db, batch };
}

const anon: ZenithRequestContext = { appId: "a" };
const user = (uid: string): ZenithRequestContext => ({
  appId: "a",
  auth: { userId: uid, roles: [] },
});
const master: ZenithRequestContext = { appId: "a", masterKey: true };
const withKey = (scopes: string[], base: ZenithRequestContext = { appId: "a" }) =>
  ({
    ...base,
    apiKey: {
      id: "K",
      prefix: "sk",
      env: "live",
      appId: "a",
      name: "k",
      scopes,
      rateLimit: { requestsPerMinute: 0 },
    },
  }) as ZenithRequestContext;

const codes = (body: Doc[]) => body.map((r) => r.success ? "ok" : r.error?.code);

Deno.test("batchTarget: /users and /roles resolve as the router's aliases, with or without a mount prefix", () => {
  assertEquals(batchTarget("PUT", "/users/u1"), { className: "_User", objectId: "u1" });
  assertEquals(batchTarget("GET", "/parse/users/u1"), { className: "_User", objectId: "u1" });
  assertEquals(batchTarget("POST", "/roles"), { className: "_Role", objectId: undefined });
  assertEquals(batchTarget("PUT", "/parse/roles/r1?x=1"), { className: "_Role", objectId: "r1" });
  assertEquals(batchTarget("GET", "/parse/classes/Post/p1"), { className: "Post", objectId: "p1" });
  // A class named like an alias is still a class.
  assertEquals(batchTarget("GET", "/classes/users"), { className: "users", objectId: undefined });
  for (const [m, p] of [["POST", "/users"], ["POST", "/parse/users"], ["GET", "/users/me"]]) {
    const e = assertThrows(() => batchTarget(m, p), ZenithError);
    assertEquals(e.code, 119, `${m} ${p}`);
  }
  for (const p of ["/login", "/users/u1/extra", "/roles/r1/x", "/classes", "/sessions/s1", ""]) {
    assertEquals(assertThrows(() => batchTarget("GET", p), ZenithError).code, 102, p);
  }
});

Deno.test("batch /users: a user reads and saves only its own profile, as PUT /users/:id", async () => {
  const { db, batch } = setup({
    _User: [structuredClone(PROFILE), { objectId: "u2", username: "bob", nickname: "b" }],
  });
  const r = await batch(user("u1"), [
    { method: "GET", path: "/parse/users/u1" },
    { method: "PUT", path: "/parse/users/u1", body: { nickname: "ana!" } },
    { method: "GET", path: "/users/u2" },
    { method: "PUT", path: "/users/u2", body: { nickname: "pwned" } },
    { method: "PUT", path: "/users/u1", body: { email: "x@example.test" } },
    { method: "PUT", path: "/users/u1", body: { emailVerified: true } },
    { method: "DELETE", path: "/users/u1" },
    { method: "GET", path: "/users" },
  ]);
  assertEquals(r.status, 200);
  assertEquals(codes(r.body), ["ok", "ok", 101, 101, 108, 119, 119, 119]);
  assertEquals(r.body[0].success.username, "ana");
  assertEquals(r.body[1].success.nickname, "ana!");
  const [u1, u2] = db.rows._User;
  assertEquals([u1.nickname, u1.email, u1.emailVerified], ["ana!", PROFILE.email, undefined]);
  assertEquals(u2.nickname, "b", "another user's profile is untouched");
});

Deno.test("batch /users: anonymous callers get nothing; the master key reaches any profile", async () => {
  const { db, batch } = setup({ _User: [structuredClone(PROFILE)] });
  const a = await batch(anon, [
    { method: "GET", path: "/users/u1" },
    { method: "PUT", path: "/users/u1", body: { nickname: "x" } },
  ]);
  assertEquals(codes(a.body), [119, 119]);
  const m = await batch(master, [
    { method: "PUT", path: "/users/u1", body: { nickname: "set by master" } },
    { method: "GET", path: "/users" },
  ]);
  assertEquals(codes(m.body), ["ok", "ok"]);
  assertEquals(db.rows._User[0].nickname, "set by master");
});

Deno.test("batch /users: sign-up and /users/me are refused per operation, for the master key too", async () => {
  const { db, batch } = setup({ Post: [] });
  for (const ctx of [anon, user("u1"), master]) {
    const r = await batch(ctx, [
      { method: "POST", path: "/parse/users", body: { username: "new", password: "pw" } },
      { method: "GET", path: "/users/me" },
      { method: "POST", path: "/classes/Post", body: { title: "still runs" } },
    ]);
    assertEquals(r.status, 200);
    assertEquals(codes(r.body).slice(0, 2), [119, 119]);
    assert(/Sign-up/.test(r.body[0].error.error));
  }
  assertEquals(db.rows._User ?? [], [], "no profile was created");
});

Deno.test("batch /roles: master only, as /roles; every write clears the role caches", async () => {
  const { db, batch } = setup({ _Role: [{ objectId: "r0", name: "staff", ACL: {} }] });
  const before = roleCacheGeneration();
  const refused = await batch(user("u1"), [
    { method: "POST", path: "/roles", body: { name: "admin", ACL: { "*": { r: true } } } },
    { method: "PUT", path: "/roles/r0", body: { name: "x" } },
    { method: "GET", path: "/roles" },
    { method: "DELETE", path: "/roles/r0" },
  ]);
  assertEquals(codes(refused.body), [119, 119, 119, 119]);
  assertEquals(db.rows._Role.length, 1);
  assertEquals(roleCacheGeneration(), before, "a refused write clears nothing");

  const created = await batch(master, [
    { method: "POST", path: "/parse/roles", body: { name: "admin", ACL: { "*": { r: true } } } },
  ]);
  assertEquals(codes(created.body), ["ok"]);
  const after1 = roleCacheGeneration();
  assert(after1 > before, "create cleared the caches");
  const id = created.body[0].success.objectId;
  const changed = await batch(master, [
    {
      method: "PUT",
      path: `/roles/${id}`,
      body: {
        users: {
          __op: "AddUnique",
          objects: [{ __type: "Pointer", className: "_User", objectId: "u1" }],
        },
      },
    },
  ]);
  assertEquals(codes(changed.body), ["ok"]);
  const after2 = roleCacheGeneration();
  assert(after2 > after1, "update cleared the caches");
  assertEquals(codes((await batch(master, [{ method: "DELETE", path: "/roles/r0" }])).body), [
    "ok",
  ]);
  assert(roleCacheGeneration() > after2, "delete cleared the caches");
  assertEquals(db.rows._Role.map((r: Doc) => r.name), ["admin"]);
});

Deno.test("batch /users and /roles: an API key's scopes apply to each operation", async () => {
  const { db, batch } = setup({
    _User: [structuredClone(PROFILE)],
    _Role: [{ objectId: "r0", name: "staff" }],
  });
  // A session plus a key without users:write: the key still limits its own profile.
  const narrowed = await batch(withKey(["users:read"], user("u1")), [
    { method: "GET", path: "/users/u1" },
    { method: "PUT", path: "/users/u1", body: { nickname: "x" } },
  ]);
  assertEquals(codes(narrowed.body), ["ok", 119]);
  assert(/users:write/.test(narrowed.body[1].error.error));
  assertEquals(db.rows._User[0].nickname, "a");
  // A key alone, even with every data scope, reaches neither profiles nor roles: they are not its to touch.
  const keyOnly = await batch(withKey(["users:read", "users:write", "data:read", "data:write"]), [
    { method: "GET", path: "/users/u1" },
    { method: "PUT", path: "/users/u1", body: { nickname: "x" } },
    { method: "POST", path: "/roles", body: { name: "admin" } },
    { method: "PUT", path: "/roles/r0", body: { name: "x" } },
  ]);
  assertEquals(codes(keyOnly.body), [119, 119, 119, 119]);
  assertEquals(db.rows._User[0].nickname, "a");
  assertEquals(db.rows._Role.map((r: Doc) => r.name), ["staff"]);
  // A read-only key cannot write roles, whatever else it may do.
  const readOnly = await batch(withKey(["data:read"]), [
    { method: "POST", path: "/roles", body: { name: "admin" } },
  ]);
  assert(/data:create/.test(readOnly.body[0].error.error));
});
