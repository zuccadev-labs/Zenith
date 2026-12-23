/**
 * `GET /users/me/roles` (a session user's `_Role` names, inherited ones included, and the segments that contain it)
 * and `GET /users/me`, which adds the same fields only when the client sends `Zen-Include: roles`: the Parse answer
 * is unchanged otherwise. Through the real router, with the user piece configured against a fake engine-auth.
 */
import { assert, assertEquals } from "@std/assert";
import { UserManagementTrait } from "../../src/traits/auth/user.trait.ts";
import { invalidateRoleCaches } from "../../src/security/roles.ts";
import { ZenithRouter } from "../../src/core/router.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";

type Row = Record<string, any>;

/** database-crud over memory, with MongoDB's match of `users.objectId` / `roles.objectId` in pointer arrays. */
function memCrud() {
  const tables: Record<string, Row[]> = {};
  const t = (c: string) => (tables[c] ??= []);
  let seq = 0;
  const value = (r: Row, k: string) => {
    const [head, tail] = k.split(".");
    if (!tail) return [r[head]];
    return Array.isArray(r[head]) ? r[head].map((x: Row) => x?.[tail]) : [r[head]?.[tail]];
  };
  const match = (r: Row, w: Row = {}) =>
    Object.entries(w).every(([k, v]) => {
      const have = value(r, k);
      const want = v && typeof v === "object" && Array.isArray(v.$in) ? v.$in : [v];
      return have.some((h) => want.includes(h));
    });
  return {
    tables,
    find: async (c: string, q: Row) => t(c).filter((r) => match(r, q.where)).map((r) => ({ ...r })),
    findOne: async (c: string, q: Row) => {
      const r = t(c).find((x) => match(x, q.where));
      return r ? { ...r } : null;
    },
    insert: async (c: string, d: Row) => {
      const row = { objectId: d.objectId ?? `o${++seq}`, ...d };
      t(c).push(row);
      return { ...row };
    },
    update: async (c: string, id: string, d: Row) => {
      const r = t(c).find((x) => x.objectId === id);
      if (r) Object.assign(r, d);
      return r;
    },
    updateIf: async (c: string, id: string, _cond: Row, d: Row) => {
      const r = t(c).find((x) => x.objectId === id);
      if (r) Object.assign(r, d);
      return r ? { ...r } : null;
    },
    delete: async (c: string, id: string) => {
      tables[c] = t(c).filter((x) => x.objectId !== id);
    },
  };
}

const b64u = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => atob(s.replace(/-/g, "+").replace(/_/g, "/"));
const jwt = (claims: Row) => `eyJhbGciOiJFUzI1NiJ9.${b64u(JSON.stringify(claims))}.sig`;
const ptr = (className: string, objectId: string) => ({ __type: "Pointer", className, objectId });

async function setup(withSegments = true) {
  const crud = memCrud();
  // u1 holds `staff` directly; `beta-tester` lists `staff`, so u1 holds it too.
  await crud.insert("_Role", { objectId: "rStaff", name: "staff", users: [ptr("_User", "u1")] });
  await crud.insert("_Role", {
    objectId: "rBeta",
    name: "beta-tester",
    roles: [ptr("_Role", "rStaff")],
  });
  invalidateRoleCaches();
  const segmentation = {
    segmentsOf: (id: string) => Promise.resolve(id === "u1" ? ["early-adopters"] : []),
  };
  const traits: Row = { "database-crud": crud, ...(withSegments ? { segmentation } : {}) };
  const made = (UserManagementTrait as any).create({ traits });
  const fetchFn = (async (input: string | URL | Request) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname;
    if (path === "/.well-known/jwks.json") return Response.json({ keys: [] });
    if (path === "/api/signup") {
      return Response.json({
        access_token: jwt({ sub: "u1", sid: "eas_1", exp: Math.floor(Date.now() / 1000) + 900 }),
        refresh_token: "rt",
        expires_in: 900,
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const feature = {
    call: <T>(_op: string, args: { token: string }) => {
      const c = JSON.parse(unb64u(args.token.split(".")[1]));
      return { sub: c.sub, sid: c.sid, groups: [], scope: "", client_id: "zenith" } as T;
    },
  };
  made["user-manager"].configure({
    issuer: "https://auth.test",
    clientId: "zenith",
    audience: "https://api.test",
    sessionKey: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
  }, { fetch: fetchFn, feature, log: () => {} });
  const { sessionToken } = await made["user-manager"].signUp(
    { email: "u1@example.test", password: "Str0ng!Pass" },
    "1.2.3.4",
  );
  const router = new ZenithRouter();
  for (const r of made["user-routes"]) {
    router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
  }
  const dispatch = router.dispatch();
  const call = async (path: string, ctx: Partial<ZenithRequestContext>, headers: Row = {}) => {
    const res = await dispatch(
      new Request(`http://x${path}`, { headers }),
      { appId: "a", ...ctx } as ZenithRequestContext,
    );
    return { status: res.status, body: await res.json() };
  };
  return { call, sessionToken: sessionToken as string, routes: made["user-routes"] as Row[] };
}

Deno.test("GET /users/me/roles: the session user's roles (inherited included) and segments", async () => {
  const s = await setup();
  const me = await s.call("/users/me/roles", { auth: { userId: "u1", roles: [] } as any });
  assertEquals(me.status, 200);
  assertEquals(me.body, { roles: ["beta-tester", "staff"], segments: ["early-adopters"] });
  const other = await s.call("/users/me/roles", { auth: { userId: "u9", roles: [] } as any });
  assertEquals(other.body, { roles: [], segments: [] }, "only ever the caller's own");
});

Deno.test("GET /users/me/roles: access user — anonymous 401, an API key alone 403", async () => {
  const s = await setup();
  const route = s.routes.find((r) => r.path === "/users/me/roles")!;
  assertEquals(route.access, "user");
  assertEquals(route.scope, undefined, "no API key reaches it");
  assertEquals((await s.call("/users/me/roles", {})).status, 401);
  const key = await s.call("/users/me/roles", {
    apiKey: { id: "K", scopes: ["data:read"], appId: "a" } as any,
  });
  assertEquals(key.status, 403);
});

Deno.test("GET /users/me/roles: without the segmentation piece, segments is []", async () => {
  const s = await setup(false);
  const me = await s.call("/users/me/roles", { auth: { userId: "u1", roles: [] } as any });
  assertEquals(me.body, { roles: ["beta-tester", "staff"], segments: [] });
});

Deno.test("GET /users/me: roles and segments only with Zen-Include: roles", async () => {
  const s = await setup();
  const headers = { "x-parse-session-token": s.sessionToken };
  const plain = await s.call("/users/me", {}, headers);
  assertEquals(plain.status, 200);
  assertEquals(plain.body.objectId, "u1");
  assert(!("roles" in plain.body) && !("segments" in plain.body), "the Parse answer is unchanged");
  const other = await s.call("/users/me", {}, { ...headers, "zen-include": "sessionApp" });
  assert(!("roles" in other.body));
  const withRoles = await s.call("/users/me", {}, { ...headers, "zen-include": "foo, Roles" });
  assertEquals(withRoles.body.objectId, "u1");
  assertEquals(withRoles.body.roles, ["beta-tester", "staff"]);
  assertEquals(withRoles.body.segments, ["early-adopters"]);
  // An invalid session stays a Parse error, roles asked for or not.
  const bad = await s.call("/users/me", {}, {
    "x-parse-session-token": "r:nope",
    "zen-include": "roles",
  });
  assertEquals(bad.body.code, 209);
});
