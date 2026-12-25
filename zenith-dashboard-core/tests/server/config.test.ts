import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { ConfigError, parseConfig, publicApp } from "../../server/config.ts";
import { loadConfig } from "../../server/cli.ts";
import { hashPassword, verifyPassword } from "../../server/passwords.ts";
import { base32Decode, base32Encode, matchTotp, totpAt } from "../../server/totp.ts";

const app = { appId: "a", serverURL: "http://127.0.0.1:1409/parse/", masterKey: "master" };
// Made with bcryptjs and @node-rs/argon2, not with the code under test. Both are "a long password".
const HASH = "$2b$10$.iDiRW1DsFkbZdxODgIVNemh3SlFSouetQWP.MY5d96R/iXrYLolq";
const ARGON2 = "$argon2id$v=19$m=19456,t=2,p=1$f1oUXkpz0i43OimsaeHm1Q$7dbFkAnZpAL/HRUoAj+n7+IiMvsSFI0UpQ71pVQp6LM";

Deno.test("config: defaults are this machine, port 4040 and no mount path", () => {
  const c = parseConfig({ apps: [app] });
  assertEquals([c.host, c.port, c.mountPath, c.users.length], ["127.0.0.1", 4040, "", 0]);
  assertEquals(c.apps[0].serverURL, "http://127.0.0.1:1409/parse");
});

Deno.test("config: plain passwords and no users are refused off loopback", () => {
  const open = { apps: [app], host: "0.0.0.0" };
  assertThrows(() => parseConfig(open), ConfigError, "Without users[]");
  assertThrows(() => parseConfig({ ...open, users: [{ user: "u", pass: "plain" }] }), ConfigError, "not a hash");
  assertThrows(
    () => parseConfig({ apps: [app], useEncryptedPasswords: true, users: [{ user: "u", pass: "plain" }] }),
    ConfigError,
    "not a hash",
  );
  assertEquals(parseConfig({ ...open, users: [{ user: "u", pass: HASH }] }).users[0].user, "u");
});

Deno.test("config: the master key alone is refused for a Zenith on another machine", () => {
  const remote = { ...app, serverURL: "https://zenith.example.test" };
  assertThrows(() => parseConfig({ apps: [remote] }), ConfigError, "internalTokenKey");
  assertEquals(parseConfig({ apps: [{ ...remote, internalTokenKey: "pem" }] }).apps.length, 1);
});

Deno.test("config: env: strings come from the environment and a missing one stops the start", () => {
  const raw = { apps: [{ ...app, masterKey: "env:MK" }] };
  assertEquals(parseConfig(raw, () => "from-env").apps[0].masterKey, "from-env");
  assertThrows(() => parseConfig(raw), ConfigError, "env:MK");
});

Deno.test("config: flags win over variables, and variables over the file", async () => {
  const env: Record<string, string> = {
    ZENITH_DASHBOARD_CONFIG: JSON.stringify({ apps: [app], port: 1, mountPath: "/file" }),
    ZENITH_DASHBOARD_PORT: "2",
    ZENITH_DASHBOARD_TRUST_PROXY: "true",
  };
  const c = await loadConfig(["--port", "3"], (n) => env[n]);
  assertEquals([c.port, c.mountPath, c.trustProxy], [3, "/file", true]);
  await assertRejects(() => loadConfig(["--nope"], () => undefined), ConfigError, "Unknown option");
});

Deno.test("config: the browser's view of an app has no credential", () => {
  const { apps } = parseConfig({
    apps: [{ ...app, readOnlyMasterKey: "ro-secret", internalTokenKey: "pem-secret" }],
  });
  const seen = JSON.stringify(publicApp(apps[0], false));
  for (const secret of ["master", "ro-secret", "pem-secret"]) assertEquals(seen.includes(secret), false, secret);
});

Deno.test("passwords: scrypt, bcrypt and argon2id hashes verify, and only the right password", async () => {
  const own = await hashPassword("correct horse");
  assertEquals([await verifyPassword("correct horse", own), await verifyPassword("nope", own)], [true, false]);
  for (const stored of [HASH, HASH.replace("$2b", "$2y"), ARGON2]) {
    assertEquals(await verifyPassword("a long password", stored), true, stored);
    assertEquals(await verifyPassword("another password", stored), false, stored);
  }
});

Deno.test("totp: RFC 6238 vectors, base32 and the window of one step", async () => {
  const secret = base32Encode(new TextEncoder().encode("12345678901234567890"));
  assertEquals(new TextDecoder().decode(base32Decode(secret)), "12345678901234567890");
  assertEquals(await totpAt(secret, Math.floor(59 / 30), { digits: 8 }), "94287082");
  assertEquals(await totpAt(secret, Math.floor(1111111109 / 30), { digits: 8 }), "07081804");
  const code = await totpAt(secret, 100);
  assertEquals(await matchTotp(secret, code, {}, 101 * 30_000), 100);
  assertEquals(await matchTotp(secret, code, {}, 103 * 30_000), null);
});
