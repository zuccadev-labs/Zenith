/**
 * Parse parity of `/classes` through the router: anonymous reads (ACL `*` and CLP decide, a dead session is 209),
 * anonymous writes only where the CLP grants `*` on purpose, a user reading and saving its own `_User`, `_Role`
 * entries in ACLs, and fresh signed file URLs in what reads return.
 */
import { assert, assertEquals, assertMatch } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";
import { RestCrudTrait } from "../../src/traits/rest/crud.trait.ts";
import { FileStorageTrait, verifyFileSignature } from "../../src/traits/storage/storage.trait.ts";
import { isImplicitDefaultClp } from "../../src/traits/rest/crud.guard.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { cloudStub, queryDb, schemaOf } from "./_query_db.ts";

type Doc = Record<string, any>;

const ALL_STAR = {
  find: { "*": true },
  count: { "*": true },
  get: { "*": true },
  create: { "*": true },
  update: { "*": true },
  delete: { "*": true },
  addField: { "*": true },
  protectedFields: {},
};

function setup(seed: Record<string, Doc[]> = {}, publicServerURL?: string) {
  const db = queryDb(seed);
  const cloud = cloudStub();
  const schema = schemaOf({
    Post: {}, // no CLP: Parse's public class
    Legacy: { clp: ALL_STAR }, // what POST /schemas stores without a clp
    Guestbook: { // `*` create on purpose
      clp: { ...ALL_STAR, addField: {} },
      fields: { t: { type: "Number" }, msg: { type: "String" } },
    },
    Notes: { // signed-in users write, but only the declared fields
      clp: {
        create: { requiresAuthentication: true },
        update: { requiresAuthentication: true },
        addField: {},
      },
      fields: { text: { type: "String" } },
    },
    Members: {
      clp: { find: { requiresAuthentication: true }, get: { requiresAuthentication: true } },
    },
  });
  const storage = (FileStorageTrait as any).create({ traits: { db, cloud, acl: {} } }).storage;
  storage.configure({}, { publicServerURL });
  const caps = (RestCrudTrait as any).create({ traits: { db, schema, cloud, storage } });
  const router = new ZenithRouter();
  for (const r of caps["crud-routes"]) router.on(r.method, r.path, r.handler, r.access, r.scope);
  const dispatch = router.dispatch();
  const call = async (
    ctx: ZenithRequestContext,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const res = await dispatch(
      new Request(`http://api.test${path}`, {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      ctx,
    ).catch((e) => {
      if (!(e instanceof ZenithError)) throw e;
      return Response.json(e.toJSON(), { status: e.httpStatus });
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { db, call };
}

const anon: ZenithRequestContext = { appId: "a" };
const user = (uid: string, roles: string[] = []): ZenithRequestContext => ({
  appId: "a",
  auth: { userId: uid, roles },
});
const master: ZenithRequestContext = { appId: "a", masterKey: true };

Deno.test("anonymous reads: only objects whose ACL grants * read, never ones without an ACL", async () => {
  const { call } = setup({
    Post: [
      { objectId: "pub", title: "hello", ACL: { "*": { r: true }, u1: { r: true, w: true } } },
      { objectId: "mine", title: "private", ACL: { u1: { r: true, w: true } } },
      { objectId: "noacl", title: "from Zen.DB.insert" },
    ],
  });
  const list = await call(anon, "GET", "/classes/Post");
  assertEquals(list.status, 200);
  assertEquals(list.body.results.map((r: Doc) => r.objectId), ["pub"]);
  assertEquals((await call(anon, "GET", "/classes/Post/pub")).status, 200);
  assertEquals((await call(anon, "GET", "/classes/Post/mine")).status, 404);
  assertEquals((await call(anon, "GET", "/classes/Post/noacl")).status, 404);
  // A signed-in user still sees objects without an ACL, as before and as in Parse.
  const signed = await call(user("u2"), "GET", "/classes/Post");
  assertEquals(signed.body.results.map((r: Doc) => r.objectId).sort(), ["noacl", "pub"]);
  // The CLP still decides: a class that requires authentication is closed to anonymous callers.
  const closed = await call(anon, "GET", "/classes/Members");
  assertEquals([closed.status, closed.body.code], [404, 101], "Parse's answer without a session");
  assertEquals((await call(user("u2"), "GET", "/classes/Members")).status, 200);
  // Server classes stay master.
  assertEquals((await call(anon, "GET", "/classes/_User")).status, 403);
});

Deno.test("anonymous reads: a session token that does not verify is 209, not anonymous", async () => {
  const { call } = setup({ Post: [{ objectId: "pub", ACL: { "*": { r: true } } }] });
  const dead = await call({ appId: "a", sessionToken: "r:dead" }, "GET", "/classes/Post");
  assertEquals([dead.status, dead.body.code], [401, 209]);
  const bearer = await call(anon, "GET", "/classes/Post", undefined, {
    authorization: "Bearer eyJ.dead.token",
  });
  assertEquals([bearer.status, bearer.body.code], [401, 209]);
});

Deno.test("anonymous writes: only where the CLP grants * on purpose, never under the implicit default", async () => {
  const { call, db } = setup();
  const pub = { ACL: { "*": { r: true } } };
  // No CLP rule: open to signed-in users, closed to anonymous ones.
  assertEquals((await call(anon, "POST", "/classes/Post", { t: 1, ...pub })).status, 403);
  // The CLP POST /schemas stores when it gets none: every op `*`, which meant "any signed-in user".
  assertEquals((await call(anon, "POST", "/classes/Legacy", { t: 1, ...pub })).status, 403);
  assertEquals((await call(user("u1"), "POST", "/classes/Legacy", { t: 1 })).status, 201);
  // A CLP that grants `*` create and is not that default: anonymous may create, with an explicit ACL.
  assertEquals((await call(anon, "POST", "/classes/Guestbook", { t: 1 })).status, 400);
  const made = await call(anon, "POST", "/classes/Guestbook", { msg: "hi", ...pub });
  assertEquals(made.status, 201);
  assertEquals(db.rows.Guestbook.length, 1);
  // Update and delete still need the object's ACL to grant `*` write.
  assertEquals(
    (await call(anon, "PUT", `/classes/Guestbook/${made.body.objectId}`, { msg: "x" })).status,
    404,
  );
  assert(isImplicitDefaultClp(ALL_STAR));
  assert(!isImplicitDefaultClp({ ...ALL_STAR, addField: {} }));
  assert(!isImplicitDefaultClp(undefined));
});

Deno.test("addField: a field the schema does not declare needs the CLP's addField", async () => {
  const { call, db } = setup();
  const made = await call(user("u1"), "POST", "/classes/Notes", { text: "hola" });
  assertEquals(made.status, 201);
  // Before, both were stored: the field went into the object without the schema knowing it.
  const extra = await call(user("u1"), "POST", "/classes/Notes", { text: "x", isAdmin: true });
  assertEquals([extra.status, extra.body.code], [403, 119]);
  assertMatch(extra.body.error, /addField on class Notes: isAdmin/);
  const upd = await call(user("u1"), "PUT", `/classes/Notes/${made.body.objectId}`, {
    isAdmin: true,
  });
  assertEquals([upd.status, upd.body.code], [403, 119]);
  assertEquals(db.rows.Notes.length, 1);
  assertEquals(db.rows.Notes[0].isAdmin, undefined);
  // Declared fields, ACL and an object's own fields are not new; the master key may add any field.
  const ok = await call(user("u1"), "PUT", `/classes/Notes/${made.body.objectId}`, {
    text: "y",
    ACL: { u1: { read: true, write: true } },
  });
  assertEquals(ok.status, 200);
  assertEquals((await call(master, "POST", "/classes/Notes", { text: "m", extra: 1 })).status, 201);
  // Anonymous callers add fields only where addField grants * on purpose (Guestbook does not).
  const pub = { ACL: { "*": { r: true } } };
  assertEquals(
    (await call(anon, "POST", "/classes/Guestbook", { msg: "hi", spam: 1, ...pub })).status,
    403,
  );
  // A class without an addField rule (Parse's public default) lets signed-in users add fields.
  assertEquals((await call(user("u1"), "POST", "/classes/Post", { anything: 1 })).status, 201);
});

Deno.test("role ACLs: a role the pipeline resolved opens role:<name> objects", async () => {
  const { call } = setup({
    Post: [{ objectId: "staff", ACL: { "role:staff": { r: true } } }],
  });
  assertEquals((await call(user("u1"), "GET", "/classes/Post/staff")).status, 404);
  assertEquals((await call(user("u1", ["staff"]), "GET", "/classes/Post/staff")).status, 200);
});

const PROFILE = {
  objectId: "u1",
  username: "ana",
  email: "ana@example.test",
  emailVerified: false,
  nickname: "a",
  authData: { google: { id: "x" } },
  passwordHash: "h",
};

Deno.test("own _User: a user reads and saves its own profile through /users/:id, nobody else's", async () => {
  const { call, db } = setup({
    _User: [structuredClone(PROFILE), { objectId: "u2", username: "bob" }],
  });
  const me = await call(user("u1"), "GET", "/users/u1");
  assertEquals(me.status, 200);
  assertEquals(me.body.nickname, "a");
  assertEquals(me.body.authData, undefined);
  assertEquals(me.body.passwordHash, undefined);
  assertEquals((await call(user("u1"), "GET", "/users/u2")).status, 404);
  assertEquals((await call(anon, "GET", "/users/u1")).status, 403);
  assertEquals((await call(user("u1"), "GET", "/users")).status, 403, "listing stays master");
  assertEquals(
    (await call(user("u1"), "DELETE", "/users/u1")).status,
    403,
    "deleting stays master",
  );

  const saved = await call(user("u1"), "PUT", "/users/u1", { nickname: "ana!", bio: "hi" });
  assertEquals(saved.status, 200);
  assertEquals(saved.body.passwordHash, undefined);
  assertEquals(db.rows._User[0].nickname, "ana!");
  assertEquals((await call(user("u2"), "PUT", "/users/u1", { nickname: "pwned" })).status, 404);
  assertEquals(db.rows._User[0].nickname, "ana!");
  // The master key keeps reading and writing every profile.
  assertEquals((await call(master, "GET", "/users/u2")).body.username, "bob");
});

Deno.test("own _User: credentials and server-owned fields are refused", async () => {
  const { call, db } = setup({ _User: [structuredClone(PROFILE)] });
  for (const k of ["password", "username", "email"]) {
    const r = await call(user("u1"), "PUT", "/users/u1", { [k]: "x@example.test" });
    assertEquals([r.status, r.body.code], [501, 108], k);
  }
  for (
    const body of [
      { emailVerified: true },
      { authData: { anonymous: { id: "1" } } },
      { sessionToken: "r:x" },
      { ACL: { "*": { r: true, w: true } } },
      { roles: ["admin"] },
      { emailVerified: { __op: "Delete" } },
    ]
  ) {
    const r = await call(user("u1"), "PUT", "/users/u1", body);
    assertEquals([r.status, r.body.code], [403, 119], JSON.stringify(body));
  }
  for (const body of [{ _rperm: ["*"] }, { "a.b": 1 }]) {
    assertEquals((await call(user("u1"), "PUT", "/users/u1", body)).status, 400);
  }
  // An SDK that resends a protected field with the value it already has changes nothing: not refused.
  const resent = await call(user("u1"), "PUT", "/users/u1", {
    username: "ana",
    emailVerified: false,
    nickname: "b",
  });
  assertEquals(resent.status, 200, JSON.stringify(resent.body));
  assertEquals(db.rows._User[0].nickname, "b");
  assertEquals(db.rows._User[0].emailVerified, false);
  assertEquals(db.rows._User[0].authData, { google: { id: "x" } });
});

Deno.test("own _User: a profile ACL the master key set still binds its owner", async () => {
  const { call } = setup({
    _User: [{ ...structuredClone(PROFILE), ACL: { "*": { r: true }, u1: { r: true } } }],
  });
  assertEquals((await call(user("u1"), "GET", "/users/u1")).status, 200);
  assertEquals((await call(user("u1"), "PUT", "/users/u1", { nickname: "z" })).status, 404);
});

Deno.test("own _User: include of a profile pointer expands only the caller's own", async () => {
  const { call } = setup({
    _User: [structuredClone(PROFILE), { objectId: "u2", username: "bob", passwordHash: "h" }],
    Post: [{
      objectId: "p",
      ACL: { "*": { r: true } },
      mine: { __type: "Pointer", className: "_User", objectId: "u1" },
      theirs: { __type: "Pointer", className: "_User", objectId: "u2" },
    }],
  });
  const r = await call(user("u1"), "GET", "/classes/Post/p?include=mine,theirs");
  assertEquals(r.body.mine.__type, "Object");
  assertEquals(r.body.mine.passwordHash, undefined);
  assertEquals(r.body.theirs.__type, "Pointer");
});

const file = (name: string) => ({ __type: "File", name, url: "https://evil.test/stale" });

Deno.test("file URLs: reads return fresh absolute signed URLs, only for files the caller may read", async () => {
  const { call } = setup({
    _File: [
      { objectId: "f1", name: "abc_photo.png", ACL: { "*": { r: true } } },
      { objectId: "f2", name: "def_secret.pdf", ACL: { u9: { r: true, w: true } } },
    ],
    Post: [{
      objectId: "p",
      ACL: { "*": { r: true } },
      photo: file("abc_photo.png"),
      gallery: [file("abc_photo.png")],
      stolen: file("def_secret.pdf"),
      missing: file("nope.png"),
    }],
  }, "https://api.example.test/parse");
  for (const ctx of [anon, user("u1")]) {
    const r = await call(ctx, "GET", "/classes/Post/p");
    assertMatch(
      r.body.photo.url,
      /^https:\/\/api\.example\.test\/parse\/files\/f1\/abc_photo\.png\?expires=\d+&sig=[0-9a-f]{32}&appId=a$/,
    );
    assertEquals(r.body.gallery[0].url, r.body.photo.url, "same URL within the rounding step");
    assertEquals(r.body.stolen.url, undefined, "someone else's file: name only");
    assertEquals(r.body.stolen.name, "def_secret.pdf");
    assertEquals(r.body.missing.url, undefined);
    const u = new URL(r.body.photo.url);
    assert(
      await verifyFileSignature("f1", u.searchParams.get("expires"), u.searchParams.get("sig")),
    );
  }
  // The owner of the private file gets its URL; listing signs too.
  const owner = await call(user("u9"), "GET", "/classes/Post");
  assertMatch(owner.body.results[0].stolen.url, /\/files\/f2\/def_secret\.pdf\?/);
});

Deno.test("file URLs: without publicServerURL they start with the request's origin and mount prefix", async () => {
  const { call } = setup({
    _File: [{ objectId: "f1", name: "abc_photo.png", ACL: { "*": { r: true } } }],
    Post: [{ objectId: "p", ACL: { "*": { r: true } }, photo: file("abc_photo.png") }],
  });
  const r = await call(anon, "GET", "/classes/Post/p", undefined, {
    "x-forwarded-prefix": "/parse",
  });
  assertMatch(r.body.photo.url, /^http:\/\/api\.test\/parse\/files\/f1\//);
});
