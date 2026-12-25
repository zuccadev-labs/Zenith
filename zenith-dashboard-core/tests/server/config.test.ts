import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { ConfigError, parseConfig, publicApp } from "../../server/config.ts";
import { loadConfig } from "../../server/cli.ts";
import { hashPassword, verifyPassword } from "../../server/passwords.ts";
import { base32Decode, base32Encode, matchTotp, totpAt } from "../../server/totp.ts";

const app = { appId: "a", serverURL: "http://127.0.0.1:1409/parse/", masterKey: "master" };
// Made with bcryptjs and @node-rs/argon2, not with the code under test. Both are "a long password".
const HASH = "$2b$10$.iDiRW1DsFkbZdxODgIVNemh3SlFSouetQWP.MY5d96R/iXrYLolq";
const ARGON2 = "$argon2id$v=19$m=19456,t=2,p=1$f1oUXkpz0i43OimsaeHm1Q$7dbFkAnZpAL/HRUoAj+n7+IiMvsSFI0UpQ71pVQp6LM";

Deno.test("mediaHosts takes host names and nothing that could change the page's policy", () => {
  const app = { appId: "a", serverURL: "http://127.0.0.1:1409", masterKey: "m" };
  const read = (mediaHosts: unknown) => parseConfig({ apps: [{ ...app, mediaHosts }] }).apps[0].mediaHosts;
  assertEquals(read(["https://CDN.example.com/", "*.example.org", "localhost:9000"]), [
    "cdn.example.com",
    "*.example.org",
    "localhost:9000",
  ]);
  assertEquals(publicApp(parseConfig({ apps: [app] }).apps[0], true).mediaHosts, []);
  for (const bad of ["*", "a b", "a.example; script-src *", "http://a.example", "a.example/path", "'self'", 3, ""]) {
    assertThrows(() => read([bad]), ConfigError, "mediaHosts");
  }
});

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

Deno.test("config: a plain password is refused as soon as other machines may get in", () => {
  const users = [{ user: "u", pass: "plain" }];
  assertEquals(parseConfig({ apps: [app], users }).users.length, 1);
  for (const over of [{ trustProxy: true }, { allowInsecureHTTP: true }, { sslKey: "k.pem", sslCert: "c.pem" }]) {
    assertThrows(() => parseConfig({ apps: [app], users, ...over }), ConfigError, "not a hash");
    assertEquals(parseConfig({ apps: [app], users: [{ user: "u", pass: HASH }], ...over }).users.length, 1);
  }
});

Deno.test("config: a read-only user needs a read-only credential of every app it sees", () => {
  const whole = { user: "u", pass: HASH, readOnly: true };
  const one = { user: "u", pass: HASH, apps: [{ appId: "a", readOnly: true }] };
  for (const user of [whole, one]) {
    const start = (over: Record<string, unknown>) => parseConfig({ apps: [{ ...app, ...over }], users: [user] });
    assertThrows(() => start({}), ConfigError, "readOnlyMasterKey");
    assertThrows(() => start({ readOnlyMasterKey: app.masterKey }), ConfigError, "must not be the master key");
    assertEquals(start({ readOnlyMasterKey: "ro" }).users.length, 1);
    assertEquals(start({ internalTokenKey: "pem" }).users.length, 1);
  }
});

Deno.test("config: the second factor cannot be weakened or switched off", () => {
  const start = (over: Record<string, unknown>) =>
    parseConfig({ apps: [app], users: [{ user: "u", pass: HASH, mfa: "GEZDGNBVGY3TQOJQ", ...over }] });
  for (const over of [{ mfaDigits: 0 }, { mfaDigits: 5 }, { mfaDigits: 9 }, { mfaPeriod: 14 }, { mfaPeriod: 121 }]) {
    assertThrows(() => start(over), ConfigError, "must be from", JSON.stringify(over));
  }
  assertEquals(start({ mfaDigits: 8, mfaPeriod: 60 }).users.length, 1);
});

Deno.test("config: signed-out sessions are kept next to the configuration file, when there is one", async () => {
  const file = await Deno.makeTempFile({ suffix: ".json" });
  try {
    await Deno.writeTextFile(file, JSON.stringify({ apps: [app] }));
    assertEquals((await loadConfig(["--config", file], () => undefined)).revokedFile, `${file}.signed-out.json`);
    const env = { ZENITH_DASHBOARD_CONFIG: JSON.stringify({ apps: [app] }) } as Record<string, string>;
    assertEquals((await loadConfig([], (n) => env[n])).revokedFile, undefined);
  } finally {
    await Deno.remove(file);
  }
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

Deno.test("config: the data agent is off unless its app turns it on, and read-only users do not have it", () => {
  const { apps } = parseConfig({ apps: [app, { ...app, appName: "other", agent: true }], agent: { models: [] } });
  assertEquals(apps.map((a) => publicApp(a, false).agent), [false, true]);
  assertEquals(publicApp(apps[1], true).agent, false);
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
