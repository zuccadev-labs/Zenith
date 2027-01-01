/** A configuration brought from Parse Server: each option that does nothing here is said at boot. */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { parseOptionWarnings } from "../../src/core/parse-server-options.ts";

Deno.test("boot: the options of Parse Server that Zenith does not read are named, with what does the same", () => {
  assertEquals(
    parseOptionWarnings({
      ...{ appId: "a", masterKey: "m", maxLimit: 10, security: {}, webhookKey: "w" },
      ...{ accountLockout: undefined, rateLimit: { requestsPerMinute: 5 } },
    }),
    [],
  );
  const lines = parseOptionWarnings({
    ...{ masterKeyIps: ["10.0.0.1"], preventLoginWithUnverifiedEmail: true },
    ...{ enableAnonymousUsers: false, rateLimit: [{ requestPath: "*" }] },
  });
  assertEquals(lines.length, 4);
  for (const line of lines) assertStringIncludes(line, "does NOT read");
  assert(lines[0].includes("masterKeyIps") && lines[0].includes("API keys"), lines[0]);
  assertStringIncludes(lines[1], "emailVerification.mode");
});
