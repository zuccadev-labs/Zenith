/**
 * The authFunctions piece: loginUser, getCurrentUser, logoutUser and requestPasswordReset as Cloud Code functions,
 * in the shape engine-auth's `parse` provider reads, over the same users and sessions as /login.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { AUTH_FUNCTIONS, AuthFunctionsTrait } from "../../src/traits/auth/auth-functions.trait.ts";
import { zenithContext } from "../../src/core/context.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { keepSessionToken } from "../../src/core/session-token.ts";

function setup(
  reset?: (body: Record<string, unknown>, ip: string) => Promise<Record<string, never>>,
) {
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
    isAccountConfigured: () => !!reset,
    requestPasswordReset: reset,
  };
  const authentication = {
    resolveUserRoles: (id: string) => Promise.resolve(id === "u1" ? ["superadmin"] : []),
  };
  (AuthFunctionsTrait as any).create({ traits: { cloud, "user-manager": users, authentication } });
  /** `session`: the one the request's identity came from. */
  const call = (name: string, params: unknown, session?: string) => {
    const auth = { userId: "u1", roles: [] };
    if (session) keepSessionToken(auth, session);
    return zenithContext.run(
      { auth } as any,
      async () => await fns.get(name)!.fn({ params, headers: {}, ip: "203.0.113.7" }),
    );
  };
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

Deno.test("authFunctions: getCurrentUser reads the session header; logoutUser is best effort; no flows, no reset", async () => {
  const { call, loggedOut } = setup();
  const me = await call("getCurrentUser", {}, "r:tok") as any;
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

Deno.test("authFunctions: requestPasswordReset goes through the account flows, like POST /requestPasswordReset", async () => {
  const seen: [unknown, string][] = [];
  const { call } = setup((body, ip) => {
    seen.push([body.email, ip]);
    return Promise.resolve({});
  });
  // The same `{}` for any address (no enumeration); only `email` is passed on, with the caller's IP for the limits.
  assertEquals(await call("requestPasswordReset", { email: "ana@example.test", extra: 1 }), {});
  assertEquals(seen, [["ana@example.test", "203.0.113.7"]]);
  // The flows' refusals keep their Parse codes (155 past the limits, 125 a bad address).
  const over = setup(() => Promise.reject(new ZenithError(155, "Too many requests.", 429)));
  const e = await assertRejects(
    () => over.call("requestPasswordReset", { email: "ana@example.test" }),
    ZenithError,
  );
  assertEquals(e.code, 155);
});

Deno.test("authFunctions: requestPasswordReset refuses callers it cannot tell apart, never one shared bucket", async () => {
  const seen: string[] = [];
  const { fns } = setup((_b, ip) => {
    seen.push(ip);
    return Promise.resolve({});
  });
  const fn = fns.get("requestPasswordReset")!.fn;
  for (
    const req of [
      { params: { email: "a@example.test" } },
      { params: { email: "a@example.test" }, ip: "unknown", ipSource: "unknown" },
      { params: { email: "a@example.test" }, ip: "10.0.0.2", ipSource: "relayed" },
    ]
  ) {
    const e = await assertRejects(async () => await fn(req), Error);
    assertEquals((e as { status?: number }).status, 503, JSON.stringify(req));
  }
  assertEquals(seen, []);
  await fn({ params: { email: "a@example.test" }, ip: "198.51.100.2", ipSource: "forwarded" });
  assertEquals(seen, ["198.51.100.2"]);
});
