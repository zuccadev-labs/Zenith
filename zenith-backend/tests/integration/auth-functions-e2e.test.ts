/**
 * Identity as Cloud Code functions, over HTTP and with real sessions: `syncbin login` and engine-hub sign in through
 * them. Environment: ENGINE_AUTH_BIN, ZUTOOL_LIB_DIR and ZENITH_TEST_MONGO.
 */
import { assertEquals } from "@std/assert";
import { adminLab, MISSING } from "./_admin_lab.ts";

Deno.test({
  name:
    "auth functions over HTTP: the session of the request is the user's, and signing out ends it",
  ignore: MISSING,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const l = await adminLab("authfn", { features: { authFunctions: true } });
    try {
      const ana = await l.signup("ana");
      const bob = await l.signup("bob");
      const run = (name: string, headers: Record<string, string> = {}, body: unknown = {}) =>
        l.call("POST", `/functions/${name}`, { headers, body });
      for (
        const headers of <Record<string, string>[]> [
          { "X-Parse-Session-Token": ana.token },
          { "Zen-Session-Token": ana.token },
          { Authorization: `Bearer ${ana.token}` },
        ]
      ) {
        const me = await run("getCurrentUser", headers);
        assertEquals(me.status, 200, `${Object.keys(headers)}: ${me.text}`);
        assertEquals([me.body.result.objectId, me.body.result.user.email], [
          ana.id,
          "ana@example.test",
        ]);
      }
      assertEquals((await run("getCurrentUser")).status, 401);

      // The session of the request, and the one named in the body.
      assertEquals((await run("logoutUser", { "X-Parse-Session-Token": ana.token })).status, 200);
      const gone = await run("getCurrentUser", { "X-Parse-Session-Token": ana.token });
      assertEquals(gone.status >= 400, true, gone.text);
      assertEquals((await run("logoutUser", {}, { sessionToken: bob.token })).status, 200);
      assertEquals((await l.call("GET", "/users/me", { token: bob.token })).body.code, 209);
    } finally {
      await l.close();
    }
  },
});
