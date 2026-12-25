import { assertEquals, assertThrows } from "@std/assert";
import { ConfigError } from "../../../zenith-dashboard-core/server/config.ts";
import { loadConfig } from "../../../zenith-dashboard-core/server/cli.ts";
import { parseAdminConfig } from "../../server/config.ts";

const app = { appId: "shop", serverURL: "http://127.0.0.1:1409" };

Deno.test("config: the example's shape works and listens on 4041 of this machine", () => {
  const c = parseAdminConfig({ apps: [{ ...app, serverURL: "https://api.example.test/parse/" }] });
  assertEquals([c.host, c.port, c.apps[0].appName, c.apps[0].serverURL], [
    "127.0.0.1",
    4041,
    "shop",
    "https://api.example.test/parse",
  ]);
});

Deno.test("config: a master credential or users of its own stop the start, without repeating the secret", () => {
  for (const key of ["masterKey", "readOnlyMasterKey", "internalTokenKey", "internalTokenKeyFile"]) {
    const e = assertThrows(() => parseAdminConfig({ apps: [{ ...app, [key]: "the-secret" }] }), ConfigError, key);
    assertEquals(e.message.includes("the-secret"), false);
  }
  const captcha = { provider: "turnstile", siteKey: "0x4AAAAAAA-public" };
  assertEquals(parseAdminConfig({ apps: [{ ...app, captcha }] }).apps[0].captcha, captcha);
  assertThrows(
    () => parseAdminConfig({ apps: [{ ...app, captcha: { provider: "x" } }] }),
    ConfigError,
    "captcha.provider",
  );
  assertThrows(() => parseAdminConfig({ apps: [app], users: [{ user: "a", pass: "b" }] }), ConfigError, "users[]");
});

Deno.test("config: wrong apps are told apart", () => {
  assertThrows(() => parseAdminConfig({ apps: [] }), ConfigError, "at least one app");
  assertThrows(() => parseAdminConfig({ apps: [{ appId: "a" }] }), ConfigError, "serverURL");
  assertThrows(() => parseAdminConfig({ apps: [{ ...app, serverURL: "ftp://x" }] }), ConfigError, "plain http");
  assertThrows(() => parseAdminConfig({ apps: [app, app] }), ConfigError, "share the name");
});

Deno.test("config: flags and variables, as in the developer's dashboard", async () => {
  const env = (name: string) =>
    ({ ZENITH_DASHBOARD_PORT: "5000", ZENITH_DASHBOARD_APP_ID: "x" } as Record<string, string>)[name];
  const c = await loadConfig(["--serverURL", "http://localhost:1409", "--port", "5001"], env, parseAdminConfig);
  assertEquals([c.apps[0].appId, c.port], ["x", 5001]);
});
