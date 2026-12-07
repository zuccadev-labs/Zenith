/**
 * The authFunctions piece: loginUser, getCurrentUser, logoutUser and requestPasswordReset as Cloud Code functions,
 * in the shape engine-auth's `parse` provider reads, over the same users and sessions as /login.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { AUTH_FUNCTIONS, AuthFunctionsTrait } from "../../src/traits/auth/auth-functions.trait.ts";
import { ZenithError } from "../../src/core/errors.ts";

function setup() {
  const fns = new Map<string, { fn: (req: any) => unknown; v: any }>();
  const cloud = { define: (n: string, fn: any, v: any) => void fns.set(n, { fn, v }) };
  const loggedOut: string[] = [];
  const users = {
    logIn: (body: any, ip: string) => {
      if (body.password !== "una frase larga de prueba") {
        return Promise.reject(new ZenithError(101, "Invalid username/password.", 404));
      }
      assertEquals(ip, "203.0.113.7");
      return Promise.resolve({
        objectId: "u1",
        username: "ana",
        email: "Ana@Example.test",
        fullName: "Ana Pérez",
        sessionToken: "r:tok",
      });
    },
    getCurrentUser: (token: string) =>
      token === "r:tok"
        ? Promise.resolve({
          objectId: "u1",
          username: "ana",
          email: "ana@example.test",
          active: false,
        })
        : Promise.reject(new ZenithError(209, "Invalid session token.", 400)),
    logOut: (token: string) => {
      loggedOut.push(token);
      return Promise.resolve();
    },
  };
  const authentication = {
    resolveUserRoles: (id: string) => Promise.resolve(id === "u1" ? ["superadmin"] : []),
  };
  (AuthFunctionsTrait as any).create({ traits: { cloud, "user-manager": users, authentication } });
  const call = (name: string, params: unknown, headers: Record<string, string> = {}) =>
    (async () => await fns.get(name)!.fn({ params, headers, ip: "203.0.113.7" }))();
  return { fns, call, loggedOut };
}

Deno.test("authFunctions: defines the four functions; login is public, the current user needs a session", () => {
  const { fns } = setup();
  assertEquals([...fns.keys()].sort(), [...AUTH_FUNCTIONS].sort());
  assertEquals(fns.get("loginUser")!.v, { public: true });
  assertEquals(fns.get("getCurrentUser")!.v, { requireUser: true });
});

Deno.test("authFunctions: loginUser answers {sessionToken, user} with roles; wrong credentials keep 101", async () => {
  const { call } = setup();
  assertEquals(
    await call("loginUser", {
      username: "ana@example.test",
      password: "una frase larga de prueba",
    }),
    {
      sessionToken: "r:tok",
      user: {
        objectId: "u1",
        username: "ana",
        email: "ana@example.test",
        fullName: "Ana Pérez",
        active: true,
        roles: ["superadmin"],
      },
    },
  );
  const e = await assertRejects(
    () => call("loginUser", { username: "ana", password: "mal" }),
    ZenithError,
  );
  assertEquals(e.code, 101);
});

Deno.test("authFunctions: getCurrentUser reads the session header; logoutUser is best effort; no reset yet", async () => {
  const { call, loggedOut } = setup();
  const me = await call("getCurrentUser", {}, { "x-parse-session-token": "r:tok" }) as any;
  assertEquals([me.user.objectId, me.user.active, me.user.sessionToken], ["u1", false, undefined]);
  // The same fields at the root, for clients that read them there (syncbin).
  assertEquals([me.objectId, me.username, me.roles], ["u1", "ana", ["superadmin"]]);
  assertEquals((await assertRejects(() => call("getCurrentUser", {}), ZenithError)).code, 209);
  assertEquals(await call("logoutUser", { sessionToken: "r:tok" }), { ok: true });
  assertEquals(loggedOut, ["r:tok"]);
  const reset = await assertRejects(
    () => call("requestPasswordReset", { email: "ana@example.test" }),
    ZenithError,
  );
  assertEquals(reset.code, 141);
  assert(/not available/.test(reset.message));
});
